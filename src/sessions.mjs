import { check } from './domain.mjs';
import { id } from './http.mjs';

// Segments of one project and one episode belong in one conversation. Decide
// only from names the user can see, and ask whenever they do not settle it.
const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function number(text) {
  if (/^\d+$/.test(text)) return Number(text);
  let total = 0,
    last = 0;
  for (const c of text) {
    if (c === '百' || c === '十') {
      total += (last || 1) * (c === '百' ? 100 : 10);
      last = 0;
    } else last = c in digits ? digits[c] : NaN;
  }
  return total + last;
}
const count = '([零〇一二两三四五六七八九十百\\d]{1,5})';
// Returns { season, episode }, or undefined when a name shows none or several.
export function episodeOf(text) {
  if (typeof text !== 'string') return;
  const found = [
    ...[...text.matchAll(new RegExp('第\\s*' + count + '\\s*[集话期回章]', 'g'))].map((m) => number(m[1])),
    ...[...text.matchAll(/(?<![a-z0-9])(?:s\d{1,2})?e(?:p|pisode)?[\s._-]?(\d{1,3})(?![a-z0-9])/gi)].map((m) =>
      Number(m[1]),
    ),
  ];
  if (new Set(found).size !== 1 || !Number.isInteger(found[0])) return;
  const season =
    text.match(new RegExp('第\\s*' + count + '\\s*[季部]'))?.[1] ??
    text.match(/(?<![a-z0-9])s(\d{1,2})e/i)?.[1];
  return { episode: found[0], ...(season ? { season: number(season) } : {}) };
}
// A segment name ends in episode-scene-segment, such as 示例8-5-1.
export function episodeOfSegment(name) {
  const match = /(?<!\d)(\d{1,5})-\d+-\d+$/.exec(name ?? '');
  return match ? { episode: Number(match[1]) } : undefined;
}
function compare(a, b) {
  if (!a || !b) return 'unsure';
  if (a.episode !== b.episode) return 'other';
  if (a.season === b.season) return 'same';
  return a.season && b.season ? 'other' : 'unsure';
}
// Every name that shows an episode must agree. A conflict counts as unknown.
function agreed(list) {
  const known = list.filter(Boolean);
  if (!known.length || known.some((e) => compare(e, known[0]) === 'other')) return;
  return known.find((e) => e.season) ?? known[0];
}

const fresh = /^新建会话「(.{1,120})」$/;
// An answer to the question below comes back in `session`.
export function readChoice(a) {
  const title = fresh.exec(a.session ?? '')?.[1];
  if (title) return { ...a, session: undefined, newSession: title, separateSession: true };
  // Keep the title. It may be the only place that names the project.
  return a.session && a.newSession ? { ...a, newSession: undefined, titleHint: a.newSession } : a;
}

// Offer the likely conversations and a new one with a name that shows its episode.
export function sessionQuestion(titles, { tag, segmentName, title }) {
  const want = agreed([episodeOf(tag.secondary), episodeOfSegment(segmentName)]);
  const name = title ?? [tag.primary, want ? '第' + want.episode + '集' : tag.secondary].filter(Boolean).join(' ');
  return {
    key: 'session',
    title: '放在哪个会话',
    options: [...[...new Set(titles)].slice(0, 8), '新建会话「' + name + '」'],
  };
}
// Returns { use }, { create } or { ask }. `list` must be live, newest first.
export function placeSession(list, { tag, tagId, segmentName, title, current }) {
  const mine = list.filter((c) => c.tags?.length === 1 && String(c.tags[0].id) === String(tagId));
  const inTag = episodeOf(tag.secondary);
  const want = agreed([inTag, episodeOfSegment(segmentName), episodeOf(title)]);
  const relation = (c) => compare(want, agreed([inTag, episodeOf(c.title)]));
  const same = mine.filter((c) => c.title === title || relation(c) === 'same');
  const active = same.find((c) => id(c.id) === current);
  if (active || (same.length && same.every((c) => c.title === same[0].title))) return { use: active ?? same[0] };
  const unsure = mine.filter((c) => relation(c) === 'unsure');
  if (!same.length && !unsure.length) return { create: true };
  return { ask: sessionQuestion([...same, ...unsure].map((c) => c.title), { tag, segmentName, title }) };
}
// The current conversation is only a default. Leave it if it clearly belongs
// to another episode, or if the right one for this project is certain.
export function misplaced(session, { tag, tagId, segmentName }) {
  const bound = session.tags?.length === 1 && String(session.tags[0].id) === String(tagId);
  const want = agreed([episodeOf(tag.secondary), episodeOfSegment(segmentName)]);
  return { bound, other: compare(want, episodeOf(session.title)) === 'other' };
}
export function askSession(question, pending) {
  return {
    status: 'needs_parameters',
    submitted: false,
    uploaded: false,
    ...pending,
    questions: [question, ...(pending?.questions ?? [])],
    next: '用可点击单选题逐项问用户 questions，将答案与已有参数合并后再次调用原工具。同一批的其他段直接沿用选定的会话，不重复询问。不要代选或提交。',
  };
}
export function segmentKey(a) {
  return a.paragraphId ?? (a.segmentName ? 'name:' + a.segmentName : '');
}
export function checkReplace(drafts, a) {
  const key = segmentKey(a);
  // Two IDs with one segment name are still one segment. Never charge it twice.
  const taken = [...drafts]
    .filter(
      ([k, { result }]) =>
        k === key || (a.supersedes && k === a.supersedes) || (a.segmentName && result.segmentName === a.segmentName),
    )
    .map(([k]) => k);
  check(
    !taken.length || a.replace,
    'API 草稿已存在，请先核对。改写同一段才传 replace=true。多段一起生成时，每段传各自的 paragraphId 或 segmentName，草稿互不覆盖。',
  );
  return taken;
}
