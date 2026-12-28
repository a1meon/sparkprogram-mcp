import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { updateInstallation } from '../src/update.mjs';

const git = async (cwd, ...args) =>
  (await promisify(execFile)('git', args, { cwd, windowsHide: true })).stdout.trim();
const source = 'https://github.com/a1meon/sparkprogram-mcp.git';
const yes = { confirmUpdate: true };
async function repo(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-update-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }));
  const local = join(dir, '安装 目录'),
    remote = join(dir, 'mirror');
  const commit = async (v, dependencies = {}) => {
    await writeFile(join(remote, 'package.json'), JSON.stringify({ version: v }));
    await writeFile(
      join(remote, 'package-lock.json'),
      JSON.stringify({ version: v, packages: { '': { version: v }, ...dependencies } }),
    );
    await git(remote, 'add', 'package.json', 'package-lock.json');
    await git(remote, '-c', 'user.name=test', '-c', 'user.email=test@example.org', 'commit', '-m', 'test');
  };
  await git(dir, 'init', '-b', 'main', remote);
  await commit('0.1.0');
  await git(dir, 'clone', remote, local);
  await git(local, 'remote', 'set-url', 'origin', source);
  let fetches = 0,
    verifies = 0;
  const run = async (command, args, cwd) => {
    if (command === process.execPath) {
      assert.deepEqual(args, ['scripts/verify.mjs']);
      verifies++;
      return;
    }
    if (command === 'npm') {
      assert.ok(args.includes('--ignore-scripts'));
      assert.notEqual(cwd, local);
      throw new Error('offline test npm failure');
    }
    assert.equal(command, 'git');
    if (args[0] === 'fetch') {
      assert.equal(args[3], source);
      fetches++;
      args[3] = remote; // real git fetch, using a disposable offline mirror
    }
    return git(cwd, ...args);
  };
  return {
    local,
    remote,
    commit,
    stats: () => [fetches, verifies],
    update: () => updateInstallation(yes, local, run),
  };
}

test('requested update fast-forwards to the fixed main, verifies, then reports up to date', async (t) => {
  const r = await repo(t);
  await r.commit('0.3.0');
  const latest = await r.update();
  assert.equal(latest.commit, await git(r.remote, 'rev-parse', 'HEAD'));
  assert.equal(latest.changed, true);
  assert.equal(latest.verified, true);
  assert.equal((await r.update()).changed, false);
  assert.deepEqual(r.stats(), [2, 2]);
});
test('updater refuses unrelated origins, dirty installs, other branches and missing consent before fetching', async (t) => {
  await assert.rejects(updateInstallation({ confirmUpdate: false }), /明确/);
  const r = await repo(t);
  await git(r.local, 'remote', 'set-url', 'origin', source + '.invalid');
  await assert.rejects(r.update(), /来源/);
  await git(r.local, 'remote', 'set-url', 'origin', source);
  await git(r.local, 'switch', '-c', 'work');
  await assert.rejects(r.update(), /分支/);
  await git(r.local, 'switch', 'main');
  await writeFile(join(r.local, 'package.json'), 'user edit');
  await assert.rejects(r.update(), /修改/);
  assert.equal(await readFile(join(r.local, 'package.json'), 'utf8'), 'user edit');
  assert.deepEqual(r.stats(), [0, 0]);
});
test('interrupted dependency installation leaves the original revision intact', async (t) => {
  const r = await repo(t);
  const old = await git(r.local, 'rev-parse', 'HEAD');
  await r.commit('1.0.0', { 'node_modules/offline-fixture': { version: '1.0.0' } });
  await assert.rejects(r.update(), /offline test npm failure/);
  assert.equal(await git(r.local, 'rev-parse', 'HEAD'), old);
});
