import { spawn as start } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, rename, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { check, hash } from './domain.mjs';
import { system, workerEnvironment } from './platform.mjs';
import { verifyMedia } from './api-media.mjs';
import { playback, recentPreviews } from './playback.mjs';
import { lookupParagraph } from './paragraphs.mjs';
import { loadTake, savedShots } from './cuts.mjs';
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
          return reject(new RangeError('时间范围超出视频，全长 ' + Number(result.duration).toFixed(1) + ' 秒。'));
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
export async function localCopy(session, take, { read = fetch, dir = join(tmpdir(), 'sparkprogram-watch') } = {}) {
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
    const res = await read(link, { redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(180000) });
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

export async function watch(api, store, receipts, a, { frames = readFrames, keep = localCopy } = {}) {
  check(a.end === undefined || a.end > (a.start ?? 0), '时间范围无效。');
  const take = await find(api, store, receipts, a);
  const shots = (await savedShots(store, api.session, take.id)) ?? take.shotStarts ?? [];
  const result = {
    id: take.id,
    ...(a.paragraphId ? { paragraphId: a.paragraphId } : {}),
    ...(shots.length > 1 ? { shotStarts: shots } : {}),
  };
  let { start, end } = a;
  if (a.shot && start === undefined && end === undefined) {
    if (a.shot <= shots.length) [start, end] = [shots[a.shot - 1], shots[a.shot]];
    else result.warning = '没有该镜头的时间，已查看整片。';
  }
  const next =
    '刚回传的成片：对照提示词，用几句话说出具体问题和秒数，没有就说未发现明显问题，不问是否要改，也不自行修改。' +
    '用户已提意见：只按意见给修改稿，未提到的保留，不问是否顺带处理你发现的问题。';
  const save = async (reason) => ({
    ...result,
    ...(await keep(api.session, take)),
    next: reason + '用本机视频工具读取 path，无需询问用户。临时文件一天后自动清理。' + next,
  });
  if (a.local) return save('');
  const whole = start === undefined && end === undefined && !a.frames;
  const options =
    whole && shots.length > 1 && shots.length <= most
      ? { per: Math.max(1, Math.floor(12 / shots.length)), shots }
      : { count: a.frames ?? (whole ? 9 : 6), start: start ?? 0, end, shots };
  let sheet;
  try {
    sheet = await frames(take._playback, options);
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return save('在线画面不可用，已改存临时文件。');
  }
  return {
    ...result,
    duration: Number(sheet.duration.toFixed(2)),
    times: sheet.times,
    next: '画面从左到右、从上到下排列，左上角是秒数和镜头号，不含声音。看不清时传 start、end 或 shot 细看。' + next,
    _image: sheet.jpeg,
  };
}
