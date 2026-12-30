import { selectedClips } from './shot-controls.mjs';

// The finished film of a segment. It has its own order, so a later version that
// contains only some shots can never decide what belongs to the film.
//   cells  one place each, in film order. The id of a place never changes, also
//          when another version is put there: { id, taskId, shot, part? }
//   out    kept clips that another clip replaced, and the place they left
// `part` marks one shot of a kept whole film and holds the number of its shots.
// This function is also embedded in the player. Without a saved order, the
// order of the older marks is used and nothing uncertain is dropped.
export function arrangeFilm(saved, items, takes = [], act) {
  const takeOf = (taskId) => takes.find((t) => t.taskId === taskId);
  const version = (v) => takeOf(v.taskId)?.version ?? 0;
  const kept = new Map(items.filter((v) => v.decision === 'keep').map((v) => [v.taskId + ':' + v.shot, v]));
  // A shot that was made again alone still is the shot it came from.
  const chain = ({ taskId, shot }) => {
    // The whole of such a take is its only shot.
    const list = [{ taskId, shot: shot === 'whole' && takeOf(taskId)?.origin ? 1 : shot }];
    for (let take = takeOf(taskId); take?.origin && list.length < 99; take = takeOf(take.origin.taskId))
      list.push(take.origin);
    return list;
  };
  const slotsOf = (v) => {
    const { taskId, shot } = chain(v).at(-1);
    const take = takeOf(taskId);
    if (shot !== 'whole') return [take?.slots?.[shot - 1] ?? taskId + ':' + shot];
    return take?.slots ?? (take?.ends ?? [0]).map((_, i) => taskId + ':' + (i + 1));
  };
  const holds = (c, v) =>
    c.taskId === v.taskId && (v.shot === 'whole' ? c.shot === 'whole' || !!c.part : c.shot === v.shot && !c.part);
  const resolve = ({ id, taskId, shot, part, start, end }) => {
    const own = kept.get(taskId + ':' + (part ? 'whole' : shot));
    if (!own) return;
    if (!part) return { ...own, cell: id };
    const ends = takeOf(taskId)?.ends;
    // Follow corrected cuts, as long as they still describe the same shots.
    const range = ends?.length === part ? { start: ends[shot - 2] ?? 0, end: ends[shot - 1] } : { start, end };
    return { ...own, ...range, shot, cell: id, part: own };
  };
  const legacy = !saved;
  let out = (saved?.out ?? []).map((o) => ({ ...o }));
  let cells = (saved?.cells ?? []).flatMap((c) => {
    if (resolve(c)) return [c];
    // The clip is no longer kept. The one it had replaced takes its place again.
    const back = out.findLastIndex((o) => o.cell === c.id && resolve(o));
    if (back < 0) return [];
    const [{ cell, ...clip }] = out.splice(back, 1);
    return [{ ...clip, id: cell }];
  });
  let top = Math.max(0, ...cells.map((c) => c.id), ...out.map((o) => o.cell));
  out = out.filter((o) => resolve(o) && cells.some((c) => c.id === o.cell) && !cells.some((c) => holds(c, o)));

  const leave = ({ id, ...clip }, cell) => {
    const entry = clip.part ? { taskId: clip.taskId, shot: 'whole' } : clip;
    // What remains of a split film stays. Only this one shot is replaced.
    const whole = clip.part && cells.some((c) => c.part && c.taskId === clip.taskId && c.id !== id);
    const next = { ...(whole ? clip : entry), cell };
    if (!out.some((o) => o.cell === cell && o.taskId === next.taskId && o.shot === next.shot)) out.push(next);
  };
  const split = (c) => {
    const ends = takeOf(c.taskId)?.ends;
    if (c.shot !== 'whole' || !(ends?.length > 1)) return;
    return ends.map((end, i) => ({ id: ++top, taskId: c.taskId, shot: i + 1, part: ends.length, start: i ? ends[i - 1] : 0, end }));
  };
  const swap = (target, { taskId, shot }) => {
    const i = cells.indexOf(target);
    leave(target, target.id);
    cells[i] = { id: target.id, taskId, shot };
  };
  // Next to its neighbours in the storyboard it was made for, else at the end.
  function put(cell, v) {
    if (legacy) return cells.push(cell);
    const root = takeOf(chain(v).at(-1).taskId);
    const order = root?.order ?? root?.slots ?? [];
    const at = order.indexOf(slotsOf(v)[0]);
    const has = (slot) => (c) => slotsOf(c).includes(slot);
    for (let n = at + 1; at >= 0 && n < order.length; n++) {
      const i = cells.findIndex(has(order[n]));
      if (i >= 0) return cells.splice(i, 0, cell);
    }
    for (let n = at - 1; n >= 0; n--) {
      const i = cells.findLastIndex(has(order[n]));
      if (i >= 0) return cells.splice(i + 1, 0, cell);
    }
    cells.push(cell);
  }
  function insert(v) {
    const mine = slotsOf(v);
    const cell = { id: ++top, taskId: v.taskId, shot: v.shot };
    const own = cells.filter((c) => v.shot === 'whole' && c.taskId === v.taskId);
    const hits = cells.filter((c) => !own.includes(c) && slotsOf(c).some((s) => mine.includes(s)));
    if (mine.length === 1) {
      const from = chain(v).map((o) => o.taskId + ':' + o.shot);
      let target = hits.find((c) => from.includes(c.taskId + ':' + chain(c)[0].shot)) ?? hits[0];
      if (!target) return own.length ? swap(own[0], cell) : put(cell, v);
      if (slotsOf(target).length > 1) {
        const parts = slotsOf(target).length === takeOf(target.taskId)?.ends?.length && split(target);
        if (!parts) return cells.splice(cells.indexOf(target) + 1, 0, cell);
        cells.splice(cells.indexOf(target), 1, ...parts);
        target = parts[slotsOf(target).indexOf(mine[0])];
      }
      const root = (c) => takeOf(chain(c).at(-1).taskId);
      // Two partial versions with equal counts need not show the same shots.
      // Keep both, and let the user decide.
      if (root(target) !== root(v) && (root(target)?.guess || root(v)?.guess))
        return cells.splice(legacy ? cells.length : cells.indexOf(target) + 1, 0, cell);
      if (legacy && !target.part) {
        if (version(target) > version(v)) return out.push({ cell: target.id, taskId: v.taskId, shot: v.shot });
      }
      return swap(target, cell);
    }
    const newer = legacy && hits.find((c) => c.shot === 'whole' && version(c) > version(v) && mine.every((s) => slotsOf(c).includes(s)));
    if (newer) return out.push({ cell: newer.id, taskId: v.taskId, shot: v.shot });
    if (!own.length && !hits.length) return put(cell, v);
    // Better single shots keep their place inside a film that is kept whole.
    const singles = hits.filter((c) => !c.part && slotsOf(c).length === 1);
    const parts = singles.length && takeOf(v.taskId)?.ends?.length === mine.length ? split(cell) : null;
    const row = parts ? parts.map((p, i) => singles.find((c) => slotsOf(c)[0] === mine[i]) ?? p) : [cell];
    const gone = hits.filter((c) => !singles.includes(c));
    const at = cells.findIndex((c) => own.includes(c) || hits.includes(c));
    const rest = (c) => !own.includes(c) && !gone.includes(c) && !row.includes(c);
    const before = cells.slice(0, at).filter(rest).length;
    cells = cells.filter(rest);
    for (const c of [...gone, ...own]) leave(c, row[0].id);
    cells.splice(before, 0, ...row);
  }
  // A shot kept on its own is part of a kept whole film, unless it was left out.
  const loose = (v) =>
    kept.has(v.taskId + ':' + v.shot) &&
    cells.some((c) => c.part && c.taskId === v.taskId) &&
    !cells.some((c) => c.taskId === v.taskId && c.shot === v.shot);
  const chosen = selectedClips(items);
  for (const v of items.filter((v) => chosen.includes(v) || loose(v)))
    if (!cells.some((c) => holds(c, v)) && !out.some((o) => holds(o, v))) insert(v);

  // What the user does to the film itself, apart from marking.
  if (act) {
    const i = cells.findIndex((c) => c.id === act.cell);
    const o = out.findIndex((v) => v.taskId === act.taskId && v.shot === act.shot);
    if (act.do === 'split' && split(cells[i])) cells.splice(i, 1, ...split(cells[i]));
    if (act.do === 'join') {
      const { taskId } = cells[i];
      const id = cells[i].id;
      cells = cells.filter((c, n) => n === i || !(c.part && c.taskId === taskId));
      cells[cells.findIndex((c) => c.id === id)] = { id, taskId, shot: 'whole' };
      out = out.filter((v) => !(v.part && v.taskId === taskId));
    }
    // One shot of a split film is left out. Its whole film stays kept.
    if (act.do === 'omit') cells.splice(i, 1);
    if (o >= 0) {
      const [{ cell, ...clip }] = out.splice(o, 1);
      const place = cells.findIndex((c) => c.id === cell);
      if (act.do === 'restore') {
        const { id, ...now } = cells[place];
        cells[place] = { ...clip, id };
        out.push({ ...now, cell });
      } else cells.splice(place + 1, 0, { ...clip, id: ++top });
    }
    // Two versions of what may be one shot: keep this one, set the other aside.
    if (act.do === 'only') {
      const same = cells.filter((c) => c.id !== act.cell && !c.part && slotsOf(c).length === 1 && slotsOf(c)[0] === slotsOf(cells[i])[0]);
      cells = cells.filter((c) => !same.includes(c));
      for (const c of same) leave(c, act.cell);
    }
    if (act.do === 'order') {
      // A place that a stale card does not know about yet stays where it was.
      const wanted = act.cells.map((id) => cells.find((c) => c.id === id)).filter(Boolean);
      cells = cells.map((c) => (wanted.includes(c) ? null : c));
      cells = cells.map((c) => c ?? wanted.shift());
    }
  }
  // A single shot of a film that is there as a whole was not replaced.
  const aside = out.filter((o) => o.part || !cells.some((c) => c.taskId === o.taskId && (c.part || c.shot === 'whole')));
  return { cells, out, aside, clips: cells.map(resolve), slotsOf, chain };
}

// Where a shot of any version belongs in the film, and what is next to it there.
export function aroundShot({ clips, cells, out, slotsOf, chain }, board, shot) {
  const family = (v) => chain(v).map((o) => o.taskId + ':' + o.shot);
  const mine = family(shot);
  const [slot] = slotsOf(shot);
  const places = [
    (c) => family(c)[0] === mine[0],
    (c) => family(c).includes(mine[0]) || mine.includes(family(c)[0]),
    (c) => out.some((o) => o.cell === c.id && family(o)[0] === mine[0]),
    (c) => slotsOf(c).length === 1 && slotsOf(c)[0] === slot,
  ];
  let at = -1;
  for (const test of places) if (at < 0) at = cells.findIndex(test);
  if (at >= 0) return { position: at + 1, now: clips[at], before: clips[at - 1], after: clips[at + 1] };
  // Not in the film yet. Use the nearest kept shots around its place.
  const place = board?.indexOf(slot) ?? -1;
  if (place < 0) return {};
  const where = clips.map((c) => slotsOf(c).map((s) => board.indexOf(s)).filter((n) => n >= 0));
  const before = where.findLastIndex((n) => n.length && Math.max(...n) < place);
  const after = where.findIndex((n) => n.length && Math.min(...n) > place);
  return { position: place + 1, before: clips[before], after: clips[after] };
}

// What an export contains: the film in its own order, then the other marks.
export function filmMarks({ clips, aside }, items, selection) {
  const key = (v) => v.taskId + ':' + v.shot;
  const used = new Set(clips.map((c) => key(c.part ?? c)));
  const replaced = new Set(aside.map((o) => o.taskId + ':' + (o.part ? 'whole' : o.shot)));
  const rest = items.filter((v) => {
    if (used.has(key(v))) return false;
    if (v.decision === 'keep') return selection !== 'keep' || !replaced.has(key(v));
    return selection === 'all' || (selection === 'usable' && v.decision === 'maybe');
  });
  return [
    ...clips.map(({ cell, part, ...v }) => v),
    ...rest.map((v) => (v.decision === 'keep' && replaced.has(key(v)) ? { ...v, replaced: true } : v)),
  ];
}
