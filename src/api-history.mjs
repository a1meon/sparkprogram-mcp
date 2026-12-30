import { hash, compact, check, sleep, unique } from './domain.mjs';
import { rows } from './api-models.mjs';
import { id, parseJSON } from './http.mjs';
import { askTag, matchTag } from './tags.mjs';
import { cached, remember } from './cache.mjs';
import { tokensOf } from './spend.mjs';

export const conversations = '/sys/v1/ai/conversation',
  projects = '/sys/v1/canvas/projects';
const assets = '/sys/v1/ai/video-asset';
const enabled = (items) => rows(items ?? []).filter((x) => x.enabled !== false);
export const tree = (api, options) =>
  cached(
    api,
    'tags',
    120000,
    async () => enabled(await api.get('/sys/v1/ai/conversation-tag/enabled-list')),
    options,
  );
export function tagChoices(tags, primary) {
  if (!primary) return { primaryOptions: tags.map((t) => t.name), next: askTag };
  const parent = unique(tags, (t) => t.name === primary, '一级项目');
  return { primary, secondaryOptions: enabled(parent.children).map((t) => t.name), next: askTag };
}
export function selectTag(tags, tag) {
  const parent = unique(tags, (t) => t.name === tag.primary, '一级项目');
  const sub = enabled(parent.children);
  const child = tag.secondary ? unique(sub, (t) => t.name === tag.secondary, '二级项目') : null;
  check(child || !sub.length || tag.primaryOnly, '请确定二级项目。' + askTag);
  return id((child || parent).id);
}
export function binding(tags, resource, expected) {
  const values = resource.ipId ? [{ id: resource.ipId }] : resource.tags || [];
  check(Array.isArray(values) && values.length <= 1, '当前对象绑定多个标签，无法唯一确定项目。');
  const tagId = values[0]?.id;
  const empty = { primary: null, secondary: null, needsSecondary: false };
  if (!tagId && !expected) return empty;
  const parent = unique(
    tags,
    (p) => String(p.id) === String(tagId) || enabled(p.children).some((c) => String(c.id) === String(tagId)),
    '项目标签',
  );
  const children = enabled(parent.children);
  const child = children.find((c) => String(c.id) === String(tagId));
  const actual = {
    primary: parent.name,
    secondary: child?.name ?? null,
    needsSecondary: !child && !!children.length,
  };
  if (!expected) return actual;
  check(selectTag(tags, expected) === id(tagId), '指定标签与当前绑定不同，未提交。');
  return matchTag(actual, expected);
}
export const conversationsList = (api, options) =>
  cached(api, 'sessions', 15000, async () => rows(await api.get(conversations + '/page')), options);
export const projectList = (api, options) =>
  cached(api, 'projects', 15000, async () => rows(await api.get(projects)), options);
export async function findProject(api, name, options) {
  const list = await projectList(api, options);
  return unique(list, (x) => x.name === name, '画布项目');
}
function parsed(v) {
  try {
    return typeof v === 'string' ? parseJSON(v) : v;
  } catch {
    return null;
  }
}
export function taskState(s) {
  const status = String(s || '').toLowerCase();
  if (['succeeded', 'success', 'done', 'completed'].includes(status)) return 'ready';
  if (['cancelled', 'canceled', 'deleted_upstream'].includes(status)) return 'cancelled';
  if (['generating', 'running', 'processing'].includes(status)) return 'running';
  if (['queued', 'pending', 'failed', 'expired'].includes(status)) return status;
  return 'unknown';
}
export const videoSource = (r) =>
  r.ossVideoObjectKey || r.videoOssObjectKey || r.videoPlayUrl || r.result?.url;
export function taskRow(r, includePrompt = true) {
  const p = parsed(r.resultJson),
    meta = p?.data ?? p ?? {},
    content = parsed(r.materialsJson);
  const prompt = String(r.promptText ?? '');
  const state = taskState(r.status),
    tokens = tokensOf(r);
  return {
    id: id(r.taskId),
    state,
    canDownload: !!videoSource(r) && state === 'ready',
    model: r.model,
    prompt: includePrompt ? prompt : prompt.slice(0, 96),
    duration: r.duration ?? meta.duration,
    ratio: r.ratio ?? meta.ratio,
    resolution: r.resolution ?? meta.resolution,
    referenceCount: Array.isArray(content) ? content.filter((c) => c.type !== 'text').length : undefined,
    ...(tokens ? { tokens } : {}),
  };
}
export async function history(api, session, a) {
  const found = new Map();
  const normalized = (text) =>
    String(text ?? '')
      .trim()
      .replace(/\r\n?/g, '\n');
  const exact = a.exactPrompt == null ? null : normalized(a.exactPrompt);
  let title = session.title,
    lastPage = 1;
  const pages = a.until ?? (a.scrolls ?? 8) + 1;
  for (let cursor = a.from ?? 1; cursor <= pages; cursor++) {
    const detail = await api.get(conversations + '/' + id(session.id), { cursor, limit: 20 });
    check(id(detail.id) === id(session.id), '会话发生变化。');
    if (typeof detail.title === 'string') title = detail.title;
    const page = detail.generationTaskPage;
    for (const row of rows(page || [])) {
      const key = id(row.taskId);
      if (a.id && a.id !== key) continue;
      if (exact !== null && normalized(row.promptText) !== exact) continue;
      check(
        row.conversationId == null || id(row.conversationId) === id(session.id),
        '任务与当前会话不匹配。',
      );
      if (a.keyword && !compact((row.promptText ?? '') + ' ' + row.model).includes(compact(a.keyword)))
        continue;
      found.set(key, row);
    }
    lastPage = Number(page?.pages || 1);
    if (found.size >= (a.id ? 1 : a.limit) || cursor >= lastPage) break;
  }
  const list = [...found.values()].sort(
    (a, b) =>
      String(b.taskId).length - String(a.taskId).length || String(b.taskId).localeCompare(String(a.taskId)),
  );
  if (a.info) a.info.pages = lastPage;
  if (a.id) return list[0] && { ...list[0], sessionTitle: title };
  return { session: title, tasks: list.slice(0, a.limit).map((r) => taskRow(r, a.includePrompt)) };
}
export async function pollTask(api, taskId, canvas = false) {
  const res = await api.get('/sys/v1/ai/' + (canvas ? 'task/' : 'video-generation/task/') + id(taskId));
  check(res && (!res.taskId || id(res.taskId) === taskId), '任务 ID 不匹配。');
  return { ...res, taskId };
}
// Find one task without rescanning the history on every progress check. The
// newest page answers most lookups. Otherwise use the task endpoint, but only
// if it names the selected conversation. Fall back to the older pages.
async function locate(api, session, args, hints) {
  const owner = id(session.id);
  const direct = async () => {
    const row = await pollTask(api, args.id);
    if (row.conversationId == null) return;
    check(id(row.conversationId) === owner, '任务与当前会话不匹配。');
    if (args.includePrompt && row.promptText == null) return;
    remember(hints, args.id, owner, 300);
    return { row: { ...row, sessionTitle: session.title }, live: true };
  };
  if (hints.get(args.id) === owner) {
    const known = await direct().catch(() => undefined);
    if (known) return known;
  }
  const scan = async (range) => {
    const row = await history(api, session, { ...args, ...range });
    return row && { row };
  };
  const info = {};
  const recent = await scan({ from: 1, until: 1, info });
  if (recent || args.scrolls === 0 || info.pages <= 1) return recent;
  // Any failure here only means that the older pages have to be searched. They
  // check the conversation and the login again.
  return (await direct().catch(() => undefined)) ?? scan({ from: 2 });
}
export async function taskDetail(api, session, args, usable = videoSource, hints = new Map()) {
  const start = Date.now();
  const found = await locate(api, session, args, hints);
  check(found, '在当前会话查找范围内没有匹配任务。请确认会话或增大 scrolls。');
  const original = found.row;
  let { row, live } = found;
  do {
    const state = taskState(row.status);
    if (
      (live || !args.refresh) &&
      ((state === 'ready' && (live || usable(row))) || ['expired', 'failed', 'cancelled'].includes(state))
    )
      break;
    if (!live) {
      const fresh = await pollTask(api, args.id);
      check(
        fresh.conversationId == null || id(fresh.conversationId) === id(session.id),
        '任务与当前会话不匹配。',
      );
      row = {
        ...original,
        ...fresh,
        sessionTitle: original.sessionTitle,
        promptText: original.promptText ?? fresh.promptText,
        materialsJson: original.materialsJson ?? fresh.materialsJson,
      };
    }
    live = false;
    if (['ready', 'expired', 'failed', 'cancelled'].includes(taskState(row.status))) break;
    const remaining = args.waitSeconds * 1000 - (Date.now() - start);
    if (!(remaining > 0)) break;
    await sleep(Math.min(remaining, 1000));
  } while (true);
  return row;
}
export async function listAssets(api, keys, { offset, limit }) {
  const list = [];
  for (let cursor = 1; cursor <= 30 && list.length < offset + limit; cursor++) {
    const page = await api.get(assets + '/page', { cursor, limit: 20, favoritedOnly: false });
    const groups = rows(page);
    const batch = groups.flatMap((g) => g.items ?? [g]);
    for (const item of batch) {
      const asset = item.asset ?? item;
      const value = id(asset.id),
        assetKey = hash([api.session.uid, api.session.spaceId, value]).slice(0, 24);
      remember(keys, assetKey, value, 1000);
      list.push({ assetKey, index: list.length, duration: asset.duration });
    }
    if (!batch.length || cursor >= Number(page.pages ?? (batch.length < 20 ? cursor : 30))) break;
  }
  return { loaded: list.length, assets: list.slice(offset, offset + limit) };
}
export async function getAsset(api, keys, key) {
  const value = keys.get(key);
  check(value, '请先用 spark_assets 列出作品，勿跨客户端使用标识。');
  const item = await api.get(assets + '/' + id(value) + '/detail');
  check(id(item.asset?.id) === value, '作品标识不匹配。');
  return { asset: item.asset, task: item.generationTask };
}

// A canvas node only keeps its newest take. The personal works index keeps
// generation IDs separately, even for replaced nodes. Never infer ownership
// from a workspace alone or keep signed URLs or prompts in the index.
function ownCanvasAsset(api, asset) {
  return asset?.conversationId == null && asset?.generationTaskId != null &&
    String(asset.userId) === String(api.session.uid) &&
    String(asset.spaceId ?? '') === String(api.session.spaceId ?? '');
}

export async function canvasBillingIndex(api) {
  const limit = 100;
  const load = async (cursor) => {
    const page = await api.get(assets + '/page', { cursor, limit, favoritedOnly: false });
    const list = rows(page).flatMap((g) => g.items ?? [g]).map((item) => item.asset ?? item);
    const more = page.pages != null ? cursor < Number(page.pages) : list.length >= limit;
    return { list, more, total: page.total };
  };
  const first = await load(1);
  const key = 'billing:' + hash([first.total ?? null, first.list.map((a) => [a.id, a.generationTaskId])]);
  return cached(api, key, 300000, async () => {
    const tasks = new Map();
    let page = first;
    for (let cursor = 1; ; cursor++) {
      for (const asset of page.list) {
        if (ownCanvasAsset(api, asset)) tasks.set(id(asset.generationTaskId), id(asset.id));
      }
      if (!page.more || !page.list.length) return tasks;
      check(cursor < 100, '作品页过多，画布历史未完整核对。');
      page = await load(cursor + 1);
    }
  });
}

export async function canvasMaterials(api, task) {
  const assetId = id(task.videoAssetId);
  const { asset, generationTask } = await api.get(assets + '/' + assetId + '/detail');
  check(ownCanvasAsset(api, asset) && id(asset.id) === assetId && id(asset.generationTaskId) === task.taskId &&
    id(generationTask?.taskId) === task.taskId, '画布作品与原任务不匹配。');
  return generationTask;
}
