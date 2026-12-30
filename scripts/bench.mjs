// Offline benchmark. Mock network and an isolated home directory only: it never
// signs in, contacts SparkAI or submits a paid generation.
//   node scripts/bench.mjs [--root <checkout>] [--json <file>] [--latency 40]
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { performance } from 'node:perf_hooks';
import { createRequire } from 'node:module';

const flag = (name, fallback) => {
  const i = process.argv.indexOf('--' + name);
  return i < 0 ? fallback : process.argv[i + 1];
};
const root = resolve(flag('root', fileURLToPath(new URL('../', import.meta.url))));
const latency = Number(flag('latency', 40));
const home = await mkdtemp(join(tmpdir(), 'spark-bench-'));
process.env.HOME = process.env.USERPROFILE = home;
process.env.APPDATA = process.env.LOCALAPPDATA = home;
const load = (file) => import(pathToFileURL(join(root, file)).href);

// Exact o200k counts when a tokenizer is available, otherwise a rough estimate.
let tokens = (s) => Math.round([...s].reduce((n, c) => n + (c > '\u2e80' ? 0.8 : 0.27), 0));
let tokenizer = 'estimate';
if (process.env.SPARK_BENCH_TOKENIZER) {
  const { getEncoding } = createRequire(join(process.env.SPARK_BENCH_TOKENIZER, 'x.js'))('js-tiktoken');
  const encoding = getEncoding('o200k_base');
  tokens = (s) => encoding.encode(s).length;
  tokenizer = 'o200k_base';
}
const size = (value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? null);
  return { chars: text.length, tokens: tokens(text) };
};
const pct = (list, p) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))];
const spread = (list) => ({ p50: +pct(list, 0.5).toFixed(1), p95: +pct(list, 0.95).toFixed(1) });
const report = { root, tokenizer, latency };

// 1. What a client receives at registration, plus process start-up.
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = await import('@modelcontextprotocol/sdk/client/stdio.js');
async function connect() {
  const client = new Client({ name: 'bench', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [join(root, 'src/server.mjs')],
      env: { ...process.env, HOME: home },
    }),
  );
  return client;
}
{
  const start = [],
    list = [],
    call = [];
  let found, instructions;
  for (let i = 0; i < 16; i++) {
    const t0 = performance.now();
    const client = await connect();
    const t1 = performance.now();
    ({ tools: found } = await client.listTools());
    const t2 = performance.now();
    await client.callTool({ name: 'spark_plan', arguments: { prompt: '海浪' } });
    const t3 = performance.now();
    if (i) start.push(t1 - t0), list.push(t2 - t1), call.push(t3 - t2);
    else report.firstStartMs = +(t1 - t0).toFixed(1);
    instructions = client.getInstructions();
    await client.close();
  }
  report.start = { connectMs: spread(start), listToolsMs: spread(list), firstLocalCallMs: spread(call) };
  const visible = found.filter((t) => !t._meta?.ui?.visibility || t._meta.ui.visibility.includes('model'));
  const describe = (items) =>
    size(items.map((t) => ({ name: t.name, description: t.description, parameters: t.inputSchema })));
  const usual = ['spark_check', 'spark_prepare', 'spark_submit', 'spark_delivery', 'spark_tags', 'spark_new_session'];
  report.definitions = {
    tools: found.length,
    modelVisibleTools: visible.length,
    instructions: size(instructions),
    descriptions: size(found.map((t) => t.description).join('')),
    schemas: size(found.map((t) => JSON.stringify(t.inputSchema)).join('')),
    allRegistered: describe(found),
    allModelVisible: describe(visible),
    generationToolsOnDemand: describe(found.filter((t) => usual.includes(t.name))),
  };
  report.perTool = Object.fromEntries(
    found.map((t) => [t.name, { description: t.description.length, schema: JSON.stringify(t.inputSchema).length }]),
  );
}

// 2. Workflows against a synthetic account. Every request costs `latency` ms.
const prompt =
  '示例短剧 第2集。\n' +
  Array.from({ length: 6 }, (_, i) => `镜头${i + 1}｜${i * 2}-${i * 2 + 2}秒｜中景，` + '人物缓步走过长廊，光线从左侧窗户落下。'.repeat(8)).join('\n');
const T = '/sys/v1/ai/';
let http, submitted, polls;
const tasks = Array.from({ length: 90 }, (_, i) => ({
  taskId: String(9000 - i),
  conversationId: '1',
  status: 'succeeded',
  model: 'Seedance2.6',
  promptText: prompt,
  duration: 12,
  ratio: '16:9',
  resolution: '720p',
  materialsJson: '[{"type":"text"},{"type":"image_url"}]',
  ossVideoObjectKey: 'users/1/' + i + '.mp4',
}));
const nodes = Array.from({ length: 60 }, (_, i) => ({
  id: 'n_' + String(i).padStart(8, '0'),
  type: 'videoAI',
  position: { x: i * 526.5, y: (i % 5) * 312.25 },
  data: { kind: 'video', source: 'ai_generated', name: '片段 ' + i, status: 'idle', prompt: '', references: [] },
}));
const edges = nodes.slice(1).map((n, i) => ({ id: 'e_' + nodes[i].id + '_' + n.id + '_a1b2c3d4', type: 'default', source: nodes[i].id, target: n.id }));
let canvas;
let sessions;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
globalThis.fetch = async (url, { method, body }) => {
  const path = url.pathname;
  http.push(method + ' ' + path);
  await wait(latency);
  const ok = (result) => Response.json({ status: 200, result });
  if (method === 'POST' && path === T + 'conversation') {
    sessions.unshift({ id: '77', title: JSON.parse(body).title, tags: [{ id: '12' }] });
    return ok('77');
  }
  if (method === 'POST' && path === T + 'video-generation/task') {
    submitted++;
    return ok({ taskId: '9999' });
  }
  if (method === 'PUT' && path === '/sys/v1/canvases/3') {
    canvas = { ...canvas, version: canvas.version + 1, data: JSON.parse(body).data };
    return ok({ version: canvas.version });
  }
  if (method !== 'GET') throw Error('unexpected ' + method + ' ' + path);
  if (path === T + 'conversation/page') return ok(sessions);
  if (path === T + 'conversation-tag/enabled-list')
    return ok(
      [{ id: '11', name: '示例短剧', children: [{ id: '12', name: '第2集' }] }].concat(
        Array.from({ length: 24 }, (_, i) => ({ id: String(200 + i), name: '项目' + i, children: [] })),
      ),
    );
  if (path === '/sys/v1/module/user/list')
    return ok(['seedance_25', 'seedance_26', 'seedance_26_fast', '1080p_permission'].map((moduleCode) => ({ moduleCode })));
  if (path === '/sys/v1/space/config/seedance-model-list')
    return ok([1, 2, 3, 4, 5].map((modelType) => ({ modelType, modelTypeLabel: 'Seedance 型号' + modelType, endpointId: 'ep-' + modelType })));
  if (path.startsWith(T + 'conversation/')) {
    const cursor = Number(url.searchParams.get('cursor') || 1);
    return ok({ id: path.split('/').at(-1), title: sessions.find((s) => s.id === path.split('/').at(-1))?.title, generationTaskPage: { pages: 5, records: tasks.slice((cursor - 1) * 20, cursor * 20) } });
  }
  if (path === T + 'video-generation/task/9999') {
    polls++;
    const ready = polls > 2;
    return ok({ taskId: '9999', conversationId: sessions[0].id, status: ready ? 'succeeded' : 'running', ...(ready ? { videoPlayUrl: 'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/users/1/new.mp4?Expires=9999999999&OSSAccessKeyId=x&Signature=y' } : {}) });
  }
  if (path.startsWith(T + 'video-generation/task/')) {
    const task = tasks.find((t) => t.taskId === path.split('/').at(-1));
    return ok({ ...task, promptText: undefined });
  }
  if (path === '/sys/v1/canvas/projects') return ok([{ id: '2', name: '画布项目', ipId: '12', ipName: '第2集', ipParentName: '示例短剧' }]);
  if (path === '/sys/v1/canvas/projects/2/canvases') return ok([{ id: '3', name: '画布1' }]);
  if (path === '/sys/v1/canvases/3') return ok(canvas);
  throw Error('unexpected ' + path);
};
const { Runtime } = await load('src/runtime.mjs');
const { toolResponse, firstDelivery } = await load('src/delivery.mjs');
const { present = (tool, input, result) => result } = await load('src/present.mjs').catch(() => ({}));
const credentials = { token: 'bench-only', uid: '123', spaceId: '42' };
const capabilities = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
const tag = { primary: '示例短剧', secondary: '第2集' };
const optimized = await load('src/present.mjs').then(() => true, () => false);
const { ReceiptStore } = await load('src/receipts.mjs').catch(() => ({}));
const { system } = await load('src/platform.mjs');
await mkdir(system.dir, { recursive: true, mode: 0o700 });

async function workflow(name, script, repeat = 5) {
  const times = [];
  let row;
  for (let i = 0; i < repeat; i++) {
    http = [];
    submitted = polls = 0;
    canvas = { id: '3', projectId: '2', name: '画布1', version: 1, data: structuredClone({ nodes, edges }) };
    sessions = [{ id: '1', title: '样片', tags: [{ id: '12' }] }].concat(
      Array.from({ length: 60 }, (_, n) => ({ id: String(100 + n), title: '历史会话 ' + n, tags: [] })),
    );
    const runtime = new Runtime({
      read: async () => ({ ...credentials }),
      ...(ReceiptStore ? { receipts: new ReceiptStore() } : {}),
    });
    const client = '00000000-0000-4000-8000-00000000000' + i;
    let calls = 0,
      chars = 0,
      used = 0;
    const call = async (tool, input = {}) => {
      calls++;
      let result = await runtime.call(client, tool, input);
      if (tool === 'spark_submit') result = await firstDelivery(result, (a) => runtime.call(client, 'spark_delivery', a));
      const { structuredContent } = toolResponse(present(tool, input, result), { capabilities, tool });
      const s = size(structuredContent);
      chars += s.chars;
      used += s.tokens;
      return result;
    };
    const setup = script.setup && (await script.setup(call));
    http = [];
    calls = chars = used = 0;
    const t0 = performance.now();
    await script.run(call, setup);
    times.push(performance.now() - t0);
    row = { mcpCalls: calls, httpRequests: http.length, returnedChars: chars, returnedTokens: used, submitted };
  }
  (report.workflows ??= {})[name] = { ...row, ms: spread(times) };
}
const video = { model: 'Seedance 型号4', ratio: '16:9', resolution: '720p', suggestedDuration: 12 };
const deliver = async (call, { deliveryId }) => {
  while (!(await call('spark_delivery', { deliveryId })).done);
};
// The user agrees between these two steps.
const agreed = async (call, input) => {
  const { checkId, ...result } = await call('spark_check', input);
  return checkId ? call('spark_prepare', { checkId }) : result;
};
const hasCheck = 'spark_check' in (await load('src/tools.mjs')).tools;
const ready = (call, input) => (hasCheck ? agreed(call, input) : call('spark_prepare', input));
await workflow('新会话到成片（首段）', {
  run: async (call) => {
    let draft;
    if (optimized)
      draft = await ready(call, { newSession: '新片段', prompt, paragraphId: 'SD-AAAAA1', ...video });
    else {
      const known = await call('spark_tags', { script: prompt.slice(0, 40) });
      await call('spark_new_session', { title: '新片段', tag: known.tag });
      draft = await ready(call, { tag: known.tag, session: '新片段', prompt, paragraphId: 'SD-AAAAA1', ...video });
    }
    await deliver(call, await call('spark_submit', { ticket: draft.ticket, tag: draft.tag.primary ? { primary: draft.tag.primary, secondary: draft.tag.secondary } : tag, confirmSpend: true }));
  },
}, 3);
await workflow('同段修改并重新生成', {
  setup: (call) => ready(call, { tag, session: '样片', prompt, paragraphId: 'SD-AAAAA1', ...video }),
  run: async (call) => {
    const draft = await ready(call, { session: '样片', prompt: prompt + '雨停。', paragraphId: 'SD-AAAAA2', supersedes: 'SD-AAAAA1', replace: true, ...video });
    await deliver(call, await call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true }));
  },
}, 3);
await workflow('连续 5 次查较早任务的进度', {
  setup: (call) => call('spark_sessions'),
  run: async (call) => {
    for (let i = 0; i < 5; i++) await call('spark_task', { id: '8930' });
  },
});
await workflow('列出最近 10 条生成记录', { setup: (call) => call('spark_sessions'), run: (call) => call('spark_tasks') });
await workflow('查询模型与参数（两次）', {
  run: async (call) => {
    await call('spark_controls');
    await call('spark_controls');
  },
});
await workflow('列出会话并切换', {
  run: async (call) => {
    await call('spark_sessions');
    await call('spark_switch_session', { name: '样片' });
  },
});
await workflow('查看 60 节点画布再看一个节点', {
  run: async (call) => {
    await call('spark_canvas_graph', { project: '画布项目', board: '画布1' });
    await call('spark_canvas_node', { project: '画布项目', board: '画布1', nodeId: nodes[3].id });
  },
});
await workflow('准备画布视频节点', {
  run: async (call) => {
    // The original release refuses this tool until spark_open has been called.
    if (!optimized) await call('spark_open', { area: 'canvas' });
    await call('spark_canvas_prepare', { project: '画布项目', board: '画布1', nodeId: nodes[3].id, tag, prompt, ...video });
  },
});

// 3. Tool calls spent waiting for a five-minute render with the default wait.
const { tools } = await load('src/tools.mjs');
const waitSeconds = tools.spark_delivery.schema.parse({ deliveryId: crypto.randomUUID() }).waitSeconds;
report.waiting = { defaultWaitSeconds: waitSeconds, callsForFiveMinuteRender: Math.ceil(300 / waitSeconds) };

await rm(home, { recursive: true, force: true });
const output = JSON.stringify(report, null, 2);
if (flag('json')) await writeFile(flag('json'), output);
const { perTool, ...summary } = report;
console.log(JSON.stringify(summary, null, 1));
process.exit(0);
