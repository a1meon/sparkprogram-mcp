import { check, compact, hash, home, plan, publicPlan, sitePath, sleep, unique } from './domain.mjs';
import {
  btn,
  chooseMenu,
  download,
  editorText,
  fillRich,
  setSeconds,
  text,
  until,
  verifyPath,
  visible,
} from './ui.mjs';
import { readGraph } from './dom.mjs';
import { previewElement } from './playback.mjs';
import { inspectTags, matchTag } from './tags.mjs';
import { askParameters } from './parameters.mjs';
import { availableOptions } from './generate.mjs';

const cards = '.card-project__wrapper';
const graph = async (p) => p.locator('html').evaluate(readGraph);
const node = (p, id) => p.locator('.vue-flow__node[data-id="' + id + '"]');
const panelSel = '.video-dialog__wrapper, .image-dialog__wrapper';
const panel = (p) => visible(p, panelSel);
const readName = async (p) => p.locator('.drawer-canvas__button').getAttribute('aria-label');
export async function projects(list) {
  await list.locator('.projects__grid').waitFor();
  await list
    .locator(cards)
    .first()
    .waitFor({ timeout: 2300 })
    .catch(() => {});
  return list.locator(cards).evaluateAll((els) =>
    els.map((e, index) => ({
      index,
      name: e.querySelector('.card-project__footer-header span')?.textContent?.trim(),
      tagText: e.querySelector('.card-project__meta-ip')?.textContent?.trim(),
      meta: e.querySelector('.card-project__meta')?.textContent?.trim(),
    })),
  );
}
export async function projectCard(list, project) {
  const match = unique(await projects(list), (entry) => entry.name === project, '画布项目 ' + project);
  return list.locator(cards).nth(match.index);
}
function checkBoard(p) {
  check(!p.isClosed() && /^\/canvas\/project\/\d+\/?$/.test(sitePath(p.url())), '未找到已打开的画布编辑器。');
}
async function boardNames(p, select) {
  const trigger = p.locator('.drawer-canvas__button');
  await trigger.click();
  const rows = visible(p, '.drawer-canvas-panel__item');
  await rows.first().waitFor();
  try {
    const names = await rows.evaluateAll((els) =>
      els.map((e) => e.querySelector('input')?.value || e.innerText.trim()),
    );
    if (select) {
      const { i } = unique(
        names.map((name, i) => ({ name, i })),
        (e) => e.name === select,
        '分画布 ' + select,
      );
      await rows.nth(i).click({ position: { x: 9, y: 10 } });
      await until(async () => (await readName(p)) === select, 4500, '无法确认已切换分画布。');
      await sleep(550);
    }
    return names;
  } finally {
    if (await rows.first().isVisible()) await trigger.click().catch(() => {});
  }
}
async function active(session, project, board) {
  const p = session.pages.get('board');
  check(p, '请先用 spark_canvas_open 打开画布项目。');
  checkBoard(p);
  const current = await graph(p);
  check(
    current.project === project && (!board || board === current.board),
    '当前画布与请求不一致，请先用 spark_canvas_open 选中正确项目及分画布。',
  );
  return p;
}
export async function openBoard(session, { project, board }) {
  const list = await session.page('canvas');
  const card = await projectCard(list, project);
  const tag = await inspectTags(list, card);
  let p = session.pages.get('board');
  if (
    !p ||
    p.isClosed() ||
    !p.url().startsWith(home + '/canvas/project/') ||
    (await graph(p)).project !== project
  ) {
    const [popup] = await Promise.all([
      list.context().waitForEvent('page', { timeout: 8500 }),
      card.locator('.n-card').first().click(),
    ]);
    p = popup;
    await p.waitForURL(/^https:\/\/ai\.sparkprogram\.cn\/canvas\/project\/\d+\/?(?:\?.*)?$/, {
      timeout: 10000,
    });
    await p.locator('.drawer-canvas__button').waitFor({ timeout: 12000 });
    await until(async () => (await graph(p)).project === project, 6500, '项目标题不匹配，停止操作。');
    session.pages.set('board', p);
  }
  checkBoard(p);
  await p.bringToFront();
  const boards = await boardNames(p, board && board !== (await readName(p)) ? board : null);
  return { tag, boards, ...(await graph(p)) };
}
async function verifyBinding(session, p, args) {
  const list = await session.page('canvas');
  await list.reload({ waitUntil: 'domcontentloaded' });
  const card = await projectCard(list, args.project);
  const tag = matchTag(await inspectTags(list, card), args.tag);
  await p.bringToFront();
  check((await active(session, args.project, args.board)) === p, '当前项目窗口已变化。');
  return tag;
}
async function selectNode(p, id) {
  const n = node(p, id);
  check((await n.count()) === 1, '当前画布没有该节点。');
  const header = n.locator('.node-card__header');
  const rect = await header.boundingBox();
  const viewport = await p.locator('.vue-flow__pane').first().boundingBox();
  if (
    !rect ||
    !viewport ||
    rect.x + rect.width / 2 < viewport.x ||
    rect.y < viewport.y ||
    rect.x + rect.width / 2 > viewport.x + viewport.width ||
    rect.y > viewport.y + viewport.height - 20
  ) {
    const info = (await graph(p)).nodes.find((x) => x.id === id);
    const labels = p.locator('.drawer-node__list .n-tree-node');
    const found = await labels.evaluateAll(
      (els, name) => els.flatMap((e, i) => (e.querySelector('input')?.value === name ? [i] : [])),
      info.name,
    );
    check(found.length === 1, '节点不在可视范围，请在画布侧栏定位目标节点。');
    await btn(labels.nth(found[0]), '定位节点').click();
    await sleep(650);
  }
  await header.click();
  await until(
    async () =>
      (await n.evaluate((e) => e.classList.contains('selected'))) &&
      (await p.locator('.vue-flow__node.selected').count()) === 1,
    3200,
    '没有唯一选中目标节点。',
  );
  await sleep(250);
  return n;
}
async function panelInfo(p) {
  const el = panel(p);
  await el.waitFor();
  const prompt = await editorText(el.locator('.prompt-editor__tiptap'));
  const buttons = await el
    .locator('.video-dialog__footer-left button,.image-dialog__footer-left button')
    .allTextContents();
  const media = await el.locator('.video-dialog__material,.image-dialog__material').evaluateAll((els) =>
    els.map((e) => ({
      label: e.querySelector('[class*="material-index"]')?.textContent?.trim(),
      key: e.querySelector('img,video,audio')?.getAttribute('src')?.split('?')[0],
    })),
  );
  return {
    prompt,
    parameters: buttons.map((x) => x.trim()),
    materials: media.map((m) => m.label),
    materialHash: hash(media),
  };
}
async function configure(p, args, type) {
  const el = panel(p);
  const left = el.locator('.video-dialog__footer-left button,.image-dialog__footer-left button');
  if (!args.model && (await left.first().isEnabled())) {
    await left.first().click();
    try {
      const menu = visible(p, '.n-base-select-option, .n-dropdown-option-body');
      await menu.first().waitFor();
      return askParameters({ model: await availableOptions(menu, 'model') }, args);
    } finally {
      await p.keyboard.press('Escape');
    }
  }
  if (args.model && compact(await text(left.first())) !== compact(args.model))
    await chooseMenu(p, left.first(), args.model);
  const video = type === 'videoAI';
  check(video ? !args.count : !args.duration, '视频节点不设置张数，图片节点不设置时长。');
  const prefix = video ? '.video-dialog__' : '.image-dialog__';
  const summary = el.locator(prefix + 'summary');
  if (await summary.count()) {
    await summary.click();
    const pop = visible(p, prefix + 'params');
    await pop.waitFor();
    try {
      const radios = visible(pop, '[role=radio]');
      const labels = await availableOptions(radios, 'ratio');
      const choices = {};
      const formats = { resolution: /^\d+[pk]$/i, ratio: /^\d+:\d+$/ };
      for (const [key, re] of Object.entries(formats)) {
        const values = labels.filter((s) => re.test(s));
        if (values.length || video || key === 'ratio') choices[key] = values;
      }
      const slider = visible(pop, '[role=slider]');
      if (video && (await slider.count())) {
        choices.duration = await slider.evaluate((e) => ({
          min: Number(e.getAttribute('aria-valuemin')),
          max: Number(e.getAttribute('aria-valuemax')),
          step: Number(e.getAttribute('step') || e.getAttribute('aria-valuestep') || 1),
        }));
      }
      if (!video) {
        const counts = labels.filter((v) => /^\d+张$/.test(v)).map((s) => parseInt(s, 10));
        choices.count = counts;
      }
      if (video && !choices.duration && !args.duration) choices.duration = [];
      const pending = askParameters(choices, args);
      if (pending) return pending;
      for (const opt of [args.resolution, args.ratio, args.count && args.count + '张'].filter(Boolean)) {
        const radio = pop.getByRole('radio', { name: opt, exact: true });
        check((await radio.count()) === 1 && (await radio.isEnabled()), '参数不可用 ' + opt);
        await radio.click();
      }
      if (args.duration) await setSeconds(p, args.duration);
    } finally {
      if (await pop.isVisible()) await summary.click();
    }
  } else {
    check(!video, '未能确认画布参数控件，已停止准备，请核对节点设置。');
    const current = (await panelInfo(p)).parameters.join(' ');
    const ratio = current.match(/\d+\s*:\s*\d+/)?.[0];
    const count = current.match(/(\d+)\s*张/)?.[1];
    const pending = askParameters(
      { ratio: ratio ? [compact(ratio)] : [], count: count ? [Number(count)] : [] },
      args,
    );
    if (pending) return pending;
  }
  await sleep(260);
  const params = (await panelInfo(p)).parameters;
  if (args.model) check(compact(params[0]) === compact(args.model), '画布模型回读不一致。');
  const tokens = params.flatMap((x) => x.split('·').map(compact));
  for (const val of [
    args.resolution,
    args.ratio,
    args.duration && args.duration + 's',
    args.count && args.count + '张',
  ].filter(Boolean))
    check(tokens.includes(compact(val)), '画布参数未生效 ' + val);
}
async function nodeSnapshot(session, p, args) {
  const tag = await verifyBinding(session, p, args);
  const g = await graph(p);
  const selected = g.nodes.filter((x) => x.selected);
  check(selected.length === 1 && selected[0].id === args.nodeId, '请重新选择目标节点，已阻止提交。');
  const incoming = g.edges.filter((e) => e.target === args.nodeId);
  return {
    project: g.project,
    board: g.board,
    tag,
    path: sitePath(p.url()),
    nodeId: args.nodeId,
    nodeType: selected[0].type,
    incoming,
    ...(await panelInfo(p)),
  };
}
async function prepareNode(session, p, args, tickets, client) {
  const { nodeId, prompt, replace = false } = args;
  const g = await graph(p);
  const type = g.nodes.find((n) => n.id === nodeId)?.type;
  check(['imageAI', 'videoAI'].includes(type), '只允许在图片或视频生成节点准备草稿。');
  await selectNode(p, nodeId);
  const cur = await panelInfo(p);
  check(!cur.prompt.trim() || replace, '节点已有提示词，请确认允许覆盖后再指定 replace=true。');
  const labels = cur.materials
    .map((x) => x?.replace(/^@/, ''))
    .filter((x) => /^(图片|视频|音频)\d+$/.test(x));
  const build = plan(prompt, [], labels);
  const pending = await configure(p, args, type);
  if (pending) return pending;
  await fillRich(p, panel(p).locator('.prompt-editor__tiptap'), build, replace);
  const state = await nodeSnapshot(session, p, args);
  check(compact(state.prompt) === compact(build.canonical), '画布提示词回读不匹配，未提交。');
  return {
    ...publicPlan(build),
    ...state,
    ...tickets.issue(client, 'canvas', state, { tag: args.tag, page: p, args, video: type === 'videoAI' }),
    next: '请用户核对节点、标签、模型与额度，确认后再提交。',
  };
}
export async function sendNode(session, item, tickets) {
  const { page: p, args } = item;
  const state = await nodeSnapshot(session, p, args);
  tickets.verify(item, state);
  const send = panel(p).locator(
    '.video-dialog__footer > button.n-button--primary-type,.image-dialog__footer > button.n-button--primary-type',
  );
  check((await send.count()) === 1 && (await send.isEnabled()), '节点提交按钮不可用，未点击。');
  verifyPath(p, state.path);
  try {
    await send.click({ timeout: 3000 });
    await sleep(800);
    const status = (await graph(p)).nodes.find((n) => n.id === args.nodeId)?.state;
    return {
      nodeId: args.nodeId,
      submission: status === 'running' ? 'observed' : 'unknown',
      status,
      retry: false,
      message: '已点击一次，请在画布查询结果，不要自动重试。',
    };
  } catch {
    return { submission: 'unknown', retry: false, message: '结果不确定，请回到该节点核对，禁止自动重试。' };
  }
}

// A canvas node may still be showing the previous take while a new one renders.
export async function videoKey(p, nodeId) {
  checkBoard(p);
  const sources = await node(p, nodeId)
    .locator('video')
    .evaluateAll((videos) =>
      videos.map(
        (v) =>
          (v.currentSrc || v.getAttribute('src') || v.querySelector('source')?.src || v.poster || '').split(
            '?',
          )[0],
      ),
    );
  check(sources.length <= 1, '画布节点有多个视频，无法唯一确定成片。');
  return sources[0] ? hash(sources[0]) : null;
}

export async function collectNode(session, { page, args }, before, deliveryMode = 'online') {
  const { project, board, nodeId } = args;
  const p = await active(session, project, board);
  check(p === page, '原画布窗口已更换。');
  const info = (await graph(p)).nodes.find((n) => n.id === nodeId);
  check(info?.type === 'videoAI', '原视频节点已更换。');
  if (info.state !== 'media') return { state: info.state };
  const key = await videoKey(p, nodeId);
  if (!key || key === before) return { state: 'waiting' };
  await selectNode(p, nodeId);
  check(
    (await active(session, project, board)) === p && (await videoKey(p, nodeId)) === key,
    '节点结果已变化。',
  );
  const selected = (await graph(p)).nodes.filter((n) => n.selected);
  check(selected.length === 1 && selected[0].id === nodeId && selected[0].state === 'media', '已切换节点。');
  if (deliveryMode !== 'download')
    return {
      nodeId,
      ...(await previewElement(node(p, nodeId), (src) => src && hash(src.split('?')[0]) === key)),
    };
  const file = await download(p, btn(p.locator('.vue-flow__node-toolbar'), '下载'), 'node-' + nodeId);
  return { state: 'saved', ...file };
}

export async function canvasAction(session, action, args, tickets, client) {
  const p = await active(session, args.project, args.board);
  const { nodeId } = args;
  if (action === 'graph') return graph(p);
  if (action === 'node' || action === 'download') {
    await selectNode(p, nodeId);
    const selected = (await graph(p)).nodes.find((n) => n.id === nodeId);
    if (action === 'node' && args.preview) {
      check(selected?.type === 'videoAI' && selected.state === 'media', '节点没有已完成的生成视频。');
      return { nodeId, ...(await previewElement(node(p, nodeId))) };
    }
    if (action === 'node') return { ...selected, ...((await panel(p).count()) ? await panelInfo(p) : {}) };
    return download(p, btn(p.locator('.vue-flow__node-toolbar'), '下载'), 'node-' + nodeId);
  }
  await verifyBinding(session, p, args);
  tickets.invalidate('canvas');
  if (action === 'prepare') return prepareNode(session, p, args, tickets, client);
  if (action === 'add_node') {
    const prev = new Set((await graph(p)).nodes.map((n) => n.id));
    await btn(p, '添加节点').click();
    const labels = visible(p, '.n-dropdown-option-body__label');
    await labels.filter({ hasText: args.type }).first().waitFor();
    const pick = labels.filter({ hasText: new RegExp('^' + args.type + '$') });
    await pick.click();
    const created = await until(
      async () => {
        const added = (await graph(p)).nodes.filter((n) => !prev.has(n.id));
        return added.length === 1 && added[0];
      },
      5000,
      '未检测到唯一的新节点，可能需要在画布选择放置位置。请先检查画布，不要重复添加。',
    );
    return { created };
  }
  if (action === 'connect') {
    const { source, target } = args;
    const { nodes, edges } = await graph(p);
    check(
      source !== target && [source, target].every((id) => nodes.some((n) => n.id === id)),
      '没有找到两个不同的节点。',
    );
    check(!edges.some((e) => e.source === source && e.target === target), '这两个节点已经连接。');
    const a = node(p, source).locator('.vue-flow__handle-source'),
      b = node(p, target).locator('.vue-flow__handle-target');
    await a.dragTo(b);
    return until(
      async () => (await graph(p)).edges.find((e) => e.source === source && e.target === target),
      4200,
      '未确认已建立连线，请检查端口、节点类型和可视范围。',
    );
  }
  throw new Error('未知画布操作。');
}
