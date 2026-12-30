import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { createConnection } from 'node:net';
import { platformInfo, ipcAddress } from '../src/platform.mjs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

test(
  'two isolated stdio clients can talk to one private local worker without launching Chrome',
  { timeout: 30000 },
  async (t) => {
    // macOS limits Unix socket path length. Use an isolated short-lived home for this test.
    const win = process.platform === 'win32';
    const tmp = await mkdtemp(join(win ? tmpdir() : '/tmp', 'sp-test-'));
    const env = {
      ...getDefaultEnvironment(),
      HOME: tmp,
      USERPROFILE: tmp,
      APPDATA: join(tmp, 'Roaming'),
      LOCALAPPDATA: join(tmp, 'Local'),
    };
    const os = platformInfo(process.platform, env, tmp),
      dir = os.dir;
    const socket = ipcAddress(os);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const child = spawn(process.execPath, [fileURLToPath(new URL('../src/worker.mjs', import.meta.url))], {
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let err = '';
    child.stderr.on('data', (b) => (err += b));
    const clients = [];
    // Never open a real window in a test. The stand-in closes at once.
    const fixture = join(tmp, 'no-window.mjs');
    await writeFile(
      fixture,
      `
      import cp from 'node:child_process';
      import {syncBuiltinESMExports} from 'node:module';
      const original = cp.spawn;
      cp.spawn = (exe, args, opts) => /(?:osascript|powershell[.]exe)$/i.test(exe)
        ? original(process.execPath, ['-e', "process.stdin.once('data',()=>{console.log('ready');console.log('cancel');process.stdin.pause()})"], opts)
        : original(exe, args, opts);
      syncBuiltinESMExports();
    `,
    );
    t.after(async () => {
      await Promise.all(clients.map((c) => c.close()));
      if (child.exitCode === null && child.signalCode === null) {
        const done = once(child, 'exit');
        child.kill();
        await done;
      }
      await rm(tmp, { recursive: true, force: true });
    });
    let connected = false;
    for (let i = 0; i < 85 && child.exitCode === null; i++) {
      const probe = createConnection(socket);
      try {
        await once(probe, 'connect');
      } catch {
        await delay(80);
        continue;
      }
      connected = true;
      if (win) {
        const answer = once(probe, 'data');
        probe.write(JSON.stringify({ client: randomUUID(), tool: 'spark_sessions', input: {} }) + '\n');
        const [frame] = await answer;
        assert.match(JSON.parse(frame.toString()).error, /认证失败/);
      }
      probe.destroy();
      break;
    }
    assert.equal(child.exitCode, null, err);
    assert.ok(connected, '未能连接本机 IPC。');
    if (win) assert.equal((await stat(join(dir, 'ipc-access.key'))).size, 64);
    else {
      assert.equal((await stat(dir)).mode & 0o077, 0);
      assert.equal((await stat(socket)).mode & 0o077, 0);
    }
    await Promise.all(
      ['a', 'b'].map(async (name) => {
        const c = new Client({ name, version: '0.1' });
        clients.push(c);
        await c.connect(
          new StdioClientTransport({
            command: process.execPath,
            args: ['--import', pathToFileURL(fixture).href, fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
            env,
          }),
        );
        const ready = (await c.callTool({ name: 'spark_health', arguments: {} })).structuredContent;
        assert.equal(ready.mcpConnected, true);
        assert.equal(ready.workerConnected, true);
        assert.deepEqual(ready.supportedModes, ['api']);
        assert.equal(ready.activeMode, null);
        const noLogin = await c.callTool({ name: 'spark_sessions', arguments: {} });
        assert.ok(noLogin.isError);
        assert.match(noLogin.content[0].text, /spark_open/);
        const open = await c.callTool({ name: 'spark_open', arguments: { area: 'canvas' } });
        assert.equal(open.structuredContent.mode, 'api');
        assert.equal(open.structuredContent.ready, false);
        assert.equal(open.structuredContent.loginRequired, true);
        const after = await c.callTool({ name: 'spark_health', arguments: {} });
        assert.equal(after.structuredContent.activeMode, null);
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
