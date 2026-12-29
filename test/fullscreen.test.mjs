import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { fullscreenCommand, openFullscreen } from '../src/fullscreen.mjs';
import { mediaOrigin } from '../src/playback.mjs';
import { cutAction } from '../src/cuts.mjs';
import { tools } from '../src/tools.mjs';

const link = mediaOrigin + '/video.mp4?Expires=4102444800&Signature=fake&OSSAccessKeyId=test';
const input = {
  taskId: '10',
  source: 'session',
  position: 2.5,
  start: 2,
  end: 3.5,
  muted: true,
  volume: 0.7,
  rate: 1.25,
  confirmFullscreen: true,
};
test('desktop action accepts only task/session data, not a URL, and requires a valid range', async () => {
  const schema = tools.spark_cut_fullscreen.schema;
  assert.throws(() => schema.parse({ ...input, confirmFullscreen: false }));
  assert.throws(() => schema.parse({ ...input, url: link }));
  assert.throws(() => schema.parse({ ...input, rate: 100 }));
  const api = {
    get: async () => {
      throw Error('unexpected lookup');
    },
  };
  for (const patch of [{ start: undefined }, { end: undefined }, { end: 1 }, { start: 3.5 }])
    await assert.rejects(cutAction(api, {}, 'spark_cut_fullscreen', { ...input, ...patch }), /范围/);
  const calls = [];
  api.get = async () => ({ taskId: '10', status: 'succeeded', videoPlayUrl: link });
  const result = await cutAction(api, {}, 'spark_cut_fullscreen', input, {
    showFilm: async (url, options) => {
      calls.push([url, options]);
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(await calls[0][0], link);
  assert.equal(calls[0][1].start, 2);
  assert.deepEqual(result, { opened: true });
});
test('native playback sends only playback parameters to a private pipe and handles process failures', async () => {
  for (const platform of ['darwin', 'win32']) {
    const command = await fullscreenCommand(platform, 'C:\\Windows');
    const [exe, args] = command;
    assert.match(exe, platform === 'darwin' ? /osascript$/ : /powershell.exe$/i);
    assert.match(args.at(-1), platform === 'darwin' ? /fullscreen-mac.js$/ : /MediaElement/);
    assert.doesNotMatch(args.join(' '), /Signature=|OSSAccessKeyId|https:/);
    let sent = '';
    const spawn = (name, params, opts) => {
      assert.equal(name, exe);
      assert.deepEqual(params, args);
      assert.deepEqual(opts.stdio, ['pipe', 'pipe', 'ignore']);
      assert.equal(opts.shell, undefined);
      const proc = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stdin: new PassThrough(),
        kill() {},
      });
      proc.stdin.on('data', (s) => {
        sent += s;
      });
      proc.stdin.on('end', () => proc.stdout.write('ready\n'));
      return proc;
    };
    await openFullscreen(link, { ...input, position: 3.6 }, { command, spawn });
    assert.deepEqual(JSON.parse(sent), {
      url: link,
      start: 2,
      end: 3.5,
      position: 2,
      volume: 0.7,
      rate: 1.25,
      muted: true,
    });
  }
  await assert.rejects(openFullscreen('https://example.com/movie.mp4', input), /链接/);
  const bad = () => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stdin: new PassThrough(),
      kill() {},
    });
    queueMicrotask(() => child.emit('close', 1));
    return child;
  };
  await assert.rejects(openFullscreen(link, input, { command: ['invalid', []], spawn: bad }), /全屏/);
});

if (process.platform === 'win32')
  test('Windows can create the desktop media surface without showing it or accessing a video', async () => {
    const [exe, args] = await fullscreenCommand();
    const script = args.pop();
    const end = script.indexOf('try { $null = $window.ShowDialog()');
    assert.ok(end > 0);
    const hidden =
      script.slice(0, end) +
      "\nif ($window.IsVisible -or $video.Stretch -ne 'Uniform') { throw 'unexpected state' }\n[Console]::WriteLine('ready')\n$window.Close()";
    const output = execFileSync(exe, [...args, hidden], {
      input: JSON.stringify(input) + '\n',
      timeout: 20000,
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(output.trim(), 'ready');
  });

test('the waiting screen starts before the link is verified, and closing it is not an error', async () => {
  const start = (reply) => {
    const state = { spawned: false, sent: '', killed: false };
    state.spawn = () => {
      state.spawned = true;
      const child = Object.assign(new EventEmitter(), {
        stdout: new PassThrough(),
        stdin: new PassThrough(),
        kill() {
          state.killed = true;
        },
      });
      child.stdin.on('data', (s) => (state.sent += s));
      if (reply) child.stdout.write(reply);
      else child.stdin.on('end', () => child.stdout.write('ready\n'));
      return child;
    };
    return state;
  };
  let resolve;
  const late = start();
  const shown = openFullscreen(new Promise((r) => (resolve = r)), input, { command: ['x', []], spawn: late.spawn });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(late.spawned, true);
  assert.equal(late.sent, '');
  resolve(link);
  assert.deepEqual(await shown, { cancelled: false });
  assert.equal(JSON.parse(late.sent).url, link);
  const failed = start();
  await assert.rejects(
    openFullscreen(Promise.reject(Error('任务不可用')), input, { command: ['x', []], spawn: failed.spawn }),
    /任务不可用/,
  );
  assert.equal(failed.killed, true);
  assert.equal(failed.sent, '');
  const closed = start('closed\n');
  assert.deepEqual(await openFullscreen(new Promise(() => {}), input, { command: ['x', []], spawn: closed.spawn }), {
    cancelled: true,
  });
});
