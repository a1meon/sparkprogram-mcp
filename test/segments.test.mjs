import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.mjs';
import { ReceiptStore } from '../src/receipts.mjs';
import { ParagraphStore } from '../src/paragraphs.mjs';
import { linkTake, saveSegmentName } from '../src/cuts.mjs';

const account = { token: 'test-only', uid: '123', spaceId: '42' };
const url = (id) =>
  'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/users/1/' + id + '.mp4?Expires=4102444800&OSSAccessKeyId=test&Signature=test';
const sea = { primary: '海边' };

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-segments-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  const receipts = new ReceiptStore(dir),
    store = new ParagraphStore(dir);
  const owner = {};
  t.mock.method(globalThis, 'fetch', async (address, { method }) => {
    assert.equal(method, 'GET', 'looking for a segment never writes or generates');
    const id = /video-generation\/task\/(\d+)$/.exec(address.pathname)?.[1];
    if (id) return Response.json({ status: 200, result: { taskId: id, conversationId: owner[id], status: 'succeeded', videoPlayUrl: url(id) } });
    throw Error('unexpected ' + address.pathname);
  });
  let minute = 0;
  const add = async (taskId, segmentName, { conversationId = '1', session = '海边 第8集', tag = sea, state = 'ready', as = account, ...more } = {}) => {
    owner[taskId] = conversationId;
    const at = new Date(Date.UTC(2026, 0, 1, 0, minute++)).toISOString();
    await receipts.save({ deliveryId: randomUUID(), account: receipts.account(as), state, submittedAt: at, updatedAt: at, scope: { conversationId }, tag, isVideo: true, taskId, session, segmentName, ...more });
  };
  // Each conversation is a new client. Nothing is kept in memory between them.
  const chat = (session = account) => {
    const runtime = new Runtime({ read: async () => ({ ...session }), receipts });
    const client = randomUUID();
    const call = async (tool, input) => {
      const active = runtime.clients.get(client);
      if (active) active.paragraphs = store;
      return runtime.call(client, tool, input);
    };
    return async (tool, input = {}) => {
      if (!runtime.clients.has(client)) await call('spark_resume', {});
      return call(tool, input);
    };
  };
  return { add, chat, store, receipts, owner };
}

test('a new conversation finds and plays earlier segments by name, across sessions', async (t) => {
  const { add, chat } = await setup(t);
  await add('901', '海边8-5-1');
  await add('902', '海边8-5-1');
  await add('903', '海边8-5-2');
  await add('904', '海边9-1-1', { conversationId: '2', session: '海边 第9集' });
  await add('905', '山谷8-5-3', { conversationId: '3', session: '山谷', tag: { primary: '山谷' } });
  const call = chat();
  const all = await call('spark_segments');
  assert.deepEqual(all.segments.map((s) => [s.segmentName, s.taskId, s.versions]), [
    ['山谷8-5-3', '905', 1],
    ['海边9-1-1', '904', 1],
    ['海边8-5-2', '903', 1],
    ['海边8-5-1', '902', 2],
  ]);
  assert.deepEqual((await call('spark_segments', { keyword: '第9集' })).segments.map((s) => s.taskId), ['904']);
  const play = (input) => call('spark_paragraph', { latest: true, preview: 'online', ...input });
  assert.equal((await play({ segmentName: '海边8-5-1' })).id, '902');
  assert.equal((await play({ segmentName: '9-1-1' })).state, 'playable');
  // Part of a number is not a name.
  assert.equal((await play({ segmentName: '5-1' })).state, 'not_found');
  const older = await call('spark_paragraph', { segmentName: '8-5-1', taskId: '901', preview: 'online' });
  assert.equal(older.id, '901');
  assert.equal((await call('spark_segments', { keyword: '没有这段' })).segments.length, 0);
  await assert.rejects(call('spark_paragraph', { latest: true }), /中的一个/);
});

test('one name used in two projects is a question, and another account sees nothing', async (t) => {
  const { add, chat } = await setup(t);
  await add('901', '海边8-5-1');
  await add('902', '山谷8-5-1', { conversationId: '3', session: '山谷', tag: { primary: '山谷' } });
  const call = chat();
  const asked = await call('spark_paragraph', { segmentName: '8-5-1', latest: true, preview: 'online' });
  assert.equal(asked.state, 'multiple');
  assert.equal(asked.segments.length, 2);
  assert.equal((await call('spark_paragraph', { segmentName: '8-5-1', taskId: '901', preview: 'online' })).id, '901');
  const other = chat({ ...account, uid: '999' });
  assert.equal((await other('spark_segments')).segments.length, 0);
});

test('the player lists other segments of the same project and earlier unlinked versions', async (t) => {
  const { add, chat } = await setup(t);
  await add('901', '海边8-5-1');
  await add('902', '海边8-5-1');
  await add('903', '海边8-5-2');
  await add('904', '海边9-1-1', { conversationId: '2', session: '海边 第9集' });
  await add('905', '海边8-5-4', { state: 'failed' });
  await add('906', '山谷8-5-3', { conversationId: '3', session: '山谷', tag: { primary: '山谷' } });
  const call = chat();
  const list = async (taskId) => ((await call('spark_cut_list', { taskId })).others ?? []).map((v) => v.taskId);
  assert.deepEqual(await list('903'), ['904', '902']);
  assert.deepEqual(await list('902'), ['901', '904', '903']);
  const old = (await call('spark_cut_list', { taskId: '902' })).others[0];
  assert.equal(old.version, 1);
  assert.equal((await call('spark_cut_list', { taskId: '901' })).others[0].version, 2);
  assert.equal((await call('spark_cut_list', { taskId: '902' })).catalog.find((t) => t.taskId === '902').version, 2);
  assert.deepEqual(await list('906'), []);
  const take = await call('spark_cut_play', { taskId: '904', source: 'session' });
  assert.equal(take.id, '904');
});

test('segments stay listed after their receipts expire, with the name edited in the player', async (t) => {
  const { add, chat, store, owner } = await setup(t);
  owner['801'] = '1';
  await store.record(account, 'SD-AAAAA1', '801', { conversationId: '1' }, { model: 'm', resolution: '720p' });
  await linkTake(store, account, 'SD-AAAAA1', '801');
  await saveSegmentName(store, account, '801', '海边7-1-1');
  await add('902', '海边8-5-1');
  const call = chat();
  const { segments } = await call('spark_segments', { keyword: '7-1-1' });
  assert.deepEqual([segments[0].paragraphId, segments[0].taskId, segments[0].tag], ['SD-AAAAA1', '801', '海边']);
  const { others } = await call('spark_cut_list', { taskId: '902' });
  assert.deepEqual(others.map((v) => v.segmentName), ['海边7-1-1']);
});
