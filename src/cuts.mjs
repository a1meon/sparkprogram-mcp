import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { lstat, readdir, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { z } from 'zod';
import { check, hash } from './domain.mjs';
import { system } from './platform.mjs';
import { lookupParagraph } from './paragraphs.mjs';
import { pollTask, taskState } from './api-history.mjs';
import { openFullscreen } from './fullscreen.mjs';
import { openFolder } from './reveal.mjs';
import { chooseFile } from './dialogs.mjs';
import { arrangeFilm, filmMarks } from './film-order.mjs';
import { previewTask, recentPreviews } from './playback.mjs';
import { otherSegments, segmentGroups } from './segments.mjs';
import { boardSchema, boards, newest, review, segmentOrder } from './storyboard.mjs';

const pid = z.string().regex(/^SD-[A-Z0-9]{6}$/);
const taskId = z.string().regex(/^[\w-]{1,120}$/);
export const segmentName = z
  .string()
  .trim()
  .max(64)
  .regex(
    /^[\p{L}][\p{L}\p{N} _·]{0,46}\d{1,5}-\d{1,5}-\d{1,5}$/u,
    '请填写项目简称和集、场、段，如 示例8-5-1。',
  );
const nameFile = (store, session, id) =>
  join(store.dir, 'clip-name-' + hash([session.uid, session.spaceId || '', id]) + '.json');
export const takeInput = { paragraphId: pid.optional(), taskId, source: z.enum(['session', 'canvas']) };
const mark = z
  .strictObject({
    ...takeInput,
    shot: z.union([z.literal('whole'), z.number().int().min(1).max(120)]),
    start: z.number().min(0).max(180),
    end: z.number().positive().max(181),
    decision: z.enum(['keep', 'maybe', 'drop']),
    note: z.string().trim().max(120).default(''),
  })
  .refine((v) => v.shot !== 'whole' || v.start === 0, '整段必须从 0 秒开始。')
  .refine((v) => v.end - v.start >= 0.04, '结束时间必须晚于开始时间。');
const uniqueMarks = z
  .array(mark)
  .refine(
    (items) => new Set(items.map((i) => i.taskId + ':' + i.shot)).size === items.length,
    '同一版本的镜头不能重复标记。',
  );
export const cutItems = uniqueMarks.max(300);
export const opinionList = z
  .array(
    z.strictObject({
      shot: z.union([z.literal('whole'), z.number().int().min(1).max(120)]),
      text: z.string().trim().min(1).max(600),
    }),
  )
  .max(121)
  .refine((rows) => new Set(rows.map((r) => r.shot)).size === rows.length);
// Which kept shots to use again, by storyboard slot. Version 0 means make it again.
export const reuseList = z
  .array(z.strictObject({ slot: z.number().int().min(1).max(100000), version: z.number().int().min(0).max(999) }))
  .max(240);
async function opinionData(store, session, id) {
  const key = timelineKey(session, id);
  const file = join(store.dir, 'opinions-' + key + '.json');
  const opinions = (await readPrivate(file, opinionList)) ?? [];
  const reuseFile = join(store.dir, 'reuse-' + key + '.json');
  const reuse = await readPrivate(reuseFile, reuseList).catch(() => undefined);
  return { file, opinions, opinionRevision: hash([key, opinions]), reuseFile, reuse };
}
export const timelineSchema = z
  .strictObject({
    taskId,
    duration: z.number().positive().max(181),
    shotStarts: z.array(z.number().nonnegative()).min(1).max(120),
    estimates: z.array(z.number().positive()).max(119),
    manual: z.boolean(),
    // Every cut was checked frame by frame.
    exact: z.boolean().optional(),
  })
  .refine(
    ({ duration, shotStarts, estimates }) =>
      shotStarts[0] === 0 &&
      shotStarts.every((t, i) => t < duration && (!i || t > shotStarts[i - 1])) &&
      estimates.every((t) => shotStarts.includes(t)),
    '切点与视频时长不匹配。',
  );
const library = z.strictObject({
  links: z.array(z.strictObject({ paragraphId: pid, taskId, prior: pid.optional() })),
  items: uniqueMarks,
});
const listRevision = (session, scope, items) => hash([session.uid, session.spaceId || '', scope, items]);
const timelineKey = (session, id) => hash(['timeline', session.uid, session.spaceId || '', id]);
const timelineFile = (store, session, id) =>
  join(store.dir, 'timeline-' + timelineKey(session, id) + '.json');
// A stale card can add or change a single different mark. Never replace a
// newer edit to the same shot, reorder other marks or cross an account switch.
function mergeMark(session, scope, latest, { baseItems, items, revision }) {
  const conflict = '选片清单已更新，请刷新后再操作。';
  check(baseItems && listRevision(session, scope, baseItems) === revision, conflict);
  const key = (v) => v.taskId + ':' + v.shot;
  const before = new Map(baseItems.map((v) => [key(v), v]));
  const after = new Map(items.map((v) => [key(v), v]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const changes = [...new Set([...before.keys(), ...after.keys()])].filter(
    (k) => !same(before.get(k), after.get(k)),
  );
  check(changes.length === 1, conflict);
  const [k] = changes;
  const other = (v) => key(v) !== k;
  check(same(baseItems.filter(other), items.filter(other)), conflict);
  const current = latest.find((v) => key(v) === k);
  if (same(current, after.get(k))) return latest;
  check(same(current, before.get(k)), conflict);
  if (!after.has(k)) return latest.filter(other);
  return current ? latest.map((v) => (v === current ? after.get(k) : v)) : [...latest, after.get(k)];
}
async function readPrivate(file, schema) {
  try {
    const info = await lstat(file);
    check(
      info.isFile() && (system.windows || (info.uid === process.getuid() && !(info.mode & 0o077))),
      '选片记录权限异常。',
    );
    return schema.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('本机选片记录无法读取，未覆盖原文件。');
  }
}
async function writePrivate(file, data) {
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(data), { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
async function read(store, session) {
  const file = join(store.dir, 'review-' + hash([session.uid, session.spaceId || '']) + '.json');
  const data = (await readPrivate(file, library)) ?? { links: [], items: [] };
  const save = () => writePrivate(file, library.parse(data));
  return { data, save };
}
// All segments of this account on this computer, newest first.
export async function allSegments(store, session, receipts) {
  const { data } = await read(store, session);
  const nameOf = async (id, files) => {
    const file = nameFile(store, session, id);
    return files.has(basename(file)) ? readPrivate(file, segmentName).catch(() => undefined) : undefined;
  };
  const rows = receipts ? await receipts.list(session) : [];
  return segmentGroups(store, session, { receipts: rows, links: data.links, nameOf });
}
export async function pickSummary(store, session, taskIds) {
  const { data } = await read(store, session);
  const summary = {};
  for (const { taskId, decision } of data.items) {
    if (!taskIds.includes(taskId)) continue;
    const row = (summary[taskId] ??= {});
    row[decision] = (row[decision] ?? 0) + 1;
  }
  return summary;
}
// Both linking and selection changes run in the same worker write queue.
export async function linkTake(store, session, paragraphId, taskId, prior) {
  const { data, save } = await read(store, session);
  data.links = data.links.filter((row) => row.taskId !== taskId);
  data.links.push({ paragraphId, taskId, ...(prior && prior !== paragraphId ? { prior } : {}) });
  await save();
}
const boardFile = (store, session, id) =>
  join(store.dir, 'board-' + hash([session.uid, session.spaceId || '', id]) + '.json');
export const saveBoard = (store, session, taskId, board) =>
  writePrivate(boardFile(store, session, taskId), boardSchema.parse(board));
// Which shot of which version was made again alone.
export const originSchema = z.strictObject({ taskId, shot: z.number().int().min(1).max(120) });
const originFile = (store, session, id) =>
  join(store.dir, 'retake-' + hash([session.uid, session.spaceId || '', id]) + '.json');
export const saveOrigin = (store, session, taskId, origin) =>
  writePrivate(originFile(store, session, taskId), originSchema.parse(origin));
// The boards are a separate record. Without them every take keeps its own numbers.
async function readBoards(store, session, takes, items = []) {
  // The prompt did not tell how many shots there are. The film itself may.
  await Promise.all(
    takes.map(async (take) => {
      if (take.shotCount) return;
      const known = await readPrivate(timelineFile(store, session, take.taskId), timelineSchema).catch(() => null);
      if (known?.shotStarts?.length) take.shotCount = known.shotStarts.length;
    }),
  );
  const load = (file, schema) =>
    Promise.all(takes.map((t) => readPrivate(file(store, session, t.taskId), schema).catch(() => undefined)));
  const [files, origins] = await Promise.all([load(boardFile, boardSchema), load(originFile, originSchema)]);
  for (const [i, origin] of origins.entries())
    if (origin && takes.some((t) => t.taskId === origin.taskId)) takes[i].origin = origin;
  const whole = new Set(items.filter((v) => v.shot === 'whole' && v.decision === 'keep').map((v) => v.taskId));
  return boards(takes, new Map(takes.flatMap((t, i) => (files[i] ? [[t.taskId, files[i]]] : []))), whole);
}

const cellId = z.number().int().min(1).max(1000000);
const place = {
  taskId,
  shot: z.union([z.literal('whole'), z.number().int().min(1).max(120)]),
  part: z.number().int().min(1).max(120).optional(),
  start: z.number().min(0).max(180).optional(),
  end: z.number().positive().max(181).optional(),
};
const filmSchema = z.strictObject({
  cells: z.array(z.strictObject({ id: cellId, ...place })).max(600),
  out: z.array(z.strictObject({ cell: cellId, ...place })).max(600),
});
// What the user can do to the order of the film.
export const filmAct = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('order'), cells: z.array(cellId).min(1).max(600) }),
  z.strictObject({ do: z.enum(['split', 'join', 'omit', 'only']), cell: cellId }),
  z.strictObject({ do: z.enum(['restore', 'add']), taskId, shot: place.shot }),
]);
// The film of a segment in one record of its own. Older versions of this
// program neither read nor change it.
async function filmOf(store, session, { takes, scope }, items) {
  const mapped = await readBoards(store, session, takes, items);
  const kept = new Set(items.filter((v) => v.shot === 'whole' && v.decision === 'keep').map((v) => v.taskId));
  await Promise.all(
    takes.map(async (take, i) => {
      const board = mapped[i];
      if (board) {
        take.slots = board.shots;
        if (board.order.length > board.shots.length) take.order = board.order;
        if (board.guess) take.guess = true;
      }
      // Known cuts let a kept film be split without touching the file.
      if (!kept.has(take.taskId)) return;
      const file = timelineFile(store, session, take.taskId);
      const { shotStarts, duration } = (await readPrivate(file, timelineSchema).catch(() => null)) ?? {};
      if (shotStarts && (!take.slots || shotStarts.length === take.slots.length))
        take.ends = [...shotStarts.slice(1), duration];
    }),
  );
  const path = (id) => join(store.dir, 'film-' + hash([session.uid, session.spaceId || '', id]) + '.json');
  let saved;
  for (const id of new Set([...scope, ...takes.map((t) => t.taskId)])) {
    saved = await readPrivate(path(id), filmSchema);
    if (saved) break;
  }
  const describe = (state) => {
    const last = mapped[newest(mapped)];
    const filmSlots = state.clips.map(state.slotsOf);
    const order = segmentOrder(mapped, filmSlots);
    // Old picks still belong to the film. They never reserve a number in a new plan.
    const gone = order ? [...new Set(filmSlots.flat())].filter((slot) => Number.isInteger(slot) && !order.includes(slot)) : [];
    return {
      film: { cells: state.cells, out: state.out },
      ...(order ? { board: order } : {}),
      ...(gone.length ? { gone } : {}),
      // Numbers in the storyboard of the segment, where a take needs its own.
      numbers: takes.map((take, i) => {
        if (!mapped[i]) return;
        const now = order !== last?.order && mapped[i].shots.map((slot) => order.indexOf(slot) + 1);
        const numbers = mapped[i].labels ?? (now && now.every(Boolean) ? now : mapped[i].shots.map((slot) => mapped[i].order.indexOf(slot) + 1));
        return numbers.some((n, k) => n !== k + 1) ? numbers : undefined;
      }),
    };
  };
  return {
    mapped,
    arrange: (items, act, from = saved) => arrangeFilm(from, items, takes, act),
    describe,
    save: ({ cells, out }) => writePrivate(path(scope[0]), filmSchema.parse({ cells, out })),
  };
}
// A film record that cannot be read must not stop the marks from working.
const filmOrNone = (store, session, group, items) =>
  filmOf(store, session, group, items).catch(async () => {
    const mapped = await readBoards(store, session, group.takes, items);
    return { mapped, broken: true, arrange: (items, act, from) => arrangeFilm(from, items, group.takes, act), describe: () => ({ numbers: [] }), save: async () => {} };
  });
// What is kept of a segment, for the conversation and for the next revision.
export async function storyboardOf(store, session, a) {
  const { takes, items, mapped, state } = await segmentOf(store, session, a);
  const clips = state.clips.map((c) => ({
    slots: state.slotsOf(c),
    version: takes.find((t) => t.taskId === c.taskId)?.version,
  }));
  return review(takes, mapped, items, clips);
}
// Everything known about the segment of one take, read from the private records.
export async function segmentOf(store, session, a) {
  const { data } = await read(store, session);
  const group = await versions(store, session, data, a, []);
  const items = data.items.filter(group.accepts);
  const film = await filmOrNone(store, session, group, items);
  const state = film.arrange(items);
  return { takes: group.takes, items, mapped: film.mapped, state, ...film.describe(state) };
}
// Number a revision family inside its original conversation (or canvas node).
// Derive labels separately so old marks and the optimistic revision stay intact.
async function versions(store, session, { links, items }, a, recent) {
  const byTask = new Map(
    [...items.filter((v) => v.paragraphId), ...links].map((link) => [link.taskId, link.paragraphId]),
  );
  const tags = new Map();
  for (const { paragraphId, prior } of links) {
    if (!prior) continue;
    for (const [key, value] of [
      [paragraphId, prior],
      [prior, paragraphId],
    ]) {
      if (!tags.has(key)) tags.set(key, new Set());
      tags.get(key).add(value);
    }
  }
  const idOf = (v) => byTask.get(v.taskId) ?? v.paragraphId;
  const wanted = idOf(a);
  const order = new Map(links.map((v, i) => [v.taskId, i]));
  const records = new Map();
  const compare = (x, y) =>
    x.createdAt.localeCompare(y.createdAt) || (order.get(x.taskId) ?? -1) - (order.get(y.taskId) ?? -1);
  function register(group, scopeKey) {
    group.sort(compare);
    group.forEach((take, i) => {
      take.version = i + 1;
      records.set(take.taskId, { take, group, scopeKey });
    });
  }
  async function collect(first) {
    const family = new Set([first]);
    for (const p of family) {
      for (const next of tags.get(p) ?? []) family.add(next);
    }
    const scopes = new Map();
    for (const paragraphId of family) {
      const rows = await store.read(session, paragraphId);
      for (const { scope, taskId, model, resolution, shotCount, createdAt } of rows.reverse()) {
        const scopeKey = JSON.stringify(scope);
        if (!scopes.has(scopeKey)) scopes.set(scopeKey, []);
        scopes.get(scopeKey).push({
          taskId,
          paragraphId,
          source: scope.canvasId ? 'canvas' : 'session',
          model,
          resolution,
          shotCount,
          createdAt,
          scope,
        });
      }
    }
    for (const [scopeKey, group] of scopes) register(group, scopeKey);
  }
  if (wanted) await collect(wanted);
  let active =
    records.get(a.taskId) ??
    (!a.taskId && [...records.values()].reverse().find((r) => r.take.paragraphId === a.paragraphId));
  const root = (id) => records.get(id)?.group[0].taskId ?? id;
  const anchor = a.taskId || active?.take.taskId;
  let nameRoots = anchor ? [root(anchor)] : [];
  const code = anchor ? await readPrivate(nameFile(store, session, nameRoots[0]), segmentName) : undefined;

  // A director may assign a new ID to a draft that was never submitted.
  // Bridge only an unambiguous, later orphan with the same explicit segment
  // name and exact origin. Preserve the original links and receipts on disk.
  const recorded = new Set(links.map((l) => l.paragraphId));
  const orphans = new Set(links.filter((l) => l.prior && !recorded.has(l.prior)).map((l) => l.taskId));
  if (active && code && orphans.size) {
    const match = await findDraftPair().catch(() => undefined);
    if (match) {
      nameRoots = match.map((group) => group[0].taskId);
      register(match.flat(), active.scopeKey);
      active = records.get(anchor);
    }
  }
  async function findDraftPair() {
    const files = new Set(
      (await readdir(store.dir)).filter((f) => f.startsWith('clip-name-')).map((f) => join(store.dir, f)),
    );
    let peer;
    for (const link of links) {
      if (link.taskId === nameRoots[0]) continue;
      const file = nameFile(store, session, link.taskId);
      if (!files.has(file) || (await readPrivate(file, segmentName)) !== code) continue;
      if (!records.has(link.taskId)) await collect(link.paragraphId);
      const other = records.get(link.taskId);
      if (other?.scopeKey !== active.scopeKey || other.group[0].taskId !== link.taskId) continue;
      if (peer) return; // Several possible histories. Don't guess which one to join.
      peer = other.group;
    }
    if (!peer) return;
    const [earlier, later] = [active.group, peer].sort((a, b) => compare(a[0], b[0]));
    if (
      !orphans.has(earlier[0].taskId) &&
      orphans.has(later[0].taskId) &&
      compare(earlier.at(-1), later[0]) < 0
    )
      return [earlier, later];
  }
  const scope = anchor ? [root(anchor)] : [];
  const accepts = (v) => !!anchor && root(v.taskId) === scope[0];
  for (const take of active?.group ?? []) take.segmentName = code;
  const catalog = [];
  for (const id of new Set([...items, ...recent].map((v) => v.taskId))) {
    const take = records.get(id)?.take;
    if (take && accepts(take))
      catalog.push({
        taskId: id,
        source: take.source,
        paragraphId: take.paragraphId,
        version: take.version,
        segmentName: code,
        shotCount: take.shotCount,
      });
  }
  if (code && !active) {
    const source = [...items, ...recent].find((v) => v.taskId === anchor)?.source;
    catalog.push({ taskId: anchor, segmentName: code, version: 1, source });
  }
  return { takes: active?.group ?? [], catalog, scope, accepts, nameRoots };
}
export async function saveSegmentName(store, session, id, code, replace = false) {
  const { data } = await read(store, session);
  const { nameRoots } = await versions(store, session, data, { taskId: id }, []);
  const files = nameRoots.map((root) => nameFile(store, session, root));
  const old = await readPrivate(files[0], segmentName);
  if (!replace && old) return old;
  const name = segmentName.parse(code);
  for (const file of files) await writePrivate(file, name);
  return code;
}
export async function loadTake(api, store, a) {
  if (a.paragraphId) {
    const result = await lookupParagraph(api, store, {
      paragraphId: a.paragraphId,
      taskId: a.taskId,
      preview: 'online',
    });
    check(result.id === a.taskId && result.state === 'playable', '该版本尚不可播放，请核对任务状态。');
    return result;
  }
  const canvas = a.source === 'canvas',
    task = await pollTask(api, a.taskId, canvas);
  check(taskState(task.status) === 'ready', '选中的视频尚不可用。');
  const result = await previewTask(api, task, undefined, {
    source: a.source,
    recover: true,
  });
  check(result.state === 'playable', '选中的视频暂无有效播放地址。');
  return result;
}
// Cut points that the user corrected in the player win over the prompt's plan.
export async function savedShots(store, session, taskId) {
  const saved = await readPrivate(timelineFile(store, session, taskId), timelineSchema).catch(() => null);
  return saved?.taskId === taskId ? saved.shotStarts : undefined;
}
const jobs = new WeakMap();
export async function cutAction(
  api,
  store,
  tool,
  a,
  { pick, read: fetchSource, showFilm = openFullscreen, reveal = openFolder, choose = chooseFile, receipts, shot: aboutShot } = {},
) {
  const current = jobs.get(api);
  if (tool === 'spark_cut_status') {
    check(current && current.jobId === a.jobId, '请在原连接检查导出结果。');
    return { ...current };
  }
  // The card shows what is known about one shot, with small pictures of its files.
  if (tool === 'spark_cut_shot') return aboutShot(a);
  // A file on this computer for a new shot. Nothing is uploaded here.
  if (tool === 'spark_cut_pick') {
    check(!current || current.done, '请先完成已打开的窗口。');
    const job = { jobId: randomUUID(), done: false, message: '请选择素材文件' };
    jobs.set(api, job);
    choose().then(
      (picked) => Object.assign(job, picked ?? { cancelled: true }, { done: true, message: picked ? '已选择素材' : '已取消' }),
      (error) => Object.assign(job, { done: true, failed: true, message: /素材|文件/.test(error.message) ? error.message : '无法打开文件窗口。' }),
    );
    return { ...job };
  }
  if (tool === 'spark_cut_play') return loadTake(api, store, a);
  if (tool === 'spark_cut_fullscreen') {
    check(a.confirmFullscreen === true, '请点击播放器的全屏按钮。');
    check((a.start === undefined && a.end === undefined) || a.end > a.start, '镜头范围无效。');
    // Open the screen while the current link is still being verified.
    const link = loadTake(api, store, a).then((take) => {
      check(take.id === a.taskId, '视频与当前任务不匹配。');
      return take._playback;
    });
    const shown = await showFilm(link, a);
    return { opened: true, ...(shown?.cancelled ? { cancelled: true } : {}) };
  }
  // Only a folder that this connection has just exported, never a given path.
  if (tool === 'spark_cut_reveal') {
    check(a.confirmOpen === true && current?.jobId === a.jobId && current.done && current.path, '没有可打开的导出文件夹。');
    await reveal(current.path);
    return { opened: true };
  }
  if (tool === 'spark_cut_opinions') {
    const { file, opinionRevision, reuseFile } = await opinionData(store, api.session, a.taskId);
    check(opinionRevision === a.opinionRevision, '修改意见已更新，请先刷新本版。');
    await writePrivate(file, a.opinions);
    if (a.reuse) await writePrivate(reuseFile, a.reuse);
    return { opinionRevision: hash([timelineKey(api.session, a.taskId), a.opinions]) };
  }
  if (tool === 'spark_cut_name') {
    check(a.key === timelineKey(api.session, a.taskId), '任务或账号空间已变化。');
    return { segmentName: await saveSegmentName(store, api.session, a.taskId, a.segmentName, true) };
  }
  // Keep each timeline independent. Restoring one video never needs to parse
  // every prior scan or change the review revision of a different chat card.
  if (tool === 'spark_cut_timeline') {
    const timeline = a.timeline;
    check(a.key === timelineKey(api.session, timeline.taskId), '任务或账号空间已变化。');
    const file = timelineFile(store, api.session, timeline.taskId);
    const previous = await readPrivate(file, timelineSchema);
    if (
      previous?.manual &&
      !timeline.manual &&
      Math.abs(previous.duration - timeline.duration) < 0.1 &&
      previous.shotStarts.length === timeline.shotStarts.length
    )
      return { saved: false };
    await writePrivate(file, timelineSchema.parse(timeline));
    return { saved: true };
  }
  check(a.taskId || (tool === 'spark_cut_list' && a.paragraphId), '请指定选片所属的视频。');
  const { data, save } = await read(store, api.session);
  const previews = tool === 'spark_cut_list' ? recentPreviews(api) : [];
  const group = await versions(store, api.session, data, a, previews);
  const { takes, catalog, scope, accepts } = group;
  const visible = data.items.filter(accepts);
  check(visible.length <= 300, '所选段落合计超过 300 条，请先减少标记。');
  const snapshot = (items) => ({ items, revision: listRevision(api.session, scope, items) });
  const currentRevision = listRevision(api.session, scope, visible);
  if (tool === 'spark_cut_list') {
    const timeline = a.taskId
      ? readPrivate(timelineFile(store, api.session, a.taskId), timelineSchema).catch(() => undefined)
      : undefined;
    const [saved, notes, groups] = await Promise.all([
      timeline,
      a.taskId ? opinionData(store, api.session, a.taskId).catch(() => null) : null,
      // A convenience. The current segment opens even if this cannot be read.
      a.taskId ? allSegments(store, api.session, receipts).catch(() => []) : [],
    ]);
    const others = otherSegments(groups, a.taskId, takes.map((t) => t.taskId));
    // Some older receipts have a segment name but no paragraph link. The
    // scoped generation history can label them without merging review data.
    if (!takes.length && a.taskId) {
      const own = groups.find((g) => g.tasks.some((t) => t.taskId === a.taskId));
      if (own?.tasks.length > 1) {
        const index = own.tasks.findIndex((t) => t.taskId === a.taskId);
        const { taskId, scope, paragraphId, shotCount, resolution } = own.tasks[index];
        const row = catalog.find((c) => c.taskId === taskId);
        const source = scope.canvasId ? 'canvas' : 'session';
        if (row) Object.assign(row, { version: index + 1, source });
        else catalog.push({ taskId, source, paragraphId, version: index + 1, segmentName: own.segmentName, shotCount, resolution });
      }
    }
    const film = await filmOrNone(store, api.session, group, visible);
    const { numbers, ...view } = film.describe(film.arrange(visible));
    for (const [i, own] of numbers.entries()) if (own) takes[i].numbers = own;
    // The card needs no internal IDs of the conversation.
    for (const take of takes) delete take.scope;
    const recent = previews.filter(accepts).map(({ taskId, source, shotCount }) => ({
      taskId,
      source,
      shotCount,
      paragraphId: data.links.find((link) => link.taskId === taskId)?.paragraphId,
    }));
    return {
      ...snapshot(visible),
      takes,
      catalog,
      recent,
      ...(others.length ? { others } : {}),
      ...view,
      ...(a.taskId
        ? {
            ...(notes ? { opinions: notes.opinions, opinionRevision: notes.opinionRevision, reuse: notes.reuse } : {}),
            timelineKey: timelineKey(api.session, a.taskId),
            timeline: saved?.taskId === a.taskId ? saved : undefined,
          }
        : {}),
    };
  }
  if (tool === 'spark_cut_edit') {
    const next = a.revision === currentRevision ? a.items : mergeMark(api.session, scope, visible, a);
    check(next.every(accepts), '选片不在本段范围内，请切回对应段落。');
    cutItems.parse(next);
    const film = await filmOrNone(store, api.session, group, [...visible, ...next]);
    // Settle the order before this change, so that it cannot move other shots.
    const state = film.arrange(next, undefined, film.arrange(visible));
    // Preserve hidden segments and their order, even on an old card.
    let i = 0;
    data.items = data.items
      .flatMap((v) => (!accepts(v) ? [v] : i < next.length ? [next[i++]] : []))
      .concat(next.slice(i));
    await save();
    await film.save(state);
    return { ...snapshot(next), ...film.describe(state) };
  }
  if (tool === 'spark_cut_film') {
    const film = await filmOf(store, api.session, group, visible);
    const before = film.arrange(visible);
    const { act } = a;
    const known =
      act.do === 'order'
        ? act.cells.every((id) => before.cells.some((c) => c.id === id))
        : act.cell
          ? before.cells.some((c) => c.id === act.cell)
          : before.out.some((o) => o.taskId === act.taskId && o.shot === act.shot);
    check(known, '成片顺序已更新，请刷新后再操作。');
    const state = film.arrange(visible, act, before);
    await film.save(state);
    return { ...snapshot(visible), ...film.describe(state) };
  }
  // Only the film on screen, complete and unchanged, without a folder or an index.
  if (tool === 'spark_cut_save') {
    check(a.confirmSave === true, '请点击播放器的保存按钮。');
    check(!current || current.done, '已有视频正在保存。');
    const { saveOriginal } = await import('./export.mjs');
    const known = takes.find((t) => t.taskId === a.taskId) ?? catalog.find((t) => t.taskId === a.taskId);
    const job = { jobId: randomUUID(), done: false, message: '请选择保存位置' };
    jobs.set(api, job);
    const { session } = api;
    saveOriginal(
      { segmentName: known?.segmentName, paragraphId: known?.paragraphId ?? a.paragraphId, version: known?.version },
      {
        pick,
        read: fetchSource,
        source: async () => {
          check(api.session === session, '账号或空间已切换。');
          return (await loadTake(api, store, { ...a, paragraphId: known?.paragraphId ?? a.paragraphId }))._playback;
        },
        progress: (message) => {
          job.message = message;
        },
      },
    ).then(
      (saved) =>
        Object.assign(job, saved ? { path: dirname(saved.file), file: basename(saved.file), bytes: saved.bytes } : { cancelled: true }, {
          done: true,
          message: saved ? '已保存 ' + basename(saved.file) : '已取消保存',
        }),
      () => Object.assign(job, { done: true, failed: true, message: '视频没有保存成功，请检查保存位置和剩余空间后重试。' }),
    );
    return { ...job };
  }
  check(a.revision === currentRevision, '选片清单已更新，请刷新后再操作。');
  check(tool === 'spark_cut_export' && a.confirmExport === true, '请在播放器里确认导出。');
  check(!current || current.done, '已有视频正在导出。');
  const film = await filmOrNone(store, api.session, group, visible);
  const state = film.arrange(visible);
  const marks = filmMarks(state, visible, a.selection);
  check(marks.length > 0, '请先采用整段或镜头。');
  const { numbers } = film.describe(state);
  for (const [i, { taskId }] of takes.entries()) {
    const take = catalog.find((t) => t.taskId === taskId);
    if (take && numbers[i]) take.numbers = numbers[i];
  }
  const { exportOriginals } = await import('./export.mjs');
  const job = { jobId: randomUUID(), done: false, message: '请选择保存文件夹' };
  jobs.set(api, job);
  exportOriginals(marks, {
    catalog,
    pick,
    read: fetchSource,
    source: async (item) => {
      check(currentRevision === listRevision(api.session, scope, visible), '账号或空间已切换。');
      return (await loadTake(api, store, item))._playback;
    },
    progress: (message) => {
      job.message = message;
    },
  }).then(
    (output) =>
      Object.assign(job, output, {
        done: true,
        message: output.cancelled
          ? '已取消导出'
          : '已保存 ' + output.files + ' 条原片和 ' + output.entries + ' 条标记的索引',
      }),
    () =>
      Object.assign(job, {
        done: true,
        failed: true,
        message: '导出未完成，请检查文件夹权限、空间和原片。标记已保留。',
      }),
  );
  return { ...job };
}
