import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { upload } from '../src/api-media.mjs';
import { Runtime } from '../src/runtime.mjs';
import { Deliveries } from '../src/delivery.mjs';

const session = { uid: '10', spaceId: '11' };
const files = Array.from({ length: 7 }, (_, i) => ({
  label: '图片' + (i + 1),
  kind: '图片',
  path: 'asset-' + i + '.jpg',
  bytes: 1024,
}));

test('small uploads overlap within a three-request budget and retain prompt order', async () => {
  let live = 0,
    peak = 0;
  const keys = new Map();
  const store = {
    async put(key, path) {
      peak = Math.max(peak, ++live);
      await nextTurn();
      if (path === files[0].path) await nextTurn();
      keys.set(key, path);
      live--;
    },
    async multipartUpload(key, path, opts) {
      assert.equal(live, 0);
      assert.equal(opts.parallel, 3);
      keys.set(key, path);
    },
  };
  const items = [...files, { label: '视频1', kind: '视频', path: 'clip.mp4', bytes: 20 * 1024 * 1024 }];
  const refs = await upload({ session }, items, async () => ({ store }));
  assert.equal(peak, 3);
  assert.deepEqual(
    refs.map((r) => keys.get(r.url)),
    items.map((item) => item.path),
  );
  assert.equal(refs.at(-1).kind, 'video');
});

test('an uncertain upload stops new work, drains in-flight files, and never retries', async () => {
  const started = [],
    finished = [];
  const store = {
    async put(key, path) {
      started.push(path);
      if (path === files[1].path) throw Error('ambiguous');
      await nextTurn();
      finished.push(path);
    },
  };
  await assert.rejects(
    upload({ session }, files, async () => ({ store })),
    /图片2.*已成功 2 个/,
  );
  assert.deepEqual(
    started,
    files.slice(0, 3).map((f) => f.path),
  );
  assert.deepEqual(finished, [files[0].path, files[2].path]);
});

test('a slow upload protects its own draft but does not hold up another API client', async () => {
  const runtime = new Runtime();
  const gate = Promise.withResolvers();
  const order = [];
  for (const name of ['A', 'B'])
    runtime.clients.set(name, {
      mode: 'api',
      call: async (tool) => {
        if (tool === 'spark_prepare') await gate.promise;
        order.push(name + ' ' + tool);
        return {};
      },
    });
  const upload = runtime.call('A', 'spark_prepare', { tag: { primary: '示例' }, prompt: '海浪' });
  const check = runtime.call('A', 'spark_sessions', {});
  const other = runtime.call('B', 'spark_sessions', {});
  await nextTurn();
  const before = order.slice();
  gate.resolve();
  await Promise.all([upload, check, other]);
  assert.deepEqual(before, ['B spark_sessions']);
  assert.deepEqual(order, ['B spark_sessions', 'A spark_prepare', 'A spark_sessions']);
});

test('disconnected queued operations cannot reach a chargeable submission', async () => {
  const runtime = new Runtime();
  let submitted = false;
  runtime.clients.set('A', {
    mode: 'api',
    call: async () => {
      submitted = true;
      return {};
    },
  });
  const args = {
    tag: { primary: '示例' },
    ticket: '00000000-0000-4000-a000-000000000000',
    confirmSpend: true,
  };
  await runtime.call('A', 'spark_submit', args, () => true);
  assert.equal(submitted, false);
});

test('a running API video is observed within two seconds when the second poll succeeds', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const jobs = new Deliveries((fn) => fn());
  let n = 0;
  const ticket = jobs.start('A', async () => ({ state: ++n === 1 ? 'running' : 'playable' }), undefined, {
    api: true,
    independent: true,
  });
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(500);
    await nextTurn();
  }
  const ready = await jobs.read('A', { ...ticket, waitSeconds: 0 });
  assert.equal(ready.state, 'playable');
  assert.equal(ready.done, true);
});
