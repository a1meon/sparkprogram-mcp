import { createServer, createConnection } from 'node:net';
import { lstat, unlink } from 'node:fs/promises';
import { Runtime } from './runtime.mjs';
import { privateDir, socket, safeError } from './ipc.mjs';
import { check } from './domain.mjs';

process.umask(0o077);
await privateDir();
const runtime = new Runtime();
let chain = Promise.resolve(),
  last = Date.now(),
  busy = 0;
const worker = createServer((conn) => {
  conn.setEncoding('utf8');
  conn.on('error', () => {});
  conn.setTimeout(30000, () => conn.destroy());
  let buffer = '',
    received = false;
  conn.on('data', (s) => {
    if (received) return;
    buffer += s;
    if (buffer.length > 1024 * 1024) return conn.destroy();
    if (!buffer.includes('\n')) return;
    received = true;
    conn.setTimeout(0);
    busy++;
    chain = chain.then(async () => {
      try {
        if (conn.destroyed) return;
        const { client, tool, input } = JSON.parse(buffer);
        check(typeof client === 'string' && client.length === 36, '无效的客户端标识。');
        const result = await runtime.call(client, tool, input);
        conn.end(JSON.stringify({ result }) + '\n');
      } catch (e) {
        conn.end(JSON.stringify({ error: safeError(e) }) + '\n');
      } finally {
        last = Date.now();
        busy--;
      }
    });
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
  if (!busy && !runtime.session.context && Date.now() - last > 60000) {
    clearInterval(timer);
    worker.close();
  }
}, 15000);
