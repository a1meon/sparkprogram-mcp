import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { cutAction } from '../src/cuts.mjs';
import { Runtime } from '../src/runtime.mjs';
import { FrameCache } from '../src/frame-cache.mjs';
import { ParagraphStore } from '../src/paragraphs.mjs';
import { watch } from '../src/watch.mjs';
import { toolResponse, attachReview } from '../src/delivery.mjs';
import { mediaOrigin } from '../src/playback.mjs';

const caps = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
const session = { uid: '100', spaceId: '17', token: 'mock-credential' };
const link = mediaOrigin + '/test.mp4?Expires=4102444800&Signature=test&OSSAccessKeyId=test';
const take = { id: '101', state: 'playable', source: 'session', _playback: link, shotStarts: [0, 2] };
const sheet = { duration: 5, times: [1, 3.5], jpeg: '/9j/AAAA' };
const movie = {
  duration: 5,
  times: [0, 1, 2, 3, 4],
  tiles: [sheet.jpeg],
  pcm: Buffer.alloc(160_000, 12).toString('base64'),
};
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-frame-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const store = new ParagraphStore(dir),
    framesDir = join(dir, 'frames');
  await store.record(session, 'SD-A00000', '101', { conversationId: '3' }, { shotStarts: [0, 2] });
  return { store, framesDir, cache: new FrameCache(framesDir) };
}
test('the card never waits for decoding, the agent receives all frames and audio without opening the UI, later edits hit cache', async (t) => {
  const { store, cache, framesDir } = await fixture(t);
  const gate = Promise.withResolvers(),
    start = Promise.withResolvers();
  let calls = 0;
  const film = async () => {
    calls++;
    start.resolve();
    await gate.promise;
    return movie;
  };
  const rt = new Runtime({ read: async () => session, review: { cache, film } });
  const client = randomUUID(),
    deliveryId = randomUUID();
  rt.clients.set(client, { api: { session }, paragraphs: store, receipts: null });
  rt.deliveries.start(client, async () => take, null, { deliveryId, independent: true });
  const job = rt.deliveries;
  // Keep the mock clock live until the observer's unref'ed timer returns.
  const guard = setTimeout(() => gate.resolve(), 3000);
  t.after(() => clearTimeout(guard));
  const card = await rt.call(client, 'spark_delivery', { deliveryId, watchState: 'waiting', waitSeconds: 2 });
  assert.equal(card.state, 'playable');
  assert.equal(card._media, undefined);
  await start.promise;
  assert.equal(calls, 1);
  const reply = await rt.call(client, 'spark_delivery', { deliveryId });
  const read = async (a) => watch({ session }, store, null, a, { cache, film });
  const response = attachReview(reply, read, 500);
  gate.resolve();
  const sent = toolResponse(await response, { tool: 'spark_delivery', capabilities: caps });
  assert.deepEqual(
    sent.content.map((c) => c.type),
    ['text', 'image', 'audio'],
  );
  assert.equal(JSON.parse(sent.content[0].text).review.totalFrames, 5);
  assert.deepEqual(sent.content[1].annotations.audience, ['assistant']);
  assert.equal(JSON.parse(sent.content[0].text).display, 'original_card');
  assert.equal(sent.structuredContent, undefined);
  assert.doesNotMatch(sent.content[0].text, /Signature|mock-credential|\/9j\//);
  const hit = await watch(
    { session },
    store,
    null,
    { paragraphId: 'SD-A00000' },
    { cache: new FrameCache(framesDir), film },
  );
  assert.equal(hit.cached, true);
  assert.equal(hit._media.images[0], sheet.jpeg);
  assert.equal(hit._media.audio, sent.content[2].data);
  assert.equal(calls, 1);
  const [file] = await readdir(framesDir);
  assert.doesNotMatch(
    await readFile(join(framesDir, file), 'utf8'),
    /https|Signature|mock-credential|SD-A00000/,
  );
  assert.equal(job.pending, false);
});
test('a replay prepares the full movie even if the viewer never opens or plays the card', async (t) => {
  const { store, cache } = await fixture(t);
  const ready = Promise.withResolvers();
  const rt = new Runtime({
    read: async () => session,
    review: {
      cache,
      film: async () => {
        ready.resolve();
        return movie;
      },
    },
  });
  rt.clients.set('A', { api: { session }, paragraphs: store, call: async () => take });
  const result = await rt.call('A', 'spark_task', { id: '101', preview: 'online' });
  assert.equal(result._media, undefined);
  await ready.promise;
  const answer = toolResponse(result, { tool: 'spark_task', capabilities: caps });
  assert.equal(answer.structuredContent.display, 'inline');
  assert.match(answer.structuredContent.next, /spark_watch/);
  assert.equal(answer.content.length, 1);
});
test('cache separates tasks, timeline corrections, detail, account and space, retries after errors and expiry', async (t) => {
  const { store, cache, framesDir } = await fixture(t);
  let calls = 0;
  const read = (s, a = {}) =>
    watch(
      { session: s },
      store,
      null,
      { taskId: '101', ...a },
      {
        cache,
        take: { ...take, id: a.taskId ?? '101' },
        frames: async () => {
          calls++;
          return sheet;
        },
        film: async () => {
          calls++;
          return movie;
        },
      },
    );
  await read(session);
  await read(session);
  assert.equal(calls, 1);
  await read({ ...session, uid: '101' });
  await read({ ...session, spaceId: '18' });
  await read(session, { taskId: '102' });
  await read(session, { shot: 2 });
  await read(session, { shot: 2 });
  await read(session, { start: 1, end: 2 });
  await read(session, { frames: 3 });
  assert.equal(calls, 7);
  const files = await readdir(framesDir);
  for (const name of files) await utimes(join(framesDir, name), new Date(0), new Date(0));
  await read(session);
  assert.equal(calls, 8);
  const fail = () =>
    watch(
      { session },
      store,
      null,
      { taskId: '101', shot: 1 },
      {
        cache,
        take,
        frames: async () => {
          throw Error('decoder');
        },
        keep: () => assert.fail('no movie download'),
      },
    );
  await assert.rejects(fail(), /画面/);
  await read(session, { shot: 1 });
  assert.equal(calls, 9);
  const api = { session },
    taskId = '101';
  const { timelineKey: key } = await cutAction(api, store, 'spark_cut_list', { taskId });
  await cutAction(api, store, 'spark_cut_timeline', {
    key,
    timeline: { taskId, duration: 5, shotStarts: [0, 2.4], estimates: [], manual: true },
  });
  const corrected = await read(session);
  assert.equal(corrected.cached, true);
  assert.deepEqual(corrected.review.shotStarts, [0, 2.4]);
  await watch(
    api,
    store,
    null,
    { taskId, shot: 2 },
    {
      cache,
      take,
      frames: async (url, options) => {
        assert.equal(options.start, 2.4);
        calls++;
        return sheet;
      },
    },
  );
  assert.equal(calls, 10);
});
test('a failed or slow read never blocks a receipt, pending tasks or replay', async () => {
  const done = { ...take, done: true, cardActive: true };
  const slow = () => new Promise(() => {});
  let waits = 0;
  for (const result of [
    { ...done, cardActive: false },
    { ...done, remaining: [{}] },
    { ...done, state: 'running' },
  ]) {
    await attachReview(result, () => waits++, 10);
  }
  assert.equal(waits, 0);
  const out = await attachReview(done, slow, 10);
  assert.equal(out.state, 'playable');
  assert.equal(out._media, undefined);
  assert.match(
    toolResponse(out, { capabilities: caps, tool: 'spark_delivery' }).structuredContent.next,
    /spark_watch/,
  );
});
test('an invalid cache is ignored, a missing track is explicit and account changes block media handoff', async (t) => {
  const { store, cache, framesDir } = await fixture(t);
  const args = { taskId: '101' };
  let calls = 0;
  const deps = {
    cache,
    take,
    film: async () => {
      calls++;
      return movie;
    },
  };
  await watch({ session }, store, null, args, deps);
  const [file] = await readdir(framesDir);
  const { writeFile } = await import('node:fs/promises');
  await writeFile(join(framesDir, file), '{"unexpected":"data"}');
  assert.equal((await watch({ session }, store, null, args, deps)).cached, false);
  assert.equal(calls, 2);
  let checks = 0;
  await assert.rejects(
    watch(
      {
        session,
        verify: async () => {
          if (++checks === 2) throw Error('switched');
        },
      },
      store,
      null,
      args,
      deps,
    ),
    /switched/,
  );
  await assert.rejects(watch({ session }, store, null, { ...args, page: 2, shot: 1 }, deps), /页/);
  const failure = async () => {
    throw Error('no audio decoder');
  };
  await assert.rejects(
    watch(
      { session },
      store,
      null,
      { taskId: '102' },
      { ...deps, take: { ...take, id: '102' }, film: failure, keep: () => assert.fail('no download') },
    ),
    /no audio decoder/,
  );
  const reply = await attachReview({ ...take, done: true, cardActive: true }, failure, 500);
  assert.equal(reply._media, undefined);
  assert.equal(reply.state, 'playable');
});
