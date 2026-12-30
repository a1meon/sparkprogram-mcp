import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The allowed folders are read once, so choose them before loading the service.
const dir = await mkdtemp(join(tmpdir(), 'spark-confirm-'));
process.env.SPARK_UPLOAD_ROOTS = dir;
const { Runtime } = await import('../src/runtime.mjs');
const { ReceiptStore } = await import('../src/receipts.mjs');
const { ParagraphStore } = await import('../src/paragraphs.mjs');
const { stepFor } = await import('../src/parameters.mjs');
after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));

const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(32)]);
const client = '00000000-0000-4000-8000-00000000000a';
const tag = { primary: '海边' };
const model = '离线模型';
let files = 0;
async function picture(name) {
  const path = join(dir, ++files + name);
  await writeFile(path, png);
  return path;
}
async function service(t) {
  const store = await mkdtemp(join(dir, 'store-'));
  const site = { posts: [], uploads: [], sessions: [{ id: '1', title: '样片', tags: [{ id: '20' }] }], paid: [] };
  t.mock.method(globalThis, 'fetch', async (address, { method, body }) => {
    const path = address.pathname.replace('/sys/v1/', '');
    const ok = (result) => Response.json({ status: 200, result });
    if (method === 'POST') site.posts.push(path);
    if (method === 'POST' && path === 'ai/conversation') {
      const { title, tagIds } = JSON.parse(body);
      const id = String(6 + site.sessions.length);
      site.sessions.push({ id, title, tags: [{ id: tagIds[0] }] });
      return ok(id);
    }
    if (method === 'POST' && path === 'ai/video-generation/task') {
      site.paid.push(JSON.parse(body));
      return ok({ taskId: String(899 + site.paid.length) });
    }
    if (path === 'ai/conversation/page') return ok(site.sessions);
    if (path === 'ai/conversation-tag/enabled-list') return ok([{ id: '20', name: '海边' }]);
    if (path === 'module/user/list') return ok([{ moduleCode: 'seedance_25' }]);
    if (path === 'space/config/seedance-model-list')
      return ok([{ endpointId: 'model', modelType: 3, modelTypeLabel: model }]);
    throw Error('unexpected ' + method + ' ' + path);
  });
  const account = { token: 'test-only', uid: '123', spaceId: '42' };
  const runtime = new Runtime({ read: async () => ({ ...account }), receipts: new ReceiptStore(store) });
  const call = async (tool, input) => {
    const active = runtime.clients.get(client);
    if (active) {
      active.paragraphs = new ParagraphStore(store);
      active.media = {
        upload: async (_, list) => {
          site.uploads.push(...list.map((f) => f.path));
          return list.map(() => ({ kind: 'image', url: 'users/2/1/image/a.png' }));
        },
      };
    }
    return runtime.call(client, tool, input);
  };
  await call('spark_sessions', {});
  const submit = (draft) =>
    call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true, autoDeliver: false });
  return { site, call, submit };
}
const segment = (n, more = {}) => ({
  tag,
  prompt: '海浪拍岸' + n,
  segmentName: '海边8-5-' + n,
  model,
  resolution: '720p',
  suggestedDuration: 12,
  ...more,
});

test('nothing leaves the computer until the listed files and settings are agreed to', async (t) => {
  const { site, call, submit } = await service(t);
  const references = [{ path: await picture('角色.png'), alias: '角色' }];
  const asked = await call('spark_check', { ...segment(1), session: '样片', prompt: '@{角色}看海', references });
  assert.equal(asked.status, 'needs_confirmation');
  assert.equal(asked.ticket, undefined);
  const { text, options } = asked.question;
  for (const part of [/项目标签：海边/, /会话：样片/, /模式：全能参考（默认）/, /比例：16:9（默认）/, /分辨率：720p/, /时长：12 秒（Skill 建议）/, /消耗额度/])
    assert.match(text, part);
  assert.doesNotMatch(text, /提示词|素材：|角色|看海/, 'the prompt and the files are not repeated');
  assert.deepEqual(options, ['确认同意，上传并生成', '修改参数', '取消']);
  assert.deepEqual([site.posts, site.uploads], [[], []]);

  const { checkId } = asked;
  await assert.rejects(call('spark_prepare', { checkId }), /素材不一致/);
  await assert.rejects(call('spark_prepare', { checkId, references, ratio: '9:16' }), /不能在这一步改 ratio/);
  assert.deepEqual([site.posts, site.uploads], [[], []]);

  const draft = await call('spark_prepare', { checkId, references });
  assert.equal(draft.confirmed, true);
  assert.equal(draft.question, undefined, 'the user is not asked twice');
  assert.deepEqual(site.uploads.length, 1);
  assert.deepEqual(site.posts, []);
  await submit(draft);
  assert.equal(site.paid.length, 1);
  assert.deepEqual([site.paid[0].ratio, site.paid[0].duration, site.paid[0].resolution], ['16:9', 12, '720p']);
  await assert.rejects(call('spark_prepare', { checkId, references }), /已失效或已使用/);
  assert.equal(site.paid.length, 1);
});

test('a file edited after the user agreed is not uploaded', async (t) => {
  const { site, call } = await service(t);
  const path = await picture('场景.png');
  const references = [{ path }];
  const { checkId } = await call('spark_check', { ...segment(1), session: '样片', prompt: '@图片1', references });
  await writeFile(path, Buffer.concat([png, Buffer.from('other')]));
  await assert.rejects(call('spark_prepare', { checkId, references }), /再次确认/);
  assert.deepEqual([site.posts, site.uploads], [[], []]);
});

test('unknown settings are asked, and a revision never falls back to the default frame', async (t) => {
  const { site, call, submit } = await service(t);
  const keys = (r) => r.questions.map((q) => q.key);
  const bare = { tag, session: '样片', prompt: '海' };
  assert.deepEqual(keys(await call('spark_check', bare)), ['model']);
  assert.deepEqual(keys(await call('spark_check', { ...bare, model })), ['resolution', 'duration']);
  const first = { ...segment(1), session: '样片', paragraphId: 'SD-AAAAA1', ratio: '9:16' };
  const { checkId } = await call('spark_check', first);
  await submit(await call('spark_prepare', { checkId }));
  assert.equal(site.paid[0].ratio, '9:16');
  const again = { ...first, ratio: undefined, prompt: '海浪更大' };
  assert.deepEqual(keys(await call('spark_check', again)), ['ratio']);
  const renamed = { ...again, paragraphId: 'SD-AAAAA2', supersedes: 'SD-AAAAA1' };
  assert.deepEqual(keys(await call('spark_check', renamed)), ['ratio']);
});

test('segments checked together share one new session and are each submitted once', async (t) => {
  for (const choice of [{ newSession: '海边 第8集' }, { session: '新建会话「海边 第8集」' }]) {
    const { site, call, submit } = await service(t);
    site.sessions[0].title = '海边 第2集';
    const checks = [];
    for (const n of [1, 2, 3]) checks.push(await call('spark_check', segment(n, choice)));
    assert.match(checks[2].question.text, /会话：海边 第8集（新建）/);
    assert.match(checks[2].next, /还有 2 段/);
    assert.equal(site.sessions.length, 1);
    const drafts = [];
    for (const { checkId } of checks) drafts.push(await call('spark_prepare', { checkId }));
    assert.equal(site.sessions.length, 2);
    for (const draft of drafts) await submit(draft);
    assert.equal(site.paid.length, 3);
    assert.deepEqual([...new Set(site.paid.map((b) => b.conversationId))], ['7']);
    t.mock.restoreAll();
  }
});

test('changed settings replace the earlier question, and two unnamed segments never hide each other', async (t) => {
  const { call } = await service(t);
  const old = await call('spark_check', { ...segment(1), session: '样片' });
  const next = await call('spark_check', { ...segment(1), session: '样片', ratio: '9:16' });
  await assert.rejects(call('spark_prepare', { checkId: old.checkId }), /已失效/);
  assert.equal((await call('spark_prepare', { checkId: next.checkId })).settings.ratio, '9:16');
  const plain = { ...segment(1), session: '样片', segmentName: undefined };
  await call('spark_check', plain);
  await assert.rejects(call('spark_check', { ...plain, prompt: '另一段' }), /尚未命名/);
});

test('a whole segment sent to the upload step is only checked', () => {
  assert.equal(stepFor('spark_prepare', { prompt: '海' }), 'spark_check');
  assert.equal(stepFor('spark_prepare', { checkId: 'x' }), 'spark_prepare');
  assert.equal(stepFor('spark_submit', {}), 'spark_submit');
});
