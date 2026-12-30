import { copyFile, link as hardLink, mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { basename, dirname, extname, join } from 'node:path';
import { playback } from './playback.mjs';
import { check } from './domain.mjs';
import { verifyMedia } from './api-media.mjs';
import { isLocalPath } from './platform.mjs';
import { clipLabel } from './shot-controls.mjs';
import { segmentName, takeInput } from './cuts.mjs';
import { chooseDirectory, chooseTarget } from './dialogs.mjs';

export { chooseDirectory };

const timecode = (seconds) => new Date(Math.round(seconds * 1000)).toISOString().slice(11, 23);
const csvCell = (value) => {
  const text = String(value ?? '');
  const escaped = /^[\s\p{Cf}]*[=+\-@＝＋－＠]/u.test(text) || /^\d{16,}$/.test(text) ? "'" + text : text;
  return '"' + escaped.replaceAll('"', '""') + '"';
};
const decisions = { keep: '采用', maybe: '备选', drop: '不用' };
function indexCsv(rows) {
  const matrix = [
    [
      '顺序',
      '片段名称',
      '完整原片',
      '标记',
      '镜头',
      '开始时间',
      '结束时间',
      '开始秒',
      '结束秒',
      '段落 ID',
      '版本',
      '备注',
      '来源',
      '任务 ID',
    ],
    ...rows.map((v) => [
      v.order,
      v.name,
      v.file,
      v.replaced ? '已换下' : decisions[v.decision],
      v.shot === 'whole' ? '整段' : v.shot,
      v.startTime,
      v.endTime,
      v.startSeconds,
      v.endSeconds,
      v.paragraphId,
      v.version,
      v.note,
      v.source === 'canvas' ? '画布' : '会话',
      v.taskId,
    ]),
  ];
  return '\uFEFF' + matrix.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
function suffixOf(link) {
  const ext = extname(new URL(link).pathname).toLowerCase();
  return /^\.(mp4|webm|mov|m4v)$/.test(ext) ? ext : '.mp4';
}
function fileName(take, link, names) {
  const suffix = suffixOf(link);
  const stem = clipLabel({ ...take, shot: 'whole' }).replace(/[^\p{L}\p{N} ·_-]/gu, '_');
  let name = stem + suffix;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = stem + '-' + i + suffix;
  names.add(name.toLowerCase());
  return name;
}

// Copy a film as it is. Never re-encode it, and never accept half of it.
async function download(link, read, write) {
  const res = await read(link, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(180000),
  });
  check(res.status === 200 && res.body, '无法获取完整原片。');
  const target = await write((h) => pipeline(res.body, h.createWriteStream()));
  const { size } = await verifyMedia(target, 'video');
  const length = res.headers.get('content-length');
  if (length && !res.headers.has('content-encoding')) check(size === Number(length), '原片下载不完整。');
  return size;
}
// Save one film where the user points. An existing file is never replaced.
export async function saveOriginal(
  take,
  { source, pick = chooseTarget, read = fetch, progress = () => {} },
) {
  const stem = ((take.segmentName || take.paragraphId || 'SparkAI 视频') + (take.version ? '_V' + take.version : ''))
    .replace(/[^\p{L}\p{N} ·_-]/gu, '_');
  // The dialog and the check of the link run at the same time.
  const ready = Promise.resolve(source()).then((value) => {
    const link = playback(value)?._playback;
    check(link, '视频链接不可用。');
    return link;
  });
  ready.catch(() => {});
  const chosen = await pick(stem + '.mp4');
  if (!chosen) return null;
  check(isLocalPath(chosen), '请选择本机位置。');
  const link = await ready;
  const dir = await realpath(dirname(chosen));
  check(isLocalPath(dir), '请选择本机位置。');
  const suffix = suffixOf(link);
  const name = basename(chosen).replace(/\.(mp4|webm|mov|m4v)$/i, '') || stem;
  progress('正在保存视频');
  // Build it next to its place, so that an unfinished file is never seen as one.
  const part = join(dir, '.' + randomUUID() + '.part');
  try {
    const bytes = await download(link, read, async (write) => {
      const handle = await open(part, 'wx', 0o600);
      try {
        await write(handle);
      } finally {
        await handle.close();
      }
      return part;
    });
    for (let n = 1; n < 1000; n++) {
      const file = join(dir, name + (n > 1 ? ' (' + n + ')' : '') + suffix);
      try {
        await hardLink(part, file).catch((e) => {
          if (e.code === 'EEXIST') throw e;
          // Some external drives have no links.
          return copyFile(part, file, constants.COPYFILE_EXCL);
        });
        return { file, bytes };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    throw new Error('同名文件太多。');
  } finally {
    await unlink(part).catch(() => {});
  }
}

// The version menu and the export share one segment name across all revisions.
// Reserve a fresh directory atomically, including when two cards export at once.
async function exportDirectory(parent, mark, catalog) {
  const take = catalog.find((v) => v.taskId === mark.taskId);
  const name = take?.segmentName
    ? segmentName.parse(take.segmentName)
    : (takeInput.paragraphId.parse(take?.paragraphId ?? mark.paragraphId) ?? '未命名片段');
  for (let n = 1; ; n++) {
    const path = join(parent, n === 1 ? name : name + ' (' + n + ')');
    try {
      await mkdir(path, { mode: 0o700 });
      return path;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
}

// One untouched original per task. The index retains every individual mark,
// even when continuous playback would skip shots covered by a whole take.
export async function exportOriginals(
  marks,
  { source, catalog = [], pick = chooseDirectory, read = fetch, progress = () => {} },
) {
  check(marks.length, '请先采用整段或镜头。');
  const selected = await pick();
  if (!selected) return { cancelled: true };
  check(isLocalPath(selected), '请选择本机文件夹。');
  const parent = await realpath(selected);
  check(isLocalPath(parent), '请选择本机文件夹。');
  const path = await exportDirectory(parent, marks[0], catalog);
  const created = [];
  async function create(name, write) {
    const file = join(path, name);
    const handle = await open(file, 'wx', 0o600);
    created.push(file);
    try {
      await write(handle);
    } finally {
      await handle.close();
    }
    return file;
  }
  const files = new Map(),
    names = new Set(),
    clips = [];
  const total = new Set(marks.map((m) => m.taskId)).size;
  let bytes = 0;
  try {
    for (const mark of marks) {
      const { taskId, shot, decision, start, end, note, replaced } = mark;
      if (!files.has(taskId)) {
        const known = catalog.find((t) => t.taskId === taskId);
        const take = {
          taskId,
          source: known?.source ?? mark.source,
          paragraphId: known?.paragraphId ?? mark.paragraphId,
          segmentName: known?.segmentName,
          version: known?.version ?? 1,
        };
        progress('正在保存原片 ' + (files.size + 1) + ' / ' + total);
        const link = playback(await source(take))?._playback;
        check(link, '视频链接不可用。');
        const file = fileName(take, link, names);
        bytes += await download(link, read, (write) => create(file, write));
        files.set(taskId, { ...take, file });
      }
      const take = files.get(taskId);
      const { numbers } = catalog.find((t) => t.taskId === taskId) ?? {};
      clips.push({
        order: clips.length + 1,
        ...take,
        name: clipLabel({ ...take, shot, numbers }),
        shot: numbers?.[shot - 1] ?? shot,
        decision,
        ...(replaced ? { replaced } : {}),
        startSeconds: start,
        endSeconds: end,
        startTime: timecode(start),
        endTime: timecode(end),
        note: note ?? '',
      });
    }
    await create('选片索引.json', (h) => h.writeFile(JSON.stringify({ clips }, null, 2) + '\n'));
    await create('选片索引.csv', (h) => h.writeFile(indexCsv(clips)));
    return { path, bytes, files: files.size, entries: clips.length };
  } catch (err) {
    await Promise.allSettled(created.map((file) => unlink(file)));
    await rmdir(path).catch(() => {});
    throw err;
  }
}
