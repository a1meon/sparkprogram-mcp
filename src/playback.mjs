import { objectKey } from './api-media.mjs';
import { history, pollTask, taskState } from './api-history.mjs';

const bucket = 'xh-sparkprogram',
  region = 'oss-cn-hangzhou';
export const mediaOrigin = 'https://' + bucket + '.' + region + '.aliyuncs.com';
const storageKey = (s) => objectKey(s, bucket, region);

// Accept the website's scoped GET only. Do not sign arbitrary keys, forward STS
// credentials, guess a URL from an object key, or accept a URL in tool arguments.
export function playback(source, ...expected) {
  try {
    const url = new URL(source);
    const query = url.searchParams;
    const expires = Number(query.get('Expires')) * 1000;
    if (
      url.origin !== mediaOrigin ||
      url.hash ||
      url.username ||
      url.password ||
      !query.get('Signature') ||
      !query.get('OSSAccessKeyId') ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now() + 30000 ||
      [...query.keys()].some(
        (k) => !['Signature', 'Expires', 'OSSAccessKeyId'].includes(k) || query.getAll(k).length !== 1,
      )
    )
      return null;
    const key = storageKey(url.href);
    if (expected.some((v) => v && storageKey(v) !== key)) return null;
    // Internal worker field. The server removes it before building model-visible content.
    return { state: 'playable', _playback: url.href, expiresAt: new Date(expires).toISOString() };
  } catch {
    return null;
  }
}

export function noPlayback() {
  return {
    state: 'no_preview',
    next: '未取得与原视频匹配的有效播放地址。仅在专属播放器中重试原任务，禁止下载、发文件链接或重新生成。',
  };
}

export function taskPlayback(row, canvasKey) {
  return playback(
    row.videoPlayUrl || row.result?.url,
    row.ossVideoObjectKey,
    row.videoOssObjectKey,
    canvasKey,
  );
}

const heading =
  /^[【\[（(]?\s*(?:(?:分?镜头|分镜)\s*(?:\d+|[零一二三四五六七八九十百]+)|第\s*(?:\d+|[零一二三四五六七八九十百]+)\s*(?:个?分?镜头|个?分镜|镜)|shot\s*\d+)(?=$|[\s|｜、:：.，,）)】\]（(【\[])\s*[｜|：:、.）)】\]]?\s*/i;
const range =
  /^[（(【\[]?\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-~–—至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[】）)\]]?\s*/i;
const strip = (line) =>
  line
    .trim()
    .replace(/^[-#>]+\s*/, '')
    .replaceAll('**', '');
export function shotCount(prompt) {
  if (typeof prompt !== 'string') return;
  const count = prompt.split(/\r?\n/).filter((line) => heading.test(strip(line).replace(range, ''))).length;
  return count > 0 && count <= 120 ? count : undefined;
}

// The text of each shot, and everything that applies to all of them: what comes
// before the first shot, and separate paragraphs after the last one.
export function promptShots(prompt) {
  if (typeof prompt !== 'string') return;
  const head = [],
    shots = [];
  for (const line of prompt.split(/\r?\n/)) {
    if (heading.test(strip(line).replace(range, ''))) shots.push([line]);
    else (shots.at(-1) ?? head).push(line);
  }
  if (!shots.length || shots.length > 120) return;
  const last = shots.at(-1);
  const gap = last.findIndex((line, i) => i && !line.trim());
  const tail = gap > 0 ? last.splice(gap) : [];
  const text = (lines) => lines.join('\n').trim();
  return { global: [text(head), text(tail)].filter(Boolean).join('\n\n'), shots: shots.map(text) };
}

// Accept a complete contiguous shot schedule, never an isolated cue or a
// duration divided by the number of prompt headings.
export function shotTimeline(prompt) {
  if (typeof prompt !== 'string') return;
  const starts = [];
  let cursor = 0;
  for (const raw of prompt.split(/\r?\n/)) {
    const line = strip(raw);
    if (!heading.test(line) && !range.test(line)) continue;
    const timing = range.exec(line.replace(heading, ''));
    if (!timing || Number(timing[1]) !== cursor || Number(timing[2]) <= cursor || starts.length >= 120)
      return;
    starts.push(cursor);
    cursor = Number(timing[2]);
  }
  if (starts.length > 1) return starts;
}

export function shotPlan(prompt, { shotStarts, shotCount: knownCount } = {}) {
  const timeline = shotStarts ?? shotTimeline(prompt);
  const count = knownCount ?? shotCount(prompt) ?? timeline?.length;
  return {
    ...(count ? { shotCount: count } : {}),
    ...(timeline?.length === count && timeline ? { shotStarts: timeline } : {}),
  };
}
// Retain compact playback metadata only. Signed URLs and prompts never enter
// the cache. Each API object belongs to one authenticated MCP connection.
const plans = new WeakMap();
export function recentPreviews(api) {
  return [...(plans.get(api)?.values() ?? [])].reverse();
}
export async function previewTask(
  api,
  task,
  canvasKey,
  { prompt, shotStarts, shotCount: knownCount, model, resolution, source = 'session', recover = false } = {},
) {
  let ready = taskPlayback(task, canvasKey);
  // Canvas status sometimes returns only a key, or no address at all. Ask the
  // original video task. With a key, require it to refer to that same result.
  if (!ready && (canvasKey || source === 'canvas') && task.taskId) {
    try {
      const original = await pollTask(api, task.taskId);
      prompt ??= original.promptText;
      model ??= original.model;
      resolution ??= original.resolution;
      if (taskState(original.status) === 'ready') ready = taskPlayback(original, canvasKey);
    } catch {
      // A missing optional preview must not lose a successful submission receipt.
    }
  }
  const taskId = task.taskId;
  const cache = plans.get(api) ?? new Map();
  const previous = cache.get(taskId);
  let plan = shotPlan(prompt ?? task.promptText, { shotStarts, shotCount: knownCount });
  if (ready && !plan.shotCount && previous?.shotCount) {
    plan = shotPlan(undefined, previous);
  }
  // Status-only responses for older videos omit promptText. Only look up
  // their original conversation and match the exact task, without switching.
  if (ready && recover && !plan.shotCount && source === 'session' && taskId && task.conversationId) {
    try {
      const row = await history(api, { id: String(task.conversationId) }, { id: taskId, scrolls: 8 });
      plan = shotPlan(row?.promptText);
      model ??= row?.model;
      resolution ??= row?.resolution;
    } catch {
      /* Keep playback available even if the history is no longer accessible. */
    }
  }
  model ??= previous?.model;
  resolution ??= previous?.resolution;
  const info = {
    taskId,
    source,
    model: typeof (model ?? task.model) === 'string' ? (model ?? task.model).slice(0, 160) : undefined,
    resolution:
      typeof (resolution ?? task.resolution) === 'string'
        ? (resolution ?? task.resolution).slice(0, 16)
        : undefined,
    ...(ready ? plan : {}),
  };
  if (ready && taskId) {
    cache.delete(taskId);
    cache.set(taskId, info);
    if (cache.size > 40) cache.delete(cache.keys().next().value);
    plans.set(api, cache);
  }
  const { taskId: id, ...details } = info;
  return { id, ...details, ...(ready ?? noPlayback()) };
}
