import { test } from 'node:test';
import assert from 'node:assert/strict';
import { authenticate, SparkHTTP, parseJSON, unwrap } from '../src/http.mjs';
import { ApiRuntime } from '../src/api.mjs';
import { Runtime } from '../src/runtime.mjs';
import { Deliveries } from '../src/delivery.mjs';
import { objectKey } from '../src/api-media.mjs';
import { mediaOrigin } from '../src/playback.mjs';
import { selectVideo, videoRequest, models } from '../src/api-models.mjs';
import { tools } from '../src/tools.mjs';
import { tmpdir } from 'node:os';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { toolResponse } from '../src/delivery.mjs';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const credentials = { token: 'test-only', uid: '123', spaceId: '42' };

test('the default API path does not initialize browser automation', () => {
  const require = createRequire(import.meta.url);
  assert.equal(
    Object.keys(require.cache).some((p) => p.includes('playwright-core')),
    false,
  );
});

test('logged-in model query can start directly without first listing unrelated conversations', async (t) => {
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push([options.method, url.pathname]);
    const result = url.pathname.endsWith('seedance-model-list')
      ? [{ endpointId: 'a', modelType: 1, modelTypeLabel: 'test' }]
      : [];
    return Response.json({ status: 200, result });
  });
  const runtime = new Runtime({ read: async () => credentials });
  const data = await runtime.call('test', 'spark_controls', {});
  assert.deepEqual(data.choices.model, ['test']);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(([method, path]) => method === 'GET' && !path.includes('conversation')));
});

test('a new session can connect directly but still validates the exact label before and after creation', async (t) => {
  const calls = [];
  let made = false;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const route = opts.method + ' ' + url.pathname;
    calls.push(route);
    let result;
    if (route === 'GET ' + conv + '-tag/enabled-list')
      result = [{ id: '11', name: tag.primary, children: [{ id: '12', name: tag.secondary }] }];
    if (route === 'POST ' + conv) {
      assert.deepEqual(JSON.parse(opts.body).tagIds, ['12']);
      result = '77';
      made = true;
    }
    if (route === 'GET ' + conv + '/page') result = made ? [{ id: '77', title: '样片', tags: [{ id: '12' }] }] : [];
    return Response.json({ status: 200, result });
  });
  const runtime = new Runtime({ read: async () => credentials });
  const res = await runtime.call('test', 'spark_new_session', { title: '样片', tag });
  assert.equal(res.tag.secondary, tag.secondary);
  assert.deepEqual(calls, [
    'GET ' + conv + '-tag/enabled-list',
    'GET ' + conv + '/page',
    'POST ' + conv,
    'GET ' + conv + '/page',
  ]);
});
const tag = { primary: '合成项目', secondary: '第二集' };
const video = { model: '离线模型', capability: '全能参考', duration: 6, ratio: '16:9', resolution: '720p' };
const board = { project: '画布项目', board: '分镜' };
const taskId = '9999999999999999999';
const base = '/sys/v1/ai/',
  conv = base + 'conversation',
  projects = '/sys/v1/canvas/projects',
  canvases = '/sys/v1/canvases/3';
const project = { id: '2', name: board.project, ipId: '12' };
const receipt = {
  taskId,
  status: 'succeeded',
  model: 'model',
  promptText: '浪花',
  ossVideoObjectKey: 'private/example.mp4',
  resultJson: '{"data":{"duration":6}}',
};

test('login uses fixed HTTPS origin, dedicated JSON fields and no prior token', async () => {
  let calls = 0;
  const result = await authenticate(' mock ', 'example-password', async (url, opts) => {
    calls++;
    assert.equal(String(url), 'https://apis.sparkprogram.cn/sys/v1/user/login');
    assert.equal(opts.headers.p, '5');
    assert.ok(!opts.headers.t);
    assert.equal(opts.redirect, 'error');
    assert.deepEqual(JSON.parse(opts.body), { userName: 'mock', passWord: 'example-password' });
    return Response.json({ status: 200, result: { ...credentials, refreshToken: 'not-stored' } });
  });
  assert.deepEqual(result, credentials);
  const http = new SparkHTTP(
    result,
    async (url, opts) => {
      calls++;
      assert.equal(opts.headers.t, credentials.token);
      assert.equal(opts.headers['X-Space-Id'], '42');
      assert.ok(!String(url).includes(credentials.token));
      return new Response('{"code":200,"data":{"taskId":9999999999999999999}}');
    },
    async () => credentials,
  );
  assert.deepEqual(await http.get('/sys/v1/ai/video-generation/task/1'), { taskId });
  await assert.rejects(http.get('//invalid.example'), /非法/);
  http.read = async () => null;
  await assert.rejects(http.get(conv), /登录已经切换/);
  assert.equal(calls, 2);
  assert.throws(() => unwrap({ status: 409, result: { currentVersion: 2 } }), /版本冲突/);
  assert.throws(
    () => unwrap({ code: 403, message: 'test-only' }),
    (e) => !e.message.includes('test-only'),
  );
  assert.equal(parseJSON('{"taskId":"00009"}').taskId, '00009');
});

test('no login returns the native sign-in instructions, and unsupported modes fail before lookup', async () => {
  let reads = 0;
  const runtime = new Runtime({
    read: async () => {
      reads++;
      return null;
    },
  });
  await assert.rejects(runtime.call('a', 'spark_open', { mode: 'browser' }), /api/);
  assert.equal(reads, 0);
  for (const input of [{ area: 'canvas' }, { mode: 'api' }]) {
    const answer = await runtime.call('a', 'spark_open', input);
    assert.equal(answer.loginRequired, true);
    assert.equal(answer.mode, 'api');
    assert.match(answer.message, /scripts\/login.mjs/);
    assert.doesNotMatch(answer.message, /browser|Chrome|网页模式/);
  }
});

function offline(paragraphs) {
  const state = {
    sessions: [{ id: '1', title: '样片', tags: [{ id: '12' }] }],
    project: { ...project },
    calls: [],
    downloads: 0,
    page: {
      id: '3',
      name: board.board,
      projectId: '2',
      version: 1,
      data: {
        nodes: [
          {
            id: 'n1',
            type: 'imageUploaded',
            position: { x: 0, y: 0 },
            data: { kind: 'image', name: '素材', url: 'private/asset.png' },
          },
          {
            id: 'n2',
            type: 'videoAI',
            position: { x: 500, y: 0 },
            data: {
              kind: 'video',
              source: 'ai_generated',
              status: 'idle',
              name: '片段',
              references: [],
              prompt: '',
            },
          },
          {
            id: 'n3',
            type: 'imageAI',
            position: { x: 900, y: 0 },
            data: {
              kind: 'image',
              source: 'ai_generated',
              status: 'idle',
              name: '图',
              references: [],
              prompt: '',
            },
          },
        ],
        edges: [],
        metadata: { preserved: true },
      },
    },
  };
  const execute = (method, path, body) => {
    state.calls.push({ method, path, body });
    if (method === 'GET') {
      if (path === conv + '/page') return state.sessions;
      if (path === conv + '-tag/enabled-list')
        return [
          {
            id: '11',
            name: tag.primary,
            children: [
              { id: '12', name: tag.secondary },
              { id: '13', name: '第三集' },
              { id: '14', name: '隐藏', enabled: false },
            ],
          },
        ];
      if (path === '/sys/v1/module/user/list') return [{ moduleCode: 'seedance_25' }];
      if (path === '/sys/v1/space/config/seedance-model-list')
        return [{ endpointId: 'model', modelType: 3, modelTypeLabel: video.model }];
      if (path === conv + '/1') return { id: '1', generationTaskPage: { pages: 1, records: [receipt] } };
      if (path === base + 'video-generation/task/' + taskId) return { ...receipt, ...state.live };
      if (path === base + 'task/' + taskId)
        return { taskId, status: 'succeeded', result: { url: 'private/new.mp4', urls: ['private/new.png'] } };
      if (path === base + 'video-asset/page')
        return {
          pages: 1,
          records: [{ items: [{ id: '8', duration: 6, ossObjectKey: 'private/example.mp4' }] }],
        };
      if (path === base + 'video-asset/8/detail') return { asset: { id: '8' }, generationTask: receipt };
      if (path === projects) return [state.project];
      if (path === projects + '/2/canvases') return [{ id: '3', name: board.board }];
      if (path === canvases) return state.page;
    }
    if (method === 'POST' && path === conv) {
      state.sessions.unshift({ id: '7', title: body.title, tags: [{ id: body.tagIds[0] }] });
      return '7';
    }
    if (method === 'PUT' && path === conv + '/7') {
      state.sessions[0].tags = [{ id: body.tagIds[0] }];
      return null;
    }
    if (method === 'PUT' && path === projects + '/2/ip') {
      state.project.ipId = body.ipId;
      return null;
    }
    if (method === 'PUT' && path === canvases) {
      assert.equal(body.version, state.page.version);
      state.page.version++;
      state.page.data = structuredClone(body.data);
      return { version: state.page.version };
    }
    if (
      method === 'POST' &&
      [base + 'video-generation/task', base + 'image-generation/task'].includes(path)
    ) {
      if (state.disconnect) throw Error('connection lost');
      return { taskId };
    }
    throw Error('unexpected mock ' + method + ' ' + path);
  };
  const http = { session: credentials };
  for (const method of ['get', 'put', 'post'])
    http[method] = async (path, body) => structuredClone(execute(method.toUpperCase(), path, body));
  const q = new Deliveries((fn) => fn(), { interval: 5 });
  const save = async (api, source) => {
    assert.ok(source.startsWith('private/'));
    state.downloads++;
    return { path: join(tmpdir(), 'demo.mp4'), bytes: 12 };
  };
  const api = new ApiRuntime('A', http, q, { upload: async () => [], save }, paragraphs);
  const run = async (name, a = {}) => api.call(name, tools[name].schema.parse(a));
  return { api, http, q, state, run };
}

test('downloads require an explicit per-call confirmation before any API or media access', async () => {
  const { api, run, state } = offline();
  for (const [tool, args] of [
    ['spark_download', { id: taskId }],
    ['spark_asset_download', { assetKey: '1'.repeat(24) }],
    ['spark_canvas_download', { ...board, nodeId: 'n2' }],
  ]) {
    for (const value of [undefined, false, 'true', 1]) {
      const input = { ...args, confirmDownload: value };
      await assert.rejects(run(tool, input), /confirmDownload/);
      await assert.rejects(api.call(tool, input), /明确|confirmDownload/);
    }
  }
  assert.equal(state.calls.length, 0);
  assert.equal(state.downloads, 0);
});
test('legacy file delivery is rejected before a ticket can be consumed or a paid request sent', async () => {
  const { run, api, q, state } = offline();
  const { ticket } = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  const input = { ticket, tag, confirmSpend: true, deliveryMode: 'download', autoDeliver: true };
  await assert.rejects(run('spark_submit', input), /deliveryMode/);
  await assert.rejects(api.submit(input), /专属|online/);
  assert.ok(!state.calls.some((c) => c.method === 'POST'));
  const ok = await run('spark_submit', { ticket, tag, confirmSpend: true });
  await q.read('A', { deliveryId: ok.deliveryId, waitSeconds: 1 });
  assert.equal(state.downloads, 0);
  assert.equal(state.calls.filter((c) => c.method === 'POST').length, 1);
});
test('API conversation, binding and asset pagination preserve labels, IDs and private media', async () => {
  const { api, run } = offline();
  assert.equal((await api.open('generate')).session, '样片');
  assert.equal((await run('spark_sessions')).current, '样片');
  assert.deepEqual((await run('spark_tags', { primary: tag.primary })).secondaryOptions, [
    '第二集',
    '第三集',
  ]);
  await assert.rejects(run('spark_new_session', { title: '新建', tag: { primary: tag.primary } }), /二级/);
  assert.equal((await run('spark_new_session', { title: '新建', tag, separateSession: true })).tag.secondary, tag.secondary);
  assert.equal(
    (await run('spark_bind', { tag: { ...tag, secondary: '第三集' }, confirmChange: true })).tag.secondary,
    '第三集',
  );
  await run('spark_switch_session', { name: '样片' });
  assert.equal((await run('spark_binding')).primary, tag.primary);
  assert.equal((await run('spark_tasks')).tasks[0].id, taskId);
  const task = await run('spark_task', { id: taskId });
  assert.equal(task.state, 'ready');
  assert.equal(task.duration, 6);
  assert.equal((await run('spark_download', { id: taskId, confirmDownload: true })).bytes, 12);
  const assets = await run('spark_assets');
  const { assetKey } = assets.assets[0];
  const detail = await run('spark_asset', { assetKey });
  assert.equal(detail.prompt, '浪花');
  assert.equal((await run('spark_asset_download', { assetKey, confirmDownload: true })).bytes, 12);
  assert.doesNotMatch(JSON.stringify([assets, detail, task]), /private|test-only/);
});
test('asset playback opens a verified original only with the dedicated player and never calls save', async () => {
  const { run, state } = offline();
  const [{ assetKey }] = (await run('spark_assets')).assets;
  state.live = { videoPlayUrl: signed(receipt.ossVideoObjectKey) };
  const result = await run('spark_asset', { assetKey, preview: 'online' });
  assert.equal(result.state, 'playable');
  assert.equal(result.id, taskId);
  assert.equal(result._playback, state.live.videoPlayUrl);
  assert.equal(result.prompt, undefined);
  state.live = { videoPlayUrl: signed('private/other.mp4'), ossVideoObjectKey: 'private/other.mp4' };
  const missing = await run('spark_asset', { assetKey, preview: 'online' });
  assert.equal(missing.state, 'no_preview');
  assert.ok(!missing._playback && !missing.path);
  assert.equal(state.downloads, 0);
});
test('a changed resolution or a different project invalidates approval before submission', async () => {
  const { run, state } = offline();
  const { ticket } = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  await assert.rejects(run('spark_review', { tag, session: '样片', resolution: '480p' }), /参数/);
  await assert.rejects(run('spark_submit', { ticket, tag, confirmSpend: true }), /无效/);
  const review = await run('spark_review', { tag, session: '样片' });
  const submit = { ticket: review.ticket, tag, confirmSpend: true };
  await assert.rejects(run('spark_submit', { ...submit, tag: { primary: '其他项目' } }), /标签/);
  await assert.rejects(run('spark_submit', submit), /无效/);
  assert.equal(
    state.calls.some((c) => c.method === 'POST'),
    false,
  );
});

test('missing parameters gate, tag recheck and single-use submission prevent duplicate fees', async () => {
  const { run, state, q } = offline();
  const args = { tag, prompt: '海岸' };
  const pending = await run('spark_prepare', args);
  assert.equal(pending.questions[0].key, 'model');
  assert.ok(!pending.ticket);
  assert.equal((await run('spark_controls')).byModel[0].duration.max, 30);
  await assert.rejects(run('spark_prepare', { ...args, ...video, resolution: '4k' }), /分辨率/);
  await run('spark_prepare', { ...args, ...video });
  const review = await run('spark_review', { tag, session: '样片' });
  state.live = { videoPlayUrl: signed(receipt.ossVideoObjectKey) };
  const submit = { ticket: review.ticket, confirmSpend: true, tag, deliveryMode: 'online' };
  state.sessions[0].tags = [{ id: '13' }];
  await assert.rejects(run('spark_submit', submit), /标签/);
  assert.equal(
    state.calls.some((c) => c.method === 'POST'),
    false,
  );
  state.sessions[0].tags = [{ id: '12' }];
  submit.ticket = (await run('spark_review', { tag, session: '样片' })).ticket;
  const result = await run('spark_submit', submit);
  assert.equal(result.id, taskId);
  await assert.rejects(run('spark_submit', submit), /无效/);
  const done = await q.read('A', { deliveryId: result.deliveryId, waitSeconds: 1 });
  assert.equal(done.state, 'playable');
  assert.equal(state.downloads, 0);
  const writes = state.calls.filter((c) => c.method === 'POST');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.conversationId, '1');
  assert.deepEqual(writes[0].body.content, [{ type: 'text', text: '海岸' }]);
});
const signed = (key) => mediaOrigin + '/' + key + '?Expires=4102444800&OSSAccessKeyId=example&Signature=mock';

const paragraphId = 'SD-K7M2QX';
test('a script can resolve a unique project, ambiguous titles or missing episodes never default', async () => {
  const { run, state, http } = offline();
  const choose = (script) => run('spark_tags', { script });
  assert.equal((await choose('《合成项目》')).status, 'needs_tag');
  assert.equal((await choose('合成项目 第二集、第三集')).status, 'needs_tag');
  const match = await choose('《合成项目》第二集，海风卷起窗帘');
  assert.deepEqual(match.tag, tag);
  assert.equal(match.source, 'script');
  assert.doesNotMatch(JSON.stringify(state.calls), /海风卷起窗帘/);
  http.get = async () => [
    { id: '1', name: '短剧中心IP账号项目-山神' },
    { id: '2', name: '短剧中心IP账号项目-花神' },
  ];
  assert.equal((await choose('《山神》')).tag.primary, '短剧中心IP账号项目-山神');
  assert.equal((await choose('山神与花神同框')).status, 'needs_tag');
  assert.equal((await choose('海边等人')).status, 'needs_tag');
  const groups = [
    {
      id: '3',
      name: '短剧中心',
      children: {
        records: [
          { id: '4', name: '山神' },
          { id: '5', name: '第三集' },
          { id: '6', name: '花神', enabled: false },
        ],
      },
    },
  ];
  http.get = async () => groups;
  assert.deepEqual((await choose('《山神》')).tag, { primary: '短剧中心', secondary: '山神' });
  assert.equal((await choose('第三集')).status, 'needs_tag');
  assert.equal((await choose('《花神》')).status, 'needs_tag');
  groups.push({ id: '7', name: '动画中心', children: [{ id: '8', name: '山神' }] });
  assert.equal((await choose('《山神》')).status, 'needs_tag');
  assert.deepEqual((await choose('动画中心《山神》')).tag, { primary: '动画中心', secondary: '山神' });
});
test('a script resolution without a paragraph is scoped to its named project', async () => {
  const { run } = offline();
  await run('spark_tags', { project: board.project, script: '合成项目 第二集' });
  const known = await run('spark_tags', { project: board.project });
  assert.equal(known.source, 'project');
  assert.deepEqual(known.tag, tag);
  assert.equal((await run('spark_tags', { project: '其他项目' })).status, 'needs_tag');
});
test('a resolved label is reused by paragraph and revision, without leaking to unrelated contexts', async () => {
  const { run, state } = offline();
  const project = await run('spark_tags', { script: '合成项目 第二集', paragraphId });
  assert.deepEqual(project.tag, tag);
  const args = { ...video, prompt: '海岸', paragraphId };
  const first = await run('spark_prepare', args);
  assert.deepEqual(first.tag, tag);
  const next = {
    ...args,
    replace: true,
    prompt: '画面里提及第三集',
    paragraphId: 'SD-AB2345',
    supersedes: paragraphId,
  };
  const revision = await run('spark_prepare', next);
  assert.deepEqual(revision.tag, tag);
  assert.equal(
    (await run('spark_tags', { paragraphId: next.paragraphId, script: '合成项目 第三集' })).source,
    'paragraph',
  );
  await assert.rejects(offline().run('spark_prepare', next), /标签/);
  state.sessions[0].tags = [{ id: '13' }];
  await assert.rejects(run('spark_prepare', { ...next, supersedes: undefined }), /标签/);
  assert.ok(state.calls.every((c) => c.method === 'GET'));
});
test('explicit project decisions carry over on canvas and authorized retagging clears stale choices', async () => {
  const { run } = offline();
  const args = { ...board, nodeId: 'n2', prompt: '画布', ...video, paragraphId };
  await run('spark_canvas_prepare', { ...args, tag });
  const edited = await run('spark_canvas_prepare', { ...args, replace: true, prompt: '改为近景' });
  assert.deepEqual(edited.tag, tag);
  assert.deepEqual((await run('spark_tags', { project: board.project })).tag, tag);
  await run('spark_bind', {
    project: board.project,
    tag: { ...tag, secondary: '第三集' },
    confirmChange: true,
  });
  assert.equal((await run('spark_tags', { paragraphId })).tag, undefined);
  assert.equal((await run('spark_tags', { project: board.project })).tag.secondary, '第三集');
});
test('a pasted director block separates body, ID and seconds, never consumes shot times or a previous ID', async () => {
  const text = '镜头1｜海浪拍岸，第4秒灯灭。';
  const block = [
    '```text',
    text,
    '```',
    '段落ID：SD-K7M2QX',
    '承接：SD-AB2345',
    '参数建议：16:9 · 8 秒（页面设置，不在提示词里）',
    '交接卡：持续5秒',
  ].join('\n');
  const args = { model: video.model, resolution: '720p', tag, prompt: block };
  for (const canvas of [true, false]) {
    const { run, state } = offline();
    const tool = canvas ? 'spark_canvas_prepare' : 'spark_prepare';
    const input = { ...args, ...(canvas ? { ...board, nodeId: 'n2' } : {}) };
    const draft = await run(tool, input);
    assert.equal(draft.settings.ratio, '16:9');
    assert.match(draft.question.text, /比例：16:9（默认）[\s\S]*时长：8 秒（Skill 建议）/);
    assert.equal(draft.paragraphId, paragraphId);
    assert.equal(draft.prompt, text);
    assert.equal(draft.settings.duration, 8);
    assert.doesNotMatch(JSON.stringify(state.calls), /K7M2QX|AB2345|交接卡/);
  }
  const { run, state } = offline();
  await assert.rejects(run('spark_prepare', { ...args, prompt: block + '\n' + block }), /多段/);
  await assert.rejects(run('spark_prepare', { ...args, paragraphId: 'SD-AB2345' }), /段落 ID/);
  assert.equal(state.calls.length, 0);
});
async function paragraphFixture(t) {
  const { ParagraphStore } = await import('../src/paragraphs.mjs');
  const dir = await mkdtemp(join(tmpdir(), 'spark-paragraph-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = () => new ParagraphStore(dir);
  return { dir, store, ...offline(store()) };
}
test('paragraph receipts survive a new connection without polluting prompts, reusing URLs or switching sessions', async (t) => {
  const { run, state, dir, store } = await paragraphFixture(t);
  const { duration, capability, ...settings } = video;
  const draft = await run('spark_prepare', {
    tag,
    ...settings,
    prompt: '第4秒灯灭',
    paragraphId: 'sd-k7m2qx',
    segmentName: '示例8-5-1',
    suggestedDuration: 8,
  });
  assert.equal(draft.paragraphId, paragraphId);
  assert.deepEqual(await readdir(dir), []);
  const review = await run('spark_review', { tag, session: '样片' });
  assert.equal(review.paragraphId, paragraphId);
  const submitted = await run('spark_submit', {
    ticket: review.ticket,
    tag,
    confirmSpend: true,
    autoDeliver: false,
  });
  assert.equal(submitted.paragraphId, paragraphId);
  assert.equal(submitted.paragraphLinked, true);
  assert.doesNotMatch(
    JSON.stringify(state.calls),
    /K7M2QX|paragraphId|suggestedDuration|segmentName|示例8-5-1/i,
  );
  assert.equal((await run('spark_cut_list', { taskId })).takes[0].segmentName, '示例8-5-1');
  const files = await readdir(dir);
  assert.equal(files.length, 3);
  const saved = await readFile(
    join(
      dir,
      files.find((v) => v.startsWith('paragraph-')),
    ),
    'utf8',
  );
  assert.ok(saved.includes(taskId));
  assert.doesNotMatch(saved, /第4秒|test-only|Signature|private|seedance|https:/i);
  const again = offline(store());
  again.state.live = { videoPlayUrl: signed(receipt.ossVideoObjectKey) };
  const args = { paragraphId, preview: 'online' };
  const result = await again.run('spark_paragraph', args);
  assert.equal(result.id, taskId);
  assert.equal(result.state, 'playable');
  assert.equal(again.state.calls.length, 1);
  assert.equal(again.api.current, undefined);
  const output = toolResponse(result, {
    capabilities: {
      extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
    },
  });
  assert.equal(output.structuredContent.display, 'inline');
  assert.doesNotMatch(JSON.stringify(output.structuredContent), /Signature|private/);
  assert.equal(again.state.downloads, 0);
  again.state.live.conversationId = '13';
  await assert.rejects(again.run('spark_paragraph', args), /不匹配/);
  for (const diff of [{ uid: '555' }, { spaceId: '555' }]) {
    again.http.session = { ...credentials, ...diff };
    assert.equal((await again.run('spark_paragraph', args)).state, 'not_found');
  }
});

test('all takes are retained, only a linked task can be played, including a replaced canvas result', async (t) => {
  const { run, state, http, q, store } = await paragraphFixture(t);
  const args = {
    tag,
    paragraphId,
    prompt: '镜头1｜0-4秒 潮汐\n镜头2｜4-10秒 拍岸',
    model: video.model,
    ratio: '16:9',
    resolution: '720p',
    suggestedDuration: 10,
  };
  const first = await run('spark_prepare', args);
  await run('spark_submit', { ticket: first.ticket, tag, confirmSpend: true, autoDeliver: false });
  const second = await run('spark_canvas_prepare', { ...args, ...board, nodeId: 'n2' });
  assert.equal(second.paragraphId, paragraphId);
  assert.doesNotMatch(JSON.stringify(state.page), /K7M2QX|paragraphId|suggestedDuration/);
  const other = '8888888888888888888';
  http.post = async () => ({ taskId: other });
  const before = http.get;
  http.get = async (path, ...rest) =>
    path === base + 'task/' + other
      ? { taskId: other, status: 'succeeded', result: { url: 'private/new.mp4' } }
      : before(path, ...rest);
  const submit = await run('spark_submit', { ticket: second.ticket, tag, confirmSpend: true });
  const progress = await q.read('A', { deliveryId: submit.deliveryId, waitSeconds: 0 });
  assert.equal(progress.paragraphId, paragraphId);
  assert.ok(Number.isFinite(Date.parse(progress.updatedAt)));
  const done = await q.read('A', { deliveryId: submit.deliveryId, waitSeconds: 1 });
  assert.equal(done.paragraphId, paragraphId);
  assert.equal(submit.paragraphLinked, true);
  const again = offline(store());
  const options = { paragraphId, preview: 'online' };
  const all = await again.run('spark_paragraph', options);
  assert.equal(all.state, 'multiple');
  assert.deepEqual(
    all.versions.map((v) => v.taskId),
    [other, taskId],
  );
  await assert.rejects(again.run('spark_paragraph', { ...options, taskId: '77' }), /不属于/);
  assert.equal(again.state.calls.length, 0);
  again.http.get = async (path) => {
    assert.ok(path === base + 'task/' + other || path === base + 'video-generation/task/' + other);
    return path === base + 'task/' + other
      ? { taskId: other, status: 'succeeded', result: { url: 'private/new.mp4' } }
      : {
          taskId: other,
          status: 'succeeded',
          ossVideoObjectKey: 'private/new.mp4',
          videoPlayUrl: signed('private/new.mp4'),
        };
  };
  assert.equal((await again.run('spark_paragraph', { ...options, taskId: other })).state, 'playable');
  const replay = await again.run('spark_paragraph', { ...options, latest: true });
  assert.equal(replay.id, other);
  assert.equal(replay.shotCount, 2);
  assert.deepEqual(replay.shotStarts, [0, 4]);
});

test('uncertain submissions create no association, and a local index failure never loses a paid receipt', async (t) => {
  const { run, state, dir } = await paragraphFixture(t);
  const generate = async (submit) => {
    const draft = await submit('spark_prepare', { tag, ...video, paragraphId, prompt: '浪花' });
    return submit('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true, autoDeliver: false });
  };
  state.disconnect = true;
  assert.equal((await generate(run)).submission, 'unknown');
  assert.deepEqual(await readdir(dir), []);
  const broken = offline({
    record: async () => {
      throw Error('secret');
    },
  });
  const result = await generate(broken.run);
  assert.equal(result.id, taskId);
  assert.equal(result.paragraphLinked, false);
  assert.equal(result.retry, false);
  assert.match(result.warning, /段落/);
  assert.doesNotMatch(result.warning, /secret/);
  assert.equal(broken.state.calls.filter((c) => c.method === 'POST').length, 1);
});

test('legacy ledger search uses the full exact prompt only, never silently links a candidate', async (t) => {
  const { run, state, dir } = await paragraphFixture(t);
  const lookup = (ledgerPrompt) => run('spark_paragraph', { paragraphId, ledgerPrompt, session: '样片' });
  assert.equal((await lookup('浪')).state, 'not_found');
  const found = await lookup('浪花');
  assert.equal(found.match, 'prompt');
  assert.equal(found.id, taskId);
  assert.equal(found.state, 'ready');
  assert.deepEqual(await readdir(dir), []);
  assert.ok(state.calls.every((c) => c.method === 'GET'));
  assert.doesNotMatch(JSON.stringify(state.calls), /浪花/);
});

test('online by default, bypasses a blocked shared queue and refreshes without download or resubmit', async () => {
  const { run, state, q } = offline();
  q.enqueue = () => assert.fail('must not wait for uploads');
  state.live = { videoPlayUrl: signed(receipt.ossVideoObjectKey) };
  const { ticket } = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  const { deliveryId } = await run('spark_submit', { tag, ticket, confirmSpend: true });
  const result = await q.read('A', { deliveryId, waitSeconds: 1 });
  assert.equal(result.done, true);
  assert.equal(result.state, 'playable');
  assert.equal(result.id, taskId);
  assert.equal(result._playback, state.live.videoPlayUrl);
  await assert.rejects(q.read('B', { deliveryId, waitSeconds: 0 }), /凭据/);
  state.live.videoPlayUrl += '2';
  const fresh = await run('spark_task', { id: taskId, preview: 'online' });
  assert.equal(fresh._playback, state.live.videoPlayUrl);
  assert.equal((await run('spark_task', { id: taskId }))._playback, undefined);
  await assert.rejects(run('spark_task', { id: '123', preview: 'online' }), /当前会话/);
  assert.equal(state.downloads, 0);
  assert.equal(state.calls.filter((c) => c.method === 'POST').length, 1);
});

test('a missing playback URL ends cleanly, never initiates a download', async () => {
  const { run, state, q } = offline();
  const { ticket } = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  const { deliveryId } = await run('spark_submit', { tag, ticket, confirmSpend: true });
  const result = await q.read('A', { deliveryId, waitSeconds: 1 });
  assert.equal(result.done, true);
  assert.equal(result.state, 'no_preview');
  assert.equal(state.calls.filter((c) => c.path === base + 'video-generation/task/' + taskId).length, 3);
  assert.equal(state.downloads, 0);
});

test('canvas playback matches the newly written object and refuses another take', async () => {
  const { run, state, q } = offline();
  state.live = { videoPlayUrl: signed('private/new.mp4'), ossVideoObjectKey: 'private/new.mp4' };
  const node = { ...board, nodeId: 'n2' };
  await run('spark_canvas_connect', { ...board, tag, source: 'n1', target: 'n2' });
  const { ticket } = await run('spark_canvas_prepare', {
    ...node,
    tag,
    prompt: '参考@图片1',
    model: video.model,
    ratio: video.ratio,
    resolution: '720p',
    duration: 6,
  });
  const { deliveryId } = await run('spark_submit', { tag, ticket, confirmSpend: true });
  const done = await q.read('A', { deliveryId, waitSeconds: 1 });
  assert.equal(done.state, 'playable');
  assert.equal(state.page.data.nodes[1].data.result, 'private/new.mp4');
  const replay = () => run('spark_canvas_node', { ...node, preview: 'online' });
  assert.equal((await replay())._playback, state.live.videoPlayUrl);
  state.live = { videoPlayUrl: signed('private/other.mp4'), ossVideoObjectKey: 'private/other.mp4' };
  assert.equal((await replay()).state, 'no_preview');
  assert.equal(state.downloads, 0);
});

test('uncertain API submission never falls back or submits twice', async () => {
  const { run, state } = offline();
  const { ticket } = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  state.disconnect = true;
  const args = { tag, ticket, confirmSpend: true };
  assert.equal((await run('spark_submit', args)).submission, 'unknown');
  await assert.rejects(run('spark_submit', args), /无效/);
  assert.equal(state.calls.filter((c) => c.method === 'POST').length, 1);
});

test('canvas lookup, changes and task write-back are scoped to the selected version', async () => {
  const { run, state, q } = offline();
  assert.equal((await run('spark_canvas_projects')).projects[0].name, board.project);
  assert.equal((await run('spark_canvas_open', board)).nodes.length, 3);
  assert.equal((await run('spark_canvas_graph', board)).version, 1);
  await run('spark_canvas_add_node', { ...board, type: '文本', tag });
  await run('spark_canvas_connect', { ...board, tag, source: 'n1', target: 'n2' });
  const item = await run('spark_canvas_node', { ...board, nodeId: 'n2' });
  assert.deepEqual(item.incoming, ['n1']);
  assert.doesNotMatch(JSON.stringify(item), /private/);
  const args = {
    ...board,
    tag,
    nodeId: 'n2',
    prompt: '参考@图片1',
    model: video.model,
    ratio: video.ratio,
    resolution: '720p',
    duration: 6,
  };
  const prev = await run('spark_canvas_prepare', args);
  state.page.version++;
  await assert.rejects(run('spark_submit', { ticket: prev.ticket, tag, confirmSpend: true }), /变化/);
  const draft = await run('spark_canvas_prepare', { ...args, replace: true });
  const result = await run('spark_submit', {
    ticket: draft.ticket,
    tag,
    confirmSpend: true,
    deliveryMode: 'online',
  });
  const done = await q.read('A', { deliveryId: result.deliveryId, waitSeconds: 1 });
  assert.equal(done.state, 'no_preview');
  assert.equal(state.downloads, 0);
  assert.equal(state.page.data.nodes[1].data.result, 'private/new.mp4');
  assert.deepEqual(state.page.data.metadata, { preserved: true });
  assert.equal(
    (await run('spark_canvas_download', { ...board, nodeId: 'n2', confirmDownload: true })).bytes,
    12,
  );
  const posted = state.calls.find((c) => c.method === 'POST').body;
  assert.equal(posted.canvasId, '3');
  assert.equal(posted.content[1].image_url.url, 'private/asset.png');
  assert.equal(posted.content[1].role, 'reference_image');
  assert.equal(posted.conversationId, undefined);
});
test('canvas read-back must preserve settings and references before confirmation', async () => {
  for (const change of ['duration', 'source']) {
    const { http, run, state } = offline();
    await run('spark_canvas_connect', { ...board, tag, source: 'n1', target: 'n2' });
    const put = http.put;
    http.put = async (...input) => {
      const saved = await put(...input);
      if (change === 'duration') state.page.data.nodes[1].data.duration = 9;
      else state.page.data.nodes[0].data.url = 'private/other.png';
      return saved;
    };
    await assert.rejects(
      run('spark_canvas_prepare', {
        ...board,
        tag,
        nodeId: 'n2',
        prompt: '参考@图片1',
        model: video.model,
        duration: 6,
        ratio: '16:9',
        resolution: '720p',
      }),
      /回读/,
    );
    assert.ok(state.calls.every((c) => c.method !== 'POST'));
  }
});

test('all models default to reference, and only missing parameters need a choice', async () => {
  const { http } = offline();
  const list = await models(http);
  for (const { label: model } of list) {
    const keys = (args) => selectVideo(list, { model, ...args }).pending.questions.map((q) => q.key);
    assert.deepEqual(keys({}), ['resolution', 'ratio', 'duration']);
    assert.deepEqual(keys({ suggestedDuration: 8 }), ['resolution', 'ratio']);
    assert.deepEqual(keys({ suggestedDuration: 31 }), ['resolution', 'ratio', 'duration']);
    assert.deepEqual(keys({ suggestedDuration: 6.5 }), ['resolution', 'ratio', 'duration']);
    assert.deepEqual(keys({ prompt: '第5秒灯灭。镜头持续8秒。' }), ['resolution', 'ratio', 'duration']);
    // A new segment has a default frame. Everything else is still a question.
    assert.deepEqual(keys({ isNew: true }), ['resolution', 'duration']);
  }
  const input = { model: video.model, resolution: '720p', suggestedDuration: 8 };
  const edit = selectVideo(list, { ...input, capability: '视频编辑' }).settings;
  assert.equal(edit.duration, -1);
  assert.equal(edit.ratio, 'adaptive');
  const extend = selectVideo(list, { ...input, capability: '视频延长' }).settings;
  assert.equal(extend.duration, 8);
  assert.equal(extend.capability, '视频延长');
});

test('director duration is preserved through model selection, review and the actual payload', async () => {
  const { run, state } = offline();
  const { withSelections } = await import('../src/parameters.mjs');
  const rounds = [];
  const server = {
    getClientCapabilities: () => ({ elicitation: { form: {} } }),
    elicitInput: async ({ requestedSchema }) => {
      rounds.push(requestedSchema.required);
      return {
        action: 'accept',
        content: rounds.length === 1 ? { model: video.model } : { resolution: '720p' },
      };
    },
  };
  const tool = 'spark_prepare';
  const draft = await withSelections(
    server,
    tool,
    { tag, prompt: '第5秒灯灭', suggestedDuration: 9 },
    (args) => run(tool, args),
    { signal: new AbortController().signal },
  );
  assert.deepEqual(rounds, [['model'], ['resolution']]);
  assert.deepEqual(draft.settings, { ...video, duration: 9 });
  assert.ok(!state.calls.some((c) => c.method === 'POST'));
  const review = await run('spark_review', { tag, session: '样片' });
  assert.deepEqual(review.settings, draft.settings);
  await run('spark_submit', { tag, ticket: review.ticket, confirmSpend: true, autoDeliver: false });
  const { body } = state.calls.find((c) => c.method === 'POST');
  assert.equal(body.duration, 9);
  assert.equal(body.suggestedDuration, undefined);
  assert.equal(body.omni_reference_task_type, undefined);
  assert.equal(body.content[0].text, '第5秒灯灭');
});

test('explicit duration wins, invalid suggestions only ask for valid alternatives before writing', async () => {
  for (const canvas of [false, true]) {
    const { run, state } = offline();
    const tool = canvas ? 'spark_canvas_prepare' : 'spark_prepare';
    const args = {
      ...(canvas ? { ...board, nodeId: 'n2' } : {}),
      tag,
      prompt: '海岸',
      model: video.model,
      resolution: '720p',
      ratio: '16:9',
    };
    const result = await run(tool, { ...args, suggestedDuration: 35 });
    assert.deepEqual(
      result.questions.map((q) => q.key),
      ['duration'],
    );
    assert.equal(result.questions[0].options.at(-1), 30);
    assert.ok(state.calls.every((c) => c.method === 'GET'));
    const draft = await run(tool, { ...args, duration: 5, suggestedDuration: 9 });
    assert.deepEqual(draft.settings, { ...video, duration: 5 });
  }
});

test('canvas defaults to reference even after another mode, and supports explicit special modes', async () => {
  for (const capability of [undefined, '视频编辑', '视频延长', '首尾帧']) {
    const { run, state } = offline();
    const data = state.page.data.nodes[1].data;
    data.imageReferenceMode = 'video_edit';
    const frames = capability === '首尾帧';
    data.references = frames
      ? [
          { kind: 'image', url: '1.png' },
          { kind: 'image', url: '2.png' },
        ]
      : [{ kind: 'video', url: '1.mp4' }];
    const args = {
      ...board,
      nodeId: 'n2',
      tag,
      prompt: '海岸',
      model: video.model,
      resolution: '720p',
      suggestedDuration: 9,
      capability,
    };
    if (!capability || frames) args.ratio = '16:9';
    const draft = await run('spark_canvas_prepare', args);
    assert.equal(draft.settings.capability, capability ?? '全能参考');
    assert.equal(draft.settings.duration, capability === '视频编辑' ? -1 : 9);
    assert.equal(
      state.page.data.nodes[1].data.imageReferenceMode,
      { 视频编辑: 'video_edit', 视频延长: 'video_extend', 首尾帧: 'first_last_frame' }[capability] ??
        'reference_image',
    );
  }
});

test('preparation overlaps independent reads, but submit checks fresh labels again', async () => {
  const { run, http, state } = offline();
  const load = http.get;
  let active = 0,
    peak = 0;
  http.get = async (...args) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return load(...args);
  };
  const prepared = await run('spark_prepare', { tag, ...video, prompt: '海岸' });
  assert.equal(peak, 4);
  state.sessions[0].tags = [{ id: '13' }];
  await assert.rejects(run('spark_submit', { ticket: prepared.ticket, confirmSpend: true, tag }), /标签/);
  assert.ok(state.calls.every((c) => c.method === 'GET'));
});

test('current conversation history supplies a fresh player in one read, explicit refresh polls again', async () => {
  const { api, http, run, state } = offline();
  await api.open('generate');
  const get = http.get;
  const src = signed(receipt.ossVideoObjectKey);
  state.live = { videoPlayUrl: src + '-updated' };
  http.get = async (...args) => {
    const result = await get(...args);
    if (args[0] === conv + '/1') {
      result.title = '样片';
      Object.assign(result.generationTaskPage.records[0], { conversationId: '1', videoPlayUrl: src });
    }
    return result;
  };
  state.calls = [];
  const args = { id: taskId, preview: 'online' };
  assert.equal((await run('spark_task', args))._playback, src);
  assert.deepEqual(
    state.calls.map((c) => c.path),
    [conv + '/1'],
  );
  assert.equal((await run('spark_task', { ...args, refresh: true }))._playback, src + '-updated');
  assert.equal(state.downloads, 0);
});

test('an expired history URL must be refreshed and a foreign conversation must be rejected', async () => {
  const { api, http, run, state } = offline();
  await api.open('generate');
  const get = http.get;
  state.live = { videoPlayUrl: signed(receipt.ossVideoObjectKey) };
  let conversationId = '1';
  http.get = async (...args) => {
    const result = await get(...args);
    if (args[0] === conv + '/1')
      Object.assign(result.generationTaskPage.records[0], {
        conversationId,
        videoPlayUrl: state.live.videoPlayUrl.replace('4102444800', '1'),
      });
    return result;
  };
  const read = () => run('spark_task', { id: taskId, preview: 'online' });
  assert.equal((await read())._playback, state.live.videoPlayUrl);
  conversationId = '9';
  await assert.rejects(read(), /会话/);
});

test('a canvas read does not serialize tag and project lookups', async () => {
  const { http, run } = offline();
  const get = http.get;
  let active = 0,
    peak = 0;
  http.get = async (...args) => {
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return get(...args);
  };
  assert.equal((await run('spark_canvas_graph', board)).version, 1);
  assert.equal(peak, 2);
});

test('listing sessions pins the selected identity for the next direct history query', async () => {
  const { run, state } = offline();
  assert.equal((await run('spark_sessions')).current, '样片');
  state.sessions.unshift({ id: '8', title: '另一会话' });
  const result = await run('spark_tasks');
  assert.equal(result.session, '样片');
  assert.equal(state.calls.length, 2);
});

test('API canvas image options include quality and count, then save with version check', async () => {
  const { run } = offline();
  const args = { ...board, tag, nodeId: 'n3', prompt: '山' };
  assert.ok((await run('spark_canvas_prepare', args)).questions.some((q) => q.key === 'quality'));
  assert.ok(
    (await run('spark_canvas_prepare', { ...args, count: 2, ratio: '1:1', model: 'image2', quality: 'auto' }))
      .ticket,
  );
});
test('material order and storage host checks', async () => {
  const { http } = offline();
  const { m, settings } = selectVideo(await models(http), video);
  const request = videoRequest(
    m,
    settings,
    '参考@图片1',
    [
      { kind: 'image', url: 'file.png' },
      { kind: 'audio', url: 'file.mp3' },
    ],
    { conversationId: '1' },
  );
  assert.deepEqual(
    request.body.content.map((c) => c.type),
    ['text', 'image_url', 'audio_url'],
  );
  assert.equal(
    objectKey('https://demo.oss-test.aliyuncs.com/demo.mp4?secret=value', 'demo', 'oss-test'),
    'demo.mp4',
  );
  for (const key of [
    'https://invalid.example/private.mp4',
    'file:///etc/passwd',
    '../bad',
    '//invalid',
    'data:x',
  ])
    assert.throws(() => objectKey(key, 'demo', 'oss-test'));
});
