import { randomUUID } from 'node:crypto';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { check, hash, unique } from './domain.mjs';
import { system } from './platform.mjs';
import { id } from './http.mjs';
import { conversationsList, history, pollTask, taskState } from './api-history.mjs';
import { previewTask } from './playback.mjs';

const key = z.string().regex(/^[\w-]{1,120}$/);
const scope = z.union([
  z.strictObject({ conversationId: key }),
  z.strictObject({ projectId: key, canvasId: key, canvasNodeId: key }),
]);
const receipts = z.array(
  z.strictObject({
    taskId: key,
    createdAt: z.iso.datetime(),
    scope,
    shotCount: z.number().int().min(1).max(120).optional(),
    model: z.string().max(160).optional(),
    resolution: z.string().max(16).optional(),
    shotStarts: z.array(z.number().nonnegative()).max(120).optional(),
  }),
);

// The worker serializes submissions. Read-only clients see either the previous
// complete list or the new one. No prompt, credentials or playback URL is stored.
export class ParagraphStore {
  constructor(dir = system.dir) {
    this.dir = dir;
  }
  path(session, paragraphId) {
    const identity = hash([id(session.uid), session.spaceId || '', paragraphId]);
    return join(this.dir, 'paragraph-' + identity + '.json');
  }
  async read(session, paragraphId) {
    const file = this.path(session, paragraphId);
    try {
      const info = await lstat(file);
      check(
        info.isFile() && (system.windows || (info.uid === process.getuid() && !(info.mode & 0o077))),
        '段落记录权限异常。',
      );
      return receipts.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('本机段落记录无法安全读取，请保留原任务，勿重新生成。');
    }
  }
  async record(session, paragraphId, taskId, body, plan = {}) {
    const file = this.path(session, paragraphId);
    const versions = await this.read(session, paragraphId);
    const { conversationId, projectId, canvasId, canvasNodeId } = body;
    const origin = conversationId == null ? { projectId, canvasId, canvasNodeId } : { conversationId };
    const data = receipts.parse([
      { taskId, createdAt: new Date().toISOString(), scope: origin, ...plan },
      ...versions.filter((v) => v.taskId !== taskId),
    ]);
    const tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
}

// A ledger prompt can locate an older candidate, but cannot prove that the
// task used the same ID. Never persist candidates or change the selected session.
async function legacyCandidates(api, a, current) {
  const sessions = await conversationsList(api);
  const session = a.session
    ? unique(sessions, (s) => s.title === a.session, '会话')
    : current
      ? sessions.find((s) => id(s.id) === current)
      : sessions[0];
  if (!session) return [];
  const { tasks } = await history(api, session, {
    exactPrompt: a.ledgerPrompt,
    limit: 50,
    scrolls: a.scrolls,
  });
  return tasks.map((task) => ({ taskId: task.id, scope: { conversationId: id(session.id) } }));
}

export async function lookupParagraph(api, store, a, current, named) {
  const { taskId, latest, preview } = a;
  const paragraphId = a.paragraphId ?? named?.records[0].paragraphId;
  check(!taskId || !latest, '请选择指定任务或最新版本中的一种。');
  let records = named?.records ?? (await store.read(api.session, paragraphId));
  const match = named ? 'segmentName' : records.length ? 'paragraphId' : 'prompt';
  if (!records.length && a.ledgerPrompt) records = await legacyCandidates(api, a, current);
  if (!records.length)
    return {
      paragraphId,
      state: 'not_found',
      versions: [],
      next: a.ledgerPrompt
        ? '查找范围内没有全文匹配的任务。请核对会话、账本原文和查找范围，不要重新生成。'
        : '当前账号及空间在本机没有该段落的关联。可从当前项目 seedance_ledger 读取此 ID 的原始 prompt，传 ledgerPrompt 在原会话中核对候选。不要重新生成。',
    };
  const versions = records.map(({ taskId, createdAt, scope }) => ({
    taskId,
    createdAt,
    source: scope.canvasId ? 'canvas' : 'session',
  }));
  const result = { ...(paragraphId ? { paragraphId } : {}), ...(named ? { segmentName: named.segmentName } : {}), match, versions };
  if (match === 'prompt') result.warning = '仅按账本提示词全文匹配，无法确认原任务的段落 ID。未保存关联。';
  if (records.length > 1 && !taskId && !latest)
    return {
      ...result,
      state: 'multiple',
      next: '按时间从新到旧列出任务，请用户选择版本，再传 taskId。用户指定最新一次时可传 latest=true。',
    };
  const record = taskId ? records.find((v) => v.taskId === taskId) : records[0];
  check(record, '该任务不属于本段落的查询结果。');
  const canvas = !!record.scope.canvasId;
  const task = await pollTask(api, record.taskId, canvas);
  for (const [field, value] of Object.entries(record.scope)) {
    check(task[field] == null || id(task[field]) === value, '任务与原段落的会话或画布不匹配。');
  }
  const state = taskState(task.status);
  if (preview && state === 'ready') {
    return {
      ...result,
      ...(await previewTask(api, task, canvas ? task.result?.url : undefined, {
        shotStarts: a.shotStarts ?? record.shotStarts,
        shotCount: record.shotCount,
        recover: true,
        model: record.model,
        resolution: record.resolution,
        source: canvas ? 'canvas' : 'session',
        prompt: match === 'prompt' ? a.ledgerPrompt : undefined,
      })),
    };
  }
  return { ...result, id: record.taskId, state };
}
