// Installation for Codex and Claude Code, with a stand-in for their commands.
// The real configuration of this computer is never read or changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const command = `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const [, , name, codex, claude, ...args] = process.argv;
const at = args.indexOf('--'), [command, ...rest] = args.slice(at + 1);
const read = (f) => (existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : undefined);
if (name === 'codex' && args[1] === 'list') console.log(JSON.stringify(read(codex) ?? []));
else if (name === 'codex' && args[1] === 'add') writeFileSync(codex, JSON.stringify([{ name: args[2], enabled: true, transport: { type: 'stdio', command, args: rest } }]));
else if (name === 'claude' && args[1] === 'add') writeFileSync(claude, JSON.stringify({ mcpServers: { [args[at - 1]]: { type: 'stdio', command, args: rest } } }));
else process.exit(3);
`;

for (const [target, name] of [['codex', 'codex'], ['claude-code', 'claude']])
  test('the installer registers ' + target + ' once and never replaces another entry', { timeout: 60000 }, async (t) => {
    const home = await mkdtemp(join(tmpdir(), 'spark-setup-'));
    t.after(() => rm(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
    const bin = join(home, 'bin'),
      fake = join(home, 'fake.mjs'),
      saved = { codex: join(home, 'codex.json'), claude: join(home, '.claude.json') };
    await mkdir(bin);
    await writeFile(fake, command);
    const line = [process.execPath, fake, name, saved.codex, saved.claude].map((s) => '"' + s + '"').join(' ');
    if (process.platform === 'win32') await writeFile(join(bin, name + '.cmd'), '@' + line + ' %*\r\n');
    else {
      await writeFile(join(bin, name), '#!/bin/sh\nexec ' + line + ' "$@"\n');
      await chmod(join(bin, name), 0o755);
    }
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local') };
    const path = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
    env[path] = bin + delimiter + env[path];
    const run = () => promisify(execFile)(process.execPath, [script, target, '--skip-login'], { env, windowsHide: true });
    assert.match((await run()).stdout, /已注册并核对/);
    const text = await readFile(saved[name], 'utf8');
    const entry = name === 'codex' ? JSON.parse(text)[0].transport : JSON.parse(text).mcpServers.sparkprogram;
    assert.deepEqual([entry.command, entry.args], [process.execPath, [server]]);
    assert.match((await run()).stdout, /保留原配置/);
    const other = text.replaceAll('server.mjs', 'other.mjs');
    await writeFile(saved[name], other);
    await assert.rejects(run(), /同名服务/);
    assert.equal(await readFile(saved[name], 'utf8'), other);
  });
