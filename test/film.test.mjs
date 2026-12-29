import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { decode, readFilm, filmPage } from '../src/film.mjs';
import { toolResponse } from '../src/delivery.mjs';
import { mediaOrigin } from '../src/playback.mjs';
const require = createRequire(import.meta.url);
const link = mediaOrigin + '/test.mp4?Expires=4102444800&Signature=test&OSSAccessKeyId=test';
async function clip(sound) {
  const prev = globalThis.self;
  globalThis.self = { location: { href: 'file:///ffmpeg-core.js' } };
  try {
    const core = await require('@ffmpeg/core')({
      wasmBinary: readFileSync(require.resolve('@ffmpeg/core/wasm')),
    });
    const tracks = sound ? ['-f', 'lavfi', '-i', 'sine=frequency=450:duration=2.75', '-c:a', 'aac'] : [];
    assert.equal(
      core.exec(
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=size=96x64:rate=24:d=2.75',
        ...tracks,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-pix_fmt',
        'yuv420p',
        '/test.mp4',
      ),
      0,
    );
    return core.FS.readFile('/test.mp4');
  } finally {
    if (prev === undefined) delete globalThis.self;
    else globalThis.self = prev;
  }
}
test('full viewing decodes all 66 source frames, the last partial grid and synchronized continuous audio', async () => {
  const source = await clip(true);
  const film = await readFilm(link, async (url, options) => {
    assert.equal(url, link);
    assert.equal(options.redirect, 'error');
    return new Response(source);
  });
  assert.equal(film.times.length, 66);
  assert.equal(film.tiles.length, 2);
  assert.ok(Math.abs(film.times.at(-1) - 65 / 24) < 0.001);
  const { review, _media } = filmPage(film);
  assert.equal(review.totalFrames, 66);
  assert.equal(review.hasAudio, true);
  assert.equal(review.nextPage, undefined);
  const reply = toolResponse({ id: '1', review, _media }, { tool: 'spark_watch' });
  assert.deepEqual(
    reply.content.map((b) => b.type),
    ['text', 'image', 'image', 'audio'],
  );
  const wav = Buffer.from(reply.content.at(-1).data, 'base64');
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 16000);
  assert.ok(wav.length >= 2.74 * 32000 && wav.length < 2.85 * 32000);
  assert.ok(wav.subarray(50).some((x) => x));
  assert.equal(reply.structuredContent, undefined);
  assert.doesNotMatch(reply.content[0].text, /\/9j\/|RIFF|Signature|_media/);
  assert.ok(reply.content.slice(1).every((b) => b.annotations.audience[0] === 'assistant'));
  const card = toolResponse({ id: '1', review, _media }, { tool: 'spark_delivery', watchState: 'running' });
  assert.equal(card.content.length, 1);
  assert.doesNotMatch(JSON.stringify(card), /\/9j\/|_media/);
});
test('a silent source has no invented track and invalid or truncated streams fail closed', async () => {
  const source = await clip(false);
  const { review, _media } = filmPage(await decode(source));
  assert.equal(review.hasAudio, false);
  assert.equal(_media.audio, undefined);
  await assert.rejects(
    readFilm('https://invalid.example/movie', () => assert.fail('unexpected network')),
    /链接/,
  );
  await assert.rejects(
    readFilm(link, async () => new Response('not video')),
    /视频/,
  );
  await assert.rejects(
    readFilm(link, async () => new Response('not video', { headers: { 'content-length': '9999999999' } })),
    /视频/,
  );
  await assert.rejects(decode(new Uint8Array([1, 2, 3])), /解码/);
});
test('a long film has contiguous images and sample-exact audio through its final page', () => {
  const times = Array.from({ length: 721 }, (_, i) => i / 24);
  const audio = Buffer.alloc(32_000 * 31, 2);
  const film = { duration: 31, times, tiles: Array(12).fill('/9j/AAAA'), pcm: audio.toString('base64') };
  let page = 1,
    offset = 0,
    frames = 0;
  do {
    const { review, _media } = filmPage(film, page);
    assert.equal(review.firstFrame, frames);
    frames += review.frameCount;
    const bytes = Buffer.from(_media.audio, 'base64').subarray(44);
    assert.equal(review.start, offset / 32000);
    offset += bytes.length;
    page = review.nextPage;
  } while (page);
  assert.equal(frames, times.length);
  assert.equal(offset, audio.length);
  assert.throws(() => filmPage(film, 9000), /页/);
});
