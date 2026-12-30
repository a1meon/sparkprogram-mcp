import { createHash, randomUUID } from 'node:crypto';
import { system, isLocalPath } from './platform.mjs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { realpath, stat, open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// These calls can safely establish the current API session on demand.
export const directTools = new Set([
  'spark_cut_list',
  'spark_cut_play',
  'spark_cut_edit',
  'spark_cut_name',
  'spark_cut_timeline',
  'spark_cut_film',
  'spark_cut_save',
  'spark_cut_shot',
  'spark_cut_pick',
  'spark_cut_export',
  'spark_controls',
  'spark_tags',
  'spark_binding',
  'spark_new_session',
  'spark_sessions',
  'spark_switch_session',
  'spark_tasks',
  'spark_task',
  'spark_segments',
  'spark_paragraph',
  'spark_watch',
  'spark_shot',
  'spark_assets',
  'spark_canvas_projects',
  'spark_canvas_open',
  'spark_canvas_graph',
  'spark_canvas_node',
  'spark_check',
  'spark_prepare',
  'spark_canvas_prepare',
  'spark_delivery',
  'spark_resume',
  'spark_spend',
]);
export const projectDir = fileURLToPath(new URL('../', import.meta.url));
export const inbox = join(projectDir, 'inbox');
export const downloadDir = system.download;
export const roots = system.uploadRoots ?? [inbox, ...system.defaultRoots];

export function check(condition, message) {
  if (!condition) throw new Error(message);
}
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const hash = (obj) => createHash('sha256').update(JSON.stringify(obj)).digest('hex');
export const compact = (s) =>
  String(s ?? '')
    .replace(/\s+/gu, '')
    .toLowerCase();
export function unique(items, predicate, label) {
  const matches = items.filter(predicate);
  check(
    matches.length === 1,
    matches.length ? label + ' 存在重名，请用精确标识。' : '找不到' + label + '，请刷新列表。',
  );
  return matches[0];
}

const groups = {
  图片: ['jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'bmp', 'heic'],
  视频: ['mp4', 'mov', 'webm', 'm4v', 'mkv'],
  音频: ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac'],
};
export function mediaKind(path) {
  const ext = extname(path).toLowerCase().slice(1);
  const kind = Object.keys(groups).find((key) => groups[key].includes(ext));
  check(kind, '无法识别媒体扩展名 ' + ext);
  return kind;
}
function inside(dir, path) {
  const rel = relative(dir, path);
  return !!rel && !isAbsolute(rel) && rel.split(sep).every((x) => !x.startsWith('.'));
}
export async function validateFiles(files, allowedRoots = roots) {
  if (!files.length) return files;
  check(
    allowedRoots.every((p) => isLocalPath(p)),
    '素材目录必须是本机绝对路径。Windows 多目录用分号分隔。',
  );
  const privateDir = await realpath(system.dir).catch(() => system.dir);
  const allowed = (await Promise.all(allowedRoots.map((p) => realpath(p).catch(() => null)))).filter(Boolean);
  const paths = new Set();
  for (const file of files) {
    // Already stored for this account. It was checked when it was looked up.
    if (file.key) {
      file.stamp = 'stored:' + file.key;
      continue;
    }
    check(isLocalPath(file.path), '请提供本地文件的绝对路径。');
    const actual = await realpath(file.path);
    check(
      allowed.some((root) => inside(root, actual)) && !inside(privateDir, actual),
      '素材必须位于允许目录内，且不能位于隐藏目录或 MCP 私有数据目录。可复制到 ' + inbox,
    );
    const pathKey = system.windows ? actual.toLowerCase() : actual;
    check(!paths.has(pathKey), '素材路径重复，请在提示词中复用同一引用。');
    paths.add(pathKey);
    check(mediaKind(actual) === file.kind, '文件类型与目标文件不符。');
    const s = await stat(actual);
    check(s.isFile() && s.size > 0 && s.size <= 1024 ** 3, '素材为空、超过 1 GiB 或并非常规文件。');
    const handle = await open(actual, 'r');
    const buf = Buffer.alloc(24);
    try {
      await handle.read(buf, 0, 24, 0);
    } finally {
      await handle.close();
    }
    const head = buf.toString('latin1');
    const image =
      /^(\x89PNG\r\n\x1a\n|\xff\xd8\xff|GIF8[79]a|RIFF....WEBP|BM|....ftyp(?:avif|heic|mif1|heix))/s;
    const video = /^(....ftyp|....moov|....mdat|\x1aE\xdf\xa3)/s;
    const audio = /^(ID3|\xff[\xe0-\xff]|RIFF....WAVE|fLaC|OggS|....ftyp)/s;
    check(
      { 图片: image, 视频: video, 音频: audio }[file.kind].test(head),
      '文件头与媒体类型不匹配，请检查 ' + basename(actual),
    );
    file.path = actual;
    file.bytes = s.size;
    // Any edit, replacement or move changes at least one of these fields.
    file.stamp = [actual, s.dev, s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':');
  }
  return files;
}
export function plan(prompt, references = [], linked = []) {
  const numbers = { 图片: 0, 视频: 0, 音频: 0 },
    aliases = new Map();
  const files = references.map(({ path, alias, from, key, name, kind: known }) => {
    check(path || key, (from ?? '素材') + ' 只能在单独重拍镜头时沿用，请同时传 retake。');
    const kind = known ?? mediaKind(path),
      label = kind + ++numbers[kind];
    if (alias) {
      check(!aliases.has(alias), '素材别名重复 ' + alias);
      aliases.set(alias, label);
    }
    return key ? { kind, label, alias, key, name } : { path, kind, label, alias };
  });
  const valid = new Set([...files.map((f) => f.label), ...linked]);
  const canonical = prompt
    .replace(/@\{([^{}\n]+)\}/gu, (_, key) => {
      check(aliases.has(key), '未提供别名 ' + key + ' 的素材。');
      return '@' + aliases.get(key);
    })
    .replace(/＠(图片|视频|音频)(\d+)/gu, '@$1$2');
  check(!canonical.includes('@{'), '素材别名格式应为 @{别名}。');
  const parts = canonical.split(/(@(?:图片|视频|音频)\d+)/gu).filter(Boolean);
  const mentions = [];
  for (const part of parts)
    if (/^@(?:图片|视频|音频)\d+$/u.test(part)) {
      check(valid.has(part.slice(1)), '缺少 ' + part + ' 对应的素材，请检查编号和文件顺序。');
      mentions.push(part.slice(1));
    }
  check(!/@(?:图片|音频|视频)\s+\d/u.test(canonical), '引用中请勿插入空格，例如 @图片1。');
  return { canonical, parts, files, mentions, unused: [...valid].filter((k) => !mentions.includes(k)) };
}
export function publicPlan({ canonical, files, mentions, unused }) {
  return {
    prompt: canonical,
    references: files.map(({ path, name, label, alias, bytes }) => ({ name: name ?? basename(path), label, alias, bytes })),
    mentions,
    unused,
  };
}

// A confirmation belongs to exactly one draft on one client connection.
export class Tickets {
  constructor(now = Date.now) {
    this.items = new Map();
    this.now = now;
  }
  issue(client, scope, snapshot, extra = {}) {
    this.invalidate(scope);
    const ticket = randomUUID(),
      expires = this.now() + 10 * 60 * 1000;
    this.items.set(ticket, { client, scope, digest: hash(snapshot), expires, ...extra });
    return { ticket, expiresAt: new Date(expires).toISOString(), submitted: false };
  }
  invalidate(scope) {
    for (const [key, item] of this.items)
      if (item.expires <= this.now() || item.scope === scope) this.items.delete(key);
  }
  renew(client, key, keep) {
    const item = this.items.get(key);
    if (item?.client !== client) return;
    if (!keep) return void this.items.delete(key);
    item.expires = this.now() + 10 * 60 * 1000;
    return new Date(item.expires).toISOString();
  }
  take(client, key) {
    const item = this.items.get(key);
    check(
      item && item.client === client && this.now() < item.expires,
      '确认凭据无效、已使用、来自其他客户端或已过期。请先检查任务，切勿重复提交。',
    );
    this.items.delete(key);
    return item;
  }
  verify(item, snapshot) {
    check(item.digest === hash(snapshot), '项目、参数、素材或提示词已变化，已停止提交。请重新核对草稿。');
  }
}
