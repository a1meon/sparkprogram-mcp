import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, readdir, stat } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { exportCuts, approved, encoder, probe, stageVideo } from '../src/export.mjs';
import { mediaOrigin } from '../src/playback.mjs';

test('staging accepts only scoped URLs, follows no redirects, and uses no session credentials', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-stage-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const read = async (url, options) => {
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');
    assert.equal(options.headers, undefined);
    return new Response('fixture');
  };
  const path = await stageVideo(
    mediaOrigin + '/a.mp4?Expires=4102444800&Signature=fake&OSSAccessKeyId=test',
    dir,
    read,
  );
  assert.equal((await stat(path)).size, 7);
  await assert.rejects(stageVideo('https://example.com', dir, read), /链接/);
});
const choices = [
  { taskId: '1', decision: 'keep', start: 0.2, end: 0.8 },
  { taskId: '2', decision: 'drop', start: 0, end: 1 },
  { taskId: '3', decision: 'maybe', start: 0, end: 1 },
  { taskId: '4', decision: 'keep', start: 0, end: 0.5 },
  { taskId: '1', decision: 'keep', start: 0.1, end: 0.5 },
];
test('only an approved whole take covers individual shots of the same task', () => {
  const whole = { taskId: '1', decision: 'keep', shot: 'whole', start: 0, end: 1 };
  assert.deepEqual(approved([...choices, whole]), [choices[3], whole]);
  assert.deepEqual(approved([{ ...whole, decision: 'maybe' }, ...choices]), approved(choices));
});
test('only approved ranges are eligible, in exact edit order', () => {
  assert.deepEqual(
    approved(choices).map((i) => i.taskId),
    ['1', '4', '1'],
  );
  assert.throws(() => approved([]), /采用/);
});
test(
  'offline MP4 edit preserves color order and audio, pads silent portrait clips, and cleans staging',
  { timeout: 100000 },
  async (t) => {
    const enc = await encoder().catch(() => null);
    if (!enc) return t.skip('needs FFmpeg with an H.264 encoder');
    const dir = await mkdtemp(join(tmpdir(), 'spark-video-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const exec = (args) =>
      execFileSync(enc.exe, ['-loglevel', 'error', '-nostdin', ...args], { windowsHide: true });
    const loaded = [];
    const source = async (item, work) => {
      loaded.push(item.taskId);
      const file = join(work, item.taskId + '.mp4');
      const red = item.taskId === '1';
      exec([
        '-f',
        'lavfi',
        '-i',
        'color=c=' + (red ? 'red:s=320x240' : 'blue:s=240x320') + ':r=30',
        ...(red ? ['-f', 'lavfi', '-i', 'sine=f=360'] : []),
        '-t',
        '1',
        ...enc.codec,
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        file,
      ]);
      return file;
    };
    const output = await exportCuts(choices, { dir, source, enc });
    assert.equal(output.count, 3);
    assert.deepEqual(loaded, ['1', '4']);
    assert.equal((await readdir(dir)).length, 1);
    assert.ok((await stat(output.path)).size > 100);
    const meta = await probe(enc.exe, output.path);
    assert.equal(meta.audio, true);
    assert.equal(meta.width, 320);
    assert.equal(meta.height, 240);
    assert.ok(Math.abs(meta.duration - 1.5) < 0.1);
    const { spawnSync } = await import('node:child_process');
    for (const [at, red] of [
      [0.3, true],
      [0.8, false],
      [1.3, true],
    ]) {
      const { stderr } = spawnSync(
        enc.exe,
        [
          '-hide_banner',
          '-ss',
          String(at),
          '-i',
          output.path,
          '-frames:v',
          '1',
          '-vf',
          'crop=16:16,showinfo',
          '-f',
          'null',
          '-',
        ],
        { encoding: 'utf8', windowsHide: true },
      );
      const mean = stderr.match(/mean:\[\d+\s+(\d+)\s+(\d+)\]/);
      assert.ok(mean);
      assert.equal(Number(mean[2]) > Number(mean[1]), red);
    }
    await assert.rejects(
      exportCuts(choices, {
        dir,
        source: async () => {
          throw Error('missing');
        },
        enc,
      }),
      /missing/,
    );
    assert.equal((await readdir(dir)).length, 1);
    const seven = await exportCuts([...choices, ...choices, choices[0]], { dir, source, enc });
    assert.equal(seven.count, 7);
    assert.ok(Math.abs(seven.duration - 3.6) < 0.16);
    const mixed = await exportCuts([{ ...choices[0], shot: 'whole', start: 0, end: 1 }, ...choices], {
      dir,
      source,
      enc,
    });
    assert.equal(mixed.count, 2);
    assert.ok(Math.abs(mixed.duration - 1.5) < 0.1);
  },
);
