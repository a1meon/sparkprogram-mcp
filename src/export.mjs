import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, open, realpath, rmdir, unlink } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { extname, join, win32 } from 'node:path';
import { playback } from './playback.mjs';
import { check } from './domain.mjs';
import { verifyMedia } from './api-media.mjs';
import { isLocalPath } from './platform.mjs';
import { clipLabel } from './shot-controls.mjs';
import { segmentName, takeInput } from './cuts.mjs';

// Only a native, user-confirmed selection can provide the parent directory.
// Neither a path nor executable code is accepted from the card.
const macPicker = [
  'try',
  'return POSIX path of (choose folder with prompt "选择保存 SparkAI 原片和选片索引的文件夹")',
  'on error number -128',
  'return ""',
  'end try',
].join('\n');
const windowsPicker = [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = [System.Windows.Forms.Form]::new()',
  '$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()',
  'try {',
  '$owner.TopMost = $true',
  "$dialog.Description = '选择保存 SparkAI 原片和选片索引的文件夹'",
  'if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {',
  '[Console]::WriteLine($dialog.SelectedPath)',
  '}',
  '} finally { $dialog.Dispose(); $owner.Dispose() }',
].join('\n');

export async function chooseDirectory({
  platform = process.platform,
  execute = promisify(execFile),
  systemRoot = process.env.SystemRoot,
} = {}) {
  const mac = platform === 'darwin';
  check(mac || (platform === 'win32' && systemRoot), '请选择本机文件夹。');
  const [command, args] = mac
    ? ['/usr/bin/osascript', ['-e', macPicker]]
    : [
        win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', windowsPicker],
      ];
  const { stdout } = await execute(command, args, { windowsHide: true, timeout: 300000, encoding: 'utf8' });
  return stdout.replace(/\r?\n$/, '') || null;
}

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
      decisions[v.decision],
      v.shot === 'whole' ? '整片' : v.shot,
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
function fileName(take, link, names) {
  const ext = extname(new URL(link).pathname).toLowerCase();
  const suffix = /^\.(mp4|webm|mov|m4v)$/.test(ext) ? ext : '.mp4';
  const stem = clipLabel({ ...take, shot: 'whole' }).replace(/[^\p{L}\p{N} ·_-]/gu, '_');
  let name = stem + suffix;
  for (let i = 2; names.has(name.toLowerCase()); i++) name = stem + '-' + i + suffix;
  names.add(name.toLowerCase());
  return name;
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
  check(marks.length, '请先采用整片或镜头。');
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
      const { taskId, shot, decision, start, end, note } = mark;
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
        const res = await read(link, {
          redirect: 'error',
          credentials: 'omit',
          signal: AbortSignal.timeout(180000),
        });
        check(res.status === 200 && res.body, '无法获取完整原片。');
        const file = fileName(take, link, names);
        const target = await create(file, (h) => pipeline(res.body, h.createWriteStream()));
        const { size } = await verifyMedia(target, 'video');
        const length = res.headers.get('content-length');
        if (length && !res.headers.has('content-encoding'))
          check(size === Number(length), '原片下载不完整。');
        bytes += size;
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
