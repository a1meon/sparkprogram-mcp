import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, rm, copyFile, writeFile, stat } from 'node:fs/promises';
import { constants, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { playback } from './playback.mjs';
import { join } from 'node:path';
import { check, downloadDir } from './domain.mjs';
import { isLocalPath } from './platform.mjs';
import { selectedClips } from './shot-controls.mjs';

const execute = promisify(execFile);
// Only a fresh, verified video URL can be staged. Never pass it to FFmpeg.
export async function stageVideo(url, dir, read = fetch) {
  const source = playback(url);
  check(source, '视频链接不可用。');
  const res = await read(source._playback, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(180000),
  });
  check(res.ok && res.body, '视频暂时不可用。');
  const path = join(dir, randomUUID() + '.mp4');
  await pipeline(res.body, createWriteStream(path, { flags: 'wx', mode: 0o600 }));
  return path;
}
const run = (exe, args, cwd) =>
  execute(exe, ['-hide_banner', '-nostdin', ...args], {
    cwd,
    windowsHide: true,
    timeout: 300000,
    maxBuffer: 2 * 1024 * 1024,
  });
export async function encoder() {
  const candidates = process.env.SPARK_FFMPEG
    ? [process.env.SPARK_FFMPEG]
    : [
        'ffmpeg',
        ...(process.platform === 'darwin'
          ? [
              '/opt/homebrew/bin/ffmpeg',
              '/usr/local/bin/ffmpeg',
              '/Applications/VideoFusion-macOS.app/Contents/Resources/ffmpeg',
            ]
          : []),
      ];
  for (const exe of candidates) {
    if (exe !== 'ffmpeg' && !isLocalPath(exe)) continue;
    try {
      const { stdout } = await run(exe, ['-encoders']);
      if (/\blibx264\b/.test(stdout))
        return { exe, codec: ['-c:v', 'libx264', '-crf', '18', '-preset', 'veryfast'] };
      if (/\bh264_videotoolbox\b/.test(stdout))
        return { exe, codec: ['-c:v', 'h264_videotoolbox', '-allow_sw', '1', '-q:v', '70'] };
    } catch {}
  }
  throw new Error('导出需要带 H.264 编码的 FFmpeg。请安装后重新加载 MCP。');
}
const input = ['-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm'];
export async function probe(exe, file) {
  // FFmpeg prints the stream summary before the expected "no output" exit.
  const log = await run(exe, [...input, '-i', file]).then(
    (r) => r.stderr,
    (e) => e.stderr || '',
  );
  const duration = log.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  const size = log.match(/Video:[^\r\n]*?\b(\d{2,5})x(\d{2,5})\b/);
  check(size && duration, '无法识别选片的画幅或时长。');
  const width = Number(size[1]),
    height = Number(size[2]);
  check(width * height <= 4096 * 4096, '源视频尺寸过大。');
  return {
    file,
    width: width - (width % 2),
    height: height - (height % 2),
    duration: Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]),
    audio: /Stream #.*Audio:/.test(log),
  };
}
export function approved(items) {
  const selected = selectedClips(items);
  check(selected.length > 0, '请先采用整片或镜头。');
  return selected;
}
async function batch(enc, clips, work, name, { width, height }) {
  const args = [],
    filters = [],
    pairs = [];
  for (const [i, { start, end, media }] of clips.entries()) {
    check(end <= media.duration + 0.1 && start < media.duration, '选片范围已超出原视频，请重新核对切点。');
    const len = (end - start).toFixed(4);
    args.push(...input, '-ss', String(start), '-t', len, '-i', media.file);
    filters.push(
      '[' +
        i +
        ':v:0]setpts=PTS-STARTPTS,fps=30,scale=' +
        width +
        ':' +
        height +
        ':force_original_aspect_ratio=decrease:force_divisible_by=2,pad=' +
        width +
        ':' +
        height +
        ':(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p,tpad=stop_mode=clone:stop_duration=0.1,trim=duration=' +
        len +
        '[v' +
        i +
        ']',
    );
    const audio = media.audio
      ? '[' + i + ':a:0]aresample=48000,aformat=channel_layouts=stereo,apad'
      : 'anullsrc=r=48000:cl=stereo';
    filters.push(audio + ',atrim=duration=' + len + ',asetpts=PTS-STARTPTS[a' + i + ']');
    pairs.push('[v' + i + '][a' + i + ']');
  }
  filters.push(pairs.join('') + 'concat=n=' + clips.length + ':v=1:a=1[v][a]');
  await run(
    enc.exe,
    [
      '-loglevel',
      'error',
      ...args,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[v]',
      '-map',
      '[a]',
      ...enc.codec,
      '-c:a',
      'aac',
      '-b:a',
      '192k',
      '-movflags',
      '+faststart',
      '-n',
      name,
    ],
    work,
  );
}

// Only generated local filenames enter the concat manifest. No user paths,
// remote URLs, identifiers, notes or shell command strings reach FFmpeg.
export async function exportCuts(items, { source, dir = downloadDir, enc, progress = () => {} }) {
  const selected = approved(items);
  check(isLocalPath(dir), '下载目录必须为本地绝对路径。');
  enc ??= await encoder();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const work = await mkdtemp(join(dir, '.spark-edit-'));
  try {
    const sources = new Map(),
      clips = [];
    for (const item of selected) {
      if (!sources.has(item.taskId)) {
        progress('正在读取素材 ' + (sources.size + 1));
        const path = await source(item, work);
        sources.set(item.taskId, await probe(enc.exe, path));
      }
      const media = sources.get(item.taskId);
      if (item.shot === 'whole') {
        check(item.start === 0 && Math.abs(item.end - media.duration) <= 0.1, '整片时长已变化，请重新核对。');
        clips.push({ ...item, media, end: media.duration });
      } else clips.push({ ...item, media });
    }
    const parts = [];
    for (let i = 0; i < clips.length; i += 6) {
      const name = 'part-' + i + '.mp4';
      progress('正在拼接 ' + Math.min(i + 6, clips.length) + ' / ' + clips.length);
      await batch(enc, clips.slice(i, i + 6), work, name, clips[0].media);
      parts.push(name);
    }
    if (parts.length > 1) {
      await writeFile(join(work, 'clips.txt'), parts.map((p) => 'file ' + p).join('\n'));
      await run(
        enc.exe,
        [
          '-loglevel',
          'error',
          '-protocol_whitelist',
          'file',
          '-f',
          'concat',
          '-safe',
          '1',
          '-i',
          'clips.txt',
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          '-n',
          'edit.mp4',
        ],
        work,
      );
    }
    const local = join(work, parts.length === 1 ? parts[0] : 'edit.mp4');
    const path = join(dir, 'SparkAI-' + randomUUID() + '.mp4');
    const info = await probe(enc.exe, local);
    check(info.duration > 0 && info.audio, '视频校验未通过，未保存。');
    const bytes = (await stat(local)).size;
    await copyFile(local, path, constants.COPYFILE_EXCL);
    return { path, bytes, count: clips.length, duration: info.duration };
  } finally {
    await rm(work, { recursive: true, force: true, maxRetries: 3 });
  }
}
