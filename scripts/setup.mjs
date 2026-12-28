import { fileURLToPath } from 'node:url';
import { readFileSync, realpathSync } from 'node:fs';
import spawn from 'cross-spawn';
import { system, requirePlatform } from '../src/platform.mjs';
import { afterRegistration } from './login-window.mjs';

const node = process.execPath;
const server = fileURLToPath(new URL('../src/server.mjs', import.meta.url));
const entry = { command: node, args: [server] };
const flags = process.argv.slice(2);
const dry = flags.includes('--dry-run');
const skipLogin = flags.includes('--skip-login');
const targets = flags.filter((s) => !['--dry-run', '--skip-login'].includes(s));
const target = targets[0] || 'config';
const choices = ['codex', 'claude-code', 'claude-desktop', 'config'];
function cli(command, args) {
  const r = spawn.sync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 30000 });
  if (r.error?.code === 'ENOENT')
    throw new Error(
      '未找到 ' + command + ' CLI。请安装对应 CLI 或用 node scripts/setup.mjs config 输出手动配置。',
    );
  if (r.error || r.status !== 0)
    throw new Error(command + ' 操作未完成。请检查 CLI 版本、当前权限或同名配置。');
  return r.stdout;
}
function getEntry(client) {
  if (client === 'codex') {
    const result = JSON.parse(cli('codex', ['mcp', 'list', '--json']));
    if (!Array.isArray(result)) throw new Error('无法解析 Codex 配置，已停止。');
    const item = result.find((o) => o.name === 'sparkprogram');
    if (item?.enabled === false) throw new Error('Codex 中已有禁用的同名服务，未更改。');
    return item ? item.transport || {} : undefined;
  }
  try {
    const data = JSON.parse(readFileSync(system.code, 'utf8').replace(/^\uFEFF/, ''));
    return data.mcpServers?.sparkprogram;
  } catch (err) {
    if (err.code === 'ENOENT') return undefined;
    throw new Error('无法读取 Claude Code 的用户级配置，未修改。');
  }
}
function matches(value) {
  try {
    return (
      realpathSync(value.command) === realpathSync(node) &&
      value.args?.length === 1 &&
      realpathSync(value.args[0]) === realpathSync(server)
    );
  } catch {
    return false;
  }
}
async function setup() {
  requirePlatform();
  if (targets.length > 1 || !choices.includes(target))
    throw new Error('一次只能选择一个客户端，可选 ' + choices.join('、'));
  if (dry || target === 'config') {
    if (dry)
      console.log(
        JSON.stringify(
          {
            os: system.name,
            target,
            chrome: system.chrome || null,
            desktop: system.desktop,
            entry,
            changed: false,
          },
          null,
          2,
        ),
      );
    else console.log(JSON.stringify({ mcpServers: { sparkprogram: entry } }, null, 2));
    return;
  }
  // Check the local stdio server before making a persistent client change.
  await import('./verify.mjs');
  if (process.exitCode) throw new Error('自检未通过，未写入配置。');
  if (target === 'claude-desktop') {
    cli(node, [fileURLToPath(new URL('./desktop.mjs', import.meta.url)), node]);
    console.log('已验证 Claude Desktop 配置 ' + system.desktop + '。请完全退出后重开。');
    return;
  }
  const existing = getEntry(target);
  if (existing !== undefined) {
    if (!matches(existing)) throw new Error('已有其他同名服务，未覆盖。请先核对原配置。');
    console.log(target + ' 已注册同一路径，保留原配置。');
    return;
  }
  if (target === 'codex') cli('codex', ['mcp', 'add', 'sparkprogram', '--', node, server]);
  else
    cli('claude', [
      'mcp',
      'add',
      '--scope',
      'user',
      '--transport',
      'stdio',
      'sparkprogram',
      '--',
      node,
      server,
    ]);
  if (!matches(getEntry(target)))
    throw new Error('写入后无法确认启动路径。请检查目标客户端的 sparkprogram 条目。');
  console.log('已注册并核对 ' + target + ' 的 sparkprogram。请新开会话检查工具。');
}
setup()
  .then(async () => {
    if (!dry && target !== 'config' && !skipLogin) await afterRegistration();
  })
  .catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
