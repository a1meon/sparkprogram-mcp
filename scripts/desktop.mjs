import { system, requirePlatform } from '../src/platform.mjs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile, lstat } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

requirePlatform();
const path = system.desktop;
const entry = {
  command: process.argv[2] || process.execPath,
  args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
};
if (!existsSync(entry.command) || !existsSync(entry.args[0])) throw Error('Node 或服务文件不存在。');
await mkdir(dirname(path), { recursive: true });
if (existsSync(path) && !(await lstat(path)).isFile()) throw Error('Claude 配置路径异常。');
const before = existsSync(path) ? await readFile(path, 'utf8') : '{}';
const next = JSON.parse(before.replace(/^\uFEFF/, ''));
if (!next || typeof next !== 'object' || Array.isArray(next))
  throw Error('Claude Desktop 配置必须是 JSON 对象。');
next.mcpServers ??= {};
if (typeof next.mcpServers !== 'object' || Array.isArray(next.mcpServers))
  throw Error('mcpServers 结构异常。');
if (Object.hasOwn(next.mcpServers, 'sparkprogram') && !isDeepStrictEqual(next.mcpServers.sparkprogram, entry))
  throw Error('发现同名的其他服务，未覆盖。');
next.mcpServers.sparkprogram = entry;
const tmp = path + '.' + randomUUID() + '.tmp';
if ((existsSync(path) ? await readFile(path, 'utf8') : '{}') !== before)
  throw Error('配置在操作期间已变动，请重试。');
await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
await rename(tmp, path);
if (!isDeepStrictEqual(JSON.parse(await readFile(path, 'utf8')), next)) throw Error('写入后回读异常。');
console.log('Claude Desktop 配置已回读，sparkprogram 入口有效，其他字段保留。');
