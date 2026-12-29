import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { playback, mediaOrigin } from '../src/playback.mjs';
import { toolResponse } from '../src/delivery.mjs';
import { tools } from '../src/tools.mjs';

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
  assert.equal(result.content.length, 1);
  assert.equal(result.content[0].type, 'text');
  assert.ok(!result._meta);
  assert.doesNotMatch(JSON.stringify(result), /OSSAccessKeyId|Signature|example.mp4|_playback/);
  assert.deepEqual(await readdir(dir), []);
});

test('the embedded player handles the MCP handshake and assigns only a valid result to its video element', async () => {
  const html = await readFile(new URL('../src/player.html', import.meta.url), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const messages = [];
  const parent = { postMessage: (message) => messages.push(message) };
  let onMessage;
  const video = {
    pause() {},
    load() {},
    addEventListener() {},
    removeAttribute(key) {
      delete this[key];
    },
  };
  const status = {};
  runInNewContext(script, {
    window: {
      parent,
      addEventListener: (name, fn) => {
        if (name === 'message') onMessage = fn;
      },
    },
    document: {
      body: { offsetHeight: 240 },
      querySelector: (selector) => (selector === 'video' ? video : status),
    },
    ResizeObserver: class {
      observe() {}
    },
    URL,
  });
  const receive = (data, source = parent) => onMessage({ source, data: { jsonrpc: '2.0', ...data } });
  const init = messages[0];
  assert.equal(init.method, 'ui/initialize');
  receive({ id: init.id, result: { protocolVersion: init.params.protocolVersion } });
  assert.equal(messages[1].method, 'ui/notifications/initialized');
  const result = { method: 'ui/notifications/tool-result', params: toolResponse(ready, { capabilities }) };
  receive(result, {});
  assert.equal(video.src, undefined);
  receive(result);
  assert.equal(video.src, src);
  receive({ method: 'ui/notifications/tool-result', params: { structuredContent: { done: false } } });
  assert.equal(video.src, undefined);
  result.params._meta['sparkprogram/video'] = src.replace(mediaOrigin, 'https://foreign.invalid');
  receive(result);
  assert.equal(video.src, undefined);
  assert.match(status.textContent, /无法播放/);
});
