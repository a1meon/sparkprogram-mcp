// Exercise an MCP Apps sandbox with a tiny in-memory recording, offline.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { mediaOrigin, playback } from '../src/playback.mjs';
import { toolResponse } from '../src/delivery.mjs';

export async function checkPlayer(page) {
  const view = await readFile(new URL('../src/player.html', import.meta.url), 'utf8');
  const url = mediaOrigin + '/fixture.webm?Expires=4102444800&OSSAccessKeyId=demo&Signature=demo';
  const result = toolResponse(playback(url), {
    capabilities: {
      extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
    },
  });
  await page.context().setOffline(true);
  // Give the sandbox a parent origin even when Chrome starts on about:blank.
  await page.route('https://player.test/', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }),
  );
  await page.goto('https://player.test/');
  const movie = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const parts = [];
    recorder.ondataavailable = (event) => parts.push(event.data);
    const stop = new Promise((resolve) => (recorder.onstop = resolve));
    recorder.start();
    for (const color of ['red', 'green', 'blue', 'white']) {
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await new Promise((resolve) => setTimeout(resolve, 90));
    }
    recorder.stop();
    await stop;
    stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await new Blob(parts).arrayBuffer()));
  });
  assert.ok(movie.length > 0);
  let downloads = 0,
    requests = 0;
  page.on('download', () => downloads++);
  await page.route('**/*', async (route) => {
    if (route.request().url() !== url) return route.abort();
    requests++;
    await route.fulfill({
      contentType: 'video/webm',
      headers: { 'Content-Disposition': 'attachment' },
      body: Buffer.from(movie),
    });
  });
  await page.evaluate((html) => {
    const iframe = document.createElement('iframe');
    iframe.sandbox = 'allow-scripts';
    window.addEventListener('message', ({ source, data }) => {
      if (source !== iframe.contentWindow) return;
      if (data.method === 'ui/initialize')
        source.postMessage(
          { jsonrpc: '2.0', id: data.id, result: { protocolVersion: data.params.protocolVersion } },
          '*',
        );
      if (data.method === 'ui/notifications/initialized') window.initialized = true;
    });
    iframe.srcdoc = html;
    document.body.append(iframe);
  }, view);
  await page.waitForFunction(() => window.initialized);
  const frame = page.frames()[1];
  await frame.evaluate(() =>
    document.querySelector('video').addEventListener('playing', () => (window.playing = true)),
  );
  const notify = (params) =>
    page.evaluate(
      (p) =>
        document
          .querySelector('iframe')
          .contentWindow.postMessage(
            { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: p },
            '*',
          ),
      params,
    );
  await notify(result);
  await frame.waitForFunction(() => window.playing && document.querySelector('video').videoWidth === 64);
  assert.ok(requests > 0);
  assert.equal(downloads, 0);
  await notify({ structuredContent: { done: false } });
  await frame.waitForFunction(() => !document.querySelector('video').hasAttribute('src'));
  console.log('MCP Apps offline playback OK, no browser download');
}
