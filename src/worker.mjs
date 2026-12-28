import { system } from './platform.mjs';
import { createServer, createConnection } from 'node:net';
import { lstat, unlink } from 'node:fs/promises';
import { Runtime } from './runtime.mjs';
import { privateDir, socket, safeError } from './ipc.mjs';
import { check } from './domain.mjs';

if (!system.windows) process.umask(0o077);
const expectedAccess = await privateDir();
let chain = Promise.resolve(),
  last = Date.now(),
  busy = 0;
function enqueue(fn) {
  const task = chain.then(fn);
  chain = task.catch(() => {});
  return task;
}
const runtime = new Runtime(undefined, enqueue);
const worker = createServer((conn) => {
  conn.setEncoding('utf8');
  conn.on('error', () => {});
  conn.setTimeout(30000, () => conn.destroy());
  let buffer = '',
    received = false;
  conn.on('data', async (s) => {
    if (received) return;
    buffer += s;
    if (buffer.length > 1024 * 1024) return conn.destroy();
    if (!buffer.includes('\n')) return;
    received = true;
    conn.setTimeout(0);
    busy++;
    try {
      const { client, tool, input, access } = JSON.parse(buffer);
      check(!system.windows || access === expectedAccess, '本机客户端认证失败。');
      check(typeof client === 'string' && client.length === 36, '无效的客户端标识。');
      const handle = async () => {
        if (conn.destroyed) return;
        const result = await runtime.call(client, tool, input);
        conn.end(JSON.stringify({ result }) + '\n');
      };
      // Receipts only wait on in-memory state. Serializing them would block the download.
      await (tool === 'spark_delivery' ? handle() : enqueue(handle));
    } catch (e) {
      conn.end(JSON.stringify({ error: safeError(e) }) + '\n');
    } finally {
      last = Date.now();
      busy--;
    }
  });
});
const listen = () =>
  new Promise((resolve, reject) => {
    worker.once('error', reject);
    worker.listen(socket, () => {
      worker.off('error', reject);
      resolve();
    });
  });
try {
  await listen();
} catch (e) {
  if (system.windows) {
    // The OS releases the pipe on exit. Never lstat/unlink it as a Unix socket.
    if (e.code === 'EADDRINUSE' || e.code === 'EACCES') process.exit(0);
    throw e;
  }
  if (e.code !== 'EADDRINUSE') throw e;
  const active = await new Promise((resolve) => {
    const c = createConnection(socket);
    c.once('connect', () => {
      c.end();
      resolve(true);
    });
    c.once('error', (err) => resolve(err.code !== 'ECONNREFUSED'));
  });
  if (active) process.exit(0);
  const info = await lstat(socket);
  check(info.isSocket() && info.uid === process.getuid(), '本机套接字状态异常。');
  await unlink(socket);
  await listen();
}
const timer = setInterval(() => {
  const idle = runtime.clients.size ? 30 * 60 * 1000 : 60000;
  if (!busy && !runtime.session.context && !runtime.deliveries.pending && Date.now() - last > idle) {
    clearInterval(timer);
    worker.close();
  }
}, 15000);
