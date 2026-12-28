import { check, compact, hash, sleep, unique } from './domain.mjs';
import { btn, download, editorSelector, editorText, text, until, verifyPath, visible } from './ui.mjs';
import { readTasks } from './dom.mjs';
import { previewElement } from './playback.mjs';

export const taskCards = 'article[id^="generation-task-"]';
export const taskSelector = (id) => 'article[id="generation-task-' + id + '"]';
export async function sessionName(p) {
  return text(p.locator('.generate-header__switch'));
}
export async function sessions(p, name) {
  if (name) {
    check(
      !(await editorText(p.locator(editorSelector))).trim() && (await btn(p, '添加参考素材').isVisible()),
      '切换会话前请先保存或清空当前草稿及参考素材。',
    );
  }
  const current = await sessionName(p);
  await btn(p, '打开会话列表').click();
  const drawer = visible(p, '.conv-drawer');
  await drawer.waitFor();
  const rows = drawer.locator('button[aria-label^="切换到会话 "]');
  try {
    await rows
      .first()
      .waitFor({ timeout: 2200 })
      .catch(() => {});
    const names = await rows.evaluateAll((els) =>
      els.map((e) => e.getAttribute('aria-label').slice(6).trim()),
    );
    if (!name) return { current, names };
    const target = btn(drawer, '切换到会话 ' + name);
    check((await target.count()) === 1, '会话不存在或同名，请先列出会话。');
    await target.click();
    await until(async () => (await sessionName(p)) === name, 4000, '未确认会话切换成功。');
    await sleep(450);
    return { current: name };
  } finally {
    if (await btn(drawer, '关闭会话列表').isVisible())
      await btn(drawer, '关闭会话列表')
        .click()
        .catch(() => {});
  }
}

export async function scan(
  p,
  {
    limit = 10,
    keyword = '',
    id,
    scrolls = 6,
    includePrompt = false,
    fromLatest = true,
    refresh = false,
  } = {},
) {
  verifyPath(p, '/generate');
  const session = await sessionName(p);
  if (refresh) {
    await btn(p, '刷新当前会话任务列表').click();
    await sleep(700);
  }
  const rail = p.locator('.vue-recycle-scroller.generate-main');
  const cards = p.locator(taskCards);
  await cards
    .first()
    .waitFor({ state: 'attached', timeout: 2400 })
    .catch(() => {});
  if (fromLatest && (await rail.count())) {
    await rail.evaluate((e) => {
      e.scrollTop = e.scrollHeight;
    });
    await sleep(240);
  }
  const seen = new Set(),
    tasks = [];
  let atTop = false;
  for (let i = 0; i <= scrolls; i++) {
    const entries = await cards.evaluateAll(readTasks);
    entries.sort((a, b) => b.id.length - a.id.length || b.id.localeCompare(a.id));
    for (const row of entries) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      if (id && row.id !== id) continue;
      const prompt = p.locator(taskSelector(row.id)).locator('.readonly-prompt').first();
      if ((id || includePrompt || keyword) && (await prompt.count())) row.prompt = await editorText(prompt);
      if (keyword && !compact(row.prompt + ' ' + row.model).includes(compact(keyword))) continue;
      if (!includePrompt) row.prompt = row.prompt.slice(0, 96);
      tasks.push(row);
      if (id || tasks.length === limit) break;
    }
    if (tasks.length >= limit || (id && tasks.length) || i === scrolls || !(await rail.count())) break;
    const prev = await rail.evaluate((e) => {
      const y = e.scrollTop;
      e.scrollTop = Math.max(0, y - Math.max(e.clientHeight * 0.85, 350));
      return y;
    });
    await sleep(prev <= 2 ? 800 : 280);
    if (prev <= 2) {
      const hasMore = await rail.evaluate((e) => e.scrollTop > 2);
      if (!hasMore && atTop) break;
      atTop = !hasMore;
    }
  }
  check(session === (await sessionName(p)), '会话已切换，请重新查询。');
  return {
    session,
    scanned: seen.size,
    tasks,
    scope: '当前会话中本次滚动已加载的任务，未命中不代表任务不存在。',
  };
}

export async function task(p, args) {
  const { id, waitSeconds = 0, scrolls = 12 } = args;
  const deadline = Date.now() + waitSeconds * 1000;
  let result;
  do {
    const found = await scan(p, { id, scrolls, includePrompt: true, refresh: args.refresh && !result });
    check(found.tasks.length, '在当前会话加载范围内没有此任务，请检查会话、筛选器或增大 scrolls。');
    result = { session: found.session, ...found.tasks[0] };
    if (args.preview && result.state === 'ready')
      return { id, session: result.session, ...(await previewElement(p.locator(taskSelector(id)))) };
    if (['ready', 'cancelled', 'failed', 'expired'].includes(result.state) || Date.now() >= deadline)
      return result;
    await sleep(Math.min(4000, deadline - Date.now()));
  } while (true);
}

export async function taskDownload(p, args) {
  const result = await task(p, { ...args, waitSeconds: 0 });
  check(result.canDownload, '当前卡片没有可用的视频下载按钮。');
  const card = p.locator(taskSelector(args.id));
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  return download(p, card.locator('button[aria-label="下载视频"]'), 'task-' + args.id);
}

export async function collectVideo(p, submission, refresh = false, deliveryMode = 'online') {
  const { id, session } = submission;
  verifyPath(p, '/generate');
  check((await sessionName(p)) === session, '原会话已切换，停止回传以免展示错误的作品。');
  const canRefresh = refresh && (await btn(p, '刷新当前会话任务列表').isVisible());
  const row = await task(p, { id, refresh: canRefresh });
  check(row.session === session && row.id === id, '未能锁定原任务。');
  if (row.state !== 'ready') return { state: row.state };
  const card = p.locator(taskSelector(id));
  if (deliveryMode !== 'download') return { id, ...(await previewElement(card)) };
  await card.scrollIntoViewIfNeeded();
  await card.hover();
  const button = card.locator('button[aria-label="下载视频"]');
  if (!(await button.count()) || !(await button.isEnabled())) return { state: 'waiting' };
  check((await sessionName(p)) === session, '会话已切换，未下载。');
  verifyPath(p, '/generate');
  const file = await download(p, button, 'task-' + id);
  return { state: 'saved', ...file };
}

async function readAssets(p) {
  verifyPath(p, '/assets');
  const cards = p.locator('.asset-card');
  await cards
    .first()
    .waitFor({ timeout: 4000 })
    .catch(() => {});
  const raw = await cards.evaluateAll((els) =>
    els.map((card, index) => {
      const url =
        card.querySelector('img')?.getAttribute('src') || card.querySelector('video')?.getAttribute('poster');
      return { index, duration: card.querySelector('.asset-thumb__duration')?.textContent?.trim(), url };
    }),
  );
  return raw.map(({ url, ...item }) => ({ ...item, assetKey: url ? hash(url).slice(0, 24) : null }));
}
export async function assets(p, { offset = 0, limit = 20 }) {
  const cards = p.locator('.asset-card');
  for (let i = 0; i < 8; i++) {
    const count = await cards.count();
    if (count >= offset + limit || !count) break;
    await cards.last().scrollIntoViewIfNeeded();
    await sleep(650);
    if ((await cards.count()) === count) break;
  }
  if ((await cards.count()) > offset) {
    await cards.nth(Math.min(offset + limit - 1, (await cards.count()) - 1)).scrollIntoViewIfNeeded();
    await sleep(400);
  }
  const rows = await readAssets(p);
  return {
    loaded: rows.length,
    assets: rows.slice(offset, offset + limit),
    note: 'assetKey 是封面临时标识。为空或重名时请在生成页按任务 ID 操作。',
  };
}
export async function asset(p, { assetKey }, save = false) {
  const row = unique(await readAssets(p), (a) => a.assetKey === assetKey, '作品');
  const card = p.locator('.asset-card').nth(row.index);
  await card.scrollIntoViewIfNeeded();
  check((await readAssets(p))[row.index]?.assetKey === assetKey, '列表已刷新，请重新查询。');
  await card.locator('.asset-thumb__media').click();
  const modal = visible(p, '.video-detail-modal__layout');
  await modal.waitFor();
  try {
    const meta = modal.locator('.video-detail-meta');
    await meta.waitFor();
    if (save) return await download(p, btn(modal, '下载'), 'asset-' + assetKey);
    return {
      assetKey,
      prompt: await editorText(meta.locator('.readonly-prompt').first()),
      parameters: await text(meta.locator('.video-detail-meta__line')),
    };
  } finally {
    await btn(modal, '关闭')
      .click()
      .catch(() => {});
  }
}
