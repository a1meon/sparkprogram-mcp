import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, symlink, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Tickets, plan, sitePath, validateFiles, unique } from '../src/domain.mjs';
import { requireTag, matchTag } from '../src/tags.mjs';
import { verifySettings } from '../src/generate.mjs';
import { Runtime } from '../src/runtime.mjs';
import { tools } from '../src/tools.mjs';
const tag = { primary: '剧组A', secondary: '第三集' };

test('multimodal alias expansion preserves order, repeat references and Unicode', () => {
  const files = [
    { path: 'a.JPEG', alias: '光线' },
    { path: '音频.wav' },
    { path: '1.mp4' },
    { path: 'b.png', alias: '角色' },
  ];
  const p = plan('参考@{角色}和@{光线}，听@音频1\n＠视频1 @图片1', files);
  assert.deepEqual(p.mentions, ['图片2', '图片1', '音频1', '视频1', '图片1']);
  assert.equal(p.canonical, '参考@图片2和@图片1，听@音频1\n@视频1 @图片1');
  assert.deepEqual(p.unused, []);
});
test('unbound or malformed references and repeated aliases are refused', () => {
  for (const input of ['@图片1', '@{角色}', '@{角色', '@图片 1', '@音频0']) assert.throws(() => plan(input));
  assert.throws(() =>
    plan('p', [
      { path: 'a.png', alias: 'x' },
      { path: 'b.jpg', alias: 'x' },
    ]),
  );
  assert.throws(() => plan('p', [{ path: 'a.json' }]));
});
test('file allowlist resolves symlinks and checks binary headers', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const sub = join(dir, 'allowed');
  await mkdir(sub);
  const real = join(sub, 'x.png');
  await writeFile(real, Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex'));
  await writeFile(join(sub, 'bad.png'), 'text');
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'private.png'), 'not an image');
  await symlink(outside, join(sub, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  const read = (f) => validateFiles(plan('p', [{ path: join(sub, f) }]).files, [sub]);
  assert.ok((await read('x.png'))[0].bytes > 0);
  await assert.rejects(read('bad.png'), /文件头/);
  await assert.rejects(read(join('escape', 'private.png')), /允许目录/);
  await assert.rejects(validateFiles(plan('p', [{ path: real }, { path: real }]).files, [sub]), /重复/);
});
test('origin guard and ambiguity guard', () => {
  assert.equal(sitePath('https://ai.sparkprogram.cn/generate'), '/generate');
  for (const url of [
    'https://ai.sparkprogram.cn.example.com/generate',
    'http://ai.sparkprogram.cn/',
    'https://user@ai.sparkprogram.cn/generate',
  ])
    assert.throws(() => sitePath(url));
  assert.throws(() => unique([1, 1], (x) => x === 1, 'id'));
});
test('tag policy fails closed on missing, guessed, mismatched or partial tags', () => {
  for (const primary of ['', undefined, '请选择一级项目', '不确定', '默认', '上次'])
    assert.throws(() => requireTag({ primary }), /用户/);
  assert.throws(() => matchTag({ primary: '另一个' }, tag));
  assert.throws(() => matchTag({ primary: '剧组A' }, tag));
  assert.throws(() => matchTag(tag, { primary: '剧组A' }));
  assert.throws(() => matchTag({ primary: '剧组A', needsSecondary: true }, { primary: '剧组A' }));
  assert.deepEqual(
    matchTag({ primary: '剧组A', needsSecondary: true }, { primary: '剧组A', primaryOnly: true }),
    { primary: '剧组A', secondary: null },
  );
  assert.deepEqual(matchTag(tag, tag), tag);
});
test('no create, rebind, prepare, graph change or submit without a tag', async () => {
  let opened = 0;
  const runtime = new Runtime({
    page() {
      opened++;
    },
  });
  for (const name of [
    'spark_new_session',
    'spark_bind',
    'spark_prepare',
    'spark_submit',
    'spark_canvas_prepare',
    'spark_canvas_add_node',
    'spark_canvas_connect',
  ]) {
    await assert.rejects(runtime.call('c', name, {}), /tag/);
  }
  await assert.rejects(
    runtime.call('c', 'spark_prepare', { prompt: 'test', tag: { primary: '待定' } }),
    /用户/,
  );
  assert.equal(opened, 0);
});
test('one-use tickets are scoped to client, snapshot and expiry', () => {
  let now = 0;
  const t = new Tickets(() => now),
    state = { prompt: 'a', tag },
    id = t.issue('A', 'g', state).ticket;
  assert.throws(() => t.take('B', id));
  const item = t.take('A', id);
  t.verify(item, state);
  assert.throws(() => t.verify(item, { ...state, prompt: 'b' }));
  assert.throws(() => t.verify(item, { ...state, tag: { primary: '其他' } }));
  assert.throws(() => t.take('A', id));
  const expired = t.issue('A', 'g', state).ticket;
  now = 600001;
  assert.throws(() => t.take('A', expired));
  const old = t.issue('A', 'g', state).ticket;
  t.issue('B', 'g', state);
  assert.throws(() => t.take('A', old));
});
test('submit rejects different project or absent confirmation before any click', async () => {
  const r = new Runtime({});
  const { ticket } = r.tickets.issue('A', 'generate', {}, { tag });
  await assert.rejects(r.call('A', 'spark_submit', { ticket, tag }), /confirmSpend/);
  await assert.rejects(
    r.call('A', 'spark_submit', { ticket, tag: { primary: 'B' }, confirmSpend: true }),
    /标签/,
  );
  await assert.rejects(r.call('A', 'spark_submit', { ticket, tag, confirmSpend: true }), /无效/);
  assert.equal(
    tools.spark_submit.schema.safeParse({ ticket: randomUUID(), tag, confirmSpend: false }).success,
    false,
  );
});
test('parameter mismatch and silently downgraded resolution stop generation', () => {
  verifySettings(
    { resolution: '1080p', duration: 4, ratio: '16:9' },
    { resolution: '1080P', duration: 4, ratio: '16 : 9' },
  );
  assert.throws(() => verifySettings({ resolution: '1080p' }, { resolution: '480p' }));
  assert.throws(() => verifySettings({ model: 'Seedance2.5' }, { model: 'Seedance2.5（样片模式）' }));
});

test('review cannot turn a plain @ string or a missing media item into a valid binding', async () => {
  const { checkDraft } = await import('../src/generate.mjs');
  const entry = { prompt: '参考@图片1，复用@图片1', labels: ['图片1'], bindings: ['图片1', '图片1'] };
  checkDraft(entry);
  assert.throws(() => checkDraft({ ...entry, bindings: [] }), /未绑定/);
  assert.throws(() => checkDraft({ ...entry, labels: [] }), /缺少/);
  assert.throws(() => checkDraft({ ...entry, prompt: '  ' }), /草稿为空/);
});
