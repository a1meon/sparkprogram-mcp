import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.mjs';
import { Deliveries } from '../src/delivery.mjs';
import { ReceiptStore } from '../src/receipts.mjs';
import { mediaOrigin } from '../src/playback.mjs';

const account = { token: 'test-only', uid: '123', spaceId: '42' };
const tag = { primary: '海边' };
const film = (name) => mediaOrigin + '/' + name + '?Expires=4102444800&OSSAccessKeyId=test&Signature=test';

// One board with one video node, seen through the real runtime and receipts.
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-canvas-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  const node = { id: 'n1', type: 'videoAI', position: { x: 0, y: 0 }, data: { kind: 'video', source: 'ai_generated', status: 'idle', name: '片段', references: [], prompt: '' } };
  const site = {
    page: { id: '3', name: '分镜', projectId: '2', version: 1, data: { nodes: [node], edges: [] } },
    // What the canvas and the video endpoint answer, in this order.
    canvas: [{ status: 'succeeded', result: { url: 'out/a.mp4' } }],
    video: [{ status: 'succeeded', videoPlayUrl: film('out/a.mp4') }],
    paid: 0,
    conflicts: 0,
  };
  const next = (list) => (list.length > 1 ? list.shift() : list[0]);
  t.mock.method(globalThis, 'fetch', async (url, { method, body }) => {
    const path = url.pathname.replace('/sys/v1/', '');
    const reply = (result) => Response.json({ status: 200, result });
    if (method === 'POST') {
      assert.equal(path, 'ai/video-generation/task');
      site.paid++;
      return reply({ taskId: '700' });
    }
    if (method === 'PUT') {
      assert.equal(path, 'canvases/3');
      const input = JSON.parse(body);
      if (site.conflicts && input.data.nodes[0].data.status === 'done') {
        site.conflicts--;
        site.page.version++;
        return Response.json({ status: 409 }, { status: 409 });
      }
      assert.equal(input.version, site.page.version);
      site.page = { ...site.page, version: site.page.version + 1, data: input.data };
      return reply({ version: site.page.version });
    }
    if (path === 'ai/conversation-tag/enabled-list') return reply([{ id: '11', name: '海边', children: [] }]);
    if (path === 'canvas/projects') return reply([{ id: '2', name: '画布', ipId: '11' }]);
    if (path === 'canvas/projects/2/canvases') return reply([{ id: '3', name: '分镜' }]);
    if (path === 'canvases/3') return reply(site.page);
    if (path === 'module/user/list') return reply([{ moduleCode: 'seedance_25' }]);
    if (path === 'space/config/seedance-model-list') return reply([{ endpointId: 'm', modelType: 3, modelTypeLabel: '离线模型' }]);
    if (path === 'ai/task/700') return reply({ taskId: '700', ...next(site.canvas) });
    if (path === 'ai/video-generation/task/700') return reply({ taskId: '700', ...next(site.video) });
    throw Error('unexpected ' + method + ' ' + path);
  });
  const receipts = new ReceiptStore(dir);
  const start = () => {
    const runtime = new Runtime({ read: async () => ({ ...account }), receipts });
    runtime.deliveries = new Deliveries(runtime.enqueue ?? ((fn) => fn()), { interval: 5 });
    return runtime;
  };
  const submit = async (runtime, client) => {
    const place = { project: '画布', board: '分镜', nodeId: 'n1', tag };
    const draft = await runtime.call(client, 'spark_canvas_prepare', { ...place, prompt: '海浪', model: '离线模型', ratio: '16:9', resolution: '720p', duration: 6 });
    assert.ok(draft.ticket, JSON.stringify(draft));
    return runtime.call(client, 'spark_submit', { ticket: draft.ticket, tag, confirmSpend: true });
  };
  const wait = (runtime, client, deliveryId, more) =>
    runtime.call(client, 'spark_delivery', { deliveryId, waitSeconds: 5, ...more });
  return { site, start, submit, wait, node: () => site.page.data.nodes[0].data };
}

test('a canvas film arrives although its address comes later than the finished state', async (t) => {
  const { site, start, submit, wait } = await setup(t);
  site.canvas = [{ status: 'succeeded' }, { status: 'succeeded', result: {} }, { status: 'succeeded', result: { url: 'out/a.mp4' } }];
  site.video = [{ status: 'running' }, { status: 'succeeded' }, { status: 'succeeded', videoPlayUrl: film('out/a.mp4') }];
  const runtime = start(),
    client = randomUUID();
  const { deliveryId } = await submit(runtime, client);
  const done = await wait(runtime, client, deliveryId);
  assert.deepEqual([done.state, done.source, done.id], ['playable', 'canvas', '700']);
  assert.equal(site.paid, 1);
});

test('the film of this very task plays although the board names another copy of the file', async (t) => {
  const { site, start, submit, wait, node } = await setup(t);
  site.canvas = [{ status: 'succeeded', result: { url: 'https://temporary.example/out.mp4' } }];
  const runtime = start(),
    client = randomUUID();
  const { deliveryId } = await submit(runtime, client);
  assert.equal((await wait(runtime, client, deliveryId)).state, 'playable');
  assert.equal(node().status, 'done');
  // The card opens the same task on its own after it lost the connection.
  const again = await runtime.call(randomUUID(), 'spark_cut_play', { taskId: '700', source: 'canvas' });
  assert.equal(again.state, 'playable');
});

test('a board that the website saved first is read again and then completed', async (t) => {
  const { site, start, submit, wait, node } = await setup(t);
  site.conflicts = 2;
  const runtime = start(),
    client = randomUUID();
  const { deliveryId } = await submit(runtime, client);
  const done = await wait(runtime, client, deliveryId);
  assert.equal(done.state, 'playable');
  for (let n = 0; n < 60 && node().status !== 'done'; n++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual([node().status, node().result], ['done', 'out/a.mp4']);
});

test('after the service was closed mid-render, the film and the board are both completed', async (t) => {
  for (const changed of [false, true]) {
    const { site, start, submit, wait, node } = await setup(t);
    const finished = site.canvas;
    site.canvas = [{ status: 'running' }];
    const old = start(),
      client = randomUUID();
    const { deliveryId } = await submit(old, client);
    assert.equal((await wait(old, client, deliveryId, { waitSeconds: 0 })).done, false);
    old.deliveries.supersede(undefined); // the process is gone
    if (changed) node().prompt = '用户改过的提示词';
    site.canvas = finished;
    const done = await wait(start(), randomUUID(), deliveryId);
    assert.equal(done.state, 'playable');
    assert.equal(node().status, changed ? 'generating' : 'done');
    assert.equal(!!done.warning, changed);
    assert.equal(site.paid, 1);
  }
});

test('a wait that ended without a film is taken up again, but a replaced node is not', async (t) => {
  const { site, start, submit, wait } = await setup(t);
  const ready = site.video;
  site.canvas = [{ status: 'succeeded', result: { url: 'out/a.mp4' } }];
  site.video = [{ status: 'succeeded' }];
  const runtime = start(),
    client = randomUUID();
  const { deliveryId } = await submit(runtime, client);
  assert.equal((await wait(runtime, client, deliveryId)).state, 'no_preview');
  assert.deepEqual(
    runtime.deliveries.recent().map((r) => [r.source, r.state, r.cardConnected]),
    [['canvas', 'no_preview', false]],
  );
  site.video = ready;
  await new Promise((r) => setTimeout(r, 10));
  assert.equal((await wait(runtime, client, deliveryId)).state, 'playable');
  assert.equal(site.paid, 1);
});
