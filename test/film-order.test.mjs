import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

// The allowed folders are read once, so choose them before loading the service.
const dir = await mkdtemp(join(tmpdir(), 'spark-film-'));
process.env.SPARK_UPLOAD_ROOTS = dir;
const { Runtime } = await import('../src/runtime.mjs');
const { ReceiptStore } = await import('../src/receipts.mjs');
const { ParagraphStore } = await import('../src/paragraphs.mjs');
const { arrangeFilm, aroundShot, filmMarks } = await import('../src/film-order.mjs');
const { missing, thumbnails } = await import('../src/api-media.mjs');
const { promptShots } = await import('../src/playback.mjs');
after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));

const png = Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(32)]);
const client = '00000000-0000-4000-8000-00000000000a';
const tag = { primary: '海边' };
const model = '离线模型';
const pid = (n) => 'SD-AAAA' + 'ABCDEFGHJKLMNPQRSTUVWXYZ'[n >> 3] + 'ABCDEFGHJKLMNPQRSTUVWXYZ'[n % 8];
async function picture(name) {
  const path = join(dir, name);
  await writeFile(path, png);
  return path;
}
// The text names the version and the shot, so a mix-up cannot go unnoticed.
const write = (v, n) =>
  ['黄昏沙滩，@图片1是林夏，@图片2是沙滩。', ...Array.from({ length: n }, (_, i) => '镜头' + (i + 1) + '：V' + v + '的第' + (i + 1) + '镜，@图片1看向海面'), '', '全片不要字幕。'].join('\n');

async function service(t) {
  const store = await mkdtemp(join(dir, 'store-'));
  const site = { uploads: [], tasks: new Map(), paid: [], gone: [] };
  t.mock.method(globalThis, 'fetch', async (address, { method, body }) => {
    const path = address.pathname.replace('/sys/v1/', '');
    const ok = (result) => Response.json({ status: 200, result });
    if (method === 'POST' && path === 'ai/video-generation/task') {
      const task = JSON.parse(body);
      const taskId = String(900 + site.paid.push(task));
      site.tasks.set(taskId, {
        taskId, conversationId: '1', status: 'succeeded', promptText: task.prompt ?? task.content[0].text,
        materialsJson: JSON.stringify(task.content), model, resolution: task.resolution, ratio: task.ratio, duration: task.duration,
      });
      return ok({ taskId });
    }
    const [, taskId] = /^ai\/video-generation\/task\/(\d+)$/.exec(path) ?? [];
    if (taskId) return ok(site.tasks.get(taskId));
    if (path === 'ai/conversation/page') return ok([{ id: '1', title: '样片', tags: [{ id: '20' }] }]);
    if (path === 'ai/conversation-tag/enabled-list') return ok([{ id: '20', name: '海边' }]);
    if (path === 'module/user/list') return ok([{ moduleCode: 'seedance_25' }]);
    if (path === 'space/config/seedance-model-list')
      return ok([{ endpointId: 'model', modelType: 3, modelTypeLabel: model }]);
    throw Error('unexpected ' + method + ' ' + path);
  });
  const start = () => {
    const runtime = new Runtime({ read: async () => ({ token: 'test-only', uid: '123', spaceId: '42' }), receipts: new ReceiptStore(store) });
    return async (tool, input) => {
      const active = runtime.clients.get(client);
      if (active) {
        active.paragraphs = new ParagraphStore(store);
        active.media = {
          upload: async (_, list) =>
            list.map((f) => ({ kind: 'image', url: 'users/42/123/image/' + site.uploads.push(f.path) + '.png' })),
          missing: async (_, keys) => keys.filter((k) => site.gone.includes(k)),
          thumbnails: async (_, list) => list.map(() => 'data:image/jpeg;base64,/9g='),
        };
      }
      return runtime.call(client, tool, input);
    };
  };
  const call = start();
  await call('spark_sessions', {});
  return { site, call, start, store };
}

// The case from the request: 17 versions, and the last one has only two shots.
//   01 V8-1   02 V9-2   03 V9-3   04 V8-4   05 V17-1   06 V17-2   07 V10-3
async function sevenShots(t, mapped) {
  const made = await service(t);
  const { call } = made;
  const references = [{ path: await picture('林夏.png') }, { path: await picture('沙滩.png') }];
  const ids = {};
  let last;
  const list = (v = last) => call('spark_cut_list', { taskId: ids[v], paragraphId: pid(v) });
  const keep = async (v, ...shots) => {
    const { revision, items } = await list(v);
    const next = shots.map((shot) => ({
      taskId: ids[v], paragraphId: pid(v), source: 'session', shot, start: (shot - 1) * 2, end: shot * 2, decision: 'keep', note: '',
    }));
    return call('spark_cut_edit', { taskId: ids[v], revision, items: [...items, ...next] });
  };
  const generate = async (v, count, storyboard) => {
    const { checkId } = await call('spark_check', {
      tag, session: '样片', model, resolution: '720p', ratio: '16:9', duration: 10, segmentName: '海边8-5-1', references,
      paragraphId: pid(v), ...(last ? { supersedes: pid(last) } : {}), prompt: write(v, count), ...(mapped && storyboard ? { storyboard } : {}),
    });
    const { ticket } = await call('spark_prepare', { checkId, references });
    ids[v] = (await call('spark_submit', { ticket, tag, confirmSpend: true, autoDeliver: false })).id;
    last = v;
  };
  for (let v = 1; v <= 9; v++) await generate(v, 7);
  await keep(8, 1);
  await keep(9, 2, 3);
  await keep(8, 4);
  const first = [{ from: [1], reuse: 8 }, { from: [2], reuse: 9 }, { from: [3], reuse: 9 }, { from: [4], reuse: 8 }];
  for (let v = 10; v <= 16; v++) await generate(v, 3, [...first, { from: [5] }, { from: [6] }, { from: [7] }]);
  if (mapped) await keep(10, 3);
  await generate(17, 2, [...first, { from: [5] }, { from: [6] }, { from: [7], reuse: 10 }]);
  await keep(17, 1, 2);
  if (!mapped) await keep(10, 3);
  return { ...made, ids, list, keep, references };
}
const label = (ids) => ({ cells }) =>
  cells.map((c) => 'V' + Object.keys(ids).find((v) => ids[v] === c.taskId) + '-' + c.shot);
const seven = ['V8-1', 'V9-2', 'V9-3', 'V8-4', 'V17-1', 'V17-2', 'V10-3'];

for (const mapped of [true, false])
  test('seven shots from four versions stay in the film ' + (mapped ? 'with' : 'without') + ' a saved storyboard', async (t) => {
    const { call, start, ids, list } = await sevenShots(t, mapped);
    const names = label(ids);
    const view = await list();
    assert.deepEqual(names(view.film), seven);
    assert.equal(view.items.length, 7);
    // Every shot of the film also has a number in the storyboard of the segment.
    assert.equal(view.board.length, 7);
    assert.equal(new Set(view.board).size, 7);

    // Mix the versions, then open the player again in a new process.
    const cells = view.film.cells.map((c) => c.id);
    const mixed = [cells[6], ...cells.slice(0, 6)];
    const moved = await call('spark_cut_film', { taskId: ids[17], act: { do: 'order', cells: mixed } });
    assert.deepEqual(names(moved.film), ['V10-3', ...seven.slice(0, 6)]);
    const again = start();
    await again('spark_sessions', {});
    for (const v of [17, 8, 9]) {
      const reopened = await again('spark_cut_list', { taskId: ids[v], paragraphId: pid(v) });
      assert.deepEqual(reopened.film.cells.map((c) => c.id), mixed, 'opened from V' + v);
    }
    // Marking a backup, or removing a kept shot, moves nothing else.
    const { revision, items } = await list();
    const without = items.filter((m) => m.taskId !== ids[17] || m.shot !== 1);
    const less = await call('spark_cut_edit', { taskId: ids[17], revision, items: without });
    assert.deepEqual(names(less.film), ['V10-3', 'V8-1', 'V9-2', 'V9-3', 'V8-4', 'V17-2']);
    await assert.rejects(call('spark_cut_film', { taskId: ids[17], act: { do: 'omit', cell: 99999 } }), /成片顺序已更新/);
  });

test('a partial take keeps the original shot number in its lookup and confirmation', async (t) => {
  const { call, ids } = await sevenShots(t, true);
  const retake = { taskId: ids[17], shot: 1 };
  const about = await call('spark_shot', retake);
  assert.deepEqual([about.storyboardShot, about.shot], [5, 1]);
  assert.match(about.prompt.shot, /^镜头1：V17的第1镜/);
  const references = [{ from: '图片1' }, { from: '图片2' }];
  const check = await call('spark_check', { retake, prompt: write(17, 1), references, duration: 5 });
  assert.match(check.question.text, /单独重拍：V17 镜头 05（成片 05）/);
});

test('one shot of an old version is made again alone and takes its own place', async (t) => {
  const { site, call, ids, list, keep, references } = await sevenShots(t, true);
  const names = label(ids);
  const about = await call('spark_shot', { taskId: ids[8], shot: 4 });
  assert.equal(about.version, 'V8');
  assert.equal(about.filmShot, 4);
  // Its own text, never the same number of another version.
  assert.match(about.prompt.shot, /^镜头4：V8的第4镜/);
  assert.doesNotMatch(about.prompt.shot, /不要字幕|V9|V17/);
  assert.match(about.prompt.global, /图片1是林夏[\s\S]*不要字幕/);
  assert.deepEqual(about.references.map((r) => [r.label, r.name]), [['图片1', '林夏.png'], ['图片2', '沙滩.png']]);
  assert.equal(about.settings.model, model);
  assert.equal(about.settings.ratio, '16:9');
  // The neighbours come from the film, not from V8 itself.
  assert.deepEqual([about.before.version, about.before.shot, about.after.version, about.after.shot], [9, 3, 17, 1]);
  assert.equal(about.watch.before.taskId, ids[9]);
  assert.equal(about.watch.after.taskId, ids[17]);
  assert.ok(about.watch.shot.taskId === ids[8]);
  assert.doesNotMatch(JSON.stringify(about), /users\/|https?:|Signature/);
  // The card gets pictures, and no storage key either.
  const card = await call('spark_cut_shot', { taskId: ids[8], shot: 4 });
  assert.match(card._pictures[0], /^data:image\/jpeg/);
  assert.doesNotMatch(JSON.stringify(card), /users\//);

  const retake = { taskId: ids[8], shot: 4 };
  const swapped = [{ path: await picture('正确的林夏.png'), alias: '林夏' }, { from: '图片2' }];
  const prompt = '@图片1在@图片2回头，看向画面左侧的海面。\n镜头1：V8的第4镜，@图片1看向海面';
  const before = { paid: site.paid.length, uploads: site.uploads.length };
  await assert.rejects(call('spark_check', { retake, prompt: write(8, 2), references: swapped }), /只能有一个镜头，提示词里有 2 个/);
  await assert.rejects(call('spark_check', { retake, prompt, references: [{ from: '图片9' }] }), /没有素材 图片9/);
  // The rest of the segment never comes along, with or without its headings.
  const line = write(8, 4).split('\n').slice(1, 5).map((l) => l.replace(/^镜头\d：/, '')).join('。');
  for (const [text, reason] of [
    [prompt + '\n其他镜头保持不变', /其他镜头怎么处理/],
    ['共4个镜头\n' + prompt, /共4个镜头/],
    [prompt + '。接着镜头2：她跪下', /镜头2/],
    ['镜头1：' + line, /只能写这一个镜头/],
  ])
    await assert.rejects(call('spark_check', { retake, prompt: text, references: swapped }), reason);
  await assert.rejects(call('spark_check', { retake, prompt: prompt.replace('在@图片2', ''), references: swapped }), /图片2（沙滩\.png） 没有写进提示词/);
  await assert.rejects(call('spark_check', { retake: { ...retake, shot: 9 }, prompt }), /V8 没有镜头 9/);
  const check = await call('spark_check', { retake, prompt, references: swapped, duration: 5 });
  assert.deepEqual(check.materials, ['图片1：正确的林夏.png', '图片2：沙滩.png（原图片2）']);
  const { text } = check.question;
  assert.match(text, /单独重拍：V8 镜头 04（成片 04），其他镜头不参与生成/);
  assert.match(text, /离线模型（沿用 V8）/);
  assert.match(text, /16:9（沿用 V8）/);
  assert.doesNotMatch(text, /林夏|回头/);
  assert.match(text, /同意上传素材并按[\s\S]*1\. 确认同意，上传并生成/);
  assert.doesNotMatch(check.next, /不会再上传/);
  // Nothing is uploaded when every file is taken over, so the question must not say so.
  const same = await call('spark_check', { retake, prompt, references: [{ from: '图片1' }, { from: '图片2' }], duration: 5, replace: true });
  assert.match(same.question.text, /^是否确认同意按以下参数生成视频[\s\S]*1\. 确认同意，生成/);
  assert.match(same.next, /素材全部沿用 SparkAI 里已有的文件，不会再上传/);
  assert.deepEqual([site.paid.length, site.uploads.length], [before.paid, before.uploads]);

  const { checkId } = await call('spark_check', { retake, prompt, references: swapped, duration: 5, replace: true });
  const draft = await call('spark_prepare', { checkId, references: swapped });
  const made = await call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true, autoDeliver: false });
  ids[18] = made.id;
  assert.deepEqual(made.retakeOf, retake);
  assert.equal(site.paid.length, before.paid + 1);
  const sent = JSON.stringify(site.paid.at(-1));
  assert.doesNotMatch(sent, /镜头2/);
  // Only the wrong picture was replaced. The other file was not sent again.
  assert.deepEqual(site.uploads.slice(before.uploads).map((p) => basename(p)), ['正确的林夏.png']);
  const old = JSON.stringify(site.paid[7]);
  const keys = (s) => [...s.matchAll(/users\/42\/123\/image\/\d+\.png/g)].map(([k]) => k);
  assert.equal(keys(sent)[1], keys(old)[1]);
  assert.notEqual(keys(sent)[0], keys(old)[0]);

  const { takes: [, newest] } = { takes: [0, (await call('spark_cut_list', { taskId: made.id })).takes.at(-1)] };
  assert.equal(newest.version, 18);
  assert.deepEqual(newest.origin, retake);
  const candidate = await call('spark_cut_list', { taskId: made.id, paragraphId: newest.paragraphId });
  assert.deepEqual(names(candidate.film), seven, 'a new shot is only a candidate');

  const mark = { taskId: made.id, paragraphId: newest.paragraphId, source: 'session', shot: 'whole', start: 0, end: 5, decision: 'keep', note: '' };
  const kept = await call('spark_cut_edit', { taskId: made.id, revision: candidate.revision, items: [...candidate.items, mark] });
  const replaced = seven.with(3, 'V18-whole');
  assert.deepEqual(names(kept.film), replaced);
  assert.deepEqual(kept.film.cells.map((c) => c.id), candidate.film.cells.map((c) => c.id));
  assert.equal(kept.items.length, 8, 'the old shot keeps its mark');
  const back = await call('spark_cut_film', { taskId: made.id, act: { do: 'restore', taskId: ids[8], shot: 4 } });
  assert.deepEqual(names(back.film), seven);
  const forth = await call('spark_cut_film', { taskId: made.id, act: { do: 'restore', taskId: made.id, shot: 'whole' } });
  assert.deepEqual(names(forth.film), replaced);
  // Without the new mark, the old version stands in its place again.
  const undone = await call('spark_cut_edit', { taskId: made.id, revision: forth.revision, items: candidate.items });
  assert.deepEqual(names(undone.film), seven);

  // A retake of the retake still belongs to shot 04.
  const again = await call('spark_shot', { taskId: made.id, shot: 1 });
  assert.deepEqual([again.storyboardShot, again.shot, again.filmShot], [4, 1, 4]);
  // A file that is gone from the storage stops before anything is paid.
  site.gone.push(keys(old)[1]);
  await assert.rejects(call('spark_check', { retake, prompt, references: swapped }), /图片2 已不在 SparkAI/);
  // An ordinary segment cannot borrow files.
  await assert.rejects(
    call('spark_check', { tag, session: '样片', model, resolution: '720p', duration: 5, prompt, paragraphId: 'SD-ZZZZZ9', references: [{ from: '图片2' }] }),
    /同时传 retake/,
  );
  assert.equal(site.paid.length, before.paid + 1);
  assert.equal(references.length, 2);
});

const clip = (taskId, shot, start = 0, end = 2, decision = 'keep') => ({ taskId, shot, start, end, decision, note: '' });
const order = ({ cells }) => cells.map((c) => c.taskId + ':' + c.shot);

test('a film that is kept whole can be split, mixed and joined without touching the file', () => {
  const takes = [
    { taskId: 'a', version: 1, slots: ['s1', 's2', 's3'], ends: [2, 4, 6] },
    { taskId: 'b', version: 2, slots: ['s1', 's2', 's3'] },
  ];
  const items = [clip('a', 'whole', 0, 6)];
  let film = arrangeFilm(undefined, items, takes);
  const act = (what, list = items) => (film = arrangeFilm(film, list, takes, what));
  act({ do: 'split', cell: film.cells[0].id });
  assert.deepEqual(order(film), ['a:1', 'a:2', 'a:3']);
  assert.deepEqual(film.clips.map((c) => [c.start, c.end]), [[0, 2], [2, 4], [4, 6]]);
  const ids = film.cells.map((c) => c.id);
  act({ do: 'order', cells: [ids[2], ids[0], ids[1]] });
  assert.deepEqual(order(film), ['a:3', 'a:1', 'a:2']);
  // A better single shot takes the place of one part. Undo brings the part back.
  const more = [...items, clip('b', 2, 2, 4)];
  act(undefined, more);
  assert.deepEqual(order(film), ['a:3', 'a:1', 'b:2']);
  assert.deepEqual(filmMarks(film, more, 'keep').map((v) => v.taskId + ':' + v.shot), ['a:3', 'a:1', 'b:2']);
  act(undefined, items);
  assert.deepEqual(order(film), ['a:3', 'a:1', 'a:2']);
  // Corrected cuts move the parts as well.
  takes[0].ends = [2.5, 4, 6];
  act();
  assert.equal(film.clips[1].end, 2.5);
  act({ do: 'omit', cell: film.cells[1].id });
  assert.deepEqual(order(film), ['a:3', 'a:2']);
  act();
  assert.deepEqual(order(film), ['a:3', 'a:2'], 'a part that was left out stays out');
  act(undefined, [...items, clip('a', 1, 0, 2.5)]);
  assert.deepEqual(order(film), ['a:3', 'a:1', 'a:2'], 'and comes back when it is kept on its own');
  act({ do: 'join', cell: film.cells[0].id });
  assert.ok(order(film).includes('a:whole'));
});

test('shots of unclear origin stay side by side until the user decides', () => {
  const takes = [
    { taskId: 'a', version: 1, slots: ['s1', 's2', 's3'] },
    { taskId: 'b', version: 2, slots: ['s1', 's2'], guess: true },
  ];
  const items = [clip('a', 1), clip('a', 2), clip('b', 1)];
  let film = arrangeFilm(undefined, items, takes);
  assert.deepEqual(order(film).sort(), ['a:1', 'a:2', 'b:1']);
  assert.equal(film.out.length, 0);
  const own = film.cells.find((c) => c.taskId === 'b');
  film = arrangeFilm(film, items, takes, { do: 'only', cell: own.id });
  assert.deepEqual(order(film).sort(), ['a:2', 'b:1']);
  assert.deepEqual(film.aside.map((o) => o.taskId + ':' + o.shot), ['a:1']);
  film = arrangeFilm(film, items, takes, { do: 'add', taskId: 'a', shot: 1 });
  assert.equal(film.cells.length, 3);
  // Without any version data, an old list keeps all its clips and their order.
  assert.deepEqual(order(arrangeFilm(undefined, [clip('x', 3), clip('y', 1), clip('x', 1)])), ['x:3', 'y:1', 'x:1']);
});

test('a shot that is not in the film yet is placed between its nearest neighbours', () => {
  const takes = [{ taskId: 'a', version: 1, slots: ['s1', 's2', 's3', 's4'] }];
  const film = arrangeFilm(undefined, [clip('a', 1), clip('a', 4)], takes);
  const { position, before, after } = aroundShot(film, takes[0].slots, { taskId: 'a', shot: 3 });
  assert.deepEqual([position, before.shot, after.shot], [3, 1, 4]);
  assert.deepEqual(aroundShot(film, undefined, { taskId: 'z', shot: 1 }), {});
});

test('the text of one shot is cut out together with what applies to all shots', () => {
  const { global, shots } = promptShots('主体：林夏\n\n镜头1 (0-2秒)：回头\n慢慢地\n镜头2：站住\n\n画风：写实');
  assert.equal(global, '主体：林夏\n\n画风：写实');
  assert.deepEqual(shots, ['镜头1 (0-2秒)：回头\n慢慢地', '镜头2：站住']);
  assert.equal(promptShots('没有分镜的一句话'), undefined);
  assert.equal(promptShots(undefined), undefined);
});

test('small pictures travel as data and only a certain answer means that a file is gone', async () => {
  const jpeg = Buffer.from('ffd8ff00', 'hex');
  const asked = [];
  const store = {
    get: async (key, options) => {
      asked.push([key, options.process]);
      if (key === 'broken') throw Error('no');
      return { content: key === 'page' ? Buffer.from('<html>') : jpeg };
    },
    head: async (key) => {
      if (key === 'here') return {};
      throw Object.assign(Error('x'), key === 'gone' ? { status: 404 } : { code: 'ETIMEDOUT' });
    },
  };
  const connect = async () => ({ store });
  const files = [{ key: 'a', kind: '图片' }, { key: 'b', kind: '视频' }, { key: 'c', kind: '音频' }, { key: 'broken', kind: '图片' }, { key: 'page', kind: '图片' }, { kind: '图片' }];
  assert.deepEqual(await thumbnails({}, files, connect), ['data:image/jpeg;base64,/9j/AA==', 'data:image/jpeg;base64,/9j/AA==', undefined, undefined, undefined, undefined]);
  assert.match(asked[1][1], /video\/snapshot/);
  assert.deepEqual(await thumbnails({}, [{ key: 'c', kind: '音频' }], () => assert.fail('no need to connect')), []);
  assert.deepEqual(await missing({}, ['here', 'gone', 'slow'], connect), ['gone']);
});

test('saving the film on screen writes one unchanged file and never replaces another', async () => {
  const { saveOriginal } = await import('../src/export.mjs');
  const { mediaOrigin } = await import('../src/playback.mjs');
  const target = await mkdtemp(join(dir, 'save-'));
  const bytes = Buffer.from('0000ftypisom0000whole-original-unchanged');
  const asked = [];
  const run = (more = {}) =>
    saveOriginal({ segmentName: '海边8-5-1', version: 8 }, {
      pick: async (name) => (asked.push(name), join(target, name)),
      source: async () => mediaOrigin + '/8.mp4?Expires=4102444800&Signature=fake&OSSAccessKeyId=test',
      read: async () => new Response(bytes),
      ...more,
    });
  await run();
  await run();
  assert.deepEqual(asked, ['海边8-5-1_V8.mp4', '海边8-5-1_V8.mp4']);
  assert.deepEqual((await readdir(target)).sort(), ['海边8-5-1_V8 (2).mp4', '海边8-5-1_V8.mp4']);
  assert.deepEqual(await readFile(join(target, '海边8-5-1_V8.mp4')), bytes);
  assert.equal(await run({ pick: async () => null }), null);
  await assert.rejects(run({ read: async () => new Response(bytes, { headers: { 'content-length': '999' } }) }), /不完整/);
  await assert.rejects(run({ read: async () => new Response('<html>') }));
  assert.equal((await readdir(target)).length, 2, 'nothing unfinished is left behind');
});
