import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, rm, mkdtemp, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseHTML } from 'linkedom';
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

test('non-app clients get a private no-referrer HTML player without a video file or a public URL', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-播放 '));
  t.after(() => rm(dir, { recursive: true, force: true }));
  for (const opts of [{ dir }, { dir, capabilities, page: true }]) {
    const result = toolResponse(ready, opts);
    assert.equal(result.structuredContent.display, 'page');
    assert.equal(result.content[1].mimeType, 'text/html');
    assert.doesNotMatch(JSON.stringify(result), /OSSAccessKeyId|Signature|example.mp4|_playback/);
    const path = result.structuredContent.path;
    const html = await readFile(path, 'utf8');
    const { document } = parseHTML(html);
    assert.equal(document.querySelector('video').getAttribute('src'), src);
    assert.equal(document.querySelector('meta[name=referrer]').getAttribute('content'), 'no-referrer');
    assert.equal(document.querySelector('script'), null);
    if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
  }
  assert.ok((await readdir(dir)).every((f) => f.endsWith('.html')));
});
