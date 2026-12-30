import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { system, workerEnvironment, ipcAddress, requirePlatform } from './platform.mjs';
import { fileURLToPath } from 'node:url';
import { lstat, mkdir, writeFile, readFile } from 'node:fs/promises';
import { check, sleep, directTools } from './domain.mjs';
import { requireTag } from './tags.mjs';

export const dir = system.dir;
export const socket = ipcAddress(system);
let access;
export async function privateDir() {
  requirePlatform();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await lstat(dir);
  check(info.isDirectory(), 'MCP 运行目录不可用。');
  if (!system.windows) {
    check(info.uid === process.getuid() && !(info.mode & 0o077), 'MCP 运行目录需为仅本人可访问的目录。');
    return;
  }
  // Named pipes have no Unix file permissions. Require a second, per-user
  // capability kept inside LocalAppData and never put it in argv or health output.
  if (access) return access;
  const file = join(dir, 'ipc-access.key');
  try {
    await writeFile(file, randomBytes(32).toString('hex'), { flag: 'wx' });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
  for (let n = 0; n < 10; n++) {
    const raw = await readFile(file, 'utf8');
    if (/^[a-f0-9]{64}$/.test(raw)) {
      access = raw;
      return access;
    }
    await sleep(60);
  }
  throw new Error('无法读取当前 Windows 用户的本机通信配置。');
}
function request(data, timeout = 9 * 60 * 1000, credential = access) {
  return new Promise((resolve, reject) => {
    const conn = createConnection(socket);
    let buffer = '';
    conn.setTimeout(timeout, () => conn.destroy(new Error('服务超时。请核实原操作，勿自动重复请求。')));
    conn.setEncoding('utf8');
    conn.on('error', reject);
    conn.once('connect', () => conn.write(JSON.stringify({ ...data, access: credential }) + '\n'));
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
      if (!buffer.includes('\n')) reject(new Error('本机服务已停止，请核实操作结果。'));
    });
  });
}
// Local diagnostics never start a worker or access the network.
export async function workerStatus(client) {
  try {
    const info = await lstat(dir);
    check(
      info.isDirectory() && (system.windows || (info.uid === process.getuid() && !(info.mode & 0o077))),
      '本机服务目录不可用。',
    );
    const key = system.windows ? await readFile(join(dir, 'ipc-access.key'), 'utf8') : undefined;
    if (system.windows) check(/^[a-f0-9]{64}$/.test(key), '本机服务配置异常。');
    const result = await request({ client, tool: 'spark_health', input: {} }, 1800, key);
    return {
      workerConnected: true,
      activeMode: result.mode ?? null,
      ...(result.recent?.length ? { recentDeliveries: result.recent } : {}),
    };
  } catch (e) {
    if (['ENOENT', 'ECONNREFUSED'].includes(e.code)) return { workerConnected: false, activeMode: null };
    return { workerConnected: null, activeMode: null, diagnostic: '本机服务暂时无法响应，请稍后检查。' };
  }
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
  // A stopped worker cannot hold a previously verified tag.
  // With a saved login the worker can still resolve it from its own records.
  if (
    (data.tool === 'spark_prepare' || data.tool === 'spark_canvas_prepare') &&
    !data.input?.tag &&
    !(await lstat(join(dir, 'api-session.json')).catch(() => null))
  )
    requireTag();
  check(
    data.tool === 'spark_open' || directTools.has(data.tool),
    '请先调用 spark_open 连接 SparkAI。若刚提交过任务，请先查询原记录，勿重复提交。',
  );
  const worker = spawn(process.execPath, [fileURLToPath(new URL('./worker.mjs', import.meta.url))], {
    detached: true,
    stdio: 'ignore',
    cwd: dir,
    windowsHide: true,
    env: workerEnvironment(),
  });
  let startError;
  worker.once('error', (err) => {
    startError = err;
  });
  worker.unref();
  for (let i = 0; i < 80; i++) {
    // A warm start takes well under 200 ms. Check often, then back off.
    await sleep(i < 20 ? 15 : 100);
    if (startError) throw new Error('启动本机进程失败 ' + startError.code);
    try {
      return await request(data);
    } catch (e) {
      if (!unavailable(e)) throw e;
    }
  }
  throw new Error('无法启动本机服务，请检查配置、权限及 Node.js 版本。');
}
export function safeError(error) {
  const s = String(error?.message || error)
    .split('Call log:')[0]
    .replace(/https?:\/\/[^\s"<>]+/gu, '[站点地址]')
    .slice(0, 460);
  return s || '操作未完成，请核对原任务。';
}
