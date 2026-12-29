import spawn from 'cross-spawn';
import { system } from '../src/platform.mjs';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tools } from '../src/tools.mjs';
const read = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')).mcpServers?.sparkprogram;
const lookup = spawn.sync('codex', ['mcp', 'get', 'sparkprogram', '--json'], {
  encoding: 'utf8',
  windowsHide: true,
});
if (lookup.status !== 0) throw new Error('未能读取 Codex 的 sparkprogram 配置。');
const codex = JSON.parse(lookup.stdout);
assert.ok(codex.enabled);
const clients = {
  Codex: codex.transport,
  'Claude Code': read(system.code),
  'Claude Desktop': read(system.desktop),
};
for (const [label, config] of Object.entries(clients)) {
  assert.ok(config?.command, label + ' 未注册');
  const mcp = new Client({ name: 'check-local-settings', version: '1.0' });
  try {
    await mcp.connect(
      new StdioClientTransport({
        command: config.command,
        args: config.args,
        cwd: homedir(),
        env: config.env ?? {},
      }),
    );
    const { tools: found } = await mcp.listTools();
    assert.deepEqual(found.map((t) => t.name).sort(), Object.keys(tools).sort());
    const call = async (name, args) => mcp.callTool({ name, arguments: args });
    const status = await call('spark_health', {});
    assert.equal(status.structuredContent.defaultMode, 'api');
    assert.deepEqual(status.structuredContent.supportedModes, ['api']);
    const args = { prompt: '雨滴从窗玻璃上划过。' };
    if (process.argv[2])
      Object.assign(args, {
        prompt: '参考@{色卡}的颜色',
        references: [{ path: process.argv[2], alias: '色卡' }],
      });
    const plan = await call('spark_plan', args);
    assert.equal(plan.structuredContent?.submitted, false, plan.content[0].text);
    if (process.argv[2]) assert.equal(plan.structuredContent?.prompt, '参考@图片1的颜色');
    const missing = await call('spark_prepare', { prompt: '本地测试' });
    assert.ok(missing.isError && /tag/.test(missing.content[0].text));
    console.log(
      label,
      status.structuredContent.version,
      '| 读取注册配置并启动成功 |',
      found.length,
      '项工具 | 诊断、离线素材计划、未打标签拦截通过',
    );
  } finally {
    await mcp.close();
  }
}
