import spawn from 'cross-spawn';
import { readFile, realpath, open, unlink, mkdtemp, writeFile, rename, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { check, projectDir } from './domain.mjs';
import { version } from './platform.mjs';

const upstream =
  /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)a1meon\/sparkprogram-mcp(?:\.git)?\/?$/i;
function run(command, args, cwd) {
  return new Promise((accept, reject) => {
    const task = spawn(command, args, {
      cwd,
      windowsHide: true,
      timeout: 120000,
      stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
    let output = '';
    task.stdout?.setEncoding('utf8');
    task.stdout?.on('data', (chunk) => {
      output += chunk;
    });
    task.once('error', () => reject(new Error('无法运行 ' + command + '，请检查本机安装及客户端 PATH。')));
    task.once('close', (code) =>
      code === 0
        ? accept(output.trim())
        : reject(
            new Error(
              command === 'git'
                ? 'Git 更新未完成，请检查网络、仓库权限或本地分支，不要强制覆盖。'
                : '依赖安装或 MCP 自检失败，请修复后重新运行更新。',
            ),
          ),
    );
  });
}

function dependencies(raw) {
  const lock = JSON.parse(raw);
  delete lock.version;
  if (lock.packages?.['']) delete lock.packages[''].version;
  return JSON.stringify(lock);
}

// Only this installation, its fixed upstream and main. No user-supplied shell arguments.
export async function updateInstallation({ confirmUpdate }, root = projectDir, exec = run) {
  check(confirmUpdate === true, '请先获得用户明确的更新请求。');
  const git = (...args) => exec('git', args, root);
  check(
    (await realpath(await git('rev-parse', '--show-toplevel'))) === (await realpath(root)),
    '请在独立的 Git 安装目录中更新。',
  );
  const guard = async () => {
    check(
      upstream.test(await git('remote', 'get-url', 'origin')),
      '来源不是 a1meon/sparkprogram-mcp，未更新。',
    );
    check((await git('branch', '--show-current')) === 'main', '当前分支不是 main，未更新。');
    check(!(await git('status', '--porcelain')), '本地有未提交的修改，已停止更新，不会覆盖。');
  };
  await guard();
  const gitDir = await git('rev-parse', '--absolute-git-dir');
  const lockPath = join(gitDir, 'sparkprogram-update.lock');
  const lock = await open(lockPath, 'wx').catch(() => {
    throw new Error('无法取得更新锁，请检查是否有其他客户端正在更新。');
  });
  let staging;
  try {
    const previous = await git('rev-parse', 'HEAD');
    await git(
      'fetch',
      '--no-tags',
      '--no-recurse-submodules',
      'https://github.com/a1meon/sparkprogram-mcp.git',
      'refs/heads/main:refs/remotes/origin/main',
    );
    const commit = await git('rev-parse', 'refs/remotes/origin/main');
    check(/^[a-f0-9]{40,64}$/.test(commit), '远端版本无效。');
    check((await git('merge-base', previous, commit)) === previous, '本地有独立提交，不能快进更新。');
    const read = (file) => readFile(resolve(root, file), 'utf8');
    const changed = previous !== commit;
    const newLock = changed && (await git('show', commit + ':package-lock.json'));
    if (changed && dependencies(await read('package-lock.json')) !== dependencies(newLock)) {
      // A network or npm failure must not erase the running installation's node_modules.
      staging = await mkdtemp(join(gitDir, 'spark-deps-'));
      await writeFile(join(staging, 'package-lock.json'), newLock);
      await writeFile(join(staging, 'package.json'), await git('show', commit + ':package.json'));
      await exec('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], staging);
    }
    await guard();
    check((await git('rev-parse', 'HEAD')) === previous, '更新期间本地版本变化，已停止。');
    const live = join(root, 'node_modules');
    let backup;
    if (staging) {
      const old = join(staging, 'previous');
      await rename(live, old);
      backup = old;
    }
    let swapped = false;
    try {
      if (staging) {
        await rename(join(staging, 'node_modules'), live);
        swapped = true;
      }
      if (changed) await git('merge', '--ff-only', '--no-edit', commit);
    } catch (err) {
      if (backup) {
        const saved = staging;
        staging = null; // keep backup if restoration fails
        if (swapped) await rename(live, join(saved, 'node_modules'));
        await rename(backup, live);
        staging = saved;
      }
      throw err;
    }
    check((await git('rev-parse', 'HEAD')) === commit, '本地版本与远端不一致，请核对。');
    await exec(process.execPath, ['scripts/verify.mjs'], root);
    const installed = JSON.parse(await read('package.json')).version;
    if (changed) {
      const marker = join(gitDir, 'sparkprogram-verified.json');
      const temp = marker + '.tmp';
      await writeFile(temp, JSON.stringify({ commit, version: installed }), { mode: 0o600 });
      await rename(temp, marker);
    }
    return {
      changed,
      commit,
      version: installed,
      verified: true,
      restartRequired: changed || installed !== version,
      message:
        changed || installed !== version
          ? '已更新并自检通过。若当前连接不支持自动重载，请重新连接一次 SparkProgram MCP。'
          : '已是 GitHub main 最新版，自检通过。',
    };
  } finally {
    await lock.close();
    await unlink(lockPath);
    if (staging) await rm(staging, { recursive: true, force: true, maxRetries: 4 });
  }
}
