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
import { join } from 'node:path';

const credentials = { token: 'test-only', uid: '123', spaceId: '42' };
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

test('no login starts no browser, browser fallback needs an explicit mode', async () => {
  let opened = 0;
  const r = new Runtime(
    {
      open: async (area) => {
        opened++;
        return { ready: true, area };
      },
    },
    undefined,
    async () => null,
  );
  const answer = await r.call('a', 'spark_open', { area: 'canvas' });
  assert.equal(answer.loginRequired, true);
  assert.equal(opened, 0);
  assert.equal((await r.call('a', 'spark_open', { mode: 'browser' })).mode, 'browser');
  assert.equal(opened, 1);
});

function offline() {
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
  const api = new ApiRuntime('A', http, q, { upload: async () => [], save });
  const run = async (name, a = {}) => api.call(name, tools[name].schema.parse(a));
  return { api, http, q, state, run };
}

test('API conversation, binding and asset pagination preserve labels, IDs and private media', async () => {
  const { api, run } = offline();
  assert.equal((await api.open('generate')).session, '样片');
  assert.equal((await run('spark_sessions')).current, '样片');
  assert.deepEqual((await run('spark_tags', { primary: tag.primary })).secondaryOptions, [
    '第二集',
    '第三集',
  ]);
  await assert.rejects(run('spark_new_session', { title: '新建', tag: { primary: tag.primary } }), /二级/);
  assert.equal((await run('spark_new_session', { title: '新建', tag })).tag.secondary, tag.secondary);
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
  assert.equal((await run('spark_download', { id: taskId })).bytes, 12);
  const assets = await run('spark_assets');
  const { assetKey } = assets.assets[0];
  const detail = await run('spark_asset', { assetKey });
  assert.equal(detail.prompt, '浪花');
  assert.equal((await run('spark_asset_download', { assetKey })).bytes, 12);
  assert.doesNotMatch(JSON.stringify([assets, detail, task]), /private|test-only/);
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
  const submit = { ticket: review.ticket, confirmSpend: true, tag, deliveryMode: 'download' };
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
  assert.equal(done.state, 'saved');
  assert.equal(state.downloads, 1);
  const writes = state.calls.filter((c) => c.method === 'POST');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].body.conversationId, '1');
  assert.deepEqual(writes[0].body.content, [{ type: 'text', text: '海岸' }]);
});
const signed = (key) => mediaOrigin + '/' + key + '?Expires=4102444800&OSSAccessKeyId=example&Signature=mock';

test('online by default, bypasses a blocked browser queue and refreshes without download or resubmit', async () => {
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
    deliveryMode: 'download',
  });
  const done = await q.read('A', { deliveryId: result.deliveryId, waitSeconds: 1 });
  assert.equal(done.state, 'saved');
  assert.equal(state.page.data.nodes[1].data.result, 'private/new.mp4');
  assert.deepEqual(state.page.data.metadata, { preserved: true });
  assert.equal((await run('spark_canvas_download', { ...board, nodeId: 'n2' })).bytes, 12);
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

test('missing capability requires a choice even when a model has only one option', async () => {
  const { http } = offline();
  const list = await models(http);
  const result = selectVideo(list, { model: list.find((item) => item.draft).label });
  assert.deepEqual(result.pending.questions[0].options, ['全能参考']);
  assert.equal(result.pending.questions[0].key, 'capability');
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
