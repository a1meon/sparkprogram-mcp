import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rm, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { playback, mediaOrigin } from '../src/playback.mjs';
import { toolResponse } from '../src/delivery.mjs';
import { tools } from '../src/tools.mjs';
import { playerDocument } from '../src/player.mjs';

const src = mediaOrigin + '/example.mp4?OSSAccessKeyId=demo&Signature=fake%2B%3D&Expires=4102444800';
const capabilities = {
  extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
};
const ready = { done: true, deliveryId: 'receipt', ...playback(src, 'example.mp4') };

test('only a scoped non-expired video on the exact SparkAI origin is eligible', () => {
  assert.equal(ready.state, 'playable');
  for (const invalid of [
    src.replace('https:', 'http:'),
    src.replace('.com/', '.com.example/'),
    src.replace('https://', 'https://user:pw@'),
    src.replace('4102444800', '123'),
    src.replace('Signature', 'Wrong'),
    src + '&Signature=second',
    src + '&security-token=bad',
    src.replace('example', 'other'),
    src + '#fragment',
    src.replace('example', '%00'),
    src.replace('example', '%2e%2e%2fexample'),
    'file:///other',
    'example.mp4',
  ])
    assert.equal(playback(invalid, 'example.mp4'), null);
  assert.throws(() => tools.spark_task.schema.parse({ id: '1', preview: 'online', url: src }));
});

test('MCP Apps sees a URL only in the view metadata, no local player or video is saved', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-inline-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = toolResponse(ready, { capabilities, dir });
  assert.equal(result.structuredContent.display, 'inline');
  assert.match(result.structuredContent.next, /立即展示/);
  assert.equal(result._meta['sparkprogram/video'], src);
  assert.doesNotMatch(
    JSON.stringify([result.content, result.structuredContent]),
    /OSSAccessKeyId|Signature|example.mp4|_playback/,
  );
  assert.deepEqual(await readdir(dir), []);
  const expired = toolResponse(
    { ...ready, _playback: src.replace('4102444800', '123') },
    { capabilities, dir },
  );
  assert.equal(expired.structuredContent.state, 'no_preview');
  assert.ok(!expired._meta);
});

test('a host without an embedded player receives no link, page, download or signature', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-no-player-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const result = toolResponse(ready, { dir });
  assert.equal(result.structuredContent.display, 'unavailable');
  assert.match(result.structuredContent.next, /专属播放器/);
  assert.doesNotMatch(result.structuredContent.next, /按需保存|可下载/);
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'text');
  assert.ok(!result._meta);
  assert.doesNotMatch(JSON.stringify(result), /OSSAccessKeyId|Signature|example.mp4|_playback/);
  assert.deepEqual(await readdir(dir), []);
});

async function playerFixture(hostCapabilities = {}, autoInit = true) {
  const html = playerDocument();
  assert.match(html, /role="status"/);
  assert.match(html, /正在获取任务状态/);
  assert.match(html, /prefers-reduced-motion/);
  assert.doesNotMatch(html, /<video\b[^>]*\scontrols\b/);
  assert.match(html, /<\/video>[\s\S]*id="deck"/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const messages = [];
  const parent = { postMessage: (message) => messages.push(message) };
  let onMessage;
  const listeners = {};
  const video = {
    play: () => Promise.resolve(),
    pause() {},
    load() {},
    hasAttribute(k) {
      return !!this[k];
    },
    addEventListener(name, fn) {
      listeners[name] = fn;
    },
    removeAttribute(key) {
      delete this[key];
    },
  };
  const status = {},
    detail = {},
    card = { dataset: {} },
    badge = {};
  const btn = () => ({
    setAttribute() {},
    addEventListener(name, fn) {
      this[name] = fn;
    },
  });
  const nodes = {
    '#whole': btn(),
    '#split': btn(),
    '#merge': btn(),
    '#hint': btn(),
    '#numbers': {
      children: [],
      dataset: {},
      replaceChildren(...nodes) {
        this.children = nodes;
      },
    },
  };
  const shots = { querySelector: (name) => nodes[name], ownerDocument: { createElement: btn } };
  const elements = {
    video,
    '#status': status,
    '#detail': detail,
    '#card': card,
    '#badge': badge,
    '#shots': shots,
  };
  runInNewContext(script, {
    window: {
      parent,
      addEventListener: (name, fn) => {
        if (name === 'message') onMessage = fn;
      },
    },
    document: {
      body: { offsetHeight: 240 },
      querySelector: (selector) => elements[selector],
    },
    ResizeObserver: class {
      observe() {}
    },
    URL,
    // The page's own time limits must not keep a finished test process open.
    setTimeout: (...args) => {
      const timer = setTimeout(...args);
      if (args[1] > 1000) timer.unref?.();
      return timer;
    },
    clearTimeout: (timer) => clearTimeout(timer),
  });
  const receive = (data, source = parent) => onMessage({ source, data: { jsonrpc: '2.0', ...data } });
  const init = messages[0];
  assert.equal(init.method, 'ui/initialize');
  if (autoInit) {
    receive({ id: init.id, result: { protocolVersion: init.params.protocolVersion, hostCapabilities } });
    assert.equal(messages[1].method, 'ui/notifications/initialized');
  }
  return { receive, video, status, detail, card, badge, messages, listeners, nodes };
}

const deliveryId = '00000000-0000-4000-a000-000000000001';
const start = { done: false, submission: 'observed', deliveryId, state: 'waiting', paragraphId: 'SD-K7M2QX' };
test('missing or incompatible app initialization gives a player notice without replacing it with a link', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const response of [
    null,
    { error: { message: 'unsupported' } },
    { result: { protocolVersion: 'unsupported' } },
  ]) {
    const { receive, messages, status, video } = await playerFixture({}, false);
    if (response) receive({ id: 1, ...response });
    else t.mock.timers.tick(10000);
    assert.match(status.textContent, /专属播放器/);
    assert.equal(video.src, undefined);
    assert.equal(messages.length, 1);
    receive({ id: 1, result: { protocolVersion: messages[0].params.protocolVersion } });
    assert.equal(messages[1].method, 'ui/notifications/initialized');
  }
});
test('one submit view follows only its own delivery and becomes the shot player', async () => {
  const { receive, video, status, card, badge, messages, listeners, nodes } = await playerFixture({
    serverTools: {},
  });
  receive({ method: 'ui/notifications/tool-result', params: { structuredContent: start } });
  const calls = () => messages.filter((m) => m.method === 'tools/call');
  assert.equal(calls().length, 1);
  const [first] = calls();
  assert.equal(first.params.name, 'spark_delivery');
  assert.equal(first.params.arguments.deliveryId, deliveryId);
  assert.equal(first.params.arguments.watchState, 'waiting');
  const update = { id: first.id, result: { structuredContent: { ...start, state: 'running' } } };
  receive(update, {});
  assert.equal(calls().length, 1);
  receive(update);
  receive(update);
  assert.equal(calls().length, 2);
  assert.equal(calls()[1].params.arguments.watchState, 'running');
  assert.match(status.textContent, /生成中/);
  assert.equal(badge.textContent, start.paragraphId);
  const final = toolResponse(
    { ...ready, deliveryId, shotCount: 3, shotStarts: [0, 2, 5] },
    { capabilities, tool: 'spark_delivery', watchState: 'running' },
  );
  receive({ id: calls()[1].id, result: final });
  assert.equal(video.src, src);
  assert.equal(card.hidden, false);
  const buttons = nodes['#numbers'].children;
  assert.deepEqual(
    buttons.map((b) => b.disabled),
    [true, true, true],
  );
  video.duration = 8;
  listeners.loadeddata();
  assert.equal(card.hidden, true);
  buttons[1].click();
  assert.equal(video.currentTime, 2);
  nodes['#whole'].click();
  assert.equal(video.currentTime, 0);
  assert.equal(calls().length, 2);
});

test('the card stops on cancellation, stale replies, bridge failures and unsupported clients', async () => {
  for (const mode of ['cancel', 'teardown', 'replace', 'wrong id', 'denied', 'unavailable', 'timeout']) {
    const { receive, video, card, messages, status } = await playerFixture(
      mode === 'unavailable' ? {} : { serverTools: {} },
    );
    const sendStart = () =>
      receive({ method: 'ui/notifications/tool-result', params: { structuredContent: start } });
    sendStart();
    const calls = () => messages.filter((m) => m.method === 'tools/call');
    if (mode === 'unavailable') {
      assert.equal(calls().length, 0);
      assert.match(status.textContent, /已提交/);
      continue;
    }
    const call = calls()[0];
    if (mode === 'cancel') receive({ method: 'ui/notifications/tool-cancelled' });
    if (mode === 'teardown') receive({ id: 98, method: 'ui/resource-teardown' });
    if (mode === 'replace')
      receive({ method: 'ui/notifications/tool-input', params: { arguments: { ticket: 'new' } } });
    if (mode === 'denied') receive({ id: call.id, error: { code: -1, message: 'refused' } });
    if (mode === 'timeout')
      receive({ id: call.id, result: { structuredContent: { deliveryId, done: true, state: 'timeout' } } });
    receive({
      id: call.id,
      result: toolResponse(
        { ...ready, deliveryId: mode === 'wrong id' ? 'other' : deliveryId },
        { capabilities },
      ),
    });
    assert.equal(video.src, undefined, mode);
    assert.equal(card.hidden, false);
    assert.equal(calls().length, 1);
  }
});

test('the agent receives plain status, with replay only when no original card is following', () => {
  for (const [cardActive, display] of [
    [true, 'original_card'],
    [false, 'replay_required'],
  ]) {
    const r = toolResponse({ ...ready, deliveryId, cardActive }, { capabilities, tool: 'spark_delivery' });
    assert.equal(r.structuredContent.display, display);
    assert.equal(!!r._meta, false);
    assert.doesNotMatch(JSON.stringify(r), /Signature|example.mp4|_playback|cardActive/);
    assert.equal(r.structuredContent.next.includes('spark_replay'), !cardActive);
  }
  assert.equal(toolResponse(ready, { tool: 'spark_delivery' }).structuredContent.display, 'unavailable');
});

test('the embedded player handles the MCP handshake and assigns only a valid result to its video element', async () => {
  const { receive, video, status, card, listeners } = await playerFixture();
  const result = { method: 'ui/notifications/tool-result', params: toolResponse(ready, { capabilities }) };
  receive(result, {});
  assert.equal(video.src, undefined);
  receive(result);
  assert.equal(video.src, src);
  assert.equal(card.hidden, false);
  assert.match(status.textContent, /正在加载视频/);
  listeners.loadeddata();
  assert.equal(card.hidden, true);
  receive({ method: 'ui/notifications/tool-result', params: { structuredContent: { done: false } } });
  assert.equal(video.src, undefined);
  assert.equal(card.hidden, false);
  listeners.loadeddata();
  assert.equal(card.hidden, false);
  result.params._meta['sparkprogram/video'] = src.replace(mediaOrigin, 'https://foreign.invalid');
  receive(result);
  assert.equal(video.src, undefined);
  assert.match(status.textContent, /无法播放/);
});

test('the inline view never leaves a blank receipt, including while awaiting tools and on errors', async () => {
  const { receive, video, status, card, detail, badge, listeners, messages } = await playerFixture();
  const show = (structuredContent) =>
    receive({ method: 'ui/notifications/tool-result', params: { structuredContent } });
  for (const [args, pattern] of [
    [{ ticket: 'private' }, /提交/],
    [{ deliveryId: 'test' }, /等待视频/],
    [{ id: '1' }, /获取任务状态/],
  ]) {
    receive({ method: 'ui/notifications/tool-input', params: { arguments: args } });
    assert.match(status.textContent, pattern);
    assert.equal(card.hidden, false);
  }
  for (const [state, pattern] of Object.entries({
    waiting: /已提交/,
    queued: /排队/,
    running: /生成中/,
    preparing_preview: /准备视频预览/,
    failed: /失败/,
    cancelled: /取消/,
    timeout: /超时/,
    expired: /过期/,
    saved: /保存/,
    no_preview: /预览/,
    ready: /已生成/,
    stopped: /停止/,
    multiple: /版本/,
    not_found: /未找到/,
  })) {
    show({ state, paragraphId: 'SD-K7M2QX', updatedAt: '2026-01-02T15:04:05Z' });
    assert.match(status.textContent, pattern, state);
    assert.equal(card.hidden, false);
    assert.equal(badge.textContent, 'SD-K7M2QX');
    if (state === 'running') {
      assert.equal(card.dataset.tone, 'busy');
      assert.equal(card.dataset.receipt, 'true');
      assert.match(card.title, /更新/);
    }
    if (state === 'queued') assert.equal(card.dataset.tone, 'queued');
    assert.ok(detail.textContent.length);
    assert.equal(video.src, undefined);
  }
  show({ submission: 'unknown', paragraphId: '<bad>' });
  assert.match(status.textContent, /未确认/);
  assert.equal(badge.textContent, '');
  receive({ method: 'ui/notifications/tool-result', params: { isError: true } });
  assert.match(status.textContent, /未完成/);
  receive({ method: 'ui/notifications/tool-result', params: toolResponse(ready, { capabilities }) });
  listeners.loadeddata();
  listeners.error();
  assert.equal(video.src, src);
  listeners.error();
  assert.equal(card.hidden, false);
  assert.equal(video.src, undefined);
  assert.match(status.textContent, /无法播放/);
  assert.ok(!messages.some((m) => m.method === 'tools/call'));
});

test('a card reopened in an older conversation finds its film by task ID, also after a late reconnection', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  };
  const submitted = { ...start, id: '901', paragraphId: 'SD-ABC234' };
  const open = async () => {
    const card = await playerFixture({ serverTools: {} });
    card.receive({ method: 'ui/notifications/tool-result', params: { structuredContent: submitted } });
    let seen = 0;
    const calls = () => {
      const found = card.messages.filter((m) => m.method === 'tools/call').slice(seen);
      seen += found.length;
      return found;
    };
    const refuse = async (list) => {
      for (const { id } of list) card.receive({ id, error: { code: -1, message: 'thread not loaded' } });
      await settle();
    };
    return { ...card, calls, refuse };
  };
  const film = toolResponse({ ...ready, id: '901' }, { capabilities });

  // No receipt for this task: the delivery is refused, the task itself is not.
  const lost = await open();
  const [delivery] = lost.calls();
  assert.equal(delivery.params.name, 'spark_delivery');
  await lost.refuse([delivery]);
  const [linked] = lost.calls();
  assert.deepEqual({ ...linked.params.arguments }, { taskId: '901', source: 'session', paragraphId: 'SD-ABC234' });
  await lost.refuse([linked]);
  const [exact] = lost.calls();
  assert.deepEqual({ ...exact.params.arguments }, { taskId: '901', source: 'session' });
  lost.receive({ id: exact.id, result: film });
  await settle();
  assert.match(lost.video.src, /^https:/);

  // The client reconnects the conversation only after a few seconds.
  const late = await open();
  for (let i = 0; i < 3; i++) await late.refuse(late.calls());
  assert.match(late.status.textContent, /正在找回/);
  assert.equal(late.calls().length, 0, 'it waits between attempts');
  t.mock.timers.tick(1500);
  const [again] = late.calls();
  assert.equal(again.params.name, 'spark_delivery');
  late.receive({ id: again.id, result: toolResponse({ ...ready, id: '901', deliveryId }, { capabilities, tool: 'spark_delivery', watchState: 'waiting' }) });
  assert.match(late.video.src, /^https:/);

  // Never an endless loop, and never a dead end that looks finished.
  const gone = await open();
  for (let round = 0; round < 8; round++) {
    for (let i = 0; i < 3; i++) await gone.refuse(gone.calls());
    t.mock.timers.tick(25000);
    await settle();
  }
  assert.equal(gone.calls().length, 0);
  assert.match(gone.status.textContent, /暂时没有取到视频/);
  assert.match(gone.detail.textContent, /不会重新生成/);
});
