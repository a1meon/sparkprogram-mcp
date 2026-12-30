import { spawn as start } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { check, hash } from './domain.mjs';
import { system, workerEnvironment } from './platform.mjs';
import { verifyMedia } from './api-media.mjs';
import { playback, recentPreviews } from './playback.mjs';
import { lookupParagraph } from './paragraphs.mjs';
import { loadTake, savedShots } from './cuts.mjs';
import { readFilm, filmPage } from './film.mjs';
import { nativeCommand } from './fullscreen.mjs';

const most = 16;
// Ask the system's own video reader for a few frames over the verified link.
// The link travels through a private pipe, the picture returns in memory.
export async function readFrames(link, options, { command, spawn = start, timeout = 45000 } = {}) {
  const url = playback(link)?._playback;
  check(url, '视频链接无效。');
  const [exe, args] = command ?? (await nativeCommand('frames'));
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: workerEnvironment(),
      windowsHide: true,
    });
    let output = '';
    const fail = () => {
      clearTimeout(timer);
      child.kill();
      reject(new Error('无法在线读取画面。'));
    };
    const timer = setTimeout(fail, timeout);
    child.once('error', fail);
    child.stdin.on('error', fail);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
      output += s;
      if (output.length > 12 * 1024 * 1024) fail();
    });
    child.once('close', () => {
      clearTimeout(timer);
      try {
        const result = JSON.parse(output);
        if (result.error === 'range')
          return reject(
            new RangeError('时间范围超出视频，全长 ' + Number(result.duration).toFixed(1) + ' 秒。'),
          );
        check(/^\/9j\/[\w+/]+=*$/.test(result.jpeg) && result.times?.length, '画面无效。');
        resolve(result);
      } catch {
        fail();
      }
    });
    child.stdin.end(JSON.stringify({ url, side: 1536, ...options }) + '\n');
  });
}

// A working copy for a local video tool. It lives in the system's temporary
// folder, apart from the user's downloads, and is removed after a day.
const copy = /^watch-[a-f0-9]{24}\.mp4$/;
export async function localCopy(
  session,
  take,
  { read = fetch, dir = join(tmpdir(), 'sparkprogram-watch') } = {},
) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const folder = await lstat(dir);
  check(
    folder.isDirectory() && (system.windows || (folder.uid === process.getuid() && !(folder.mode & 0o077))),
    '临时目录权限异常，未保存视频。',
  );
  for (const file of await readdir(dir)) {
    if (!copy.test(file) && !file.endsWith('.part')) continue;
    const old = await lstat(join(dir, file)).catch(() => null);
    if (old && Date.now() - old.mtimeMs > 24 * 3600000) await unlink(join(dir, file)).catch(() => {});
  }
  const name = 'watch-' + hash([String(session.uid), session.spaceId || '', take.id]).slice(0, 24) + '.mp4';
  const path = join(dir, name);
  const known = await verifyMedia(path, 'video').catch(() => null);
  if (known) return { path, bytes: known.size };
  const link = playback(take._playback)?._playback;
  check(link, '视频链接无效。');
  const part = join(dir, randomUUID() + '.part');
  try {
    const res = await read(link, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(180000),
    });
    check(res.status === 200 && res.body, '无法读取视频。');
    await pipeline(res.body, createWriteStream(part, { flags: 'wx', mode: 0o600 }));
    const { size } = await verifyMedia(part, 'video');
    const length = res.headers.get('content-length');
    if (length && !res.headers.has('content-encoding')) check(size === Number(length), '视频不完整。');
    await rename(part, path);
    return { path, bytes: size };
  } catch {
    throw new Error('暂时无法读取视频，请稍后重试。不要重新生成。');
  } finally {
    await unlink(part).catch(() => {});
  }
}

// A clean frame next to a cut, so that a new shot can start where a kept one
// ends. Only stored here. Uploading it is listed and confirmed like any file.
const stillFolder = () =>
  system.uploadRoots?.length ? join(system.uploadRoots[0], 'SparkProgram') : system.download;
async function saveStill(movie, a, saved, frames, dir = stillFolder()) {
  const shots = saved ?? movie.shotStarts ?? [];
  check(a.shot && a.shot <= shots.length, '还不知道这一镜的起止时间。请先在播放器打开该版，等切点识别完成后再试。');
  const last = a.still === 'last';
  const edge = last ? shots[a.shot] : shots[a.shot - 1];
  // Stay clear of the cut, because decoders may return a neighbouring frame.
  const at = last ? (edge ?? Infinity) - 0.09 : edge + 0.05;
  const options = { count: 1, plain: true, side: 2048, shots: [] };
  let picture;
  if (Number.isFinite(at)) picture = await frames(movie._playback, { ...options, start: at, end: at + 0.02 });
  else {
    const { duration: full } = await frames(movie._playback, { ...options, side: 64, start: 0, end: 0.1 });
    picture = await frames(movie._playback, { ...options, start: full - 0.09, end: full - 0.07 });
  }
  await mkdir(dir, { recursive: true });
  const name = '衔接-' + movie.id + '-第' + a.shot + '镜-' + (last ? '末帧' : '首帧') + '.jpg';
  const path = join(dir, name),
    part = join(dir, randomUUID() + '.part');
  try {
    await writeFile(part, Buffer.from(picture.jpeg, 'base64'), { flag: 'wx' });
    await rename(part, path);
  } finally {
    await unlink(part).catch(() => {});
  }
  return { path, shot: a.shot, time: picture.times[0] };
}

async function find(api, store, receipts, a) {
  check(a.taskId || a.paragraphId, '请传要查看的 taskId 或 paragraphId。');
  if (a.paragraphId) {
    const take = await lookupParagraph(api, store, {
      paragraphId: a.paragraphId,
      ...(a.taskId ? { taskId: a.taskId } : { latest: true }),
      preview: 'online',
    });
    check(take.state === 'playable', '该段落没有可查看的成片，请核对任务状态。');
    return take;
  }
  const known =
    recentPreviews(api).find((p) => p.taskId === a.taskId)?.source ??
    (await receipts?.list(api.session, (r) => r.taskId === a.taskId))?.map((r) =>
      r.scope.canvasId ? 'canvas' : 'session',
    )[0];
  const load = (source) => loadTake(api, store, { taskId: a.taskId, source });
  if (known) return load(known);
  return load('session').catch((error) => load('canvas').catch(() => Promise.reject(error)));
}

export async function watch(
  api,
  store,
  receipts,
  a,
  { frames = readFrames, film = readFilm, keep = localCopy, cache, take, stills } = {},
) {
  check(a.taskId || a.paragraphId, '请传要查看的 taskId 或 paragraphId。');
  check(a.end === undefined || a.end > (a.start ?? 0), '时间范围无效。');
  await api.verify?.();
  // Resolve the exact take locally first, so a cache hit needs no status or media request.
  let id = a.taskId;
  if (a.paragraphId) {
    const rows = await store.read(api.session, a.paragraphId);
    const record = id ? rows.find((r) => r.taskId === id) : rows[0];
    check(record, '该段落没有匹配的成片，请核对任务。');
    id = record.taskId;
  }
  const result = { id, ...(a.paragraphId ? { paragraphId: a.paragraphId } : {}) };
  const source = async () => {
    const movie = take ?? (await find(api, store, receipts, { ...a, taskId: id }));
    check(movie.id === id, '画面与指定任务不匹配。');
    return movie;
  };
  if (a.local)
    return { ...result, ...(await keep(api.session, await source())), next: '已按要求准备本机临时文件。' };
  const saved = await savedShots(store, api.session, id);
  if (a.still)
    return {
      ...result,
      ...(await saveStill(await source(), a, saved, frames, stills)),
      next: '画面已存本机，未上传。要用作衔接参考图时放进 references，并在 spark_check 的确认清单里让用户同意。',
    };
  const detail = a.shot || a.frames || a.start !== undefined || a.end !== undefined;
  check(!a.page || !detail, '连续音视频页不能与单镜或抽帧参数合用。');
  if (!detail) {
    const loadFilm = async () => film((await source())._playback);
    const movie = cache ? await cache.get(api.session, ['full-av-v1', id], loadFilm) : await loadFilm();
    await api.verify?.();
    const page = filmPage(movie, a.page);
    if (saved?.length) page.review.shotStarts = saved;
    return { ...result, ...page, duration: movie.duration, cached: movie.cached };
  }
  const load = async () => {
    const movie = await source();
    const shots = saved ?? movie.shotStarts ?? [];
    let { start, end } = a;
    if (a.shot && start === undefined && end === undefined && a.shot <= shots.length) {
      [start, end] = [shots[a.shot - 1], shots[a.shot]];
    }
    const whole = start === undefined && end === undefined && !a.frames;
    const options =
      whole && shots.length > 1 && shots.length <= most
        ? { per: Math.max(1, Math.floor(12 / shots.length)), shots }
        : { count: a.frames ?? (whole ? 9 : 6), start: start ?? 0, end, shots };
    try {
      const { jpeg, times, duration } = await frames(movie._playback, options);
      return { jpeg, times, duration, shots };
    } catch (error) {
      if (error instanceof RangeError) throw error;
      throw new Error('在线画面暂不可用，请按原任务重试 spark_watch。无需展开卡片，不下载或重新生成。');
    }
  };
  // A player often finishes automatic cut detection after the first review.
  // Reuse the overview then. A targeted shot must follow its current boundaries.
  const key = [id, a.shot ? saved : null, a.shot, a.start, a.end, a.frames];
  const sheet = cache ? await cache.get(api.session, key, load) : await load();
  await api.verify?.();
  const shots = saved ?? sheet.shots;
  if (shots.length > 1) result.shotStarts = shots;
  if (saved && JSON.stringify(saved) !== JSON.stringify(sheet.shots))
    result.warning = '切点已更新，以 shotStarts 和画面秒数为准，忽略图中旧镜号。';
  if (a.shot && a.shot > shots.length && a.start === undefined && a.end === undefined)
    result.warning = '没有该镜头的时间，已查看整段。';
  if (cache) result.cached = sheet.cached;
  return {
    ...result,
    duration: Number(sheet.duration.toFixed(2)),
    times: sheet.times,
    next: '由智能体直接读取随附画面，不让用户操作。按从左至右、从上至下的时间码核对，不含声音。保留观察供后续修改复用，用户未要求时不展示拼图或主动点评。',
    _image: sheet.jpeg,
  };
}
