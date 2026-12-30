import { z } from 'zod';
import { check } from './domain.mjs';

// A segment is one storyboard. Each of its shots has a private slot that never
// changes, while every take may contain only some of them. All visible numbers
// are positions in a storyboard, so they always run 1, 2, 3 without gaps.
//   order  every slot of the storyboard at the time of this take
//   shots  the slots this take contains, in the order they were generated
//   origins  new IDs produced by splits and merges, with their parent IDs
const slotId = z.number().int().min(1).max(100000);
const slots = z.array(slotId).min(1).max(240);
const origin = z.strictObject({ slot: slotId, from: z.array(slotId).min(1).max(8) });
export const boardSchema = z
  .strictObject({ order: slots, shots: slots, origins: z.array(origin).max(120).optional() })
  .refine(
    ({ order, shots, origins = [] }) =>
      new Set(order).size === order.length &&
      new Set(shots).size === shots.length &&
      new Set(origins.map((o) => o.slot)).size === origins.length &&
      origins.every(({ slot, from }) => shots.includes(slot) && from.every((parent) => parent < slot)) &&
      shots.every((s) => order.includes(s)),
    '镜头对应关系无效。',
  );
const shot = z.number().int().min(1).max(120);
export const storyboardInput = z
  .array(
    z.strictObject({
      from: z.array(shot).max(8).optional().describe('整段原镜号。重拍第 3 镜填 [3]，合并填多个，真正新增填 []'),
      reuse: z.number().int().min(1).max(999).optional().describe('不再生成，沿用第几版已采用的镜头'),
      bridge: z.literal(true).optional().describe('与 reuse 同传：仍生成一遍来带出站位，成片用旧镜头'),
    }),
  )
  .min(1)
  .max(120);

const pad = (n) => String(n).padStart(2, '0');
const range = (n, from = 1) => Array.from({ length: n }, (_, i) => from + i);

// Boards of all versions, oldest first. Takes made before boards existed, or
// without a mapping, continue the previous one only when the counts agree. A
// kept film with an unknown number of shots counts as one, so it never vanishes.
export function boards(takes, saved, kept = new Set()) {
  let last,
    most = 0,
    top = 0;
  const list = takes.map((take) => {
    // One shot made again alone is no storyboard. It has the place of its origin.
    if (take.origin) return;
    const known = saved.get(take.taskId);
    let board = known && { ...known, known: true };
    if (!board) {
      const n = take.shotCount;
      if (!n) {
        if (!kept.has(take.taskId)) return;
        const own = { order: [...(last?.order ?? []), ++top], shots: [top] };
        return last ? { ...own, single: true } : (last = own);
      }
      // An explicitly shortened storyboard is still complete. A retry of it
      // should not look like an unrelated partial take of the same length.
      if (last?.shots.length === n || last?.order.length === n) {
        const shots = last.shots.length === n ? last.shots : last.order;
        board = { order: last.order, shots, guess: last.inferred ? n < most : false, inferred: last.inferred };
      } else {
        const order = range(n, top + 1);
        board = { order, shots: order, inferred: true };
      }
    }
    top = Math.max(top, ...board.order);
    most = Math.max(most, board.order.length);
    return (last = board);
  });
  recoverLabels(list);
  for (const [i, { origin }] of takes.entries()) {
    const from = origin && list[takes.findIndex((t) => t.taskId === origin.taskId)];
    if (!from) continue;
    const at = (origin.shot === 'whole' ? 1 : origin.shot) - 1;
    const slot = from.shots[at];
    if (slot) list[i] = { order: from.order, shots: [slot], single: true, labels: from.labels && [from.labels[at]] };
  }
  return list;
}

// Before explicit storyboards, a partial take only stored its own prompt
// numbers. Use the first later mapping as evidence, never the film's sort
// order. Display only: do not rewrite IDs, marks, or any source time range.
function recoverLabels(list) {
  const first = list.findIndex((b) => b?.known);
  if (first < 1) return;
  const reference = list[first].order;
  let full;
  for (const b of list.slice(0, first)) {
    if (!b || b.single) continue;
    if (b.order.length >= reference.length) {
      full = b.order;
      continue;
    }
    if (!full || full.length !== reference.length) continue;
    const labels = b.shots.map((slot) => reference.indexOf(slot) + 1);
    if (labels.every(Boolean)) {
      if (labels.every((n, i) => !i || n > labels[i - 1])) b.labels = labels;
      continue;
    }
    // A later partial take may have replaced some of the original picks.
    // Fill a single contiguous gap only if an exact match anchors it.
    const holes = reference.flatMap((slot, i) => full.includes(slot) ? [] : [i + 1]);
    if (labels.some(Boolean) && holes.length === labels.length &&
        holes.every((n, i) => n === holes[0] + i && (!labels[i] || labels[i] === n)))
      b.labels = holes;
  }
}

// The newest storyboard, without shots that were made again alone.
export const newest = (list) => list.findLastIndex((b) => b && !b.single);
// An explicit plan already contains every position, including reused shots.
// Only legacy segments without any mapping need the film to fill gaps.
export function segmentOrder(list, film) {
  const order = list[newest(list)]?.order;
  if (!order || list.some((b) => b?.known)) return order;
  const known = new Set(film.flat().filter(Number.isInteger));
  if ([...known].every((slot) => order.includes(slot))) return order;
  const all = [...known];
  for (const [i, slot] of order.entries()) {
    if (all.includes(slot)) continue;
    const before = order.slice(0, i).findLast((s) => all.includes(s));
    const after = order.slice(i).find((s) => all.includes(s));
    all.splice(before ? all.indexOf(before) + 1 : after ? all.indexOf(after) : all.length, 0, slot);
  }
  return all;
}

// Resolve version labels at read time. Single retakes do not change the
// positions in the source board used to split or merge a shot.
function lineageOf(takes, list) {
  const places = new Map(), lineage = [];
  for (const [i, board] of list.entries()) {
    if (!board || board.single) continue;
    const position = (slot, index) => ({ slot, version: 'V' + takes[i].version, shot: index + 1 });
    for (const { slot, from } of board.origins ?? []) {
      lineage.push({ ...position(slot, board.order.indexOf(slot)), from: from.map((id) => places.get(id) ?? { slot: id }) });
    }
    board.order.forEach((slot, index) => places.set(slot, position(slot, index)));
  }
  return lineage;
}

// What the user has kept so far, by position in the storyboard of the segment.
export function review(takes, list, items, film = []) {
  const i = newest(list);
  if (i < 0) return;
  const { shots: made } = list[i];
  const order = segmentOrder(list, film.map((c) => c.slots));
  // A slot is numbered by its storyboard. Its text is in the last take that made
  // it, where a partial take may give it another number.
  // A shot made again alone counts once it is kept. Before that it is a candidate.
  const used = (at) => !list[at]?.single || items.some((v) => v.decision === 'keep' && v.taskId === takes[at].taskId);
  const shots = order.map((slot, n) => {
    const at = list.findLastIndex((b, at) => b?.shots.includes(slot) && used(at));
    const source = { version: takes[at]?.version, shot: list[at]?.shots.indexOf(slot) + 1 };
    return { shot: n + 1, slot, ...(at < 0 ? {} : { source }), adopted: [], backup: [] };
  });
  for (const item of items) {
    const kind = { keep: 'adopted', maybe: 'backup' }[item.decision];
    const at = takes.findIndex((t) => t.taskId === item.taskId);
    if (!kind || !list[at]) continue;
    const own = list[at].shots;
    for (const slot of item.shot === 'whole' || list[at].single ? own : [own[item.shot - 1]]) {
      const row = shots.find((s) => s.slot === slot);
      const version = takes[at].version;
      if (row && !row[kind].includes(version)) row[kind].push(version);
    }
  }
  // Once a revision left kept shots out, that stays the default for this segment.
  if (made.length < order.length)
    for (const row of shots)
      if (row.adopted.length) {
        // The version in the film, which need not be the newest one.
        const shown = film.find((c) => c.slots.includes(row.slot))?.version;
        row.reuse = row.adopted.includes(shown) ? shown : Math.max(...row.adopted);
      }
  const top = Math.max(...list.flatMap((b) => b?.order ?? []));
  return { version: takes[i].version, order, made, shots, top, lineage: lineageOf(takes, list) };
}
// Travels with the state of the shots, so it costs nothing in other work.
export const revisionRules = [
  'shot 是整段分镜里的编号，播放器和用户说的镜头号都是它，storyboard 的 from 也填它。source 是这一镜最近一次的提示词在哪一版、是那版提示词里的镜头几。两者不同时按 source 找原文来改，不要改错镜头。spark_watch 的 shot 也用 source 里的编号，并传那一版的 taskId。',
  'reuse 是用户之前已选不再生成的，没有新要求就继续沿用，不重复询问。用户要重出或对它提了意见，就重新生成，旧版保留。',
  '只有 adopted 能沿用。只有 backup 或没标记的镜头要重新生成。写了修改意见的镜头也要重新生成。',
  '跳过镜头前，先用 spark_watch 看前后镜头的画面，核对站位、朝向、动作、情绪、道具、服装和光线。接不上就改写下一个要生成的镜头，写清人物起始位置、姿势和情绪，并填 continuity.adjusted。',
  '准备跳过或删除的镜头里，缺了会让站位或剧情接错的，填 continuity.keep 强烈建议保留，并在 storyboard 用 bridge 让它一起生成来带出站位，成片仍用旧镜头。用户坚持就照做。',
  '两个沿用的镜头本身接不上时直接指出，建议重出其中一个。整段意见会让沿用的镜头不一致时也要提醒。',
  '同段重拍、全部重出或改写提示词时保留原镜号，storyboard 每镜用 from:[原镜号]，即使上一版只生成了一镜。只有真正新增的镜头写 from:[]。已采用的镜头要删时，先确认是移出成片还是不再生成。',
  '每轮增删、合并或拆分前重新读取本段。from 用当前 shots 的 shot。合并列多个原镜号，拆分让多项引用同一个原镜号。slot 是内部标识，lineage 记录拆合来源，不能把历史选片或来源镜号补回当前分镜。',
  '不相邻的镜头放在同一次生成，每镜单独写起始状态。总时长不足模型最短时长时，先带上相邻镜头，再适当加长。',
  '提示词的镜头从 1 连续编号，不用 A、B。先发修改稿和警告，再调 spark_check，参数只在选择框里确认一次。',
];
export const reviewSummary = ({ version, shots, lineage = [] }) => ({
  version: 'V' + version,
  ...(lineage.length ? { lineage } : {}),
  shots: shots.map(({ shot, slot, source, reuse, adopted, backup }) => ({
    shot,
    ...(lineage.length ? { slot } : {}),
    ...(source ? { source: 'V' + source.version + ' 提示词镜头 ' + source.shot } : {}),
    ...(reuse ? { reuse: 'V' + reuse } : {}),
    ...(adopted.length ? { adopted: adopted.map((v) => 'V' + v) } : {}),
    ...(backup.length ? { backup: backup.map((v) => 'V' + v) } : {}),
  })),
  rules: revisionRules,
});

// Turn the wanted storyboard into slots, and into lines the user can check.
export function planBoard(rows, now, count) {
  check(now, '没有找到本段上一版的分镜。请用 supersedes 传上一次实际生成的段落 ID，或去掉 storyboard。');
  // A full retry may follow a partial take. Compare against the segment, not
  // the last prompt. Only fill gaps when every given position still lines up.
  // An explicit [] means new, even if the total number of shots is unchanged.
  const sameLayout =
    rows.length === now.order.length &&
    rows.every(({ from, reuse, bridge }, i) =>
      from === undefined ? !reuse && !bridge : from.length === 1 && from[0] === i + 1,
    );
  if (sameLayout) rows = rows.map((row, i) => (row.from ? row : { from: [i + 1] }));
  const uses = new Map();
  for (const { from = [] } of rows) {
    check(new Set(from).size === from.length, '合并时请填写不同的原镜头号。拆分时每个新镜头各写一项。');
    for (const n of from) {
      check(n <= now.order.length, '上一版分镜没有镜头 ' + n + '，共 ' + now.order.length + ' 镜。');
      uses.set(n, (uses.get(n) ?? 0) + 1);
    }
  }
  let next = now.top + 1,
    made = 0;
  const order = [],
    shots = [],
    origins = [],
    generated = [],
    kept = [];
  const old = (from) => '原 ' + from.map(pad).join('＋');
  for (const { from = [], reuse, bridge } of rows) {
    const same = from.length === 1 && uses.get(from[0]) === 1;
    const slot = same ? now.order[from[0] - 1] : next++;
    if (!same && from.length) origins.push({ slot, from: from.map((n) => now.order[n - 1]) });
    order.push(slot);
    check(!bridge || reuse, 'bridge 只用于沿用已采用的镜头，请同时传 reuse。');
    if (reuse) {
      check(same, '沿用的镜头只能对应一个原镜头号，不能同时拆分或合并。');
      check(
        now.shots[from[0] - 1].adopted.includes(reuse),
        '原镜头 ' + pad(from[0]) + ' 没有采用 V' + reuse + '，不能沿用。只有已采用的镜头可以不再生成。',
      );
      kept.push(old(from) + ' 用 V' + reuse);
      if (!bridge) continue;
    }
    shots.push(slot);
    const origin = !from.length ? '新增' : bridge ? old(from) + '，只作衔接' : old(from);
    generated.push('镜头 ' + ++made + '（' + origin + '）');
  }
  check(made, '全部镜头都沿用已采用的版本，不需要生成。请在播放器的选片夹里预览成片或导出。');
  check(
    !count || count === made,
    '提示词有 ' + count + ' 个镜头，storyboard 需要生成 ' + made + ' 个，请核对。提示词按生成的镜头从 1 连续编号。',
  );
  const gone = range(now.order.length).filter((n) => !uses.has(n));
  return {
    board: boardSchema.parse({ order, shots, ...(origins.length ? { origins } : {}) }),
    lines: [
      '重新生成：' + generated.join('、'),
      kept.length && '沿用已采用、不再生成：' + kept.join('、'),
      gone.length &&
        '删除：' + old(gone) +
          (gone.some((n) => now.shots[n - 1].adopted.length) ? '（已采用的仍留在成片里，可在选片夹移出）' : ''),
    ].filter(Boolean),
  };
}
