import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The allowed folders are read once, so choose them before loading the service.
const dir = await mkdtemp(join(tmpdir(), 'spark-board-'));
process.env.SPARK_UPLOAD_ROOTS = dir;
const { Runtime } = await import('../src/runtime.mjs');
const { ReceiptStore } = await import('../src/receipts.mjs');
const { ParagraphStore } = await import('../src/paragraphs.mjs');
const { storyboardOf, saveBoard } = await import('../src/cuts.mjs');
const { reviewSummary } = await import('../src/storyboard.mjs');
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
  // What spark_paragraph tells the conversation about the shots of a segment.
  const told = async (paragraphId) => {
    const { paragraphs, api } = runtime.clients.get(client);
    return reviewSummary(await storyboardOf(paragraphs, api.session, { paragraphId }));
  };
  const saveMapping = (id, board) => saveBoard(new ParagraphStore(store), account, id, board);
  return { site, call, submit, told, saveMapping };
}

const lines = (n) => Array.from({ length: n }, (_, i) => '镜头' + (i + 1) + '：海浪').join('\n');
const at = (ids) => '沙滩黄昏\n' + lines(ids);
const mark = (taskId, paragraphId, shot, decision = 'keep') => ({
  taskId, paragraphId, source: 'session', shot, start: (shot - 1) * 2, end: shot * 2, decision, note: '',
});

// V1 has five shots. Shot 1 is kept from V1, shots 4 and 5 from V2.
async function reviewed(t) {
  const made = await service(t);
  const { call, submit } = made;
  let last;
  const generate = async (n, more = {}) => {
    const paragraphId = 'SD-AAAAA' + n;
    const { checkId, question } = await call('spark_check', {
      tag, session: '样片', model, resolution: '720p', ratio: '16:9', suggestedDuration: 10, segmentName: '海边8-5-1',
      paragraphId, ...(last ? { supersedes: last } : {}), prompt: at(5), ...more,
    });
    const { id } = await submit(await call('spark_prepare', { checkId }));
    last = paragraphId;
    return { id, paragraphId, question };
  };
  const list = (take) => call('spark_cut_list', { taskId: take.id, paragraphId: take.paragraphId });
  const keep = async (...items) => {
    const { revision, items: old } = await list({ id: items[0].taskId, paragraphId: items[0].paragraphId });
    return call('spark_cut_edit', { taskId: items[0].taskId, revision, items: [...old, ...items] });
  };
  const v1 = await generate(1);
  const v2 = await generate(2);
  await keep(mark(v1.id, v1.paragraphId, 1));
  await keep(mark(v2.id, v2.paragraphId, 4), mark(v2.id, v2.paragraphId, 5), mark(v2.id, v2.paragraphId, 2, 'maybe'));
  const revise = (storyboard, count, more = {}) =>
    call('spark_check', {
      tag, session: '样片', model, resolution: '720p', ratio: '16:9', suggestedDuration: 6, segmentName: '海边8-5-1',
      paragraphId: 'SD-BBBBB9', supersedes: v2.paragraphId, prompt: at(count), storyboard, ...more,
    });
  return { ...made, generate, list, keep, revise, v1, v2 };
}

test('kept shots are left out, and every number stays consecutive', async (t) => {
  const { site, call, submit, list, revise, told, v2 } = await reviewed(t);
  assert.ok((await told(v2.paragraphId)).shots.every((s) => !s.reuse), 'the first time it is asked');
  const storyboard = [{ from: [1], reuse: 1 }, { from: [2] }, { from: [3] }, { from: [4], reuse: 2 }, { from: [5], reuse: 2 }];
  const { checkId, question } = await revise(storyboard, 2);
  assert.match(question.text, /重新生成：镜头 1（原 02）、镜头 2（原 03）/);
  assert.match(question.text, /沿用已采用、不再生成：原 01 用 V1、原 04 用 V2、原 05 用 V2/);
  assert.equal(site.paid.length, 2);
  const { id } = await submit(await call('spark_prepare', { checkId }));
  assert.equal(site.paid.length, 3);
  const view = await list({ id, paragraphId: 'SD-BBBBB9' });
  assert.equal(view.takes.length, 3);
  assert.deepEqual(view.takes.map((v) => v.numbers), [undefined, undefined, [2, 3]]);
  assert.deepEqual(view.takes[2].slots, [view.board[1], view.board[2]]);
  assert.equal(view.board.length, 5);
  // The next revision counts from this storyboard, not from the two shots.
  const again = await call('spark_check', {
    tag, session: '样片', model, resolution: '720p', ratio: '16:9', suggestedDuration: 6,
    paragraphId: 'SD-CCCCC9', supersedes: 'SD-BBBBB9', prompt: at(1),
    storyboard: [{ from: [1], reuse: 1 }, { from: [2] }, { from: [4], reuse: 2 }],
  });
  assert.match(again.question.text, /重新生成：镜头 1（原 02）/);
  // The conversation is told what stays out and where each shot's text is.
  assert.deepEqual(
    (await told('SD-BBBBB9')).shots.map((s) => [s.shot, s.source, s.reuse]),
    [
      [1, 'V2 提示词镜头 1', 'V1'],
      [2, 'V3 提示词镜头 1', undefined],
      [3, 'V3 提示词镜头 2', undefined],
      [4, 'V2 提示词镜头 4', 'V2'],
      [5, 'V2 提示词镜头 5', 'V2'],
    ],
  );
  assert.match(again.question.text, /删除：原 03＋05/);
  assert.ok(v2);
});

test('new, split and merged shots are numbered in order, without letters', async (t) => {
  const { call, submit, list, revise } = await reviewed(t);
  const storyboard = [
    { from: [1], reuse: 1 }, { from: [2] }, { from: [2] }, { from: [3] }, {}, { from: [4, 5] },
  ];
  const { checkId, question } = await revise(storyboard, 5);
  assert.match(
    question.text,
    /重新生成：镜头 1（原 02）、镜头 2（原 02）、镜头 3（原 03）、镜头 4（新增）、镜头 5（原 04＋05）/,
  );
  assert.doesNotMatch(question.text, /\d[AB]/);
  const { id } = await submit(await call('spark_prepare', { checkId }));
  const view = await list({ id, paragraphId: 'SD-BBBBB9' });
  assert.deepEqual(view.takes[2].numbers, [2, 3, 4, 5, 6]);
  // Deleting a shot from the storyboard never drops a kept one from the film.
  // It is only offered for removal.
  assert.match(question.text, /删除：原 01|已采用的仍留在成片里|原 04＋05/);
  const old = view.takes[1].slots.slice(3);
  assert.deepEqual(view.gone, old);
  assert.equal(new Set(view.board).size, 6, 'kept sources of a merge do not add two positions');
  assert.equal(view.film.cells.length, 3);
  assert.equal(view.items.length, 4);
});

test('inserts, merges and splits never put historical picks back in the next revision', async (t) => {
  const { call, generate, list, told, v2 } = await reviewed(t);
  const base = await list(v2);
  const notes = [{ shot: 4, text: '留作参考' }];
  await call('spark_cut_opinions', { taskId: v2.id, opinionRevision: base.opinionRevision, opinions: notes });
  const step = async (n, sources, expected) => {
    const storyboard = sources.map((s) => ({ from: Array.isArray(s) ? s : [s] }));
    const take = await generate(n, { prompt: at(sources.length), storyboard });
    const view = await list(take);
    assert.deepEqual(view.board, expected, 'V' + n);
    assert.deepEqual(view.takes.at(-1).slots, expected);
    assert.equal(view.takes.at(-1).numbers, undefined);
    assert.deepEqual(view.film, base.film);
    assert.deepEqual(view.items, base.items);
    const review = await told(take.paragraphId);
    assert.deepEqual(review.shots.map((s) => s.shot), expected.map((_, i) => i + 1));
    return { take, review, view };
  };
  await step(3, [1, 2, 3, [], 4, 5], [1, 2, 3, 6, 4, 5]);
  const inserted = await step(4, [1, 2, 3, [], 4, 5, 6], [1, 2, 3, 7, 6, 4, 5]);
  assert.deepEqual(inserted.review.shots[5].adopted, ['V2']);
  const joined = await step(5, [1, 2, 3, [4, 5], 6, 7], [1, 2, 3, 8, 4, 5]);
  assert.deepEqual(joined.review.shots[4].adopted, ['V2']);
  const merged = await step(6, [1, 2, 3, [4, 5], 6], [1, 2, 3, 9, 5]);
  assert.deepEqual(merged.view.gone, [4]);
  assert.equal(merged.review.shots[3].adopted, undefined);
  assert.deepEqual(merged.review.shots[4].adopted, ['V2']);
  await step(7, [1, 2, 3, 4, 4, 5], [1, 2, 3, 10, 11, 5]);
  await step(8, [1, 2, [], 3, 4, 5, 6], [1, 2, 12, 3, 10, 11, 5]);
  const final = await step(9, [1, 2, 3, 4, [5, 6], 7], [1, 2, 12, 3, 13, 5]);
  const old = await list(v2);
  assert.deepEqual(old.board, final.view.board);
  assert.deepEqual(old.opinions, notes);
  assert.equal(old.takes[1].numbers, undefined, 'old versions keep their own labels');
  assert.deepEqual(old.items, base.items);
  assert.deepEqual(old.film, base.film);
  assert.deepEqual(final.review.shots.map((s) => s.slot), final.view.board);
  assert.deepEqual(final.review.lineage.map((e) => [e.slot, e.from.map((p) => p.slot)]),
    [[8, [7, 6]], [9, [8, 4]], [10, [9]], [11, [9]], [13, [10, 11]]]);
  assert.deepEqual(final.review.lineage.at(-1).from, [
    { slot: 10, version: 'V8', shot: 5 }, { slot: 11, version: 'V8', shot: 6 },
  ]);
  assert.deepEqual((await told(v2.paragraphId)).lineage, final.review.lineage);
});

test('a partial revision after a merge keeps only current positions through sorting and an implicit retry', async (t) => {
  const { call, generate, list, keep, told, v2 } = await reviewed(t);
  const v3 = await generate(3, { prompt: at(3), storyboard: [
    { from: [1], reuse: 1 }, { from: [2] }, { from: [3] }, { from: [4, 5] },
  ] });
  const first = await list(v3);
  assert.deepEqual(first.board, [1, 2, 3, 6]);
  assert.deepEqual(first.takes[2].numbers, [2, 3, 4]);
  const cells = first.film.cells.map((c) => c.id).reverse();
  const moved = await call('spark_cut_film', { taskId: v3.id, act: { do: 'order', cells } });
  assert.deepEqual(moved.board, first.board);
  assert.deepEqual(moved.numbers[2], [2, 3, 4]);
  await keep(mark(v3.id, v3.paragraphId, 3));
  const v4 = await generate(4, { prompt: at(3) });
  await keep(mark(v4.id, v4.paragraphId, 3));
  const again = await list(v2);
  assert.deepEqual(again.board, first.board);
  assert.deepEqual(again.takes[3].numbers, [2, 3, 4]);
  assert.deepEqual(again.film.cells.filter((c) => c.taskId === v3.id), []);
  assert.ok(again.film.out.some((c) => c.taskId === v3.id));
  assert.deepEqual(again.film.cells.filter((c) => cells.includes(c.id)).map((c) => c.id), cells);
  assert.deepEqual((await told(v4.paragraphId)).shots.map((v) => v.reuse), ['V1', undefined, undefined, 'V4']);
});

test('old partial takes recover labels from the first complete mapping without rewriting prior picks', async (t) => {
  const { generate, keep, v1, list, saveMapping } = await reviewed(t);
  const partial = await generate(3, { prompt: at(3) });
  const shorter = await generate(4, { prompt: at(2) });
  const retry = await generate(5, { prompt: at(2) });
  // A legacy installation saved per-prompt slots, then its first reliable
  // mapping recorded two replacements and the last of the three earlier shots.
  await keep({ ...mark(partial.id, partial.paragraphId, 3), note: '保留' });
  const prev = await list(partial);
  const slots = prev.takes.map((v) => v.slots);
  await saveMapping(retry.id, { order: [1, 2, 9, 10, 8], shots: [9, 10] });
  const fixed = await list(v1);
  assert.deepEqual(fixed.takes.map((v) => v.numbers), [undefined, undefined, [3, 4, 5], [3, 4], [3, 4]]);
  assert.deepEqual(fixed.takes.map((v) => v.slots), slots);
  assert.deepEqual(fixed.items, prev.items);
  assert.deepEqual(fixed.film, prev.film);
  const next = await generate(6, { prompt: at(4), storyboard: [{ from: [1] }, { from: [2] }, { from: [3, 4] }, { from: [5] }] });
  assert.deepEqual((await list(next)).takes.slice(0, 5).map((v) => v.numbers), fixed.takes.map((v) => v.numbers));
  assert.deepEqual((await list(shorter)).items, prev.items);
});

test('ambiguous historical numbers stay local and never acquire an unrelated identity', async (t) => {
  const { generate, list, saveMapping } = await reviewed(t);
  const short = await generate(3, { prompt: at(2) });
  const last = await generate(4, { prompt: at(2) });
  await saveMapping(last.id, { order: [1, 9, 10, 11, 7], shots: [9, 10] });
  const old = (await list(short)).takes[2];
  assert.equal(old.numbers, undefined);
  assert.deepEqual(old.slots, [6, 7]);
});

test('only kept shots can be reused, and the prompt has to match', async (t) => {
  const { site, revise } = await reviewed(t);
  await assert.rejects(revise([{ from: [1, 1] }], 1), /不同的原镜头号/);
  const rest = [{ from: [3] }, { from: [4], reuse: 2 }, { from: [5], reuse: 2 }];
  // Shot 2 is only a backup, so it is generated again.
  await assert.rejects(revise([{ from: [1], reuse: 1 }, { from: [2], reuse: 2 }, ...rest], 1), /原镜头 02 没有采用 V2/);
  await assert.rejects(revise([{ from: [1], reuse: 1 }, { from: [2] }, ...rest], 5), /提示词有 5 个镜头.*需要生成 2 个/);
  await assert.rejects(revise([{ from: [1], reuse: 1 }], 1), /不需要生成/);
  await assert.rejects(revise([{ from: [9] }], 1), /没有镜头 9/);
  assert.equal(site.paid.length, 2);
});

test('a bridge is made again but the kept shot stays, and warnings never block', async (t) => {
  const { call, revise } = await reviewed(t);
  const storyboard = [{ from: [1], reuse: 1 }, { from: [2] }, { from: [3] }, { from: [4], reuse: 2, bridge: true }, { from: [5], reuse: 2 }];
  const { checkId, question } = await revise(storyboard, 3, {
    continuity: { adjusted: '镜头 1 开头补写林夏已在门口、背对镜头', keep: '原 04，缺了它两人左右位置会反' },
  });
  assert.match(question.text, /镜头 3（原 04，只作衔接）/);
  assert.match(question.text, /原 04 用 V2/);
  assert.match(question.text, /\*\*衔接提醒：.*门口/);
  assert.match(question.text, /\*\*强烈建议保留镜头：原 04/);
  assert.deepEqual(question.options, ['按建议保留镜头，重新核对', '仍按以上内容生成', '修改参数', '取消']);
  assert.ok((await call('spark_prepare', { checkId })).ticket);
});

test('regenerating the entire segment after a one-shot revision keeps its seven original positions', async (t) => {
  const { call, submit, told } = await service(t);
  let prior;
  const generate = async (paragraphId, count, storyboard) => {
    const { checkId, question } = await call('spark_check', {
      tag, session: '样片', model, resolution: '720p', ratio: '16:9', suggestedDuration: 10,
      paragraphId, supersedes: prior, prompt: at(count), storyboard,
    });
    const { id } = await submit(await call('spark_prepare', { checkId }));
    prior = paragraphId;
    return { id, paragraphId, question };
  };
  const first = await generate('SD-AA0001', 7);
  const list = (taskId) => call('spark_cut_list', { taskId });
  const adopt = async (take, shots) => {
    const { revision, items } = await list(take.id);
    await call('spark_cut_edit', {
      taskId: take.id, revision, items: [...items, ...shots.map((n) => mark(take.id, take.paragraphId, n))],
    });
  };
  await adopt(first, [1, 2, 4, 5, 6, 7]);
  const positions = [1, 2, 3, 4, 5, 6, 7];
  const partial = await generate('SD-AA0002', 1, positions.map((n) =>
    n === 3 ? { from: [3] } : { from: [n], reuse: 1 }));
  const before = await list(partial.id);
  assert.deepEqual(before.takes[1].numbers, [3]);
  const full = await generate('SD-AA0003', 7, positions.map(() => ({})));
  const view = await list(full.id);
  assert.deepEqual(view.board, positions);
  assert.deepEqual(view.takes[2].slots, view.takes[0].slots);
  assert.deepEqual(view.takes.map((v) => v.numbers), [undefined, [3], undefined]);
  assert.deepEqual(view.film, before.film);
  assert.equal(view.gone, undefined);
  assert.doesNotMatch(full.question.text, /新增|删除/);
  assert.match(full.question.text, /镜头 3（原 03）/);
  assert.deepEqual((await told(full.paragraphId)).shots.map((s) => s.shot), positions);
  await adopt(full, [2, 3]);
  const replaced = await list(first.id);
  assert.deepEqual(replaced.film.cells.map((c) => c.shot), positions);
  assert.equal(replaced.film.cells[1].id, before.film.cells[1].id);
  assert.deepEqual(replaced.film.out.map((c) => [c.taskId, c.shot]), [[first.id, 2]]);
  assert.equal(replaced.film.cells[2].taskId, full.id);
});

test('unchanged neighbours can be reused while the unlabelled retakes keep their slots', async (t) => {
  const { call, submit, list, revise } = await reviewed(t);
  const { checkId } = await revise(
    [{ from: [1], reuse: 1 }, {}, {}, { from: [4], reuse: 2 }, { from: [5], reuse: 2 }],
    2,
  );
  const { id } = await submit(await call('spark_prepare', { checkId }));
  const view = await list({ id, paragraphId: 'SD-BBBBB9' });
  assert.deepEqual(view.takes.at(-1).slots, [2, 3]);
  assert.deepEqual(view.board, [1, 2, 3, 4, 5]);
});

test('a full positional retry after reordering uses stable slots, not literal shot numbers', async (t) => {
  const { generate, list } = await reviewed(t);
  const reordered = await generate(3, { storyboard: [2, 1, 4, 5, 3].map((n) => ({ from: [n] })) });
  const retry = await generate(4, { storyboard: [{}, {}, {}, {}, {}] });
  const view = await list(retry);
  assert.deepEqual(view.takes[3].slots, [2, 1, 4, 5, 3]);
  assert.deepEqual(view.takes[3].slots, view.takes.find((t) => t.taskId === reordered.id).slots);
});

test('an explicitly new storyboard of the same size leaves older marks readable', async (t) => {
  const { call, submit, list, revise, v1, v2 } = await reviewed(t);
  const { checkId, question } = await revise(Array.from({ length: 5 }, () => ({ from: [] })), 5);
  assert.match(question.text, /镜头 5（新增）/);
  assert.match(question.text, /删除：原 01＋02＋03＋04＋05/);
  const { id } = await submit(await call('spark_prepare', { checkId }));
  const view = await list({ id, paragraphId: 'SD-BBBBB9' });
  assert.equal(view.items.length, 4);
  assert.match(question.text, /已采用的仍留在成片里/);
  assert.equal(view.board.length, 5);
  assert.deepEqual(view.gone, [1, 4, 5].map((n) => view.takes[0].slots[n - 1]));
  assert.deepEqual([v1.id, v2.id, id], view.takes.map((v) => v.taskId));
});

// Two shots were added and both are good, so the version is kept as a whole.
for (const [name, prompt] of [
  ['with headings', at(2)],
  ['in brackets', '【镜头1】海浪\n【分镜2】海浪'],
  ['without headings', '先是海浪拍岸，然后镜头切到礁石'],
])
  test('a version kept whole counts for each of its shots, prompt ' + name, async (t) => {
    const { call, list, keep, told, generate } = await reviewed(t);
    // An agent may leave out the mapping. The kept shots must show all the same.
    const v3 = await generate(3, { prompt });
    const whole = { ...mark(v3.id, v3.paragraphId, 1), shot: 'whole', start: 0, end: 4 };
    await keep(whole);
    const shown = async () => {
      const { takes, board, items } = await list(v3);
      const own = takes.find((v) => v.taskId === v3.id);
      assert.ok(items.some((v) => v.taskId === v3.id && v.shot === 'whole'));
      return own.slots.filter((slot) => board.includes(slot)).length;
    };
    if (name === 'without headings') {
      assert.equal(await shown(), 1, 'one row until the film was looked at');
      const { timelineKey: key } = await list(v3);
      await call('spark_cut_timeline', { key, timeline: { taskId: v3.id, duration: 4, shotStarts: [0, 2], estimates: [], manual: false } });
    }
    assert.equal(await shown(), 2);
    const { shots } = await told(v3.paragraphId);
    const mine = shots.filter((s) => s.adopted?.includes('V3'));
    assert.deepEqual([mine.length, mine.every((s) => s.reuse === 'V3')], [2, true]);
    assert.deepEqual(shots.filter((s) => s.reuse).map((s) => s.reuse), ['V1', 'V2', 'V2', 'V3', 'V3']);
    // They can really be left out of the next version.
    const next = await call('spark_check', {
      tag, session: '样片', model, resolution: '720p', ratio: '16:9', suggestedDuration: 5, paragraphId: 'SD-CCCCC9', supersedes: v3.paragraphId,
      prompt: at(1), storyboard: shots.map((s) => (s.reuse ? { from: [s.shot], reuse: Number(s.reuse.slice(1)) } : { from: [s.shot] })).concat(shots.every((s) => s.reuse) ? [{}] : []),
    });
    assert.match(next.question.text, /用 V3[\s\S]*用 V3/);
  });
