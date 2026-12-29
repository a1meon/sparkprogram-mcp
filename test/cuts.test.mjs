import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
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
  const call = (name, a = {}) => {
    const input =
      ['spark_cut_list', 'spark_cut_edit', 'spark_cut_export'].includes(name) && !a.taskId && !a.paragraphId
        ? { taskId: '13', ...a }
        : a;
    return cutAction(api, store, name, tools[name].schema.parse(input));
  };
  return { dir, call, api };
}
test('a new segment is empty, superseding versions share it, other segments stay inaccessible', async (t) => {
  const { call } = await fixture(t);
  const load = (taskId, extra = {}) => call('spark_cut_list', { taskId, ...extra });
  const original = await load('13'),
    fresh = await load('15');
  assert.notEqual(original.revision, fresh.revision);
  await call('spark_cut_edit', { taskId: '13', revision: original.revision, items: [item] });
  assert.deepEqual((await load('14')).items, [item]);
  const blank = await load('15');
  assert.deepEqual(blank.items, []);
  assert.equal(blank.revision, fresh.revision);
  assert.deepEqual(blank.catalog, []);
  assert.equal(blank.groups, undefined);
  assert.deepEqual((await load('unknown')).items, []);
  await assert.rejects(
    call('spark_cut_edit', { taskId: '15', revision: blank.revision, items: [item] }),
    /范围/,
  );
  await assert.rejects(
    call('spark_cut_export', { taskId: '15', revision: blank.revision, confirmExport: true }),
    /先采用/,
  );
  const other = { ...item, taskId: '15', paragraphId: C, shot: 'whole', start: 0 };
  await call('spark_cut_edit', { taskId: '15', revision: blank.revision, items: [other] });
  assert.deepEqual((await load('15')).items, [other]);
  assert.throws(() => load('15', { listGroups: true }));
  assert.throws(() => load('15', { includeTasks: ['14'] }));
  assert.throws(() =>
    call('spark_cut_edit', {
      taskId: '14',
      includeTasks: ['15'],
      revision: blank.revision,
      items: [other, item],
    }),
  );
  assert.throws(() =>
    call('spark_cut_export', {
      taskId: '15',
      includeTasks: ['14'],
      revision: blank.revision,
      confirmExport: true,
    }),
  );
  await assert.rejects(
    call('spark_cut_export', { taskId: '15', revision: blank.revision, confirmExport: true }),
    /已更新/,
  );
  const before = await load('13');
  await call('spark_cut_edit', { taskId: '13', revision: before.revision, items: [] });
  assert.deepEqual((await load('15')).items, [other]);
  assert.deepEqual((await load('14')).items, []);
});
test('take numbers follow the conversation, not tray order, active clip or playback order', async (t) => {
  const { call, dir, api } = await fixture(t);
  const store = new ParagraphStore(dir);
  await store.record(api.session, A, '16', { conversationId: '9' });
  await linkTake(store, api.session, A, '16');
  const { revision } = await call('spark_cut_list');
  const { paragraphId, ...unlinked } = item;
  const items = ['14', '12', '13'].map((taskId) => ({ ...unlinked, taskId }));
  const saved = await call('spark_cut_edit', { items, revision });
  const view = await call('spark_cut_list');
  for (const taskId of ['15', '16']) {
    const separate = await call('spark_cut_list', { taskId });
    assert.deepEqual(separate.items, []);
    assert.deepEqual(
      separate.takes.map((t) => [t.taskId, t.version]),
      [[taskId, 1]],
    );
  }
  assert.deepEqual(view.items, saved.items);
  assert.equal(view.revision, saved.revision);
  const info = (id) => view.catalog.find((v) => v.taskId === id);
  assert.deepEqual(
    items.map((m) => info(m.taskId).version),
    [3, 1, 2],
  );
  assert.deepEqual(
    items.map((m) => info(m.taskId).paragraphId),
    [B, A, A],
  );
  assert.deepEqual(
    (await call('spark_cut_list', { taskId: '14' })).takes.map((t) => t.taskId),
    ['12', '13', '14'],
  );
  assert.doesNotMatch(JSON.stringify(view), /conversationId|promptText|Signature/);
});
test('a draft-only parent reconnects one earlier named family, in both directions, without counting the draft', async (t) => {
  const { api, call, dir } = await fixture(t);
  const store = new ParagraphStore(dir);
  const list = (taskId) => call('spark_cut_list', { taskId });
  async function name(taskId, segmentName) {
    const { timelineKey: key } = await list(taskId);
    await call('spark_cut_name', { taskId, key, segmentName });
  }
  const label = '示例8-5-1';
  await name('12', label);
  const original = await list('12');
  await call('spark_cut_edit', { taskId: '12', items: [item], revision: original.revision });
  await store.record(api.session, 'SD-D10000', '16', { conversationId: '8' });
  await linkTake(store, api.session, 'SD-D10000', '16', 'SD-DRAFT1');
  const pending = await list('16');
  assert.equal(pending.takes.length, 1);
  const laterMark = { ...item, taskId: '16', paragraphId: 'SD-D10000', decision: 'maybe' };
  await call('spark_cut_edit', { taskId: '16', items: [laterMark], revision: pending.revision });
  await name('16', label);
  const snapshot = async () =>
    Promise.all((await readdir(dir)).sort().map(async (f) => [f, await readFile(join(dir, f), 'utf8')]));
  const before = await snapshot();
  for (const id of ['16', '12', '14']) {
    const view = await list(id);
    assert.deepEqual(
      view.takes.map((v) => [v.taskId, v.version]),
      [
        ['12', 1],
        ['13', 2],
        ['14', 3],
        ['16', 4],
      ],
    );
    assert.deepEqual(view.items, [item, laterMark]);
    assert.deepEqual(
      view.catalog.map((t) => [t.taskId, t.version]),
      [
        ['13', 2],
        ['16', 4],
      ],
    );
    assert.equal(view.takes.at(-1).paragraphId, 'SD-D10000');
  }
  assert.deepEqual(await snapshot(), before);
  await name('16', '示例9-5-1');
  for (const id of ['12', '16']) {
    const view = await list(id);
    assert.equal(view.takes.length, 4);
    assert.ok(view.takes.every((t) => t.segmentName === '示例9-5-1'));
  }
  await store.record(api.session, 'SD-E10000', '17', { conversationId: '8' });
  await linkTake(store, api.session, 'SD-E10000', '17', 'SD-D10000');
  for (const id of ['12', '16', '17']) {
    const view = await list(id);
    assert.equal(view.takes.at(-1).version, 5);
    assert.equal(view.takes.at(-1).taskId, '17');
    assert.deepEqual(view.items, [item, laterMark]);
  }
  assert.equal((await list('15')).takes.length, 1);
});
test('a name alone, a different scope or ambiguous old families cannot combine selection trays', async (t) => {
  const { api, call, dir } = await fixture(t);
  const store = new ParagraphStore(dir);
  const list = (taskId) => call('spark_cut_list', { taskId });
  const name = async (taskId, segmentName = '示例8-5-1') =>
    call('spark_cut_name', { taskId, key: (await list(taskId)).timelineKey, segmentName });
  await name('12');
  await name('15');
  for (const [i, origin] of [
    ['16', { conversationId: '8' }],
    ['17', { conversationId: '9' }],
    ['18', { projectId: '1', canvasId: '2', canvasNodeId: '3' }],
  ]) {
    const p = 'SD-P000' + i;
    await store.record(api.session, p, i, origin);
    await linkTake(store, api.session, p, i, 'SD-Z000' + i);
    await name(i);
    assert.deepEqual(
      (await list(i)).takes.map((t) => t.taskId),
      [i],
    );
  }
  assert.equal((await list('12')).takes.length, 3);
  assert.equal((await list('15')).takes.length, 1);
  await name('15', '示例8-5-2');
  assert.equal((await list('16')).takes.length, 4);
  assert.equal((await list('17')).takes.length, 1);
  assert.equal((await list('18')).takes.length, 1);
});
test('older cards can edit independent tasks without overwriting newer changes', async (t) => {
  const { call } = await fixture(t);
  const { revision } = await call('spark_cut_list');
  const other = { ...item, taskId: '14', paragraphId: B };
  await call('spark_cut_edit', { revision, items: [item] });
  const merged = await call('spark_cut_edit', { revision, baseItems: [], items: [other] });
  assert.deepEqual(merged.items, [item, other]);
  await assert.rejects(
    call('spark_cut_edit', { revision, baseItems: [], items: [{ ...item, decision: 'maybe' }] }),
    /已更新/,
  );
  assert.deepEqual((await call('spark_cut_list')).items, [item, other]);
});
test('a clip prefix follows its verified generation family only and leaves selections intact', async (t) => {
  const { call, api } = await fixture(t);
  const scope = { taskId: '14' };
  const first = await call('spark_cut_list', scope);
  const args = { ...scope, key: first.timelineKey, segmentName: '示例8-5-1' };
  await call('spark_cut_name', args);
  const list = await call('spark_cut_list', { taskId: '13' });
  assert.equal(list.revision, first.revision);
  assert.deepEqual(
    list.takes.map((v) => v.segmentName),
    Array(3).fill('示例8-5-1'),
  );
  assert.equal((await call('spark_cut_list', { taskId: '15' })).takes[0].segmentName, undefined);
  await assert.rejects(call('spark_cut_name', { ...args, taskId: '15' }), /变化/);
  assert.throws(() => call('spark_cut_name', { ...args, segmentName: '示例8-5-1-1-01' }));
  api.session.spaceId = 'other';
  await assert.rejects(call('spark_cut_name', args), /变化/);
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
  assert.ok(!recent.some((t) => t.taskId === '7'));
  assert.ok(
    (await call('spark_cut_list', { taskId: '7' })).recent.some((t) => t.taskId === '7' && t.shotCount === 7),
  );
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
  const parse = (items) =>
    tools.spark_cut_edit.schema.parse({ taskId: '13', revision: saved.revision, items });
  assert.throws(() => parse([full, full]));
  assert.throws(() => parse([{ ...full, start: 1 }]));
});
test('saved choices and notes are scoped to account + space, conflict-safe and ordered', async (t) => {
  const { dir, call, api } = await fixture(t);
  const { revision } = await call('spark_cut_list');
  const items = [
    item,
    { ...item, taskId: '14', paragraphId: B, decision: 'maybe' },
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
  const parse = (v) => tools.spark_cut_edit.schema.parse({ taskId: '13', revision, items: v });
  for (const bad of [
    [item, item],
    [{ ...item, start: 5 }],
    [{ ...item, shot: 0 }],
    [{ ...item, url: 'file:///foo' }],
    [{ ...item, end: 1000 }],
  ])
    assert.throws(() => parse(bad));
});
test('confirmed local export hydrates names and source URLs, isolates the segment, reports completion and supports cancel', async (t) => {
  const { dir, api, call } = await fixture(t);
  const store = new ParagraphStore(dir);
  const view = await call('spark_cut_list');
  await call('spark_cut_name', { taskId: '13', key: view.timelineKey, segmentName: '示例8-5-1' });
  const { revision } = await call('spark_cut_edit', {
    revision: view.revision,
    items: [item, { ...item, shot: 'whole', start: 0, end: 7, decision: 'maybe' }],
  });
  const other = await call('spark_cut_list', { taskId: '15' });
  await call('spark_cut_edit', {
    taskId: '15',
    revision: other.revision,
    items: [{ ...item, taskId: '15', paragraphId: C }],
  });
  const args = { taskId: '13', revision, selection: 'usable', confirmExport: true };
  assert.throws(() => tools.spark_cut_export.schema.parse({ ...args, path: dir }));
  let reads = 0;
  const start = (pick) =>
    cutAction(api, store, 'spark_cut_export', tools.spark_cut_export.schema.parse(args), {
      pick,
      read: async () => {
        reads++;
        return new Response('0000ftypisom0000fixture');
      },
    });
  const wait = async ({ jobId }) => {
    for (let n = 0; n < 200; n++) {
      const state = await call('spark_cut_status', { jobId });
      if (state.done) return state;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail('export did not finish');
  };
  assert.equal((await wait(await start(async () => null))).cancelled, true);
  assert.equal(reads, 0);
  let release;
  const job = await start(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  assert.equal(job.done, false);
  await assert.rejects(
    start(async () => dir),
    /正在导出/,
  );
  release(dir);
  const output = await wait(job);
  assert.equal(output.failed, undefined, output.message);
  assert.equal(basename(output.path), '示例8-5-1');
  assert.equal(output.files, 1);
  assert.equal(output.entries, 2);
  assert.equal(reads, 1);
  // Only the folder of this finished job opens, and never a path from the card.
  const opened = [];
  const reveal = (input) =>
    cutAction(api, store, 'spark_cut_reveal', input, { reveal: async (path) => opened.push(path) });
  assert.throws(() => tools.spark_cut_reveal.schema.parse({ jobId: job.jobId, confirmOpen: true, path: dir }));
  await assert.rejects(reveal({ jobId: '00000000-0000-4000-8000-000000000000', confirmOpen: true }), /导出文件夹/);
  assert.deepEqual(await reveal({ jobId: job.jobId, confirmOpen: true }), { opened: true });
  assert.deepEqual(opened, [output.path]);
  const json = await readFile(join(output.path, '选片索引.json'), 'utf8');
  assert.deepEqual(
    JSON.parse(json).clips.map((v) => v.name),
    ['示例8-5-1-2-02', '示例8-5-1-2-整片'],
  );
  assert.doesNotMatch(json, /mock-secret|Signature|SD-C10000/);
  await call('spark_cut_name', { taskId: '13', key: view.timelineKey, segmentName: '示例9-2-3' });
  const renamed = await wait(await start(async () => dir));
  assert.equal(basename(renamed.path), '示例9-2-3');
  assert.equal(await readFile(join(output.path, '选片索引.json'), 'utf8'), json);
});
test('opinion drafts are per take, independent of selection decisions and reject stale replacements', async (t) => {
  const { call } = await fixture(t);
  const view = await call('spark_cut_list');
  const opinions = [
    { shot: 'whole', text: '环境音小一点' },
    { shot: 2, text: '镜头再靠近' },
  ];
  const args = { taskId: '13', opinionRevision: view.opinionRevision, opinions };
  await call('spark_cut_opinions', args);
  await assert.rejects(call('spark_cut_opinions', { ...args, opinions: [] }), /已更新/);
  assert.throws(() => call('spark_cut_opinions', { ...args, opinions: [opinions[1], opinions[1]] }));
  const after = await call('spark_cut_list');
  assert.deepEqual(after.opinions, opinions);
  assert.equal(after.revision, view.revision);
  assert.deepEqual(after.items, []);
  assert.deepEqual((await call('spark_cut_list', { taskId: '14' })).opinions, []);
  await assert.rejects(call('spark_cut_opinions', { ...args, taskId: '14' }), /已更新/);
});
