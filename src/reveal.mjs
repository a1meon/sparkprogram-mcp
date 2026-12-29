import { spawn as start } from 'node:child_process';
import { stat } from 'node:fs/promises';
import { win32 } from 'node:path';
import { check } from './domain.mjs';
import { isLocalPath } from './platform.mjs';

// Show a folder in Finder or Explorer. The path is a single argument, never a
// shell command. Explorer reports failure even when it works, so wait only
// until the process has started.
export async function openFolder(
  path,
  { platform = process.platform, spawn = start, systemRoot = process.env.SystemRoot } = {},
) {
  const windows = platform === 'win32';
  check(isLocalPath(path, windows) && (await stat(path).catch(() => null))?.isDirectory(), '导出文件夹已移动或删除。');
  check(platform === 'darwin' || (windows && systemRoot), '无法打开文件夹。');
  const exe = windows ? win32.join(systemRoot, 'explorer.exe') : '/usr/bin/open';
  await new Promise((resolve, reject) => {
    const child = spawn(exe, [path], { stdio: 'ignore', detached: true });
    child.once('error', () => reject(new Error('无法打开文件夹。')));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}
