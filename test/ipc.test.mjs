import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { once } from 'node:events';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

test(
  'two isolated stdio clients can talk to one private local worker without launching Chrome',
  { timeout: 13000 },
  async (t) => {
    // macOS limits Unix socket path length. Use an isolated short-lived home for this test.
    const tmp = await mkdtemp('/private/tmp/sp-test-');
    const dir = join(tmp, 'Library', 'Application Support', 'SparkProgram MCP');
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const env = { ...getDefaultEnvironment(), HOME: tmp };
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/worker.mjs', import.meta.url))], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (b) => (err += b));
    const clients = [];
    t.after(async () => {
      await Promise.all(clients.map((c) => c.close()));
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, 'exit');
        child.kill();
        await done;
      }
      await rm(tmp, { recursive: true, force: true });
    });
    const { readdir } = await import('node:fs/promises');
    for (let i = 0; i < 40 && !((await readdir(dir)).length || child.exitCode !== null); i++) await delay(80);
    assert.equal(child.exitCode, null, err);
    const socket = (await readdir(dir)).find((n) => n.endsWith('.sock'));
    assert.ok(socket, '没有生成本机套接字');
    assert.equal((await stat(dir)).mode & 0o077, 0);
    assert.equal((await stat(join(dir, socket))).mode & 0o077, 0);
    await Promise.all(
      ['a', 'b'].map(async (name) => {
        const c = new Client({ name, version: '0.1' });
        clients.push(c);
        await c.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
            env,
          }),
        );
        const noBrowser = await c.callTool({ name: 'spark_sessions', arguments: {} });
        assert.ok(noBrowser.isError);
        assert.match(noBrowser.content[0].text, /spark_open/);
        const res = await c.callTool({
          name: 'spark_submit',
          arguments: { ticket: randomUUID(), tag: { primary: '已明确指定' }, confirmSpend: true },
        });
        assert.ok(res.isError);
        assert.match(res.content[0].text, /无效/);
      }),
    );
  },
);
