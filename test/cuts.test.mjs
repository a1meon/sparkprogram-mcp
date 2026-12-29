import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ParagraphStore } from '../src/paragraphs.mjs';
import { linkTake, cutAction } from '../src/cuts.mjs';
import { tools } from '../src/tools.mjs';
import { mediaOrigin } from '../src/playback.mjs';

const A = 'SD-A10000',
  B = 'SD-B10000',
  C = 'SD-C10000';
const item = {
  paragraphId: A,
  taskId: '13',
  source: 'session',
  shot: 2,
  start: 1.5,
  end: 3.5,
  decision: 'keep',
  note: '转身自然',
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-cuts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new ParagraphStore(dir);
  const api = {
    session: { uid: '99', spaceId: '1', token: 'mock-secret' },
    get: async (path) => {
      const taskId = path.split('/').pop();
      return {
        taskId,
        conversationId: '8',
        status: 'succeeded',
        videoPlayUrl: mediaOrigin + '/test.mp4?Expires=4102444800&Signature=simulated&OSSAccessKeyId=mock',
      };
    },
  };
  for (const [pid, id, prior] of [
    [A, '12'],
    [A, '13'],
    [B, '14', A],
    [C, '15'],
  ]) {
    await store.record(
      api.session,
      pid,
      id,
      { conversationId: '8' },
      { model: '测试模型', resolution: '720p', shotCount: 3 },
    );
    await linkTake(store, api.session, pid, id, prior);
  }
  const call = (name, a = {}) => cutAction(api, store, name, tools[name].schema.parse(a));
  return { dir, call, api };
}
test('review joins only explicit revisions and does not send all sources to the player', async (t) => {
  const { call } = await fixture(t);
  for (const query of [{ paragraphId: B }, { paragraphId: A }, { taskId: '14' }]) {
    const view = await call('spark_cut_list', query);
    assert.deepEqual(
      view.takes.map((v) => v.taskId),
      ['12', '13', '14'],
    );
    assert.equal(view.takes.at(-1).paragraphId, B);
    assert.equal(view.takes[1].resolution, '720p');
    assert.doesNotMatch(JSON.stringify(view), /Signature|conversationId|prompt/);
  }
  const play = await call('spark_cut_play', { taskId: '13', paragraphId: A, source: 'session' });
  assert.equal(play.state, 'playable');
  assert.equal(play.model, '测试模型');
  assert.equal(play.resolution, '720p');
  assert.equal(play.shotCount, 3);
  await assert.rejects(call('spark_cut_play', { taskId: '14', paragraphId: A, source: 'session' }), /不属于/);
});
test('saved choices and notes are scoped to account + space, conflict-safe and ordered', async (t) => {
  const { dir, call, api } = await fixture(t);
  const { revision } = await call('spark_cut_list');
  const items = [
    item,
    { ...item, taskId: '15', paragraphId: C, decision: 'maybe' },
    { ...item, shot: 3, decision: 'drop' },
  ];
  const next = await call('spark_cut_edit', { revision, items });
  assert.notEqual(next.revision, revision);
  assert.deepEqual((await call('spark_cut_list')).items, items);
  await assert.rejects(call('spark_cut_edit', { revision, items: [] }), /已更新/);
  const changed = await call('spark_cut_edit', { revision: next.revision, items: [items[1], item] });
  assert.deepEqual(changed.items, [items[1], item]);
  for (const f of await readdir(dir))
    assert.doesNotMatch(await readFile(join(dir, f), 'utf8'), /Signature|mock-secret|https:/);
  api.session.spaceId = '44';
  assert.deepEqual((await call('spark_cut_list')).items, []);
  await assert.rejects(call('spark_cut_edit', { revision: changed.revision, items }), /已更新/);
  assert.throws(() =>
    tools.spark_cut_export.schema.parse({ revision: changed.revision, confirmExport: false }),
  );
  const parse = (v) => tools.spark_cut_edit.schema.parse({ revision, items: v });
  for (const bad of [
    [item, item],
    [{ ...item, start: 5 }],
    [{ ...item, shot: 0 }],
    [{ ...item, url: 'file:///foo' }],
    [{ ...item, end: 1000 }],
  ])
    assert.throws(() => parse(bad));
});
