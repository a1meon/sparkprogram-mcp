import { spawn as start } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { playback } from './playback.mjs';
import { check } from './domain.mjs';
import { workerEnvironment } from './platform.mjs';

const failure = '无法打开本机全屏播放器。';
export async function fullscreenCommand(platform = process.platform, systemRoot = process.env.SystemRoot) {
  const native = new URL('../scripts/native/', import.meta.url);
  if (platform === 'darwin')
    return ['/usr/bin/osascript', ['-l', 'JavaScript', fileURLToPath(new URL('fullscreen-mac.js', native))]];
  check(platform === 'win32' && systemRoot, failure);
  const script = await readFile(new URL('fullscreen-windows.ps1', native), 'utf8');
  return [
    win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
  ];
}

// Never place a signed media URL in a command, a log or a file. Only
// acknowledge the launch once the native helper has opened the movie.
export async function openFullscreen(link, options, { command, spawn = start } = {}) {
  const url = playback(link)?._playback;
  check(url, '视频链接无效。');
  const { start: from = 0, end, volume, rate, muted } = options;
  const position =
    options.position >= from && (end == null || options.position < end) ? options.position : from;
  const [exe, args] = command ?? (await fullscreenCommand());
  await new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: workerEnvironment(),
      windowsHide: true,
    });
    let settled = false,
      output = '';
    function done(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve();
      else {
        child.kill();
        reject(new Error(failure));
      }
    }
    const timer = setTimeout(() => done(false), 20000);
    child.once('error', () => done(false));
    child.once('close', () => done(false));
    child.stdin.on('error', () => done(false));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      if (settled) return;
      output += s;
      if (output.includes('\n') || output.length > 32) done(output.trim() === 'ready');
    });
    child.stdin.end(JSON.stringify({ url, start: from, end, position, volume, rate, muted }) + '\n');
  });
}
