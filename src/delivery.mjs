import { randomUUID } from 'node:crypto';
import { basename, extname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { check } from './domain.mjs';
import { safeError } from './ipc.mjs';

const mime = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v' };
const next =
  '立即用原 deliveryId 调用 spark_delivery 等待成片。done=false 时继续调用，不要结束本轮或要求用户再问。禁止再次提交。';

// Browser work shares the worker's queue. Waiting for a receipt never holds that queue.
export class Deliveries {
  #jobs = new Map();
  get pending() {
    return [...this.#jobs.values()].some((job) => !job.done);
  }
  constructor(enqueue, { interval = 10000, lifetime = 2 * 3600000 } = {}) {
    this.enqueue = enqueue;
    this.interval = interval;
    this.lifetime = lifetime;
  }
  start(client, probe, key) {
    const deliveryId = randomUUID();
    const job = {
      client,
      key,
      deliveryId,
      state: 'waiting',
      done: false,
      deadline: Date.now() + this.lifetime,
    };
    job.finished = new Promise((resolve) => {
      job.resolve = resolve;
    });
    this.#jobs.set(deliveryId, job);
    const tick = async () => {
      try {
        const result = await this.enqueue(async () => {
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
            next: '现在就在发起任务的原对话中展示本地视频。支持内嵌播放时用 ![生成视频](本地绝对路径)，否则给可打开的本地文件链接。不要转发或外传。',
          });
        } else if (['failed', 'cancelled', 'expired', 'timeout', 'synced'].includes(result.state)) {
          this.finish(job, result);
        } else {
          job.state = result.state;
          job.timer = setTimeout(tick, this.interval);
          job.timer.unref();
        }
      } catch (err) {
        // Never repeat an uncertain download or a generation request.
        this.finish(job, { state: 'stopped', message: safeError(err) });
      }
    };
    job.timer = setTimeout(tick, Math.min(1500, this.interval));
    job.timer.unref();
    return { deliveryId, done: false, next };
  }
  finish(job, result) {
    if (job.done) return;
    clearTimeout(job.timer);
    job.timer = null;
    job.done = true;
    job.result = result;
    job.resolve();
    // Retain an idempotent receipt without keeping a page or timer alive indefinitely.
    const expiry = setTimeout(() => this.#jobs.delete(job.deliveryId), 24 * 3600000);
    expiry.unref();
  }
  supersede(key) {
    for (const job of this.#jobs.values()) {
      if (job.key === key)
        this.finish(job, { state: 'stopped', message: '该节点已开始新的提交，停止回传旧结果。' });
    }
  }
  async read(client, { deliveryId, waitSeconds }) {
    const job = this.#jobs.get(deliveryId);
    check(
      job && job.client === client,
      '回传凭据无效、已过期或不属于当前客户端。请核对原任务，不要重新提交。',
    );
    if (!job.done && waitSeconds > 0) {
      let timer;
      try {
        await Promise.race([
          job.finished,
          new Promise((resolve) => {
            timer = setTimeout(resolve, waitSeconds * 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    return job.done
      ? { deliveryId, done: true, retry: false, ...job.result }
      : { deliveryId, done: false, state: job.state, next };
  }
}

export async function firstDelivery(submission, read) {
  if (!submission.deliveryId || submission.submission !== 'observed') return submission;
  // Keep a short first wait inside the original call. Never lose the successful
  // submission receipt if the following, read-only request is interrupted.
  try {
    const status = await read({ deliveryId: submission.deliveryId, waitSeconds: 12 });
    return { ...submission, ...status, next: status.next ?? '回传已停止，请核对原任务，禁止重新提交。' };
  } catch {
    return submission;
  }
}

export function toolResponse(result) {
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
  return { content, structuredContent: result };
}
