import { system } from '../src/platform.mjs';
// Smoke-test this checkout without opening a browser or accessing any site account.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { tools } from '../src/tools.mjs';

const client = new Client({ name: 'sparkprogram-verify', version: '1.0.0' });
try {
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) => /^SPARK_|^PROGRAMFILES|^PROGRAMW6432$/i.test(k)),
      ),
    }),
  );
  const { tools: found } = await client.listTools();
  assert.deepEqual(found.map((tool) => tool.name).sort(), Object.keys(tools).sort());
  const status = await client.callTool({ name: 'spark_health', arguments: {} });
  assert.equal(status.structuredContent?.tools, found.length, 'spark_health 未能确认工具数量');
  console.log('MCP stdio 握手成功，已发现 ' + found.length + ' 个工具，spark_health 已通过。');
  assert.equal(status.structuredContent.platform, process.platform);
  assert.equal(status.structuredContent.chromeInstalled, Boolean(system.chrome));
  assert.equal(status.structuredContent.defaultMode, 'api');
  console.log('检测到 ' + system.name + ' (' + process.arch + ')，默认直连接口，Chrome 可选。');
} finally {
  await client.close();
}
