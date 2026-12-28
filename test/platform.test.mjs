import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ipcAddress, isLocalPath, platformInfo, system, workerEnvironment } from '../src/platform.mjs';
import { validateFiles, plan } from '../src/domain.mjs';

const windowsHome = String.raw`C:\Users\王 小明`;
const desktopScript = fileURLToPath(new URL('../scripts/desktop.mjs', import.meta.url));
const setup = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
test('Windows maps LocalAppData, roaming settings, Chrome and media paths independently', () => {
  const env = {
    LOCALAPPDATA: 'D:\\我的数据\\Local',
    APPDATA: 'D:\\我的数据\\Roaming',
    ProgramFiles: 'D:\\Program Files',
    'ProgramFiles(x86)': 'D:\\Program Files (x86)',
  };
  const chrome = 'D:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
  const sys = platformInfo('win32', env, windowsHome, (f) => f === chrome);
  assert.equal(sys.chrome, chrome);
  assert.equal(sys.profile, 'D:\\我的数据\\Local\\SparkProgram MCP\\Chrome');
  assert.equal(sys.desktop, 'D:\\我的数据\\Roaming\\Claude\\claude_desktop_config.json');
  assert.equal(sys.download, windowsHome + '\\Downloads\\SparkProgram');
  assert.ok(sys.defaultRoots.includes(windowsHome + '\\Videos'));
  assert.ok(ipcAddress(sys).startsWith('\\\\.\\pipe\\sparkprogram-'));
  assert.notEqual(ipcAddress(sys), ipcAddress({ ...sys, profile: 'D:\\Other' }));
  const custom = platformInfo(
    'win32',
    {
      SPARK_CHROME_PATH: 'E:\\浏览器\\chrome.exe',
      SPARK_UPLOAD_ROOTS: 'C:\\参考图;D:\\脚本 素材',
      SPARK_DOWNLOAD_DIR: 'F:\\下载',
    },
    windowsHome,
    () => true,
  );
  assert.equal(custom.chrome, 'E:\\浏览器\\chrome.exe');
  assert.deepEqual(custom.uploadRoots, ['C:\\参考图', 'D:\\脚本 素材']);
  assert.equal(custom.download, 'F:\\下载');
  const perUser = platformInfo('win32', {}, windowsHome, (p) => p.includes('AppData'));
  assert.equal(perUser.chrome, windowsHome + '\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe');
});
test('macOS keeps old profile, socket, app search and colon separators', () => {
  const mac = platformInfo(
    'darwin',
    { SPARK_UPLOAD_ROOTS: '/data/images:/data/audio' },
    '/Users/test',
    () => true,
  );
  assert.equal(mac.profile, '/Users/test/Library/Application Support/SparkProgram MCP/Chrome');
  assert.equal(mac.desktop, '/Users/test/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(mac.chrome, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  assert.deepEqual(mac.uploadRoots, ['/data/images', '/data/audio']);
  assert.match(ipcAddress(mac), /worker-[a-f0-9]{10}\.sock$/);
  assert.equal(platformInfo('linux', {}, '/home/wsl').supported, false);
});
test('media paths on Windows require a drive and reject shares, device paths and streams', () => {
  for (const p of ['C:\\素材\\IMG.png', 'd:/a b/音频1.wav']) assert.ok(isLocalPath(p, true));
  for (const p of [
    '.\\a.png',
    'Z:a.png',
    '\\a.png',
    '//server/data/a.png',
    '\\\\?\\C:\\a.png',
    'C:\\a.png:hidden.png',
  ])
    assert.equal(isLocalPath(p, true), false);
});
test('worker gets native Windows environment without unrelated secrets', () => {
  const env = {
    SystemRoot: 'C:\\Windows',
    USERPROFILE: windowsHome,
    Path: 'C:\\Apps',
    LOCALAPPDATA: 'D:\\Local',
    ProgramFiles: 'C:\\Program Files',
    TEMP: 'C:\\Tmp',
    SPARK_CHROME_PATH: 'D:\\chrome.exe',
  };
  assert.deepEqual(workerEnvironment({ ...env, OTHER_SECRET: 'test', NODE_OPTIONS: 'blocked' }), env);
});
test('native file verification supports non-ASCII directories and spaces', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), '素材 A-'));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const path = join(tmp, '第一场 01.png');
  await writeFile(path, Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex'));
  const files = await validateFiles(plan('参考@{第一场}', [{ path, alias: '第一场' }]).files, [tmp]);
  assert.equal(files[0].label, '图片1');
});
test('setup reports native system and produces JSON with absolute executable and script paths', () => {
  const out = (...args) =>
    JSON.parse(execFileSync(process.execPath, [setup, ...args], { encoding: 'utf8', cwd: tmpdir() }));
  const preview = out('codex', '--dry-run');
  assert.equal(preview.os, system.name);
  assert.equal(preview.changed, false);
  assert.deepEqual(out('config').mcpServers.sparkprogram, { command: process.execPath, args: [server] });
  assert.notEqual(spawnSync(process.execPath, [setup, 'codex', 'claude-code']).status, 0);
});
test('Claude Desktop merges BOM JSON in isolated native profile, refusing a conflicting path', async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), 'MCP 用户 '));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const env = { ...process.env, USERPROFILE: tmp, HOME: tmp, APPDATA: join(tmp, 'Roaming') };
  const path = platformInfo(process.platform, env, tmp).desktop;
  await mkdir(dirname(path), { recursive: true });
  const before = { theme: 'dark', mcpServers: { existing: { command: 'keep' } } };
  await writeFile(path, '\ufeff' + JSON.stringify(before));
  const run = () => execFileSync(process.execPath, [desktopScript], { env, encoding: 'utf8', cwd: tmpdir() });
  run();
  run();
  const actual = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual(actual, {
    ...before,
    mcpServers: { ...before.mcpServers, sparkprogram: { command: process.execPath, args: [server] } },
  });
  actual.mcpServers.sparkprogram.command = 'existing-node';
  const conflict = JSON.stringify(actual);
  await writeFile(path, conflict);
  assert.notEqual(spawnSync(process.execPath, [desktopScript], { env }).status, 0);
  assert.equal(await readFile(path, 'utf8'), conflict);
});
