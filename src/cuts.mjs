import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstat, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { z } from 'zod';
import { check, hash } from './domain.mjs';
import { system } from './platform.mjs';
import { lookupParagraph } from './paragraphs.mjs';
import { pollTask, taskState } from './api-history.mjs';
import { previewTask } from './playback.mjs';

const pid = z.string().regex(/^SD-[A-Z0-9]{6}$/);
const taskId = z.string().regex(/^[\w-]{1,120}$/);
export const takeInput = { paragraphId: pid.optional(), taskId, source: z.enum(['session', 'canvas']) };
const mark = z
  .strictObject({
    ...takeInput,
    shot: z.number().int().min(1).max(120),
    start: z.number().min(0).max(180),
    end: z.number().positive().max(181),
    decision: z.enum(['keep', 'maybe', 'drop']),
    note: z.string().trim().max(120).default(''),
  })
  .refine((v) => v.end - v.start >= 0.04, '镜头结束时间必须晚于开始时间。');
export const cutItems = z
  .array(mark)
  .max(300)
  .refine(
    (items) => new Set(items.map((i) => i.taskId + ':' + i.shot)).size === items.length,
    '同一版本的镜头不能重复标记。',
  );
const library = z.strictObject({
  links: z.array(z.strictObject({ paragraphId: pid, taskId, prior: pid.optional() })),
  items: cutItems,
});
async function read(store, session) {
  const file = join(store.dir, 'review-' + hash([session.uid, session.spaceId || '']) + '.json');
  let data = { links: [], items: [] };
  try {
    const info = await lstat(file);
    check(
      info.isFile() && (system.windows || (info.uid === process.getuid() && !(info.mode & 0o077))),
      '选片记录权限异常。',
    );
    data = library.parse(JSON.parse(await readFile(file, 'utf8')));
  } catch (e) {
    if (e.code !== 'ENOENT') throw new Error('本机选片记录无法读取，未覆盖原文件。');
  }
  const snapshot = () => ({
    items: data.items,
    revision: hash([session.uid, session.spaceId || '', data.items]),
  });
  const save = async () => {
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(library.parse(data)), { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  };
  return { data, snapshot, save };
}
// Both linking and selection changes run in the same worker write queue.
export async function linkTake(store, session, paragraphId, taskId, prior) {
  const { data, save } = await read(store, session);
  data.links = data.links.filter((row) => row.taskId !== taskId);
  data.links.push({ paragraphId, taskId, ...(prior && prior !== paragraphId ? { prior } : {}) });
  await save();
}
async function versions(store, session, links, a) {
  const start = a.paragraphId ?? links.find((item) => item.taskId === a.taskId)?.paragraphId;
  if (!start) return [];
  const related = new Set([start]);
  for (const pid of related) {
    for (const { paragraphId, prior } of links) {
      if (!prior) continue;
      if (pid === paragraphId) related.add(prior);
      if (pid === prior) related.add(paragraphId);
    }
  }
  const takes = [];
  for (const paragraphId of related) {
    for (const { scope, taskId, model, resolution, shotCount, createdAt } of (
      await store.read(session, paragraphId)
    ).reverse()) {
      takes.push({
        taskId,
        paragraphId,
        source: scope.canvasId ? 'canvas' : 'session',
        model,
        resolution,
        shotCount,
        createdAt,
      });
    }
  }
  const order = new Map(links.map((v, i) => [v.taskId, i]));
  return takes.sort(
    (a, b) =>
      a.createdAt.localeCompare(b.createdAt) || (order.get(a.taskId) ?? -1) - (order.get(b.taskId) ?? -1),
  );
}
export async function loadTake(api, store, a) {
  if (a.paragraphId) {
    const result = await lookupParagraph(api, store, {
      paragraphId: a.paragraphId,
      taskId: a.taskId,
      preview: 'online',
    });
    check(result.id === a.taskId && result.state === 'playable', '该版本尚不可播放，请核对任务状态。');
    return result;
  }
  const canvas = a.source === 'canvas',
    task = await pollTask(api, a.taskId, canvas);
  check(taskState(task.status) === 'ready', '选中的视频尚不可用。');
  const result = await previewTask(api, task, canvas ? task.result?.url : undefined, { source: a.source });
  check(result.state === 'playable', '选中的视频暂无有效播放地址。');
  return result;
}
const jobs = new WeakMap();
export async function cutAction(api, store, tool, a) {
  const current = jobs.get(api);
  if (tool === 'spark_cut_status') {
    check(current && current.jobId === a.jobId, '请在原连接检查导出结果。');
    return { ...current };
  }
  if (tool === 'spark_cut_play') return loadTake(api, store, a);
  const { data, snapshot, save } = await read(store, api.session);
  if (tool === 'spark_cut_list')
    return { ...snapshot(), takes: await versions(store, api.session, data.links, a) };
  check(a.revision === snapshot().revision, '选片清单已更新，请刷新后再操作。');
  if (tool === 'spark_cut_edit') {
    data.items = a.items;
    await save();
    return snapshot();
  }
  check(tool === 'spark_cut_export' && a.confirmExport === true, '请在播放器里确认导出。');
  check(!current || current.done, '已有视频正在导出。');
  const { exportCuts, approved, stageVideo } = await import('./export.mjs');
  approved(data.items);
  const job = { jobId: randomUUID(), done: false, message: '准备导出' };
  jobs.set(api, job);
  exportCuts(data.items, {
    source: async (item, dir) => {
      const take = await loadTake(api, store, item);
      return stageVideo(take._playback, dir);
    },
    progress: (message) => {
      job.message = message;
    },
  }).then(
    (output) => Object.assign(job, output, { done: true, message: '已保存 MP4' }),
    (err) => {
      Object.assign(job, {
        done: true,
        failed: true,
        message: err.message.startsWith('导出需要')
          ? err.message
          : '导出失败，请检查源视频、可用空间和 FFmpeg。清单已保留。',
      });
    },
  );
  return { ...job };
}
