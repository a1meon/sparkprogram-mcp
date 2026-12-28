import { check, sleep, unique } from './domain.mjs';
import { btn, editorSelector, editorText, text, until, visible } from './ui.mjs';
import { sessionName } from './history.mjs';

export const askTag =
  '请先问用户“这次选哪个项目标签？”并列出可用选项。不能猜测，不能沿用上次选择或自动选默认创作。';
export function requireTag(tag) {
  check(
    typeof tag?.primary === 'string' &&
      tag.primary.trim() &&
      tag.primary === tag.primary.trim() &&
      !/^(未知|不确定|待定|请选择.*|随便|自动选择|上次|默认|当前)$/.test(tag.primary),
    askTag,
  );
  check(!(tag.primaryOnly && tag.secondary), '一级和二级选择冲突。' + askTag);
}
export function matchTag(actual, expected) {
  requireTag(expected);
  check(
    actual?.primary === expected.primary && (actual.secondary || null) === (expected.secondary || null),
    '项目标签与用户指定不一致。当前绑定 ' + JSON.stringify(actual) + '。' + askTag,
  );
  check(
    !actual.needsSecondary || expected.secondary || expected.primaryOnly,
    '当前项目有二级标签。请询问用户选择哪个二级标签，或是否只打一级标签。',
  );
  return { primary: actual.primary, secondary: actual.secondary || null };
}
export async function closeForm(modal) {
  if (!(await modal.isVisible())) return;
  const cancel = btn(modal, '取消');
  await cancel.click();
  if (
    !(await modal.waitFor({ state: 'hidden', timeout: 900 }).then(
      () => true,
      () => false,
    ))
  ) {
    await cancel.click();
    await modal.waitFor({ state: 'hidden' });
  }
}
async function form(p, mode, card) {
  if (mode === 'new') await btn(p, '新建会话').click();
  else {
    await btn(card || p, '会话更多操作').click();
    const title = card ? '修改绑定项目' : '编辑会话';
    await visible(p, '.n-dropdown-option-body__label')
      .filter({ hasText: new RegExp('^' + title + '$') })
      .click();
  }
  const modal = visible(p, '.n-modal').filter({ hasText: '一级项目' });
  await modal.waitFor();
  check((await modal.locator('.n-select').count()) === 2, '无法确认项目标签字段，停止操作。');
  await sleep(240);
  return modal;
}
const fields = (m) => m.locator('.n-select');
async function readSelect(sel) {
  return (
    (
      await sel
        .locator('.n-base-selection-input__content')
        .first()
        .textContent({ timeout: 250 })
        .catch(() => '')
    )?.trim() || null
  );
}
async function options(modal, index, pick) {
  const sel = fields(modal).nth(index);
  if ((await text(sel)).includes('该一级无二级项目')) {
    check(!pick, '该一级项目没有二级标签。' + askTag);
    return [];
  }
  await sel.click();
  const page = modal.page();
  const menu = visible(page, '.n-base-select-menu');
  await menu.first().waitFor({ timeout: 3000 });
  const opts = visible(menu, '.n-base-select-option');
  await until(
    async () => (await opts.count()) || /无数据|暂无数据/.test(await text(menu.first())),
    3500,
    '标签未加载，请重试。',
  );
  const names = (await opts.allTextContents()).map((x) => x.trim());
  if (pick) {
    const i = unique(
      names.map((name, i) => ({ name, i })),
      (o) => o.name === pick,
      '完整项目标签 ' + pick + '。' + askTag,
    ).i;
    await opts.nth(i).click();
    await until(async () => (await readSelect(sel)) === pick, 2500, '项目标签回读不一致，未保存。');
  } else {
    await modal.getByText('一级项目', { exact: true }).first().click();
  }
  await menu.first().waitFor({ state: 'hidden', timeout: 3000 });
  return names;
}
async function readForm(m) {
  const primary = await readSelect(fields(m).nth(0));
  const secondary = await readSelect(fields(m).nth(1));
  let needsSecondary = false;
  if (primary && !secondary) needsSecondary = (await options(m, 1)).length > 0;
  return { primary, secondary, needsSecondary };
}
export async function inspectTags(p, card) {
  const m = await form(p, 'edit', card);
  try {
    return await readForm(m);
  } finally {
    await closeForm(m);
  }
}
export async function tagChoices(p, { primary }) {
  const m = await form(p, 'new');
  try {
    const choices = await options(m, 0, primary);
    if (!primary) return { primaryOptions: choices, next: askTag };
    await sleep(360);
    return {
      primary,
      secondaryOptions: await options(m, 1),
      next: '有二级项目时请问用户选哪个。仅用户明确要求且站点允许时才用 primaryOnly。',
    };
  } finally {
    await closeForm(m);
  }
}
export async function saveTags(p, { tag, title }, card) {
  requireTag(tag);
  const creating = !!title;
  if (!card)
    check(
      !(await editorText(p.locator(editorSelector))).trim() &&
        (await p.locator('.ref-stack-tip').count()) === 0,
      '请先处理当前会话的草稿和素材。',
    );
  const m = await form(p, creating ? 'new' : 'edit', card);
  try {
    if (creating) await m.getByPlaceholder('会话标题', { exact: true }).fill(title);
    if ((await readSelect(fields(m).nth(0))) !== tag.primary) await options(m, 0, tag.primary);
    await sleep(400);
    if (tag.secondary && (await readSelect(fields(m).nth(1))) !== tag.secondary)
      await options(m, 1, tag.secondary);
    matchTag(await readForm(m), tag);
    const save = btn(m, creating ? '创建' : card ? '确定' : '保存');
    if (!creating && !(await save.isEnabled())) return { changed: false, tag };
    await save.click();
    await m.waitFor({ state: 'hidden' });
    await sleep(280);
    if (creating)
      await until(
        async () => (await sessionName(p)) === title,
        4800,
        '已点击创建，未确认新会话。请检查列表，勿重复创建。',
      );
    const actual = matchTag(await inspectTags(p, card), tag);
    return { changed: true, title: card ? undefined : await sessionName(p), tag: actual };
  } finally {
    await closeForm(m);
  }
}
