import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { check, hash } from './domain.mjs';
import { system } from './platform.mjs';
import { parseJSON } from './http.mjs';

// The official price list in plain text. Public, so nothing about the user or
// the task is sent.
export const priceURL = 'https://docs.volcengine.com/docs/zh/ark/model-pricing.md';
export const pricePage = 'https://www.volcengine.com/docs/82379/1544106';
const freshFor = 10 * 60000;

const amount = z.number().positive().max(100000);
const row = z.strictObject({
  model: z.string().max(80),
  resolutions: z.array(z.string().max(12)).min(1).max(6),
  plain: z.strictObject({ list: amount, unit: amount }).nullable(),
  withVideo: z.strictObject({ list: amount, unit: amount }).nullable(),
});
const priceFile = z.strictObject({ at: z.iso.datetime(), rows: z.array(row).min(1).max(100) });

// Volcengine's Seedance 2.x list prices, CNY / 1M tokens, checked 2026-12-30 UTC.
// Only a temporary estimate on a cold offline install. Do not perpetuate a
// limited-time discount or persist an offline price as a historical charge.
const snapshot = {
  at: '2026-12-30T00:00:00.000Z',
  baseline: true,
  rows: [
    ['2.6', '720p', 70, 42], ['2.6', '1080p', 77, 46], ['2.6', '4k', 31, 19],
    ['2.6-flash', '480p', 31, 19], ['2.6-flash', '720p', 28, 17], ['2.6-flash', '1080p', 25, 15],
    ['2.5', '480p 720p', 70, 42], ['2.5', '1080p', 77, 46], ['2.5', '4k', 31, 19],
    ['2.5-flash', '480p 720p', 46, 28],
    ['2.0', '480p 720p', 46, 28], ['2.0', '1080p', 51, 31], ['2.0', '4k', 26, 16],
    ['2.0-fast', '480p 720p', 37, 22], ['2.0-mini', '480p 720p', 23, 14],
  ].map(([model, sizes, plain, video]) => ({
    model: 'Seedance-' + model, resolutions: sizes.split(' '),
    plain: { list: plain, unit: plain }, withVideo: { list: video, unit: video },
  })),
};

const changed = '火山引擎定价页的格式有变化，暂时算不出费用。';
// 70.00, or 原价 31.00`限时8折`. Two amounts in one cell are never guessed at.
function price(cell) {
  const off = /(\d+(?:\.\d+)?)\s*折/.exec(cell);
  const numbers = cell.replace(/\d+(?:\.\d+)?\s*折/g, '').match(/\d+(?:\.\d+)?/g) ?? [];
  if (numbers.length !== 1) return null;
  const list = Number(numbers[0]),
    unit = Number((off ? (list * Number(off[1])) / 10 : list).toFixed(4));
  return amount.safeParse(unit).success && unit <= list ? { list, unit } : null;
}
export function parsePrices(markdown) {
  const lines = String(markdown).split(/\r?\n/);
  const cells = (line) =>
    line
      .trim()
      .replace(/^\||\|$/g, '')
      .split('|')
      .map((c) => c.replace(/<br\s*\/?>/gi, ' ').replaceAll('\\', '').replace(/\s+/g, ' ').trim());
  const at = lines.findIndex((line) => {
    if (!line.trim().startsWith('|')) return false;
    const [model, resolution, plain, video] = cells(line);
    return (
      model === '模型' &&
      /视频分辨率/.test(resolution) &&
      /输入不含视频.*元\/M token/i.test(plain) &&
      /输入包含视频.*元\/M token/i.test(video)
    );
  });
  check(at >= 0, changed);
  const rows = [];
  let model = '';
  for (const line of lines.slice(at + 2)) {
    if (!line.trim().startsWith('|')) break;
    const [name, resolution, plain, video] = cells(line);
    model = name || model;
    const resolutions = resolution?.toLowerCase().match(/\d+p|\dk/g);
    if (!model || !resolutions) continue;
    rows.push({ model, resolutions, plain: price(plain ?? ''), withVideo: price(video ?? '') });
  }
  const parsed = z.array(row).min(1).safeParse(rows);
  check(parsed.success && rows.some((r) => r.plain), changed);
  return parsed.data;
}
const family = (name) => {
  const text = String(name ?? '').toLowerCase();
  if (!text.includes('seedance')) return {};
  const match = /seedance[\s_-]*(\d)[._-]?(\d+)(?!\d)/.exec(text);
  return { version: match && match[1] + '.' + match[2], variant: /mini|flash|fast/.exec(text)?.[0] ?? '' };
};
// SparkAI labels a model Seedance2.6, the price list Doubao-Seedance-2.6. The
// site also calls 2.6-flash "fast". Accept that only while one of them exists.
export function findPrice(rows, { model, resolution, withVideo }) {
  const want = family(model);
  if (!want.version || !resolution || typeof withVideo !== 'boolean') return null;
  const same = rows.filter((r) => family(r.model).version === want.version);
  const named = (variant) => same.filter((r) => family(r.model).variant === variant);
  let found = named(want.variant);
  if (!found.length && want.variant === 'fast') found = named('flash');
  else if (!found.length && want.variant === 'flash') found = named('fast');
  const matches = found.filter((r) => r.resolutions.includes(String(resolution).trim().toLowerCase()));
  return matches.length === 1 ? matches[0][withVideo ? 'withVideo' : 'plain'] : null;
}

const parsed = (v) => {
  try {
    return typeof v === 'string' ? parseJSON(v) : v;
  } catch {
    return null;
  }
};
// Volcengine bills usage.completion_tokens. SparkAI passes it on in one of
// several places, depending on the endpoint.
export function tokensOf(task) {
  const result = parsed(task?.resultJson);
  const usages = [
    { completion_tokens: task?.usageCompletionTokens, total_tokens: task?.usageTotalTokens },
    parsed(task?.usageJson),
    result?.data?.usage,
    result?.usage,
    parsed(task?.result)?.usage,
  ];
  for (const key of ['completion_tokens', 'total_tokens'])
    for (const usage of usages) {
      const n = Number(usage?.[key]);
      if (Number.isSafeInteger(n) && n > 0) return n;
    }
}
// Only needed for videos made on the website. Never accept a date in the future.
export function madeAt(task, now = Date.now()) {
  const v = task?.createTime;
  const at = typeof v === 'number' ? v : Date.parse(typeof v === 'string' ? v.replace(' ', 'T') : '');
  return new Date(at > 1.6e12 && at <= now ? at : now).toISOString();
}
function materials(task) {
  const data = parsed(task?.materialsJson);
  return Array.isArray(data) ? data : data?.content;
}
// A draft is a link to the original inputs, never evidence of a video input.
// undefined = ordinary task, null = a link exists but cannot be trusted.
export function draftSource(task) {
  const content = materials(task);
  const refs = Array.isArray(content) ? content.filter((c) => c?.type === 'draft_task') : [];
  const ids = [task?.draftSourceTaskId, task?.draft_source_task_id].filter((v) => v != null && v !== '');
  for (const ref of refs) ids.push(ref.draft_task?.id);
  if (!ids.length) return;
  if (!ids.every((v) => typeof v === 'string' || Number.isSafeInteger(v))) return null;
  const source = String(ids[0]);
  return /^[\w-]{1,120}$/.test(source) && source !== String(task.taskId) && ids.every((v) => String(v) === source)
    ? source : null;
}
// Input video changes the unit price. Undefined means that nobody can tell.
export function hasVideoInput(task, record) {
  if (draftSource(task) !== undefined) return;
  const content = materials(task);
  const types = Array.isArray(content) && content.map((c) => String(c?.type ?? '').trim().toLowerCase());
  if (types && types.some((t) => t === 'video_url' || t === 'video')) return true;
  if (record?.withVideo === true || record?.references?.some((r) => /^视频\d/.test(r))) return true;
  if (record?.withVideo === false) return false;
  if (types) return types.every((t) => ['text', 'image_url', 'image', 'audio_url', 'audio'].includes(t)) ? false : undefined;
  if (record?.references?.every((r) => /^(图片|音频)\d/.test(r))) return false;
}

const short = z.string().max(200);
const item = z.strictObject({
  taskId: z.string().regex(/^[\w-]{1,120}$/),
  at: z.iso.datetime(),
  tokens: z.number().int().positive(),
  model: short.optional(),
  resolution: short.optional(),
  withVideo: z.boolean().optional(),
  segmentName: short.optional(),
  project: short.optional(),
  unit: amount.optional(),
  list: amount.optional(),
  cost: z.number().nonnegative().optional(),
  priceAt: z.iso.datetime().optional(),
});
const sums = z.strictObject({
  count: z.number().int().nonnegative(),
  tokens: z.number().nonnegative(),
  cost: z.number().nonnegative(),
});
const ledger = z.strictObject({
  remindEvery: z.number().int().min(0).max(1000000).default(200),
  // The last amount, in yuan, that the user was told about.
  reminded: z.number().nonnegative().default(0),
  // Legacy totals have no task IDs or input evidence. Preserve but do not add
  // them to totals that may already contain re-imported tasks.
  earlier: sums.default({ count: 0, tokens: 0, cost: 0 }),
  items: z.array(item).default([]),
});
const cents = (n) => Math.round(Number((n * 100).toFixed(6))) / 100;
const yuan = (n) => '¥' + cents(n).toFixed(2);
const count = (n) => n.toLocaleString('en-US');
const add = (items, start = { count: 0, tokens: 0, cost: 0 }) =>
  items.reduce(
    (s, i) => ({ count: s.count + 1, tokens: s.tokens + i.tokens, cost: s.cost + (i.cost ?? 0) }),
    start,
  );
const rounded = (s) => ({ videos: s.count, tokens: s.tokens, cost: cents(s.cost) });
// 4 decimals in the unit price, per million tokens. Round only the display.
const charge = (tokens, unit) => Number(((tokens / 1e6) * unit).toFixed(10));
// Keep the existing ledger format readable by clients that are still running
// an earlier server. A separate account-local file records which inputs have
// actually been checked. A legacy price alone is not proof of the media type.
const signature = (i) => hash([i.taskId, i.model, i.resolution, i.withVideo, i.tokens]);
function estimate(items, table, verified) {
  return items.map((i) => {
    if (!verified.has(signature(i)))
      return { ...i, withVideo: undefined, unit: undefined, list: undefined, cost: undefined };
    const price = i.cost === undefined && findPrice(table.rows, i);
    if (!price) return i;
    return { ...i, ...price, cost: charge(i.tokens, price.unit), provisional: true };
  });
}

export class Spend {
  constructor(dir = system.dir, transport = (...a) => fetch(...a)) {
    this.dir = dir;
    this.transport = transport;
    this.work = new Map();
    this.verified = new Map();
    this.running = new Set();
    this.chain = Promise.resolve();
  }
  async #write(file, value) {
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  // The live price list. A saved copy only bridges a failed request, and says so.
  async prices() {
    if (this.table && Date.now() - Date.parse(this.table.at) < freshFor) return this.table;
    // A batch can contain 40 tasks. On an outage try the price page only once.
    if (this.quote && Date.now() < this.retryAt) return this.quote;
    this.loading ??= this.#loadPrices().then((table) => {
      this.retryAt = table.stale || table.baseline ? Date.now() + 30000 : 0;
      return (this.quote = table);
    }).finally(() => (this.loading = null));
    return this.loading;
  }
  async #loadPrices() {
    const file = join(this.dir, 'prices.json');
    try {
      const res = await this.transport(new URL(priceURL), {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(3500),
      });
      check(res.ok, '火山引擎定价页暂时打不开。');
      const text = await res.text();
      check(text.length < 2e6, changed);
      this.table = { at: new Date().toISOString(), rows: parsePrices(text) };
      await this.#write(file, this.table).catch(() => {});
      return this.table;
    } catch {
      const saved = priceFile.safeParse(parsed(await readFile(file, 'utf8').catch(() => null)));
      if (saved.success) return { ...saved.data, stale: true };
      return snapshot;
    }
  }
  #file(session) {
    return join(this.dir, 'spend-' + hash(['spend', String(session.uid), session.spaceId || '']) + '.json');
  }
  async #read(file) {
    let text;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return ledger.parse({});
      throw error;
    }
    const value = ledger.safeParse(parsed(text));
    if (value.success) return value.data;
    // Keep a damaged file. The receipts can fill a new one again.
    await rename(file, file + '.broken-' + Date.now());
    return ledger.parse({});
  }
  // One change at a time, because several films can finish together.
  #edit(session, change) {
    const run = this.chain.then(async () => {
      const file = this.#file(session);
      const book = await this.#read(file),
        before = JSON.stringify(book);
      const index = file + '.inputs-v1';
      if (!this.verified.has(file)) {
        const ids = parsed(await readFile(index, 'utf8').catch(() => null));
        this.verified.set(file, new Set(Array.isArray(ids) ? ids : []));
      }
      const checked = this.verified.get(file);
      const result = await change(book, checked);
      // Never discard task IDs: an old take can reappear on a new canvas.
      if (JSON.stringify(book) !== before) await this.#write(file, ledger.parse(book));
      if (result?.confirm) {
        const keys = new Set(checked);
        keys.add(result.confirm);
        if (keys.size > book.items.length + 100) {
          const current = new Set(book.items.map(signature));
          for (const key of keys) if (!current.has(key)) keys.delete(key);
        }
        await this.#write(index, [...keys]);
        this.verified.set(file, keys);
      }
      return result;
    });
    this.chain = run.catch(() => {});
    return run;
  }
  // Save the tokens first. A price list that cannot be read must not lose them.
  // Keep the historical rate when the inputs match. Correct a bad rate in
  // place when the original request proves the old classification wrong.
  async record(session, entry) {
    const value = item.parse(JSON.parse(JSON.stringify(entry)));
    await this.#edit(session, (book, checked) => {
      const known = book.items.find((i) => i.taskId === value.taskId);
      if (known) {
        const old = signature(known);
        if (value.withVideo === undefined && checked.has(old)) return;
        Object.assign(known, { ...value, at: known.at, withVideo: value.withVideo });
        if (signature(known) !== old) {
          for (const key of ['cost', 'unit', 'list', 'priceAt']) delete known[key];
        } else if (known.unit !== undefined) known.cost = charge(known.tokens, known.unit);
      } else book.items.push(value);
      const key = signature(known ?? value);
      if (value.withVideo !== undefined && !checked.has(key)) return { confirm: key };
    });
    await this.reprice(session);
  }
  async reprice(session) {
    const open = await this.#edit(session, (book, verified) => book.items.some((i) => i.cost === undefined && verified.has(signature(i))));
    if (!open) return;
    const { rows, at, baseline, stale } = await this.prices();
    if (baseline || stale) return;
    await this.#edit(session, (book, verified) => {
      for (const i of book.items) {
        const found = i.cost === undefined && verified.has(signature(i)) && findPrice(rows, i);
        if (found)
          Object.assign(i, { ...found, cost: charge(i.tokens, found.unit), priceAt: at });
      }
    });
  }
  // Runs beside the playback. Neither may ever wait for the other.
  start(session, taskId, load) {
    const key = this.#file(session) + ':' + taskId;
    if (this.running.has(key)) return this.work.get(key);
    this.running.add(key);
    const job = (async () => {
      const entry = await load();
      if (entry) await this.record(session, entry);
    })()
      .catch((error) => error)
      .finally(() => this.running.delete(key));
    this.work.set(key, job);
    if (this.work.size > 200) this.work.delete(this.work.keys().next().value);
    return job;
  }
  // Tell every full step once, no matter which conversation asks first.
  #reminder(book, total) {
    const step = book.remindEvery;
    const reached = step ? Math.floor((total + 1e-9) / step) * step : 0;
    if (!(reached > book.reminded)) return;
    book.reminded = reached;
    return (
      '费用提醒：累计约 ' + yuan(total) + '，已超过 ¥' + reached +
      '。现在每满 ¥' + step + ' 提醒一次，可以让我改金额或关闭。'
    );
  }
  async report(session, taskId, waitMs = 3000) {
    let timer;
    await Promise.race([
      this.work.get(this.#file(session) + ':' + taskId),
      new Promise((resolve) => (timer = setTimeout(resolve, waitMs))),
    ]).finally(() => clearTimeout(timer));
    return this.#edit(session, (book, verified) => {
      const items = estimate(book.items, this.quote ?? snapshot, verified);
      const own = items.find((i) => i.taskId === taskId);
      if (!own) return;
      const total = add(items).cost;
      const reminder = this.#reminder(book, total);
      const priced = own.cost !== undefined;
      return {
        tokens: own.tokens,
        withVideo: own.withVideo,
        ...(priced ? { cost: cents(own.cost), unitPrice: own.unit } : {}),
        total: cents(total),
        text:
          '本次消耗 ' + count(own.tokens) + ' token，' +
          (priced
            ? '约 ' + yuan(own.cost) + '（' + (own.withVideo ? '含视频参考' : '不含视频参考') + '，火山引擎 ' + own.unit + ' 元/百万 token' +
              (own.unit < own.list ? '，原价 ' + own.list : '') + (own.provisional ? '，离线暂估' : '') + '）。'
            : '费用待自动补算，无需提供单价。') +
          (book.earlier.count || items.some((i) => i.cost === undefined) ? '已核价部分累计约 ' : '累计约 ') + yuan(total) + '。' +
          // One text, so that a reminder is never dropped on its own.
          (reminder ? '\n\n**⚠️ ' + reminder + '**' : ''),
        ...(reminder ? { reminded: true } : {}),
      };
    });
  }
  taskIndex(session) {
    return this.#edit(session, (book, verified) => {
      const known = new Set(), incomplete = new Map();
      for (const i of book.items) {
        if (verified.has(signature(i)) && (i.cost !== undefined || (family(i.model).version && i.resolution && typeof i.withVideo === 'boolean')))
          known.add(i.taskId);
        else incomplete.set(i.taskId, i);
      }
      return { known, incomplete };
    });
  }
  async summary(session, { period = 'all', remindEvery, taskId } = {}, now = new Date()) {
    const table = await this.prices();
    return this.#edit(session, (book, verified) => {
      const items = estimate(book.items, table, verified);
      const total = add(items);
      if (remindEvery !== undefined && remindEvery !== book.remindEvery) {
        book.remindEvery = remindEvery;
        // A new step starts from here, not with a reminder about the past.
        book.reminded = remindEvery ? Math.floor(total.cost / remindEvery) * remindEvery : 0;
      }
      const day = new Date(now.getFullYear(), now.getMonth(), now.getDate()),
        month = new Date(now.getFullYear(), now.getMonth(), 1);
      const since = (from) => items.filter((i) => Date.parse(i.at) >= from.getTime());
      const chosen = period === 'today' ? since(day) : period === 'month' ? since(month) : items;
      const group = (key) => {
        const groups = Map.groupBy(chosen, typeof key === 'function' ? key : (i) => i[key] ?? '未记录');
        return [...groups]
          .map(([name, items]) => ({ name, ...rounded(add(items)) }))
          .sort((a, b) => b.cost - a.cost || b.tokens - a.tokens)
          .slice(0, 12);
      };
      const own = taskId && items.find((i) => i.taskId === taskId);
      const line = ({ taskId: id, segmentName, model, resolution, withVideo, tokens, unit, cost }) => ({
        taskId: id, segmentName, model, resolution, withVideo, tokens, unitPrice: unit,
        ...(cost === undefined ? {} : { cost: cents(cost) }),
      });
      const recent = [...chosen].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 5);
      const unpriced = items.filter((i) => i.cost === undefined).length;
      const reminder = this.#reminder(book, total.cost);
      return {
        ...(own ? { task: line(own) } : {}),
        today: rounded(add(since(day))),
        month: rounded(add(since(month))),
        all: rounded(total),
        ...(book.items.length ? { since: book.items.map((i) => i.at).sort()[0].slice(0, 10) } : {}),
        period,
        byProject: group('project'),
        byModel: group('model'),
        byInput: group((i) => i.withVideo === undefined ? '待核实' : i.withVideo ? '含视频参考' : '不含视频参考'),
        ...(book.earlier.count ? { legacyUnverified: book.earlier.count } : {}),
        recent: recent.map(line),
        ...(unpriced ? { unpriced } : {}),
        remindEvery: book.remindEvery,
        ...(reminder ? { reminder } : {}),
        prices: {
          source: pricePage, readAt: table.at,
          ...(table.baseline ? { warning: '定价页暂不可用，按离线保存的火山引擎刊例价暂估，不含限时优惠，联网后自动补算。' }
            : table.stale ? { warning: '暂时连不上定价页，用的是上次保存的价格。' } : {}),
        },
      };
    });
  }
}
