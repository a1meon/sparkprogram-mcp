// A stand-in for SparkAI, its storage and the public pages that the program
// reads. It keeps state, so a test can follow one film from order to export.
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { film } from './film.mjs';

export const storage = 'xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com';
const token = 'test-only';
const cell = (s) => '<br>' + s + '<br> ';
const prices =
  '|模型 |输出视频分辨率 |<br>在线推理单价<br><br>输入不含视频<br><br>元/M token<br> |<br>在线推理单价<br><br>输入包含视频<br><br>元/M token<br> |\n|---|---|---|---|\n' +
  '|Doubao\\-Seedance\\-2.6 |720p |' + cell('70.00') + '|' + cell('42.00') + '|\n';

export async function openSite() {
  const movie = await film();
  const site = {
    sessions: [{ id: '1', title: '海边 第8集', tags: [{ id: '20' }], isPinned: false }],
    projects: [{ id: '2', name: '海边画布', ipId: '20', ipName: '海边' }],
    board: { id: '3', name: '分镜', projectId: '2', version: 1, data: { nodes: [], edges: [] } },
    tasks: new Map(),
    objects: new Map([['works/7.mp4', movie]]),
    // What left this computer, in order.
    paid: [],
    writes: [],
    uploads: [],
    downloads: [],
    windows: [],
    unexpected: [],
    // Choices of the person in front of the computer.
    user: { account: 'tester', password: 'test-only' },
    folder: '',
    frames: undefined,
    client: { installed: '26.1.0', newest: '26.2.0' },
    polls: 1, // status reads before a film is finished
    link: (key) => 'https://' + storage + '/' + key + '?Expires=4102444800&OSSAccessKeyId=test&Signature=test',
  };
  const alive = new Set();
  const parts = new Map();
  const add = (body) => {
    const id = String(900 + site.tasks.size);
    site.tasks.set(id, { id, body, polls: 0 });
    return { taskId: id };
  };
  const row = (task, step = false) => {
    if (step) task.polls++;
    const done = task.polls > site.polls,
      key = 'users/42/123/video/' + task.id + '.mp4';
    if (done) site.objects.set(key, movie);
    const { body } = task;
    return {
      taskId: task.id,
      conversationId: body.conversationId,
      status: done ? 'succeeded' : task.polls ? 'running' : 'queued',
      promptText: body.prompt ?? body.content?.[0]?.text,
      materialsJson: JSON.stringify(body.content ?? []),
      model: 'Seedance2.6',
      resolution: body.resolution,
      ratio: body.ratio,
      duration: body.duration,
      ...(done ? { videoPlayUrl: site.link(key), ossVideoObjectKey: key, usageCompletionTokens: 1000000 } : {}),
    };
  };
  const finished = () => [...site.tasks.values()].filter((t) => t.polls > site.polls);
  const api = (method, path, body) => {
    const known = (value) => value ?? missing();
    const missing = () => {
      throw new Error(method + ' ' + path);
    };
    const [, group, key] = /^(.*?)\/(\d+)(?:\/\w+)?$/.exec(path) ?? [];
    if (method === 'POST')
      switch (path) {
        case 'user/login':
          return { token, uid: '123', spaceId: '42' };
        case 'ai/conversation': {
          const id = String(10 + site.sessions.length);
          site.sessions.push({ id, title: body.title, tags: body.tagIds.map((id) => ({ id })), isPinned: false });
          return { id };
        }
        case 'ai/video-generation/task':
        case 'ai/video-generation/extend':
        case 'ai/image-generation/task':
          site.paid.push(body);
          return add(body);
        default:
          return missing();
      }
    if (method === 'PUT') {
      if (group === 'canvas/projects') {
        known(site.projects.find((p) => p.id === key)).ipId = body.ipId;
        return true;
      }
      if (group === 'ai/conversation') {
        const session = known(site.sessions.find((s) => s.id === key));
        Object.assign(session, { title: body.title, tags: body.tagIds.map((id) => ({ id })) });
        return true;
      }
      if (path !== 'canvases/3' || body.version !== site.board.version) return missing();
      site.board = { ...site.board, data: body.data, version: site.board.version + 1 };
      return { version: site.board.version };
    }
    const asset = { id: '7', duration: 4.5, ossVideoObjectKey: 'works/7.mp4', videoPlayUrl: site.link('works/7.mp4') };
    switch (path) {
      case 'module/user/list':
        return ['seedance_25', 'seedance_2.6', '1080p_permission'].map((moduleCode) => ({ moduleCode }));
      case 'space/config/seedance-model-list':
        return [{ endpointId: 'm26', modelType: 4, modelTypeLabel: 'Seedance2.6' }];
      case 'ai/conversation-tag/enabled-list':
        return [{ id: '20', name: '海边', children: [] }, { id: '30', name: '山里', children: [{ id: '31', name: '第一季' }] }];
      case 'ai/conversation/page':
        return { records: site.sessions };
      case 'canvas/projects':
        return site.projects;
      case 'canvas/projects/2/canvases':
        return [{ id: '3', name: '分镜', recentlyUsed: true }];
      case 'canvases/3':
        return site.board;
      case 'oss/sts':
        return { AccessKeyId: 'test', AccessKeySecret: 'test', SecurityToken: 'test' };
      case 'ai/video-asset/page':
        return { pages: 1, records: [{ asset }] };
      case 'ai/video-asset/7/detail':
        return { asset, generationTask: { taskId: '700', status: 'succeeded', promptText: '旧作品', model: 'Seedance2.6', resolution: '720p', videoPlayUrl: asset.videoPlayUrl, ossVideoObjectKey: 'works/7.mp4' } };
    }
    if (group === 'ai/conversation') {
      const records = [...site.tasks.values()].filter((t) => t.body.conversationId === key).map((t) => row(t));
      return { ...known(site.sessions.find((s) => s.id === key)), generationTaskPage: { pages: 1, records } };
    }
    if (group === 'ai/video-generation/task') return row(known(site.tasks.get(key)), true);
    if (group === 'ai/task') {
      const task = known(site.tasks.get(key));
      const state = row(task, true);
      const image = !task.body.duration;
      if (state.status !== 'succeeded') return { taskId: key, status: state.status };
      if (image) site.objects.set('works/' + key + '.png', Buffer.from('\x89PNG\r\n\x1a\npicture', 'latin1'));
      return { taskId: key, status: 'succeeded', result: image ? { urls: ['works/' + key + '.png'] } : { url: state.ossVideoObjectKey } };
    }
    return missing();
  };
  const store = (method, url, body, res) => {
    const key = decodeURIComponent(url.pathname.slice(1)),
      upload = url.searchParams.get('uploadId');
    const ok = (data = '', headers = {}) => res.writeHead(200, { 'x-oss-request-id': 'test', etag: '"test"', ...headers }).end(data);
    if (method === 'POST' && url.searchParams.has('uploads')) {
      const id = randomUUID();
      parts.set(id, new Map());
      return ok(`<?xml version="1.0"?><InitiateMultipartUploadResult><Bucket>b</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`);
    }
    if (method === 'PUT' && upload) {
      parts.get(upload).set(Number(url.searchParams.get('partNumber')), body);
      return ok();
    }
    if (method === 'POST' && upload) {
      const pieces = [...parts.get(upload)].sort(([a], [b]) => a - b);
      site.objects.set(key, Buffer.concat(pieces.map(([, bytes]) => bytes)));
      site.uploads.push({ key, parts: pieces.length });
      return ok(`<?xml version="1.0"?><CompleteMultipartUploadResult><Bucket>b</Bucket><Key>${key}</Key><ETag>"test"</ETag></CompleteMultipartUploadResult>`);
    }
    if (method === 'PUT') {
      site.objects.set(key, body);
      site.uploads.push({ key, parts: 1 });
      return ok();
    }
    const bytes = site.objects.get(key);
    if (method === 'HEAD') return res.writeHead(bytes ? 200 : 404, { 'x-oss-request-id': 'test' }).end();
    if (method !== 'GET' || !bytes) throw new Error(method + ' storage ' + key);
    // A small picture is made by the storage. It is not a download.
    if (url.searchParams.has('x-oss-process')) return ok(bytes, { 'content-length': bytes.length, 'content-type': 'image/png' });
    site.downloads.push(key);
    ok(bytes, { 'content-length': bytes.length, 'content-type': 'video/mp4' });
  };
  // Commands that only return text: the folder picker and the client version.
  const native = ({ exe, args }) => {
    const text = args.join(' ');
    if (/choose folder|FolderBrowserDialog/.test(text)) return site.folder + '\n';
    // Where the user saves one film, and which file they pick. Empty is Cancel.
    if (/choose file name|SaveFileDialog/.test(text)) return (site.target ?? '') + '\n';
    if (/choose file |OpenFileDialog/.test(text)) return (site.picked ?? '') + '\n';
    if (/CFBundleIdentifier/.test(text)) return 'com.openai.codex\n';
    if (/CFBundleShortVersionString|Get-AppxPackage/.test(text)) return site.client.installed + '\n';
    if (/ms-windows-store:/.test(text)) return site.windows.push({ kind: 'store' }), '';
    if (exe === '/bin/ps') return ' 1 /Applications/Codex.app/Contents/MacOS/Codex\n';
    throw new Error('system program ' + exe);
  };
  const server = createServer(async (req, res) => {
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const [, host, rest] = /^\/([^/]+)(\/.*)?$/.exec(req.url);
      const url = new URL('http://' + (host.startsWith('__') ? 'test' : host) + (rest ?? '/'));
      const json = (data) => res.setHeader('content-type', 'application/json').end(JSON.stringify(data));
      if (host === '__alive') {
        res.write(' ');
        alive.add(res);
        res.once('close', () => alive.delete(res));
        return;
      }
      if (host === '__native') return res.end(native(JSON.parse(body)));
      if (host === '__window') {
        const request = JSON.parse(body);
        site.windows.push(request);
        if (request.kind === 'login') return json(site.user);
        const { input } = request;
        const times = Array.from({ length: input?.count ?? 1 }, (_, i) => (input?.start ?? 0) + i / 10);
        return json({ answer: request.kind === 'frames' ? JSON.stringify({ jpeg: '/9j/AAAA', times, duration: 4.5 }) : 'ready' });
      }
      if (host === storage) return store(req.method, url, body, res);
      if (host === 'docs.volcengine.com') return res.end(prices);
      if (host === 'persistent.oaistatic.com')
        return url.pathname.endsWith('.json')
          ? json({ buildVersion: site.client.newest })
          : res.end(`<sparkle:shortVersionString>${site.client.newest}</sparkle:shortVersionString>`);
      if (host !== 'apis.sparkprogram.cn') throw new Error('address ' + host);
      const path = url.pathname.replace('/sys/v1/', '');
      if (path !== 'user/login' && req.headers.t !== token) return res.writeHead(401).end('{}');
      const input = body.length ? JSON.parse(body) : undefined;
      const result = api(req.method, path, input);
      if (req.method !== 'GET' && path !== 'user/login') site.writes.push(req.method + ' ' + path);
      json({ status: 200, result });
    } catch (error) {
      site.unexpected.push(error.message);
      res.writeHead(599).end('{}');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return Object.assign(site, {
    movie,
    finished,
    address: 'http://127.0.0.1:' + server.address().port,
    // End the background service, as a restart of the computer would.
    async stopWorker() {
      for (const res of alive) res.destroy();
      while (alive.size) await new Promise((r) => setTimeout(r, 10));
      await new Promise((r) => setTimeout(r, 250));
    },
    async close() {
      await this.stopWorker();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  });
}
