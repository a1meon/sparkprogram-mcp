import { readdir } from 'node:fs/promises';
import { compact } from './domain.mjs';

// Every segment this computer has generated for the signed-in account, across
// conversations and SparkAI sessions. Built only from the private records.
// `links` holds all paragraph links, `readName` the names edited in the player.
export async function segmentGroups(store, session, { receipts = [], links = [], nameOf }) {
  const tasks = new Map();
  for (const r of receipts) {
    if (!r.isVideo || !r.taskId) continue;
    tasks.set(r.taskId, {
      taskId: r.taskId,
      paragraphId: r.paragraphId,
      prior: r.supersedes,
      segmentName: r.segmentName,
      tag: r.tag,
      session: r.session ?? [r.project, r.board].filter(Boolean).join(' / '),
      scope: r.scope,
      at: r.submittedAt,
      state: r.state,
      model: r.model,
      resolution: r.resolution,
      shotCount: r.shotCount,
      shotStarts: r.shotStarts,
    });
  }
  // Receipts expire. Paragraph records do not, so older segments stay listed.
  const older = links.filter((l) => !tasks.has(l.taskId)).slice(-600);
  const pages = new Map();
  for (const { paragraphId } of older)
    if (!pages.has(paragraphId)) pages.set(paragraphId, store.read(session, paragraphId).catch(() => []));
  for (const { taskId, paragraphId, prior } of older) {
    const row = (await pages.get(paragraphId)).find((v) => v.taskId === taskId);
    if (!row) continue;
    const { scope, createdAt: at, model, resolution, shotCount, shotStarts } = row;
    tasks.set(taskId, { taskId, paragraphId, prior, scope, at, model, resolution, shotCount, shotStarts });
  }
  // A session is bound to one project, and has one title.
  const places = new Map();
  for (const t of tasks.values()) if (t.tag) places.set(JSON.stringify(t.scope), t);
  const names = new Set((await readdir(store.dir).catch(() => [])).filter((f) => f.startsWith('clip-name-')));
  const groups = new Map();
  for (const t of [...tasks.values()].sort((a, b) => a.at.localeCompare(b.at))) {
    const place = JSON.stringify(t.scope);
    t.tag ??= places.get(place)?.tag;
    t.session ||= places.get(place)?.session;
    t.segmentName = (names.size && (await nameOf(t.taskId, names))) || t.segmentName;
    const keys = [t.paragraphId, t.prior, t.segmentName].filter(Boolean).map((k) => place + k);
    const known = [...new Set(keys.map((k) => groups.get(k)).filter(Boolean))];
    const group = known[0] ?? { place, tasks: [] };
    for (const other of known.slice(1)) {
      group.tasks.push(...other.tasks);
      for (const [k, v] of groups) if (v === other) groups.set(k, group);
    }
    group.tasks.push(t);
    for (const k of keys.length ? keys : [place + t.taskId]) groups.set(k, group);
  }
  return [...new Set(groups.values())]
    .map(({ place, tasks }) => {
      tasks.sort((a, b) => a.at.localeCompare(b.at));
      const last = (key) => tasks.findLast((t) => t[key])?.[key];
      const latest = tasks.findLast((t) => !failed(t)) ?? tasks.at(-1);
      return { place, tasks, latest, segmentName: last('segmentName'), paragraphId: latest.paragraphId, tag: last('tag'), session: last('session') };
    })
    .sort((a, b) => b.latest.at.localeCompare(a.latest.at));
}
export const failed = (t) => ['failed', 'cancelled', 'expired', 'unknown', 'confirmed'].includes(t.state);
const source = (t) => (t.scope.canvasId ? 'canvas' : 'session');

// Other segments of the same project for the player's menu. Without a known
// project, stay inside the same session.
export function otherSegments(groups, taskId, shown = []) {
  const own = groups.find((g) => g.tasks.some((t) => t.taskId === taskId));
  if (!own) return [];
  const seen = new Set([taskId, ...shown]);
  const row = (g, t, versions) => ({
    taskId: t.taskId,
    source: source(t),
    ...(t.paragraphId ? { paragraphId: t.paragraphId } : {}),
    ...(g.segmentName ? { segmentName: g.segmentName } : {}),
    session: g.session,
    resolution: t.resolution,
    shotCount: t.shotCount,
    versions,
    ...(!versions ? { version: g.tasks.indexOf(t) + 1 } : {}),
    ...(['submitted', 'queued', 'pending', 'running'].includes(t.state) ? { pending: true } : {}),
  });
  const earlier = own.tasks.filter((t) => !failed(t) && !seen.has(t.taskId)).reverse();
  const same = (g) => (own.tag ? g.tag?.primary === own.tag.primary : g.place === own.place);
  return [
    ...earlier.map((t) => row(own, t, 0)),
    ...groups.filter((g) => g !== own && same(g) && !failed(g.latest) && !seen.has(g.latest.taskId)).map((g) => row(g, g.latest, g.tasks.length)),
  ].slice(0, 80);
}

export function findSegments(groups, { keyword, limit }) {
  const word = compact(keyword);
  const text = (g) =>
    compact([g.segmentName, g.session, g.tag?.primary, g.tag?.secondary, ...g.tasks.map((t) => t.paragraphId)].filter(Boolean).join(' '));
  const found = word ? groups.filter((g) => text(g).includes(word)) : groups;
  return {
    segments: found.slice(0, limit).map((g) => ({
      segmentName: g.segmentName,
      paragraphId: g.paragraphId,
      taskId: g.latest.taskId,
      versions: g.tasks.length,
      state: g.latest.state,
      session: g.session,
      tag: [g.tag?.primary, g.tag?.secondary].filter(Boolean).join(' / '),
      submittedAt: g.latest.at.slice(0, 16),
    })),
    ...(found.length > limit ? { total: found.length } : {}),
    next: found.length
      ? '编号列给用户。播放用 spark_paragraph，传 segmentName 或 paragraphId、latest=true、preview=online。播放器的「其他片段」按钮也能打开同项目的片段。'
      : '本机没有匹配记录，可能在其他电脑、其他账号或网页上生成。换短一点的关键词再试，或用 spark_sessions 找到原会话，切换后用 spark_tasks 查。不要重新生成。',
  };
}
