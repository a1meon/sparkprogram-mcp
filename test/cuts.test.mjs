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
test('older cards can edit independent tasks without overwriting newer changes', async (t) => {
  const { call } = await fixture(t);
  const { revision } = await call('spark_cut_list');
  const other = { ...item, taskId: '15', paragraphId: C };
  await call('spark_cut_edit', { revision, items: [item] });
  const merged = await call('spark_cut_edit', { revision, baseItems: [], items: [other] });
  assert.deepEqual(merged.items, [item, other]);
  await assert.rejects(
    call('spark_cut_edit', { revision, baseItems: [], items: [{ ...item, decision: 'maybe' }] }),
    /已更新/,
  );
  assert.deepEqual((await call('spark_cut_list')).items, [item, other]);
});
test('stored cuts survive reopening and remain scoped to a single account, space and task', async (t) => {
  const { call, api, dir } = await fixture(t);
  const input = { taskId: '13' };
  const first = await call('spark_cut_list', input);
  const timeline = { taskId: '13', duration: 8, shotStarts: [0, 1.1, 6], estimates: [6], manual: false };
  const record = (value) => call('spark_cut_timeline', { key: first.timelineKey, timeline: value });
  await record(timeline);
  const fresh = await cutAction(api, new ParagraphStore(dir), 'spark_cut_list', input);
  assert.deepEqual(fresh.timeline, timeline);
  assert.equal(fresh.revision, first.revision);
  assert.equal((await call('spark_cut_list', { taskId: '12' })).timeline, undefined);
  const corrected = { ...timeline, shotStarts: [0, 1.4, 6], manual: true };
  await record(corrected);
  await record(timeline);
  assert.deepEqual((await call('spark_cut_list', input)).timeline, corrected);
  for (const shotStarts of [
    [1, 2],
    [0, 3, 2],
    [0, 8],
    [0, 4, 4],
  ])
    assert.throws(() => record({ ...timeline, shotStarts }));
  api.session.spaceId = 'different';
  assert.equal((await call('spark_cut_list', input)).timeline, undefined);
  await assert.rejects(record(timeline), /空间/);
});
test('unlinked historical takes recover the correct heading count on a tray switch', async (t) => {
  const { api, call } = await fixture(t);
  const original = api.get;
  let lookups = 0;
  api.get = async (path) => {
    if (path.endsWith('/conversation/8')) {
      lookups++;
      return {
        id: '8',
        generationTaskPage: {
          pages: 1,
          records: [9, 7].map((n) => ({
            taskId: String(n),
            conversationId: '8',
            promptText: Array.from({ length: n }, (_, i) => '镜头' + (i + 1) + '｜测试').join('\n'),
          })),
        },
      };
    }
    return original(path);
  };
  for (const n of [9, 7, 9]) {
    const p = await call('spark_cut_play', { taskId: String(n), source: 'session' });
    assert.equal(p.shotCount, n);
    assert.doesNotMatch(JSON.stringify(p), /镜头|promptText/);
  }
  assert.equal(lookups, 2);
  const { recent } = await call('spark_cut_list', { taskId: '9' });
  assert.ok(recent.some((t) => t.taskId === '7' && t.shotCount === 7));
});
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
test('whole and numbered marks round trip independently without losing existing records', async (t) => {
  const { call } = await fixture(t);
  const { revision } = await call('spark_cut_list');
  const full = { ...item, shot: 'whole', start: 0, end: 27, note: '这一版整条可用' };
  const saved = await call('spark_cut_edit', { revision, items: [item, full] });
  assert.deepEqual((await call('spark_cut_list')).items, [item, full]);
  const parse = (items) => tools.spark_cut_edit.schema.parse({ revision: saved.revision, items });
  assert.throws(() => parse([full, full]));
  assert.throws(() => parse([{ ...full, start: 1 }]));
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
