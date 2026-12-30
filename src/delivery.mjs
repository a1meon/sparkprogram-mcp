import { randomUUID } from 'node:crypto';
import { check } from './domain.mjs';
import { safeError } from './ipc.mjs';
import { renderPlayer } from './player.mjs';
import { noPlayback } from './playback.mjs';
import { reviewStep } from './film.mjs';
import { transientRead } from './http.mjs';

// Old processes may still have a file receipt. Never forward its path, URI
// or instructions to embed a local file as a substitute for the app.
function playerOnly(result) {
  if (result.state !== 'saved' || !result.deliveryId) return result;
  const receipt = { deliveryId: result.deliveryId, done: true, retry: false, ...noPlayback() };
  for (const key of ['id', 'paragraphId', 'source']) if (result[key] != null) receipt[key] = result[key];
  return receipt;
}
const next = '立即用原 deliveryId 调用 spark_delivery，直到 done。禁止再次提交。';
const finished = 200;
// Poll quickly while a result is likely and slow down on long renders. A
// status change still wakes the card and the agent at once.
function pollGap(state, elapsed) {
  if (state === 'running') return elapsed < 120000 ? 1000 : elapsed < 600000 ? 2000 : 4000;
  return elapsed < 60000 ? 2000 : elapsed < 600000 ? 3000 : 5000;
}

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
  start(
    client,
    probe,
    key,
    {
      independent = false,
      paragraphId,
      segmentName,
      announce = true,
      deliveryId = randomUUID(),
      account,
      source,
      changed: notify,
    } = {},
  ) {
    const started = Date.now();
    const run = independent ? (fn) => fn() : this.enqueue;
    const job = {
      clients: new Set([client]),
      account,
      source,
      notify,
      misses: 0,
      key,
      deliveryId,
      state: 'waiting',
      paragraphId,
      segmentName,
      // Told to the agent, or never meant to be.
      reported: !announce,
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
        job.misses = 0;
        if (result.state === 'saved') {
          this.finish(job, noPlayback());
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
          if (changed) {
            for (const wake of job.waiters) wake();
            notify?.(job.state);
          }
          // Never overlap two polls.
          const interval = this.interval ?? pollGap(job.state, Date.now() - started);
          job.timer = setTimeout(tick, interval);
          job.timer.unref();
        }
      } catch (err) {
        if (job.done) return;
        // A dropped connection says nothing about the render. Repeat the same
        // status read with a growing gap. Never repeat a generation request.
        if (transientRead(err) && ++job.misses <= 30) {
          job.timer = setTimeout(tick, this.interval ?? Math.min(2000 * 2 ** (job.misses - 1), 30000));
          job.timer.unref();
          return;
        }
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
    job.endedAt = Date.now();
    job.result = result;
    for (const wake of job.waiters) wake();
    job.notify?.(result.state);
    const done = [...this.#jobs.values()].filter((j) => j.done);
    for (const old of done.slice(0, Math.max(0, done.length - finished))) this.#jobs.delete(old.deliveryId);
    // Retain an idempotent receipt without keeping the process alive.
    const expiry = setTimeout(() => this.#jobs.delete(job.deliveryId), 24 * 3600000);
    expiry.unref();
  }
  supersede(key) {
    for (const job of this.#jobs.values()) {
      if (job.key === key) {
        job.reported = job.replaced = true;
        this.finish(job, { state: 'stopped', message: '该节点已开始新的提交，停止回传旧结果。' });
      }
    }
  }
  has(deliveryId, client) {
    const job = this.#jobs.get(deliveryId);
    return !!job && (client === undefined || job.clients.has(client));
  }
  // The task may well have a film although this wait ended without one.
  endedEarly(deliveryId) {
    const job = this.#jobs.get(deliveryId);
    return (
      !!job?.done &&
      !job.replaced &&
      ['no_preview', 'stopped', 'timeout'].includes(job.result.state) &&
      Date.now() - job.endedAt >= (this.interval ?? 5000)
    );
  }
  // For diagnosis only. Tells whether a card ever asked for the film.
  recent(count = 3) {
    return [...this.#jobs.values()].slice(-count).map((job) => ({
      deliveryId: job.deliveryId,
      ...(job.segmentName ? { segmentName: job.segmentName } : {}),
      source: job.source,
      state: job.done ? job.result.state : job.state,
      cardConnected: job.cardUntil !== undefined,
      ...(job.misses ? { failedReads: job.misses } : {}),
    }));
  }
  // Call only after the receipt proved the same account and space.
  adopt(deliveryId, client) {
    this.#jobs.get(deliveryId)?.clients.add(client);
  }
  // Several segments can render at once. One finished segment must never make
  // the agent forget the rest.
  remaining(client, except) {
    return [...this.#jobs.values()]
      .filter((job) => job !== except && !job.reported && job.clients.has(client))
      .slice(0, 20)
      .map((job) => ({
        deliveryId: job.deliveryId,
        ...(job.segmentName ? { segmentName: job.segmentName } : {}),
        ...(job.paragraphId ? { paragraphId: job.paragraphId } : {}),
        state: job.done ? job.result.state : job.state,
      }));
  }
  owner(deliveryId) {
    return this.#jobs.get(deliveryId)?.account;
  }
  stateOf(deliveryId) {
    const job = this.#jobs.get(deliveryId);
    return job && (job.done ? job.result.state : job.state);
  }
  async read(client, { deliveryId, waitSeconds, watchState }) {
    const job = this.#jobs.get(deliveryId);
    check(
      job && job.clients.has(client),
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
    if (job.done && !watchState) job.reported = true;
    const remaining = job.done && !watchState ? this.remaining(client, job) : [];
    return job.done
      ? {
          ...context,
          done: true,
          retry: false,
          ...job.result,
          ...(remaining.length ? { remaining } : {}),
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
    const status = playerOnly(await read({ deliveryId: submission.deliveryId, waitSeconds: 0 }));
    return {
      ...submission,
      ...status,
      next: submission.unsubmitted
        ? submission.next
        : (status.next ?? '回传已停止，请核对原任务，禁止重新提交。'),
    };
  } catch {
    return submission;
  }
}

// Only join the model's receipt once the independent player is receiving the video.
// Never delay the player, a replay, other segments or the end of a long poll.
export async function attachReview(result, read, budgetMs) {
  if (
    !result?.done ||
    result.state !== 'playable' ||
    !result.id ||
    !result.cardActive ||
    result.remaining?.length ||
    budgetMs <= 0
  )
    return result;
  let timer;
  try {
    const sheet = await Promise.race([
      read({ taskId: result.id }),
      new Promise((resolve) => {
        timer = setTimeout(resolve, budgetMs);
      }),
    ]);
    if (sheet?.id === result.id && sheet._media)
      return { ...result, _media: sheet._media, review: { ...sheet.review, cached: sheet.cached } };
  } catch {
    // The film is already playable. A failed review is separate from generation.
  } finally {
    clearTimeout(timer);
  }
  return result;
}
export function toolResponse(input, options) {
  const { _playback, _image, _media, _pictures, cardActive, ...result } = playerOnly(input);
  let _meta = result.state === 'playable' ? renderPlayer(result, _playback, options) : undefined;
  // Only the card draws these. Keep them out of everything a model may read.
  if (_pictures) _meta = { 'sparkprogram/pictures': _pictures };
  if (_meta && options?.tool === 'spark_delivery' && !options.watchState) {
    _meta = undefined;
    result.display = cardActive ? 'original_card' : 'replay_required';
    result.next = cardActive
      ? '原卡正在接收成片，不要重复打开或再次提交。'
      : '原卡未连接。立即用本次 deliveryId 调用一次 spark_replay，不重新生成。';
  }
  const ready = result.state === 'playable' && result.id && !options?.watchState;
  if (result.remaining?.length)
    result.next =
      (result.next ?? '') +
      '还有 ' +
      result.remaining.length +
      ' 段未回传，继续按 remaining 调 spark_delivery。后台正准备完整音视频。全部回传后由智能体逐段调用 spark_watch 读到片尾，不等待用户。';
  else if (ready && _media && result.review) result.next = '视频已回传。' + reviewStep;
  else if (
    ready &&
    ['inline', 'original_card', 'unavailable'].includes(result.display) &&
    !result.unsubmitted
  )
    result.next =
      (result.next ?? '') +
      '智能体现在调用 spark_watch，taskId 传本次 id，读取整段连续画面和声音，按 review.nextPage 读到片尾。不要等用户操作、展开侧栏或重复打开播放器。';
  if (result.spend && !options?.watchState)
    result.next =
      (result.next ?? '') +
      '本轮最终回复必须原样附上 spend.text' +
      (result.spend.reminded ? '，其中的费用提醒只出现这一次，不能省略。' : '。');
  const content = [{ type: 'text', text: JSON.stringify(result) }];
  // Some clients ignore pictures when structured data is present.
  if ((_media || _image) && !options?.watchState && !_meta) {
    const annotations = { audience: ['assistant'] };
    for (const data of _media?.images ?? [_image])
      content.push({ type: 'image', data, mimeType: 'image/jpeg', annotations });
    if (_media?.audio)
      content.push({ type: 'audio', data: _media.audio, mimeType: 'audio/wav', annotations });
    return { content };
  }
  return { content, structuredContent: result, ...(_meta ? { _meta } : {}) };
}
