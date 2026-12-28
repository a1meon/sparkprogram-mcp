import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { lstat, mkdir } from 'node:fs/promises';
import { check, hash, sleep, userDir } from './domain.mjs';

export const dir = join(homedir(), 'Library', 'Application Support', 'SparkProgram MCP');
export const socket = join(dir, 'worker-' + hash(userDir).slice(0, 10) + '.sock');
export async function privateDir() {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = await lstat(dir);
  check(
    s.isDirectory() && s.uid === process.getuid() && !(s.mode & 0o077),
    'MCP 运行目录需为仅本人可访问的目录。',
  );
}
function request(data) {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket);
    let buffer = '';
    conn.setTimeout(9 * 60 * 1000, () =>
      conn.destroy(new Error('服务超时。请核实浏览器状态，勿自动重复请求。')),
    );
    conn.setEncoding('utf8');
    conn.on('error', reject);
    conn.once('connect', () => conn.write(JSON.stringify(data) + '\n'));
    conn.on('data', (chunk) => {
      buffer += chunk;
      if (buffer.includes('\n')) {
        try {
          const answer = JSON.parse(buffer);
          if (answer.error) reject(new Error(answer.error));
          else resolve(answer.result);
        } catch (err) {
          reject(err);
        }
        conn.end();
      }
    });
    conn.on('end', () => {
      if (!buffer.includes('\n')) reject(new Error('浏览器服务已停止，请核实操作结果。'));
    });
  });
}
export async function callWorker(data) {
  await privateDir();
  // Only retry connection establishment. No request is replayed once connected.
  const unavailable = (e) => e.syscall === 'connect' && ['ENOENT', 'ECONNREFUSED'].includes(e.code);
  try {
    return await request(data);
  } catch (e) {
    if (!unavailable(e)) throw e;
  }
  check(data.tool === 'spark_open', '请先调用 spark_open 打开专用 Chrome 并完成登录。');
  const worker = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url))], {
    detached: true,
    stdio: 'ignore',
    cwd: dir,
    env: Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        [
          'PATH',
          'HOME',
          'USER',
          'TMPDIR',
          'LANG',
          'LC_ALL',
          'SHELL',
          'LOGNAME',
          'SPARK_PROFILE_DIR',
          'SPARK_UPLOAD_ROOTS',
          'SPARK_DOWNLOAD_DIR',
        ].includes(k),
      ),
    ),
  });
  worker.unref();
  for (let i = 0; i < 45; i++) {
    await sleep(120);
    try {
      return await request(data);
    } catch (e) {
      if (!unavailable(e)) throw e;
    }
  }
  throw new Error('无法启动本机浏览器服务，请检查配置、权限及 Node.js 版本。');
}
export function safeError(error) {
  const s = String(error?.message || error)
    .split('Call log:')[0]
    .replace(/https?:\/\/[^\s"<>]+/gu, '[站点地址]')
    .slice(0, 460);
  return s || '操作未完成，请核对当前页面。';
}
