import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import { tools } from '../src/tools.mjs';

test('SDK client initializes over stdio and discovers declared tools', async (t) => {
  const client = new Client({ name: 'local-test', version: '1' });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL('../src/server.mjs', import.meta.url))],
    cwd: tmpdir(),
  });
  await client.connect(transport);
  t.after(() => client.close());
  // One version everywhere: what clients see, the lock file and the documents.
  const file = (name) => readFile(new URL('../' + name, import.meta.url), 'utf8');
  const { version } = JSON.parse(await file('package.json'));
  const lock = JSON.parse(await file('package-lock.json'));
  const [, documented] = /SparkProgram MCP (\d+\.\d+\.\d+)/.exec(await file('docs/requests.md'));
  assert.deepEqual([client.getServerVersion().version, lock.version, lock.packages[''].version, documented], Array(4).fill(version));
  const list = await client.listTools();
  assert.deepEqual(list.tools.map((t) => t.name).sort(), Object.keys(tools).sort());
  assert.match(client.getInstructions(), /标签/);
  assert.match(client.getInstructions(), /spark_delivery/);
  assert.match(client.getInstructions(), /needs_parameters/);
  assert.match(client.getInstructions(), /spark_update/);
  assert.match(client.getInstructions(), /spark_spend.*火山引擎.*不要向用户询问每百万 token 单价/);
  assert.match(list.tools.find((t) => t.name === 'spark_spend').description, /火山引擎.*不要向用户询问每百万 token 单价/);
  assert.match(client.getInstructions(), /suggestedDuration/);
  assert.match(client.getInstructions(), /spark_paragraph/);
  for (const name of ['spark_check', 'spark_canvas_prepare']) {
    const input = list.tools.find((t) => t.name === name).inputSchema;
    assert.ok(input.properties.suggestedDuration && input.properties.paragraphId);
    assert.ok(!input.required.includes('capability'));
    assert.match(input.properties.capability.description, /全能参考/);
  }
  const app = list.tools.find((x) => x.name === 'spark_submit')._meta.ui;
  const wait = list.tools.find((x) => x.name === 'spark_delivery');
  assert.ok(!wait._meta?.ui?.resourceUri);
  assert.equal(wait.annotations.readOnlyHint, true);
  for (const t of list.tools.filter((x) => x.name.startsWith('spark_cut_'))) {
    assert.deepEqual(t._meta.ui.visibility, ['app']);
    assert.equal(t._meta.ui.resourceUri, undefined);
  }
  assert.deepEqual(list.tools.find((t) => t.name === 'spark_replay')._meta.ui, app);
  assert.deepEqual(list.tools.find((t) => t.name === 'spark_paragraph')._meta.ui, app);
  assert.equal(app.resourceUri, 'ui://sparkprogram/player-v18.html');
  for (const name of ['spark_download', 'spark_canvas_download', 'spark_asset_download']) {
    const item = list.tools.find((t) => t.name === name);
    assert.ok(item.inputSchema.required.includes('confirmDownload'));
    assert.equal(item._meta?.ui, undefined);
  }
  assert.match(client.getInstructions(), /专属播放器/);
  assert.match(client.getInstructions(), /最近一次实际生成/);
  assert.match(client.getInstructions(), /confirmDownload/);
  assert.deepEqual(list.tools.find((t) => t.name === 'spark_asset')._meta.ui, app);
  const [view] = (await client.readResource({ uri: app.resourceUri })).contents;
  assert.equal(view.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(view._meta.ui.csp.resourceDomains, [
    'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com',
  ]);
  assert.match(view.text, /<video\b/);
  for (const uri of [
    'ui://sparkprogram/player-v17.html',
    'ui://sparkprogram/player-v16.html',
    'ui://sparkprogram/player-v15.html',
    'ui://sparkprogram/player.html',
    'ui://sparkprogram/player-v2.html',
    'ui://sparkprogram/player-v3.html',
    'ui://sparkprogram/player-v4.html',
    'ui://sparkprogram/player-v5.html',
    'ui://sparkprogram/player-v6.html',
    'ui://sparkprogram/player-v7.html',
    'ui://sparkprogram/player-v8.html',
    'ui://sparkprogram/player-v9.html',
    'ui://sparkprogram/player-v10.html',
    'ui://sparkprogram/player-v13.html',
    'ui://sparkprogram/player-v12.html',
    'ui://sparkprogram/player-v11.html',
  ]) {
    const [older] = (await client.readResource({ uri })).contents;
    assert.equal(older.uri, uri);
    assert.equal(older.text, view.text);
  }
  assert.doesNotMatch(view.text, /OSSAccessKeyId=|Signature=/);
  assert.equal(
    list.tools.find((x) => x.name === 'spark_submit').inputSchema.properties.deliveryMode.default,
    'online',
  );
  for (const args of [{}, { confirmUpdate: false }]) {
    const denied = await client.callTool({ name: 'spark_update', arguments: args });
    assert.ok(denied.isError);
    assert.match(denied.content[0].text, /confirmUpdate/);
  }
  for (const n of [
    'spark_new_session',
    'spark_review',
    'spark_check',
    'spark_canvas_prepare',
    'spark_submit',
    'spark_bind',
    'spark_canvas_add_node',
    'spark_canvas_connect',
  ]) {
    const spec = list.tools.find((x) => x.name === n);
    assert.equal(
      spec.inputSchema.required.includes('tag'),
      !['spark_check', 'spark_canvas_prepare'].includes(n),
      n,
    );
    assert.ok(spec.inputSchema.properties.tag.required.includes('primary'), n);
  }
  // Checking is read-only. Uploading stays a write that hosts may review.
  const spec = (n) => list.tools.find((x) => x.name === n);
  assert.equal(spec('spark_check').annotations.readOnlyHint, true);
  assert.equal(spec('spark_prepare').annotations.readOnlyHint, false);
  assert.equal(spec('spark_prepare').annotations.destructiveHint, true);
  assert.deepEqual(Object.keys(spec('spark_prepare').inputSchema.properties), ['checkId', 'references']);
  const status = await client.callTool({ name: 'spark_health', arguments: {} });
  assert.equal(status.structuredContent.tools, Object.keys(tools).length);
  assert.equal(status.structuredContent.videoDisplay, 'unavailable');
  assert.deepEqual(status.structuredContent.supportedModes, ['api']);
  const blocked = await client.callTool({ name: 'spark_open', arguments: { mode: 'browser' } });
  assert.ok(blocked.isError);
  assert.match(blocked.content[0].text, /api/);
  const draft = await client.callTool({ name: 'spark_plan', arguments: { prompt: '海浪轻轻拍打沙滩。' } });
  assert.equal(draft.structuredContent.uploaded, false);
  assert.equal(draft.structuredContent.submitted, false);
  const bad = await client.callTool({ name: 'spark_plan', arguments: { prompt: '参考@图片1' } });
  assert.equal(bad.isError, true);
  for (const [name, args] of [
    ['spark_prepare', { prompt: 'hello' }],
    ['spark_new_session', { title: 'untagged' }],
    ['spark_canvas_prepare', { project: 'p', board: 'b', nodeId: 'n', prompt: 'x' }],
    [
      'spark_submit',
      { tag: { primary: 'p' }, ticket: '00000000-0000-4000-a000-000000000000', confirmSpend: false },
    ],
  ]) {
    const res = await client.callTool({ name, arguments: args });
    assert.equal(res.isError, true);
    if (name !== 'spark_submit') assert.match(res.content[0].text, /这次选哪个项目标签/);
    else assert.match(res.content[0].text, /confirmSpend/);
  }
});
