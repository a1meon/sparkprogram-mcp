import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile, utimes } from 'node:fs/promises';
import { spawn as spawnProcess } from 'node:child_process';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { cached, invalidate, withFresh } from '../src/cache.mjs';
import { openFolder } from '../src/reveal.mjs';
import { ReceiptStore } from '../src/receipts.mjs';
import { ParagraphStore } from '../src/paragraphs.mjs';
import { ApiRuntime } from '../src/api.mjs';
import { Runtime } from '../src/runtime.mjs';
import { Deliveries, toolResponse } from '../src/delivery.mjs';
import { episodeOf, placeSession } from '../src/sessions.mjs';
import { localCopy, readFrames, watch } from '../src/watch.mjs';
import { nativeCommand } from '../src/fullscreen.mjs';
import { SparkHTTP } from '../src/http.mjs';
import { present } from '../src/present.mjs';
import { inputSchema, parseInput } from '../src/listing.mjs';
import { tools, instructions } from '../src/tools.mjs';

const account = { token: 'test-only', uid: '123', spaceId: '42' };
const tag = { primary: '合成项目', secondary: '第二集' };
const video = { model: '离线模型', ratio: '16:9', resolution: '720p', duration: 6 };
const url =
  'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/users/1/a.mp4?Expires=4102444800&OSSAccessKeyId=test&Signature=test';
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-opt-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  return dir;
}
// A synthetic site behind fetch. `site` can be changed while a test runs.
function mock(t) {
  const site = {
    calls: [],
    paid: [],
    status: 'running',
    sessions: [{ id: '1', title: '样片', tags: [{ id: '12' }] }],
    login: { ...account },
    down: 0,
  };
  t.mock.method(globalThis, 'fetch', async (address, { method, body }) => {
    const path = address.pathname.replace('/sys/v1/', '');
    site.calls.push(method + ' ' + path);
    if (site.down > 0 && method === 'GET' && path.includes('generation/task')) {
      site.down--;
      throw Error('socket closed');
    }
    const ok = (result) => Response.json({ status: 200, result });
    if (method === 'POST' && path === 'ai/conversation') {
      const { title, tagIds } = JSON.parse(body);
      const id = String(6 + site.sessions.length);
      site.sessions.push({ id, title, tags: [{ id: tagIds[0] }] });
      return ok(id);
    }
    if (method === 'POST' && path === 'ai/video-generation/task') {
      if (site.lost) throw Error('connection lost');
      site.paid.push(JSON.parse(body));
      return ok({ taskId: String(899 + site.paid.length) });
    }
    if (path === 'ai/conversation/page') return ok(site.sessions);
    if (path === 'ai/conversation-tag/enabled-list')
      return ok([{ id: '11', name: tag.primary, children: [{ id: '12', name: tag.secondary }] }, { id: '20', name: '别的项目' }]);
    if (path === 'module/user/list') return ok([{ moduleCode: 'seedance_25' }]);
    if (path === 'space/config/seedance-model-list')
      return ok([{ endpointId: 'model', modelType: 3, modelTypeLabel: video.model }]);
    if (/^ai\/video-generation\/task\/90\d$/.test(path))
      return ok({ taskId: path.slice(-3), conversationId: site.owner ?? '1', status: site.status, videoPlayUrl: site.status === 'succeeded' ? url : undefined });
    if (path === 'ai/conversation/1') {
      const cursor = Number(address.searchParams.get('cursor'));
      const records = cursor === 4 ? [{ taskId: '900', conversationId: '1', status: 'succeeded', promptText: '完整提示词', model: 'm' }] : [{ taskId: String(cursor), status: 'failed' }];
      return ok({ id: '1', title: '样片', generationTaskPage: { pages: 5, records } });
    }
    throw Error('unexpected ' + method + ' ' + path);
  });
  return site;
}
const posts = (site) => site.calls.filter((c) => c === 'POST ai/video-generation/task').length;
const A = '00000000-0000-4000-8000-00000000000a',
  B = '00000000-0000-4000-8000-00000000000b';
function service(site, dir) {
  const runtime = new Runtime({ read: async () => ({ ...site.login }), receipts: new ReceiptStore(dir) });
  runtime.deliveries.interval = 5;
  // Keep paragraph records in the test folder as well.
  const call = async (client, tool, input) => {
    const active = runtime.clients.get(client);
    if (active) active.paragraphs = new ParagraphStore(dir);
    return runtime.call(client, tool, input);
  };
  return { runtime, call };
}

test('cache shares concurrent reads, expires, drops failures and never crosses connections', async () => {
  const api = {},
    other = {};
  let loads = 0;
  const read = (target, options, ttl = 30) =>
    cached(target, 'tags', ttl, async () => (await delay(2), ++loads), options);
  assert.deepEqual(await Promise.all([read(api), read(api), read(api)]), [1, 1, 1]);
  assert.equal(await read(api), 1);
  assert.equal(await read(other), 2);
  assert.equal(await read(api, { fresh: true }), 3);
  await delay(40);
  assert.equal(await read(api), 4);
  invalidate(api, 'tag');
  assert.equal(await read(api), 5);
  let n = 0;
  const flaky = () => cached(api, 'x', 1000, async () => (++n === 1 ? Promise.reject(Error('no')) : n));
  await assert.rejects(flaky(), /no/);
  assert.equal(await flaky(), 2);
  for (let i = 0; i < 200; i++) await cached(api, 'k' + i, 1e6, async () => i);
  let again = 0;
  await cached(api, 'k0', 1e6, async () => ++again);
  assert.equal(again, 1, 'old entries are evicted');
});

test('a lookup that fails on cached data is repeated once with fresh data, a live failure is not', async () => {
  const api = {};
  let names = ['旧'];
  let reads = 0;
  const find = (name) =>
    withFresh(api, async (fresh) => {
      const list = await cached(api, 'l', 1e6, async () => (reads++, [...names]), { fresh });
      if (!list.includes(name)) throw Error('找不到');
      return name;
    });
  await find('旧');
  names = ['旧', '新'];
  assert.equal(await find('新'), '新');
  assert.equal(reads, 2);
  await assert.rejects(find('无'), /找不到/);
  assert.equal(reads, 3);
});

test('a cache hit still notices that another account signed in', async (t) => {
  const site = mock(t);
  const http = new SparkHTTP(account, fetch, async () => site.login);
  const read = () => cached(http, 'm', 1e6, () => http.get('/sys/v1/module/user/list'));
  await read();
  await read();
  assert.equal(site.calls.length, 1);
  site.login = { ...account, uid: '999' };
  await assert.rejects(read(), /登录已经切换/);
});

test('one dropped read is repeated, a dropped write never is', async () => {
  let calls = 0;
  const http = new SparkHTTP(
    account,
    async () => {
      if (++calls % 2) throw Error('reset');
      return Response.json({ status: 200, result: 'ok' });
    },
    async () => account,
  );
  assert.equal(await http.get('/sys/v1/x'), 'ok');
  assert.equal(calls, 2);
  await assert.rejects(http.post('/sys/v1/x', {}), /不要重复提交/);
  assert.equal(calls, 3);
});

test('prepare creates a labelled session in one call, after every check that can fail', async (t) => {
  const site = mock(t);
  const { call } = service(site, await folder(t));
  site.sessions = [];
  const args = { newSession: '新片', prompt: '合成项目 第二集，海浪', ...video };
  const pending = await call(A, 'spark_prepare', { ...args, resolution: undefined });
  assert.equal(pending.status, 'needs_parameters');
  assert.equal(pending.session, undefined);
  await assert.rejects(call(A, 'spark_prepare', { ...args, prompt: '合成项目 第二集 @图片1' }), /缺少/);
  assert.ok(site.calls.every((c) => c.startsWith('GET')), 'nothing was created');
  const draft = await call(A, 'spark_prepare', args);
  assert.equal(draft.sessionCreated, true);
  assert.equal(draft.tagSource, 'script');
  assert.equal(draft.session, '新片');
  assert.equal(draft.tag.secondary, tag.secondary);
  assert.equal(posts(site), 0);
  await assert.rejects(call(B, 'spark_prepare', { ...video, prompt: '海边等人' }), /这次选哪个项目标签.*合成项目/s);
});

test('a duplicate title is verified by ID instead of failing after the session exists', async (t) => {
  const site = mock(t);
  const { call } = service(site, await folder(t));
  const made = await call(A, 'spark_new_session', { title: '样片', tag, separateSession: true });
  assert.equal(made.changed, true);
  assert.equal(site.sessions.length, 2);
});

const show = { primary: '别的项目' };
const segment = (n, extra = {}) => ({ tag: show, segmentName: '海边2-1-' + n, prompt: '第' + n + '段', ...video, ...extra });
test('three segments of one episode share a session, are all generated, and all come back', async (t) => {
  const site = mock(t);
  site.sessions = [];
  const { call } = service(site, await folder(t));
  const drafts = [];
  for (const n of [1, 2, 3])
    drafts.push(await call(A, 'spark_prepare', segment(n, { newSession: '海边 第2集 段' + n })));
  assert.deepEqual(site.sessions.map((s) => s.title), ['海边 第2集 段1']);
  assert.deepEqual(drafts.map((d) => !!d.sessionReused), [false, true, true]);
  assert.deepEqual(drafts[2].alsoPrepared.map((d) => d.segment), ['海边2-1-1', '海边2-1-2']);
  site.owner = site.sessions[0].id;
  const sent = [];
  for (const { ticket } of drafts) sent.push(await call(A, 'spark_submit', { ticket, tag: show, confirmSpend: true }));
  assert.equal(posts(site), 3);
  assert.equal(new Set(site.paid.map((b) => b.conversationId)).size, 1);
  assert.equal(new Set(site.paid.map((b) => b.content[0].text)).size, 3);
  assert.deepEqual(sent.map((r) => r.unsubmitted?.length ?? 0), [2, 1, 0]);
  assert.match(sent[0].next, /还有 2 段已准备未提交/);
  await assert.rejects(call(A, 'spark_submit', { ticket: drafts[0].ticket, tag: show, confirmSpend: true }), /无效/);
  site.status = 'succeeded';
  // Waiting for only the last one still names the other two.
  const last = await call(A, 'spark_delivery', { deliveryId: sent[2].deliveryId, waitSeconds: 2 });
  assert.equal(last.done, true);
  assert.deepEqual(last.remaining.map((r) => r.segmentName), ['海边2-1-1', '海边2-1-2']);
  assert.match(toolResponse(last, { tool: 'spark_delivery' }).structuredContent.next, /还有 2 段未回传/);
  for (const [i, left] of [[0, 1], [1, undefined]]) {
    const done = await call(A, 'spark_delivery', { deliveryId: sent[i].deliveryId, waitSeconds: 2 });
    assert.equal(done.state, 'playable');
    assert.equal(done.remaining?.length, left);
  }
  assert.equal(posts(site), 3);
});

test('a card never hides an unread result and never receives the list', async () => {
  const q = new Deliveries((fn) => fn(), { interval: 2 });
  const start = (options) => q.start('A', async () => ({ state: 'failed' }), undefined, options).deliveryId;
  const [first, second] = [start({ segmentName: '海边2-1-1' }), start({ announce: false })];
  const seen = await q.read('A', { deliveryId: first, waitSeconds: 1, watchState: 'waiting' });
  assert.equal(seen.remaining, undefined);
  assert.deepEqual(q.remaining('A').map((r) => r.deliveryId), [first]);
  assert.deepEqual(q.remaining('B'), []);
  assert.equal((await q.read('A', { deliveryId: second, waitSeconds: 1 })).remaining.length, 1);
});

test('a rewrite replaces only its own segment and its old ticket stops working', async (t) => {
  const site = mock(t);
  site.sessions = [{ id: '1', title: '海边 第2集', tags: [{ id: '20' }] }];
  const { call } = service(site, await folder(t));
  const first = await call(A, 'spark_prepare', segment(1)),
    second = await call(A, 'spark_prepare', segment(2));
  await assert.rejects(call(A, 'spark_prepare', segment(1, { prompt: '改写' })), /replace=true/);
  // The same segment name under a new paragraph ID is still the same segment.
  await assert.rejects(call(A, 'spark_prepare', segment(1, { paragraphId: 'SD-AAAAAA' })), /replace=true/);
  const again = await call(A, 'spark_prepare', segment(1, { prompt: '改写', replace: true }));
  await assert.rejects(call(A, 'spark_submit', { ticket: first.ticket, tag: show, confirmSpend: true }), /无效/);
  const review = { session: '海边 第2集', tag: show };
  await assert.rejects(call(A, 'spark_review', review), /海边2-1-2/);
  const fresh = await call(A, 'spark_review', { ...review, segmentName: '海边2-1-2' });
  await assert.rejects(call(A, 'spark_submit', { ticket: second.ticket, tag: show, confirmSpend: true }), /无效/);
  assert.equal((await call(A, 'spark_resume', {})).drafts.length, 2);
  for (const { ticket } of [again, fresh]) await call(A, 'spark_submit', { ticket, tag: show, confirmSpend: true });
  assert.deepEqual(site.paid.map((b) => b.content[0].text), ['改写', '第2段']);
});

test('another episode gets its own session, and an unclear one is asked before anything is created', async (t) => {
  const site = mock(t);
  site.sessions = [
    { id: '1', title: '海边 第2集', tags: [{ id: '20' }] },
    { id: '2', title: '海边 第2集', tags: [{ id: '12' }] },
  ];
  const { call } = service(site, await folder(t));
  const three = { tag: show, segmentName: '海边3-1-1', prompt: '海', ...video };
  // The current session is episode 2. Without a title, moving is a question.
  const asked = await call(A, 'spark_prepare', three);
  assert.deepEqual(asked.questions[0].options, ['海边 第2集', '新建会话「别的项目 第3集」']);
  assert.equal(site.sessions.length, 2);
  const made = await call(A, 'spark_prepare', { ...three, session: asked.questions[0].options[1] });
  assert.equal(made.session, '别的项目 第3集');
  assert.equal(made.sessionCreated, true);
  // With a title that names a new episode, nothing is unclear.
  const four = await call(A, 'spark_prepare', { ...three, segmentName: '海边4-1-1', newSession: '海边 第4集' });
  assert.equal(four.sessionCreated, true);
  // No episode anywhere: ask together with the other open questions.
  const vague = { tag: show, prompt: '日落', newSession: '日落', ...video, resolution: undefined };
  const open = await call(A, 'spark_prepare', vague);
  assert.deepEqual(open.questions.map((q) => q.key), ['session', 'resolution']);
  assert.equal(open.questions[0].options.at(-1), '新建会话「日落」');
  assert.equal(site.sessions.length, 4);
  const kept = await call(A, 'spark_prepare', { ...vague, resolution: '720p', session: '别的项目 第3集' });
  assert.equal(kept.session, '别的项目 第3集');
  assert.equal(site.sessions.length, 4);
  assert.equal(posts(site), 0);
});

test('spark_new_session reuses the episode, asks when unsure and obeys an explicit request', async (t) => {
  const site = mock(t);
  site.sessions = [{ id: '1', title: '海边 第2集', tags: [{ id: '20' }] }];
  const { call } = service(site, await folder(t));
  const reused = await call(A, 'spark_new_session', { title: '海边 EP02 补拍', tag: show });
  assert.deepEqual([reused.changed, reused.title], [false, '海边 第2集']);
  const unsure = await call(A, 'spark_new_session', { title: '补拍', tag: show });
  assert.equal(unsure.status, 'needs_choice');
  assert.equal(site.sessions.length, 1);
  assert.equal((await call(A, 'spark_new_session', { title: '补拍', tag: show, separateSession: true })).changed, true);
  assert.equal(site.sessions.length, 2);
});

test('episodes are read from common names and never guessed from conflicting ones', () => {
  const place = (list, a) => placeSession(list.map((title, i) => ({ id: String(i + 1), title, tags: [{ id: '20' }] })), { tag: show, tagId: '20', ...a });
  for (const name of ['海边 第十二集', '海边EP12', 'S01E12', '海边 第012集 夜戏']) assert.equal(episodeOf(name).episode, 12, name);
  for (const name of ['第1集到第3集', '海边', 'scene3', '第三季', undefined]) assert.equal(episodeOf(name), undefined, name);
  assert.ok(place(['第一季第2集'], { title: '第二季第2集' }).create);
  assert.ok(place(['第一季第2集'], { title: '第2集' }).ask);
  assert.ok(place(['海边 第2集'], { title: '海边 第3集', segmentName: '海边2-1-1' }).ask);
  // Leftovers of the old behaviour: several sessions of one episode.
  const old = ['海边 第2集 段3', '海边 第2集 段2'];
  assert.ok(place(old, { title: '海边 第2集' }).ask);
  assert.equal(place(old, { title: '海边 第2集', current: '2' }).use.id, '2');
  assert.equal(placeSession([{ id: '9', title: '海边 第2集', tags: [{ id: '12' }] }], { tag: show, tagId: '20', title: '海边 第2集' }).create, true);
});

test('an unsubmitted draft blocks a silent session change', async (t) => {
  const site = mock(t);
  site.sessions.push({ id: '2', title: '第二个', tags: [{ id: '12' }] });
  const { call } = service(site, await folder(t));
  const args = { tag, prompt: '海', ...video };
  await call(A, 'spark_sessions', {});
  assert.equal((await call(A, 'spark_prepare', { ...args, session: '第二个' })).session, '第二个');
  await assert.rejects(call(A, 'spark_prepare', { ...args, session: '样片', replace: true }), /spark_switch_session/);
});

test('lost connections during rendering keep the delivery alive and never submit again', async (t) => {
  const site = mock(t);
  const { runtime, call } = service(site, await folder(t));
  const { ticket } = await call(A, 'spark_prepare', { tag, prompt: '海', ...video });
  site.down = 6;
  const { deliveryId } = await call(A, 'spark_submit', { ticket, tag, confirmSpend: true });
  site.status = 'succeeded';
  const done = await runtime.call(A, 'spark_delivery', { deliveryId, waitSeconds: 5 });
  assert.equal(done.state, 'playable');
  assert.equal(site.down, 0);
  assert.equal(posts(site), 1);
});

test('a lost login or a foreign task still ends the delivery at once', async () => {
  const jobs = new Deliveries((fn) => fn(), { interval: 2 });
  let probes = 0;
  const { deliveryId } = jobs.start('A', async () => {
    probes++;
    throw Error('任务 ID 不匹配。');
  });
  const end = await jobs.read('A', { deliveryId, waitSeconds: 1 });
  assert.equal(end.state, 'stopped');
  assert.equal(probes, 1);
});

test('a restarted service continues the same delivery for the same account only', async (t) => {
  const site = mock(t),
    dir = await folder(t);
  const first = service(site, dir);
  const { ticket } = await first.call(A, 'spark_prepare', { tag, prompt: '海边的秘密提示词', paragraphId: 'SD-AAAAA1', ...video });
  const { deliveryId, id } = await first.call(A, 'spark_submit', { ticket, tag, confirmSpend: true });
  await first.runtime.clients.get(A).writes;
  const files = (await readdir(dir)).filter((f) => f.startsWith('receipt-'));
  assert.equal(files.length, 1);
  const raw = await readFile(join(dir, files[0]), 'utf8');
  assert.doesNotMatch(raw, new RegExp('秘密提示词|test-only|Signature|' + ticket));

  // Another client of the same live service, for example after a reload.
  assert.equal((await first.call(B, 'spark_delivery', { deliveryId, waitSeconds: 0 })).done, false);

  const second = service(site, dir);
  const found = await second.call(B, 'spark_resume', { paragraphId: 'SD-AAAAA1' });
  assert.equal(found.tasks[0].deliveryId, deliveryId);
  assert.equal(found.tasks[0].taskId, id);
  assert.deepEqual(found.tasks[0].tag, tag);
  assert.equal(found.tasks[0].account, undefined);
  site.status = 'succeeded';
  const done = await second.call(B, 'spark_delivery', { deliveryId, waitSeconds: 5 });
  assert.equal(done.state, 'playable');
  assert.equal(posts(site), 1);
  // The label of the paragraph is known again without asking.
  const next = await second.call(B, 'spark_prepare', { prompt: '改动', paragraphId: 'SD-AAAAA2', supersedes: 'SD-AAAAA1', ...video });
  assert.equal(next.tag.secondary, tag.secondary);

  site.login = { ...account, spaceId: '43' };
  const third = service(site, dir);
  await assert.rejects(third.call(A, 'spark_delivery', { deliveryId, waitSeconds: 0 }), /凭据无效/);
  assert.deepEqual((await third.call(A, 'spark_resume', {})).tasks, []);
});

test('a recovered task from another conversation is refused', async (t) => {
  const site = mock(t),
    dir = await folder(t);
  const first = service(site, dir);
  const { ticket } = await first.call(A, 'spark_prepare', { tag, prompt: '海', ...video });
  const { deliveryId } = await first.call(A, 'spark_submit', { ticket, tag, confirmSpend: true });
  await first.runtime.clients.get(A).writes;
  Object.assign(site, { owner: '55', status: 'succeeded' });
  const later = await service(site, dir).call(B, 'spark_delivery', { deliveryId, waitSeconds: 2 });
  assert.equal(later.state, 'stopped');
  assert.equal(later._playback, undefined);
});

test('an unknown submission is remembered as unknown and cannot be resumed into a retry', async (t) => {
  const site = mock(t),
    dir = await folder(t);
  site.lost = true;
  const { call } = service(site, dir);
  const { ticket } = await call(A, 'spark_prepare', { tag, prompt: '海', ...video });
  const result = await call(A, 'spark_submit', { ticket, tag, confirmSpend: true });
  assert.equal(result.submission, 'unknown');
  assert.equal(posts(site), 1);
  await assert.rejects(call(A, 'spark_submit', { ticket, tag, confirmSpend: true }), /凭据无效/);
  const later = service(site, dir);
  const { tasks, next } = await later.call(B, 'spark_resume', {});
  assert.equal(tasks[0].state, 'submission_unknown');
  assert.match(next, /禁止直接重提/);
  await assert.rejects(later.call(B, 'spark_delivery', { deliveryId: tasks[0].deliveryId }), /结果未知/);
  assert.equal(posts(site), 1);
});

test('damaged or old receipts are ignored and pruned without touching other files', async (t) => {
  const dir = await folder(t),
    store = new ReceiptStore(dir);
  const bad = 'receipt-00000000-0000-4000-8000-000000000001.json';
  await writeFile(join(dir, bad), '{broken', { mode: 0o600 });
  await writeFile(join(dir, 'review-1.json'), '{}');
  assert.deepEqual(await store.list(account), []);
  const old = new Date(Date.now() - 200 * 24 * 3600000);
  await utimes(join(dir, bad), old, old);
  await utimes(join(dir, 'review-1.json'), old, old);
  await store.prune();
  assert.deepEqual(await readdir(dir), ['review-1.json']);
});

test('an older task is found directly, checked against its conversation, then read in one request', async (t) => {
  const site = mock(t);
  site.status = 'succeeded';
  const { call } = service(site, await folder(t));
  await call(A, 'spark_sessions', {});
  site.calls = [];
  assert.equal((await call(A, 'spark_task', { id: '900' })).state, 'ready');
  assert.deepEqual(site.calls, ['GET ai/conversation/1', 'GET ai/video-generation/task/900']);
  site.calls = [];
  await call(A, 'spark_task', { id: '900' });
  assert.deepEqual(site.calls, ['GET ai/video-generation/task/900']);
  const full = await call(A, 'spark_task', { id: '900', includePrompt: true });
  assert.equal(full.prompt, '完整提示词');
  // A remembered ID gives no access once the task belongs elsewhere.
  site.owner = '55';
  await assert.rejects(call(A, 'spark_task', { id: '900' }), /会话/);
});

test('an unchanged file is uploaded once per login, an edited one again', async () => {
  let sent = [];
  const media = { upload: async (_, files) => (sent.push(...files.map((f) => f.path)), files.map((f) => ({ kind: 'image', url: 'users/' + f.path }))) };
  const api = new ApiRuntime('A', { session: account }, new Deliveries((fn) => fn()), media);
  const a = { path: 'a', stamp: 'a:1' },
    b = { path: 'b', stamp: 'b:1' };
  await api.uploadFiles([a, b]);
  sent = [];
  const refs = await api.uploadFiles([b, { path: 'c', stamp: 'c:1' }, { ...a, stamp: 'a:2' }]);
  assert.deepEqual(sent, ['c', 'a']);
  assert.deepEqual(refs.map((r) => r.url), ['users/b', 'users/c', 'users/a']);
});

test('answers omit what the model already has and keep it available on request', () => {
  const prompt = '海浪'.repeat(300);
  const draft = { prompt, tag: { primary: 'a', secondary: null }, ticket: 't', unused: [], references: [] };
  const short = present('spark_prepare', { prompt }, draft);
  assert.deepEqual(short, { promptChars: 600, tag: { primary: 'a' }, ticket: 't' });
  assert.equal(present('spark_prepare', { prompt: '@{海}' }, draft).prompt, prompt);
  assert.equal(present('spark_review', {}, draft).promptPreview.length, 121);
  assert.equal(present('spark_review', { includePrompt: true }, draft).prompt, prompt);
  const row = { id: '1', state: 'running', prompt };
  assert.equal(present('spark_task', {}, row).promptChars, 600);
  assert.equal(present('spark_task', { includePrompt: true }, row).prompt, prompt);
  const board = { nodes: [{ id: 'n', type: 'videoAI', name: '片', state: 'media', position: { x: 1, y: 2 } }], edges: [{ id: 'e', source: 'n', target: 'm' }] };
  assert.deepEqual(present('spark_canvas_graph', {}, board).nodes, ['n|视频|片|media']);
  assert.deepEqual(present('spark_canvas_graph', { detail: true }, board).nodes, board.nodes);
  // The player calculates revisions from these payloads.
  const marks = { items: [{ note: '' }], revision: null };
  assert.equal(present('spark_cut_list', {}, marks), marks);
});

test('published schemas stay complete while validation keeps every original rule', () => {
  for (const [name, { schema }] of Object.entries(tools)) {
    const shape = Object.keys(schema.shape).sort();
    if (name.startsWith('spark_cut_')) continue;
    const json = inputSchema(schema);
    assert.deepEqual(Object.keys(json.properties).sort(), shape, name);
    for (const key of json.required ?? []) assert.ok(shape.includes(key));
  }
  const submit = tools.spark_submit.schema;
  assert.deepEqual(inputSchema(submit).properties.confirmSpend, { type: 'boolean', const: true });
  assert.throws(() => parseInput(submit, { ticket: 'x', tag, confirmSpend: true }), /ticket/);
  assert.throws(() => parseInput(submit, { extra: 1 }), (e) => e.message.length < 400);
  assert.throws(() => parseInput(tools.spark_health.schema, { a: 1 }), /不支持的参数 a/);
  assert.equal(parseInput(tools.spark_prepare.schema, { prompt: 'x', paragraphId: 'sd-k7m2qx' }).paragraphId, 'SD-K7M2QX');
});

test('definitions stay within their context budget', () => {
  const visible = Object.entries(tools).filter(([n]) => !n.startsWith('spark_cut_'));
  const size = visible.reduce((n, [name, t]) => n + name.length + t.description.length + JSON.stringify(inputSchema(t.listed ?? t.schema)).length, 0);
  assert.ok(instructions.length < 830, String(instructions.length));
  assert.ok(size < 15700, String(size));
  for (const [name, t] of visible) assert.ok(t.description.length < 90, name);
});

test('opening a folder passes one plain argument and refuses anything that is not a local folder', async (t) => {
  const dir = await folder(t);
  const calls = [];
  const spawn = (exe, args, options) => {
    calls.push([exe, args, options.shell]);
    return { once: (event, fn) => event === 'spawn' && queueMicrotask(fn), unref() {} };
  };
  // Paths belong to the system that runs the test, so check its own launcher.
  await openFolder(dir, { spawn });
  const [[exe, args, shell]] = calls;
  assert.match(exe, process.platform === 'win32' ? /\\explorer\.exe$/i : /^\/usr\/bin\/open$/);
  assert.deepEqual([args, shell], [[dir], undefined]);
  await assert.rejects(openFolder(join(dir, 'missing'), { spawn }), /已移动或删除/);
  await assert.rejects(openFolder('https://example.com', { spawn }), /已移动或删除/);
  assert.equal(calls.length, 1);
});
test('fullscreen neither waits for nor blocks other requests from the same card', async () => {
  const runtime = new Runtime({ read: async () => null });
  let release;
  runtime.pending.set(A, new Promise((r) => (release = r)));
  // Reaches the login check although an earlier request is still running.
  await assert.rejects(
    runtime.call(A, 'spark_cut_fullscreen', {
      taskId: '10', source: 'session', position: 0, rate: 1, volume: 1, muted: true, confirmFullscreen: true,
    }),
    /spark_open/,
  );
  release();
});

const picture = '/9j/AAAA';
const film = (extra = {}) => {
  const calls = [];
  const api = {
    session: account,
    get: async (path) => {
      calls.push(path);
      const canvas = path.includes('/ai/task/');
      if (extra.canvas && !canvas) throw Error('任务不存在');
      return { taskId: '900', status: extra.status ?? 'succeeded', videoPlayUrl: url, promptText: extra.prompt };
    },
  };
  return { api, calls };
};
const plan = '镜头1（0-2秒）海\n镜头2（2-5秒）浪\n镜头3（5-6秒）岸';
test('watching reads frames online, by shot or time, and hands the picture over without its link', async (t) => {
  const store = new ParagraphStore(await folder(t));
  const { api } = film({ prompt: plan });
  const asked = [];
  const frames = async (link, options) => {
    assert.equal(link, url);
    asked.push(options);
    return { duration: 6, times: [1], jpeg: picture };
  };
  const keep = async () => assert.fail('nothing may be saved');
  const see = (a) => watch(api, store, null, { taskId: '900', ...a }, { frames, keep });
  const result = await see({ frames: 12 });
  await see({ shot: 2 });
  await see({ shot: 3 });
  await see({ start: 1, end: 2.5, frames: 4 });
  assert.deepEqual(asked.map(({ shots, ...o }) => o), [
    { count: 12, start: 0, end: undefined },
    { count: 6, start: 2, end: 5 },
    { count: 6, start: 5, end: undefined },
    { count: 4, start: 1, end: 2.5 },
  ]);
  assert.match((await see({ shot: 9 })).warning, /整段/);
  await assert.rejects(see({ start: 3, end: 2 }), /范围/);
  await assert.rejects(watch(api, store, null, {}, { frames, keep }), /taskId/);
  // Codex ignores pictures next to structured data, so there must be none.
  const answer = toolResponse(present('spark_watch', {}, result), { tool: 'spark_watch' });
  assert.equal(answer.structuredContent, undefined);
  assert.deepEqual(answer.content[1], { type: 'image', data: picture, mimeType: 'image/jpeg', annotations: { audience: ['assistant'] } });
  assert.doesNotMatch(JSON.stringify(answer), /Signature|aliyuncs|_image/);
  await assert.rejects(watch(film({ status: 'running' }).api, store, null, { taskId: '900' }, { frames, keep }), /尚不可用/);
  const canvas = film({ canvas: true });
  assert.equal((await watch(canvas.api, store, null, { taskId: '900', frames: 1 }, { frames, keep })).id, '900');
});

test('the film reaches the user first, then the agent looks once and never asks', () => {
  const capabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
  const next = (extra, tool = 'spark_delivery') =>
    toolResponse({ state: 'playable', done: true, id: '900', _playback: url, ...extra }, { tool, capabilities }).structuredContent.next;
  assert.match(next({ cardActive: true }), /原卡正在接收.*智能体现在调用 spark_watch/);
  assert.match(next({}, 'spark_replay'), /播放器.*spark_watch/);
  // Show it first, and bring back every other segment before looking.
  assert.doesNotMatch(next({}), /spark_watch/);
  const waiting = next({ cardActive: true, remaining: [{ deliveryId: 'x' }] });
  assert.match(waiting, /还有 1 段未回传.*全部回传后/);
  assert.match(waiting, /spark_watch/);
  assert.match(next({}, 'spark_task'), /spark_watch/);
});

test('a local copy is only made on explicit request and never on decoder failure', async (t) => {
  const store = new ParagraphStore(await folder(t));
  const dir = join(await folder(t), 'watch');
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(40)]);
  let reads = 0;
  const read = async (link, options) => {
    assert.equal(link, url);
    assert.equal(options.redirect, 'error');
    reads++;
    return new Response(bytes);
  };
  const keep = (session, take) => localCopy(session, take, { read, dir });
  const { api } = film();
  const run = (a, frames) => watch(api, store, null, { taskId: '900', ...a }, { frames, keep });
  const first = await run({ local: true }, async () => assert.fail('not needed'));
  assert.equal((await readFile(first.path)).length, first.bytes);
  assert.match(first.next, /按要求/);
  assert.equal(tools.spark_watch.schema.safeParse({ taskId: '900', local: true, confirmDownload: true }).success, false);
  await assert.rejects(run({ frames: 1 }, async () => Promise.reject(Error('no codec'))), /画面/);
  assert.equal(reads, 1, 'an existing copy is reused');
  await assert.rejects(run({ start: 90 }, async () => Promise.reject(new RangeError('超出视频'))), /超出视频/);
  // Another account never receives this copy. Old copies go, other files stay.
  await writeFile(join(dir, 'notes.txt'), 'keep');
  await utimes(first.path, new Date(0), new Date(0));
  const other = await localCopy({ ...account, uid: '456' }, { id: '900', _playback: url }, { read, dir });
  assert.notEqual(other.path, first.path);
  assert.deepEqual((await readdir(dir)).sort(), ['notes.txt', other.path.split(/[\\/]/).at(-1)].sort());
  await assert.rejects(localCopy(account, { id: '901', _playback: url }, { read: async () => new Response('<html>'), dir }), /不要重新生成/);
  assert.equal((await readdir(dir)).length, 2, 'no partial file remains');
});

test('the frame reader keeps the link in its private pipe and rejects broken answers', async () => {
  for (const platform of ['darwin', 'win32']) {
    const [, args] = await nativeCommand('frames', platform, 'C:\\Windows');
    assert.doesNotMatch(args.join(' '), /Signature=|https:/);
    assert.match(args.at(-1), platform === 'darwin' ? /frames-mac\.js$/ : /DrawVideo/);
  }
  await assert.rejects(nativeCommand('frames', 'linux'), /没有可用/);
  const answer = (text) => [process.execPath, ['-e', `process.stdin.resume().on('end',()=>process.stdout.write(${JSON.stringify(text)}))`]];
  const read = (text, options = {}) => readFrames(url, { count: 1 }, { command: answer(text), ...options });
  assert.equal((await read(JSON.stringify({ duration: 6, times: [1], jpeg: picture }))).jpeg, picture);
  await assert.rejects(read(JSON.stringify({ error: 'range', duration: 6 })), RangeError);
  for (const text of ['', '{}', JSON.stringify({ times: [1], jpeg: 'bm90' })]) await assert.rejects(read(text), /无法在线/);
  await assert.rejects(readFrames('https://example.com/a.mp4', {}), /链接无效/);
});

// A broken script would otherwise hide behind the local copy.
test('a bridging still is one clean frame beside the cut, stored locally and never uploaded', async (t) => {
  const store = new ParagraphStore(await folder(t));
  const stills = await folder(t);
  const { api } = film({ prompt: plan });
  const asked = [];
  const frames = async (link, options) => {
    asked.push(options);
    return { duration: 6, times: [options.start], jpeg: picture };
  };
  const see = (a) => watch(api, store, null, { taskId: '900', ...a }, { frames, stills });
  const overview = await see({ frames: 1 });
  const [, second] = overview.shotStarts;
  const last = await see({ shot: 1, still: 'last' });
  assert.ok(asked[1].plain && asked[1].start < second && asked[1].end < second);
  const first = await see({ shot: 2, still: 'first' });
  assert.ok(asked[2].start > second && asked[2].start < second + 0.1);
  assert.notEqual(first.path, last.path);
  assert.match(last.path, /第1镜-末帧\.jpg$/);
  assert.deepEqual(await readFile(last.path), Buffer.from(picture, 'base64'));
  assert.match(last.next, /未上传/);
  assert.equal(last._image, undefined);
  // The end of the film is known only to the decoder.
  const end = await see({ shot: overview.shotStarts.length, still: 'last' });
  assert.ok(end.time > 5.8 && end.time < 6);
  await assert.rejects(see({ still: 'last' }), /起止时间/);
});

const native = ['darwin', 'win32'].includes(process.platform);
test('the native frame reader starts here and reports a film it cannot open', { skip: !native }, async () => {
  const [exe, args] = await nativeCommand('frames');
  const child = spawnProcess(exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let output = '',
    errors = '';
  child.stdout.on('data', (s) => (output += s));
  child.stderr.on('data', (s) => (errors += s));
  child.stdin.end(JSON.stringify({ url: 'http://127.0.0.1:9/missing.mp4', side: 1536, count: 1, start: 0, shots: [] }) + '\n');
  await once(child, 'close');
  assert.equal(output.trim(), '{"error":"open"}', errors.slice(0, 600));
});
