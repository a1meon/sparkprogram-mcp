import { spawn as start } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { playback } from './playback.mjs';
import { check } from './domain.mjs';
import { workerEnvironment } from './platform.mjs';

const failure = '无法打开本机全屏播放器。';
export async function nativeCommand(name, platform = process.platform, systemRoot = process.env.SystemRoot) {
  const native = new URL('../scripts/native/', import.meta.url);
  if (platform === 'darwin')
    return ['/usr/bin/osascript', ['-l', 'JavaScript', fileURLToPath(new URL(name + '-mac.js', native))]];
  check(platform === 'win32' && systemRoot, '当前系统没有可用的视频组件。');
  const script = await readFile(new URL(name + '-windows.ps1', native), 'utf8');
  return [
    win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
  ];
}

export const fullscreenCommand = (...system) => nativeCommand('fullscreen', ...system);

// Never place a signed media URL in a command, a log or a file. Only
// acknowledge the launch once the native helper has opened the movie.
// The link may still be loading. The helper starts right away and shows a
// waiting screen, then receives the verified link through its private pipe.
export async function openFullscreen(link, options, { command, spawn = start } = {}) {
  const verified = (value) => {
    const url = playback(value)?._playback;
    check(url, '视频链接无效。');
    return url;
  };
  const source = typeof link === 'string' ? verified(link) : link.then(verified);
  const { start: from = 0, end, volume, rate, muted } = options;
  const position =
    options.position >= from && (end == null || options.position < end) ? options.position : from;
  const [exe, args] = command ?? (await fullscreenCommand());
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: workerEnvironment(),
      windowsHide: true,
    });
    let settled = false,
      output = '';
    function done(ok, error = new Error(failure)) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve({ cancelled: ok === 'closed' });
      else {
        child.kill();
        reject(error);
      }
    }
    const timer = setTimeout(() => done(false), 30000);
    child.once('error', () => done(false));
    child.once('close', () => done(false));
    child.stdin.on('error', () => done(false));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      if (settled) return;
      output += s;
      if (output.includes('\n') || output.length > 32)
        done(['ready', 'closed'].includes(output.trim()) && output.trim());
    });
    Promise.resolve(source).then(
      (url) => {
        if (!settled)
          child.stdin.end(JSON.stringify({ url, start: from, end, position, volume, rate, muted }) + '\n');
      },
      (error) => done(false, error),
    );
  });
}
