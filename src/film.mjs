import { Worker } from 'node:worker_threads';
import { check } from './domain.mjs';
import { playback } from './playback.mjs';

const maxBytes = 128 * 1024 * 1024;
export function decode(bytes, timeout = 90000) {
  return new Promise((resolve, reject) => {
    const data =
      bytes.byteLength === bytes.buffer.byteLength && !Buffer.isBuffer(bytes) ? bytes : new Uint8Array(bytes);
    const worker = new Worker(new URL('./film-decoder.mjs', import.meta.url), {
      workerData: data,
      transferList: [data.buffer],
      execArgv: [],
      env: {},
    });
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      if (result) resolve(result);
      else reject(new Error('未能完整解码画面和音轨，请重试原任务。不能据此判断视频内容。'));
    };
    const timer = setTimeout(() => finish(), timeout);
    worker.once('message', finish);
    worker.once('error', () => finish());
    worker.once('exit', () => finish());
  });
}
export async function readFilm(link, read = fetch) {
  const url = playback(link)?._playback;
  check(url, '视频链接无效。');
  let data;
  try {
    const response = await read(url, {
      credentials: 'omit',
      redirect: 'error',
      signal: AbortSignal.timeout(90000),
    });
    const length = Number(response.headers.get('content-length'));
    if (response.status !== 200 || !response.body || length > maxBytes) {
      await response.body?.cancel();
      throw Error();
    }
    const parts = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw Error();
      parts.push(chunk);
    }
    check(
      size > 12 && (!length || response.headers.has('content-encoding') || size === length),
      '视频不完整。',
    );
    data = new Uint8Array(size);
    let pos = 0;
    for (const part of parts) {
      data.set(part, pos);
      pos += part.length;
    }
    if (Buffer.from(data.buffer, 4, 4).toString() !== 'ftyp') throw Error();
  } catch {
    throw new Error(
      '未能完整读取在线视频，可能是地址过期、网络中断或超出大小限制。请核对原任务，不重新生成。',
    );
  }
  return decode(data);
}

function wav(samples) {
  const b = Buffer.alloc(44);
  b.write('RIFF');
  b.writeUInt32LE(samples.length + 36, 4);
  b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write('data', 36);
  b.writeUInt32LE(samples.length, 40);
  return Buffer.concat([b, samples]).toString('base64');
}

export const reviewStep =
  '现在后台读取 content 全部画面和声音。代码模式对每个图像块调用 image(block)，对音频块调用 audio(block)，不能只读文本。按行查看每图 8×8 连续帧，末图空位忽略。若有 review.nextPage，立即传 taskId=id、page=review.nextPage 调 spark_watch 直到片尾。对照动作、对白和音效记住本版时间线供改稿，无需用户操作或主动发图。音轨未收到或无法听取时不可声称听过。';

export function filmPage(film, page = 1) {
  const { duration, times, tiles, pcm } = film;
  const batch = 6;
  const i = (page - 1) * batch;
  check(Number.isInteger(page) && page > 0 && i < tiles.length, '没有这一页画面。');
  const images = tiles.slice(i, i + batch);
  const firstFrame = i * 64;
  const stamps = times.slice(firstFrame, firstFrame + images.length * 64);
  const next = times[firstFrame + stamps.length];
  const start = firstFrame ? times[firstFrame] : 0;
  const end = next ?? duration;
  const review = {
    duration,
    page,
    firstFrame,
    frameCount: stamps.length,
    totalFrames: times.length,
    start,
    end,
    hasAudio: !!pcm,
    ...(next !== undefined ? { nextPage: page + 1 } : {}),
  };
  const step = (stamps.at(-1) - stamps[0]) / (stamps.length - 1);
  if (step > 0 && stamps.every((t, k) => Math.abs(t - stamps[0] - k * step) < 0.0002)) {
    review.firstTime = stamps[0];
    review.frameInterval = Number(step.toFixed(7));
  } else review.timestamps = stamps;
  const _media = { images };
  if (pcm) {
    const samples = Buffer.from(pcm, 'base64');
    const clip = samples.subarray(
      2 * Math.round(start * 16000),
      next === undefined ? samples.length : 2 * Math.round(end * 16000),
    );
    if (clip.length) _media.audio = wav(clip);
    review.audioSeconds = clip.length / 32000;
  }
  return { review, _media, next: reviewStep };
}
