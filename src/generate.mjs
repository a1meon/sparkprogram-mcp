import { check, compact, hash, plan, publicPlan, sleep, validateFiles } from './domain.mjs';
import {
  btn,
  choose,
  chooseMenu,
  editorSelector,
  editorText,
  fillRich,
  itemLabel,
  setSeconds,
  text,
  until,
  verifyPath,
  visible,
} from './ui.mjs';
import { inspectTags, matchTag } from './tags.mjs';
import { sessionName, taskCards } from './history.mjs';
import { askParameters } from './parameters.mjs';

const fields = {
  model: '选择模型',
  capability: '选择模型能力',
  resolution: '选择分辨率',
  ratio: '选择宽高比',
  duration: '选择时长',
};
const refCards = '.ref-stack-slot .ref-stack-card:not(.ref-stack-card--add)';
async function refs(p) {
  return p.locator(refCards).evaluateAll((cards) =>
    cards.map((el) => ({
      label: el.querySelector('.ref-stack-tip')?.textContent?.trim(),
      media: el.querySelector('img,video,audio')?.getAttribute('src')?.split('?')[0],
      failure: !!el.querySelector('[class*="error"],[class*="fail"]'),
      pending: !!el.querySelector('[class*="uploading"],.n-spin,.n-progress'),
    })),
  );
}
export async function settings(p) {
  const entries = await Promise.all(
    Object.entries(fields).map(async ([k, name]) => [
      k,
      (await btn(p, name).count()) ? itemLabel(await text(btn(p, name))) : null,
    ]),
  );
  const data = Object.fromEntries(entries);
  if (data.model) data.model = await text(btn(p, fields.model));
  if (data.duration) data.duration = Number(data.duration.match(/\d+/)?.[0]) || null;
  return data;
}
export function verifySettings(wanted, actual) {
  for (const key of Object.keys(fields))
    if (wanted[key] != null)
      check(
        itemLabel(wanted[key]) === itemLabel(actual[key]),
        key + ' 未按要求生效。当前 ' + String(actual[key]) + '，已停止。',
      );
}
export async function configure(p, wanted) {
  for (const key of Object.keys(fields)) {
    if (wanted[key] == null || itemLabel((await settings(p))[key]) === itemLabel(wanted[key])) continue;
    const ctl = btn(p, fields[key]);
    if (key === 'ratio') {
      await ctl.click();
      const options = visible(p, '[aria-label="固定宽高比"] [role=option]');
      await options.first().waitFor();
      await choose(options, wanted.ratio);
      if (await options.first().isVisible()) {
        await sleep(220);
        if (await options.first().isVisible()) await ctl.click();
      }
    } else if (key === 'duration') {
      await ctl.click();
      try {
        await setSeconds(p, wanted.duration);
      } finally {
        if (await visible(p, '[role=slider]').count()) await ctl.click();
      }
    } else await chooseMenu(p, ctl, wanted[key]);
    await sleep(230);
  }
  verifySettings(wanted, await settings(p));
}
export async function listControls(p, keys = Object.keys(fields)) {
  const values = await settings(p),
    choices = {};
  for (const [k, name] of Object.entries(fields)) {
    if (!keys.includes(k)) continue;
    const trigger = btn(p, name);
    if (!(await trigger.isVisible()) || !(await trigger.isEnabled())) continue;
    await trigger.click();
    try {
      if (k === 'duration') {
        const slider = visible(p, '[role=slider]');
        await slider.waitFor({ timeout: 2200 });
        choices[k] = await slider.evaluate((e) => ({
          min: Number(e.getAttribute('aria-valuemin')),
          max: Number(e.getAttribute('aria-valuemax')),
          step: Number(e.getAttribute('step') || e.getAttribute('aria-valuestep') || 1),
        }));
      } else {
        const list = visible(
          p,
          k === 'ratio' ? '[aria-label="固定宽高比"] [role=option]' : '.n-base-select-option',
        );
        await list.first().waitFor({ timeout: 2200 });
        choices[k] = await availableOptions(list, k);
      }
    } catch {
      choices[k] = null;
    } finally {
      await trigger.click().catch(() => {});
      await sleep(270);
    }
  }
  return { session: await sessionName(p), values, choices, scope: '当前模型与账号实际可选范围' };
}

export async function availableOptions(list, key) {
  const labels = await list.evaluateAll((elements) =>
    elements
      .filter((el) => !el.matches(':disabled,[aria-disabled=true],[class*="--disabled"]'))
      .map((el) => el.textContent.trim())
      .filter(Boolean),
  );
  return labels.map((label) => (['model', 'capability'].includes(key) ? label : itemLabel(label)));
}

async function missingControls(p, args, reviewOnly = false) {
  // Changing the model or capability can replace all subsequent options.
  for (const keys of [['model'], ['capability'], ['resolution', 'ratio', 'duration']]) {
    const missing = keys.filter((key) => args[key] == null);
    if (missing.length) {
      const { choices, session } = await listControls(p, missing);
      const request = askParameters(choices, args, session);
      if (request) return request;
    }
    if (!reviewOnly && keys.length === 1 && !missing.length) await configure(p, { [keys[0]]: args[keys[0]] });
  }
}
async function upload(p, files) {
  const input = p.locator(
    '.ref-stack-slot input[type=file], .composer-stack input[type=file], input.hidden-input[type=file][accept*="video"]',
  );
  check((await input.count()) === 1, '无法唯一识别参考素材上传入口。');
  for (const [i, file] of files.entries()) {
    verifyPath(p, '/generate');
    await input.setInputFiles(file.path);
    await until(
      async () => {
        const cards = await refs(p);
        check(!cards.some((c) => c.failure), '素材上传失败，未提交。');
        const siteError = await visible(p, '.n-message--error').allTextContents();
        check(!siteError.length, '网站拒绝素材 ' + siteError.join(' ').slice(0, 140));
        const add = btn(p, '添加参考素材');
        return (
          cards.length === i + 1 &&
          cards.some((c) => c.label === file.label) &&
          !cards.some((c) => c.pending) &&
          (!(await add.count()) || (await add.isEnabled()))
        );
      },
      60000,
      '上传未确认或素材编号有变化。请检查 ' + file.label + '，禁止直接重传整批。',
    );
    await sleep(250);
  }
}
export async function snapshot(p, tag) {
  verifyPath(p, '/generate');
  const session = await sessionName(p);
  const bound = matchTag(await inspectTags(p), tag);
  check(session === (await sessionName(p)), '核验时会话已改变。');
  const input = p.locator(editorSelector);
  const bindings = await input
    .locator('[data-mention-label]')
    .evaluateAll((els) => els.map((e) => e.getAttribute('data-mention-label')));
  const media = await refs(p);
  check(!media.some((x) => x.failure || x.pending || !x.label), '素材尚未就绪。');
  return {
    session,
    tag: bound,
    settings: await settings(p),
    prompt: await editorText(input),
    bindings,
    labels: media.map((x) => x.label),
    mediaHash: hash(media),
  };
}
export function checkDraft(state) {
  check(state.prompt.trim(), '草稿为空，未生成提交凭据。');
  const build = plan(state.prompt, [], state.labels);
  check(hash(build.mentions) === hash(state.bindings), '存在未绑定的 @ 引用，请在页面选择真实素材标签。');
  check(new Set(state.labels).size === state.labels.length, '参考素材编号重复，无法确定绑定。');
}
export async function review(p, args, tickets, client) {
  const { session, tag } = args;
  const state = await snapshot(p, tag);
  check(state.session === session, '当前会话与指定会话不一致。请先核对会话。');
  tickets.invalidate('generate');
  const request = await missingControls(p, args, true);
  if (request) return request;
  verifySettings(args, state.settings);
  checkDraft(state);
  return {
    ...state,
    ...tickets.issue(client, 'generate', state, { page: p, tag }),
    next: '请用户确认这是需要提交的草稿、项目标签和额度消耗。没有明确确认请勿提交。',
  };
}
export async function prepare(p, args, tickets, client) {
  const { tag, prompt, references = [], replace = false } = args;
  const build = plan(prompt, references);
  await validateFiles(build.files);
  verifyPath(p, '/generate');
  const name = await sessionName(p);
  check(name && (!args.session || name === args.session), '当前会话与指定名称不一致，请先切换。');
  matchTag(await inspectTags(p), tag);
  const editor = p.locator(editorSelector);
  const existing = await refs(p);
  check(!existing.length, '输入区已有参考素材，未清除或覆盖。请先在专用窗口核对并移除，避免引用错位。');
  check(replace || !(await editorText(editor)).trim(), '输入区已有草稿，未覆盖。');
  tickets.invalidate('generate');
  const request = await missingControls(p, args);
  if (request) return request;
  check(name === (await sessionName(p)), '选择参数时会话已改变，未上传。');
  await configure(p, args);
  if (build.files.length) await upload(p, build.files);
  await fillRich(p, editor, build, replace);
  const state = await snapshot(p, tag);
  check(name === state.session, '准备时会话已改变，已停止。');
  verifySettings(args, state.settings);
  checkDraft(state);
  check(
    compact(state.prompt) === compact(build.canonical) && hash(state.bindings) === hash(build.mentions),
    '提示词或标签绑定未通过回读验证。',
  );
  check(
    state.labels.length === build.files.length && build.files.every((f) => state.labels.includes(f.label)),
    '素材列表核验失败。',
  );
  return {
    ...publicPlan(build),
    session: name,
    tag: state.tag,
    settings: state.settings,
    ...tickets.issue(client, 'generate', state, { page: p, tag }),
    next: '请用户核对项目标签、参数、提示词和素材，确认会消耗额度后才能提交。',
  };
}
export async function send(p, item, tickets) {
  const state = await snapshot(p, item.tag);
  tickets.verify(item, state);
  const before = await p.locator(taskCards).evaluateAll((els) => els.map((e) => e.id));
  const button = btn(p, '发送生成任务');
  check(await button.isEnabled(), '发送按钮不可用。');
  verifyPath(p, '/generate');
  try {
    await button.click({ timeout: 3500 });
    const id = await until(
      async () => {
        const rows = await p.locator(taskCards).evaluateAll((els) => els.map((e) => e.id));
        const fresh = rows.filter(
          (x) => !before.includes(x) && before.every((y) => BigInt(x.slice(16)) > BigInt(y.slice(16))),
        );
        if (fresh.length !== 1) return false;
        const prompt = p.locator('#' + fresh[0] + ' .readonly-prompt').first();
        if (!(await prompt.count())) return false;
        return compact(await editorText(prompt)) === compact(state.prompt) && fresh[0].slice(16);
      },
      9000,
      '没有看到匹配的新任务。',
    );
    return { submission: 'observed', id, session: state.session, tag: state.tag };
  } catch {
    return {
      submission: 'unknown',
      retry: false,
      warning: '已尝试单击一次，结果待核实。请先查询最近任务和站点弹窗，禁止自动重试。',
    };
  }
}
