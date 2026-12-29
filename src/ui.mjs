import { requireChrome } from './platform.mjs';
import { constants } from 'node:fs';
import { join, extname } from 'node:path';
import { mkdir, stat, link, unlink, copyFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { check, compact, downloadDir, home, sitePath, sleep, userDir, unique } from './domain.mjs';
import { readPrompt } from './dom.mjs';

export const btn = (page, name) => page.getByRole('button', { name, exact: true });
export const visible = (page, selector) => page.locator(selector).filter({ visible: true });
export const text = async (loc) => ((await loc.textContent()) || '').trim();
export const editorSelector = '.composer-prompt-rich-input[contenteditable=true]';
export const editorText = (loc) => loc.evaluate(readPrompt);
export const itemLabel = (s) =>
  compact(s)
    .replace(/^分辨率[·:：]?|^时长[·:：]?/u, '')
    .replace(/[（(].*支持.*$/u, '');
export const loginMsg = '请在专用 Chrome 里登录 ai.sparkprogram.cn，打开生成页后重试 spark_open。';
export function verifyPath(page, expected) {
  check(!page.isClosed() && sitePath(page.url()) === expected, '页面已切换，请重新打开目标页面。');
}
export async function until(fn, ms, message) {
  const end = Date.now() + ms;
  do {
    const val = await fn();
    if (val) return val;
    await sleep(160);
  } while (Date.now() < end);
  throw new Error(message);
}
export async function choose(loc, value) {
  const choices = await loc.allTextContents();
  const idx = unique(
    choices.map((x, i) => ({ x, i })),
    (o) => itemLabel(o.x) === itemLabel(value),
    '选项 ' + value + '，当前选项 ' + choices.join('、'),
  ).i;
  const target = loc.nth(idx);
  check(
    !(await target.evaluate((e) => e.matches(':disabled,[aria-disabled=true],[class*="--disabled"]'))),
    '选项不可用 ' + value,
  );
  await target.click();
}
export async function chooseMenu(page, trigger, value) {
  await trigger.click();
  const options = visible(page, '.n-base-select-option, .n-dropdown-option-body');
  await options.first().waitFor({ timeout: 3500 });
  await choose(options, value);
  await options.first().waitFor({ state: 'hidden', timeout: 3000 });
  await sleep(180);
}
export async function setSeconds(page, sec) {
  const slider = visible(page, '[role=slider]');
  await slider.waitFor();
  const min = Number(await slider.getAttribute('aria-valuemin')),
    max = Number(await slider.getAttribute('aria-valuemax'));
  check(sec >= min && sec <= max, '此模型时长须在 ' + min + ' 到 ' + max + ' 秒之间。');
  const input = visible(
    page,
    '.video-dialog__duration-input input, input[aria-label="生成视频时长（秒）"], [aria-label="生成视频时长（秒）"] input',
  );
  if ((await input.count()) === 1) {
    await input.fill(String(sec));
    await input.press('Tab');
    await sleep(200);
  }
  const current = Number(await slider.getAttribute('aria-valuenow'));
  for (let i = 0; i < Math.abs(sec - current); i++)
    await slider.press(sec > current ? 'ArrowRight' : 'ArrowLeft');
  await until(
    async () => Number(await slider.getAttribute('aria-valuenow')) === sec,
    2000,
    '时长未能精确设置，已停止。',
  );
}
export async function fillRich(page, editor, plan, replace = false) {
  const before = await editorText(editor);
  check(!before.trim() || replace, '已有提示词，未覆盖。请明确指定 replace=true 或先清空草稿。');
  await editor.click();
  if (before) {
    await editor.press('ControlOrMeta+a');
    await editor.press('Backspace');
    check(!(await editorText(editor)).trim(), '未能安全清空编辑器。');
  }
  const tags = editor.locator('[data-mention-label], .prompt-mention-tag, .generate-prompt-mention-chip');
  for (const part of plan.parts) {
    if (/^@(?:图片|视频|音频)\d+$/.test(part)) {
      const label = part.slice(1),
        prev = await tags.count();
      await editor.pressSequentially('@');
      const options = visible(
        page,
        '.composer-prompt-mention-flyout__option, [role=option], [class*="mention"][class*="__item"], [class*="mention"][class*="__option"]',
      );
      const exact = page.getByText(label, { exact: true }).filter({ visible: true });
      const choice = await until(
        async () => {
          const all = await options.allTextContents();
          const hits = all.flatMap((s, i) => (compact(s).replace(/^@/, '') === label ? [i] : []));
          if (hits.length === 1) return options.nth(hits[0]);
          const candidates = await exact.evaluateAll((els) =>
            els.flatMap((el, i) =>
              el.closest('[class*="flyout"],[class*="mention-menu"],[class*="suggestion"],[role=listbox]') &&
              !el.closest('[contenteditable=true]')
                ? [i]
                : [],
            ),
          );
          if (candidates.length === 1) return exact.nth(candidates[0]);
        },
        4000,
        '没有找到唯一的素材菜单项 ' + label + '，请检查上传结果，未提交。',
      );
      await choice.click();
      await until(async () => (await tags.count()) > prev, 2500, '网站未确认 ' + label + ' 绑定，已停止。');
    } else {
      check(
        await editor.evaluate((el) => el.contains(el.ownerDocument.activeElement)),
        '提示词焦点已变化，请检查输入框。',
      );
      const lines = part.replace(/\r\n?/g, '\n').split('\n');
      for (const [i, line] of lines.entries()) {
        if (i) await editor.press('Shift+Enter');
        if (line) await page.keyboard.insertText(line);
      }
    }
  }
  await sleep(240);
  const actual = await editorText(editor);
  check(
    compact(actual) === compact(plan.canonical),
    '页面回读与输入不一致，未提交。请检查提示词与素材标签。',
  );
  return actual;
}

export async function download(page, button, label) {
  check(
    (await button.count()) === 1 && (await button.isEnabled()),
    '未找到唯一可用的下载按钮，作品可能已过期。',
  );
  check(sitePath(page.url()).startsWith('/'), '站点不匹配。');
  await mkdir(downloadDir, { recursive: true, mode: 0o700 });
  const [file] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), button.click()]);
  const ext = extname(file.suggestedFilename()).toLowerCase();
  const suffix = /^\.(mp4|mov|webm|m4v|jpg|jpeg|png|webp|wav|mp3|zip|gif)$/.test(ext) ? ext : '.bin';
  const name = label.replace(/[^0-9a-z_-]/gi, '_') + '-' + randomUUID().slice(0, 10);
  const dest = join(downloadDir, name + suffix),
    temp = join(downloadDir, '.' + name + '.part');
  try {
    await file.saveAs(temp);
    const { size } = await stat(temp);
    check(size > 0, '下载文件为空。');
    try {
      await link(temp, dest);
    } catch (error) {
      // Volumes such as exFAT cannot create hard links. Keep no-overwrite semantics.
      if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(error.code)) throw error;
      await copyFile(temp, dest, constants.COPYFILE_EXCL);
    }
    return { path: dest, bytes: size };
  } finally {
    await unlink(temp).catch(() => {});
  }
}

const routes = { generate: '/generate', assets: '/assets', canvas: '/canvas' };
export class Session {
  pages = new Map();
  async status() {
    let canvasReady = false,
      boardReady = false;
    for (const page of this.context?.pages() || []) {
      if (page.isClosed()) continue;
      const url = new URL(page.url());
      if (url.origin !== home) continue;
      if (url.pathname === '/canvas')
        canvasReady ||= await page.locator('.projects__wrapper').first().isVisible();
      if (/^\/canvas\/project\/\d+\/?$/.test(url.pathname))
        boardReady ||= await page.locator('.drawer-canvas__button').first().isVisible();
    }
    return { chromeRunning: Boolean(this.context), canvasReady, boardReady };
  }
  async launch({ headless = false } = {}) {
    if (this.context) return this.context;
    const { chromium } = await import('playwright-core');
    const ctx = await chromium.launchPersistentContext(userDir, {
      executablePath: requireChrome(),
      headless,
      viewport: null,
      acceptDownloads: true,
      timeout: 25000,
    });
    ctx.setDefaultTimeout(5500);
    ctx.on('close', () => {
      this.context = undefined;
      this.pages.clear();
    });
    this.context = ctx;
    return ctx;
  }
  async page(area, open = false) {
    const route = routes[area];
    check(route, '未知的页面类型。');
    if (!open) check(this.context, '请先调用 spark_open，完成专用浏览器登录。');
    const ctx = await this.launch();
    let p = this.pages.get(area);
    if (!p || p.isClosed() || new URL(p.url()).pathname !== route || new URL(p.url()).origin !== home) {
      p =
        ctx.pages().find((t) => t.url() === home + route) ||
        ctx.pages().find((t) => t.url() === 'about:blank') ||
        (await ctx.newPage());
      this.pages.set(area, p);
      if (p.url() !== home + route)
        await p.goto(home + route, { waitUntil: 'domcontentloaded', timeout: 20000 });
    }
    if (open) await p.bringToFront();
    const marker = { generate: editorSelector, assets: '.assets-page', canvas: '.projects__wrapper' }[area];
    await p
      .locator(marker)
      .first()
      .waitFor({ timeout: 9000 })
      .catch(() => {});
    const ready =
      new URL(p.url()).origin === home &&
      new URL(p.url()).pathname === route &&
      (await p.locator(marker).first().isVisible());
    if (!ready && open) return null;
    check(ready, loginMsg);
    return p;
  }
  async open(area) {
    const p = await this.page(area, true);
    return p
      ? {
          area,
          ready: true,
          url: home + routes[area],
          session:
            area === 'generate'
              ? await p
                  .locator('.generate-header__switch')
                  .first()
                  .textContent({ timeout: 1800 })
                  .catch(() => null)
              : undefined,
        }
      : { area, ready: false, message: loginMsg };
  }
}
