import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check } from './domain.mjs';
import { safeError } from './ipc.mjs';
import { renderPlayer, showFirst } from './player.mjs';

const mime = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v' };
const next =
  '立即用原 deliveryId 调用 spark_delivery 等待成片。done=false 时继续调用，不要结束本轮或要求用户再问。禁止再次提交。';

// Canvas writes share a queue. Waiting for a receipt never holds that queue.
export class Deliveries {
  #jobs = new Map();
  get pending() {
    return [...this.#jobs.values()].some((job) => !job.done);
  }
  constructor(enqueue, { interval, lifetime = 2 * 3600000 } = {}) {
    this.enqueue = enqueue;
    this.interval = interval;
    this.lifetime = lifetime;
  }
  start(client, probe, key, { independent = false, paragraphId } = {}) {
    const started = Date.now();
    const run = independent ? (fn) => fn() : this.enqueue;
    const deliveryId = randomUUID();
    const job = {
      client,
      key,
      deliveryId,
      state: 'waiting',
      paragraphId,
      updatedAt: new Date(started).toISOString(),
      done: false,
      deadline: Date.now() + this.lifetime,
    };
    job.waiters = new Set();
    this.#jobs.set(deliveryId, job);
    const tick = async () => {
      try {
        const result = await run(async () => {
          if (job.done) return;
          if (Date.now() >= job.deadline)
            return { state: 'timeout', message: '等待已超时，请核对原任务，勿重复提交。' };
          return probe();
        });
        if (job.done) return;
        if (result.state === 'saved') {
          const mimeType = mime[extname(result.path).toLowerCase()];
          check(mimeType, '已保存文件，但未识别为可预览的视频。请检查本机下载目录。');
          this.finish(job, {
            ...result,
            mimeType,
            uri: pathToFileURL(result.path).href,
            next: '本地视频请用 ![生成视频](本地绝对路径) 内嵌，不支持时给文件链接。' + showFirst,
          });
        } else if (
          ['playable', 'no_preview', 'failed', 'cancelled', 'expired', 'timeout', 'synced'].includes(
            result.state,
          )
        ) {
          this.finish(job, result);
        } else {
          const changed = job.state !== result.state;
          job.state = result.state;
          job.updatedAt = new Date().toISOString();
          if (changed) for (const wake of job.waiters) wake();
          // Keep queues inexpensive. During active generation, shorten the
          // gap until the next status check. Never overlap two polls.
          const running = job.state === 'running' && Date.now() - started < 120000;
          const interval = this.interval ?? (running ? 1000 : 2000);
          job.timer = setTimeout(tick, interval);
          job.timer.unref();
        }
      } catch (err) {
        // Never repeat an uncertain download or a generation request.
        this.finish(job, { state: 'stopped', message: safeError(err) });
      }
    };
    job.timer = setTimeout(tick, Math.min(750, this.interval ?? Infinity));
    job.timer.unref();
    return { deliveryId, done: false, next };
  }
  finish(job, result) {
    if (job.done) return;
    clearTimeout(job.timer);
    job.timer = null;
    job.done = true;
    job.result = result;
    for (const wake of job.waiters) wake();
    // Retain an idempotent receipt without keeping the process alive.
    const expiry = setTimeout(() => this.#jobs.delete(job.deliveryId), 24 * 3600000);
    expiry.unref();
  }
  supersede(key) {
    for (const job of this.#jobs.values()) {
      if (job.key === key)
        this.finish(job, { state: 'stopped', message: '该节点已开始新的提交，停止回传旧结果。' });
    }
  }
  async read(client, { deliveryId, waitSeconds, watchState }) {
    const job = this.#jobs.get(deliveryId);
    check(
      job && job.client === client,
      '回传凭据无效、已过期或不属于当前客户端。请核对原任务，不要重新提交。',
    );
    // The card and the agent share one worker probe. Only the card wakes on a
    // phase change. A timed-out or closed view cannot stay active indefinitely.
    if (watchState) job.cardUntil = Date.now() + waitSeconds * 1000 + 3000;
    if (!job.done && waitSeconds > 0 && (!watchState || watchState === job.state)) {
      await new Promise((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          job.waiters.delete(wake);
          resolve();
        };
        const wake = () => {
          if (job.done || (watchState && job.state !== watchState)) finish();
        };
        const timer = setTimeout(finish, waitSeconds * 1000);
        job.waiters.add(wake);
      });
    }
    if (watchState) job.cardUntil = job.done ? Infinity : Date.now() + 3000;
    const context = { deliveryId, ...(job.paragraphId ? { paragraphId: job.paragraphId } : {}) };
    return job.done
      ? {
          ...context,
          done: true,
          retry: false,
          ...job.result,
          ...(job.cardUntil > Date.now() ? { cardActive: true } : {}),
        }
      : { ...context, done: false, state: job.state, updatedAt: job.updatedAt, next };
  }
}

export async function firstDelivery(submission, read) {
  if (!submission.deliveryId || submission.submission !== 'observed') return submission;
  // Only inspect an already available result. The background observer is
  // running; waiting for rendering belongs to spark_delivery, not submit.
  try {
    const status = await read({ deliveryId: submission.deliveryId, waitSeconds: 0 });
    return { ...submission, ...status, next: status.next ?? '回传已停止，请核对原任务，禁止重新提交。' };
  } catch {
    return submission;
  }
}

export function toolResponse({ _playback, cardActive, ...result }, options) {
  let _meta = result.state === 'playable' ? renderPlayer(result, _playback, options) : undefined;
  if (_meta && options?.tool === 'spark_delivery' && !options.watchState) {
    _meta = undefined;
    result.display = cardActive ? 'original_card' : 'replay_required';
    result.next = cardActive
      ? '原状态卡正在接收成片。不要重复打开播放器或再次提交。'
      : '原状态卡未连接。立即用本次 deliveryId 调用一次 spark_replay 展示成片，不重新生成。';
  }
  const content = [{ type: 'text', text: JSON.stringify(result) }];
  if (result.state === 'saved' && result.deliveryId && result.uri) {
    content.push({
      type: 'resource_link',
      name: basename(result.path),
      uri: result.uri,
      mimeType: result.mimeType,
      size: result.bytes,
    });
  }
  return { content, structuredContent: result, ...(_meta ? { _meta } : {}) };
}
