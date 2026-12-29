// One isolated worker per film. The decoder only sees a fixed file in WASM
// memory. It never receives a URL, credentials, a host path or user options.
import { parentPort, workerData } from 'node:worker_threads';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
globalThis.self = { location: { href: 'file:///ffmpeg-core.js' } };
const core = require('@ffmpeg/core');
const wasmBinary = readFileSync(require.resolve('@ffmpeg/core/wasm'));
const input = ['-protocol_whitelist', 'file', '-f', 'mov', '-i', '/film.mp4'];
async function open() {
  const f = await core({ wasmBinary });
  f.FS.writeFile('/film.mp4', workerData);
  return f;
}
async function probe() {
  const f = await open();
  // This build does not return the ffprobe status reliably. Require parseable output.
  f.ffprobe(
    '-v',
    'error',
    '-of',
    'json',
    '-show_entries',
    'stream=codec_type,width,height,duration,nb_frames:stream_side_data=rotation:format=duration',
    '-o',
    '/info.json',
    ...input,
  );
  const { streams, format } = JSON.parse(f.FS.readFile('/info.json', { encoding: 'utf8' }));
  const video = streams.find((s) => s.codec_type === 'video');
  const audio = streams.find((s) => s.codec_type === 'audio');
  const duration = Number(format.duration);
  const count = Number(video.nb_frames);
  if (!(
    duration > 0 &&
    duration <= 185 &&
    count > 0 &&
    count <= 12000 &&
    video.width * video.height <= 4096 * 2160
  ))
    throw Error();
  const rotate = video.side_data_list?.some((s) => Math.abs(s.rotation) === 90);
  const ratio = rotate ? video.height / video.width : video.width / video.height;
  const width = 2 * Math.max(1, Math.round(96 * Math.min(1, ratio)));
  const height = 2 * Math.max(1, Math.round(96 * Math.min(1, 1 / ratio)));
  return { width, height, duration, count, audio };
}
async function run() {
  const { width, height, duration, count, audio } = await probe();
  const f = await open(),
    times = [];
  f.setLogger(({ message }) => {
    const match = /^\[Parsed_showinfo_\d+ .*?\bn:\s*\d+.*?pts_time:([\d.e+-]+)/.exec(message);
    if (match) times.push(Number(match[1]));
  });
  // No fps filter. showinfo captures actual display timestamps (also for VFR).
  // Force standard MJPEG tables because the optimized encoder can stall in WASM.
  const sound = audio
    ? ['-map', '0:a:0', '-af', 'aresample=16000:async=1:first_pts=0', '-ac', '1', '-f', 's16le', '/audio.raw']
    : [];
  const status = f.exec(
    '-hide_banner',
    '-nostats',
    '-xerror',
    ...input,
    '-map',
    '0:v:0',
    '-vf',
    'scale=' + width + ':' + height + ':flags=fast_bilinear,setsar=1,showinfo,tile=8x8',
    '-vsync',
    '0',
    '-q:v',
    '4',
    '-huffman',
    'default',
    '/grid-%d.jpg',
    ...sound,
  );
  if (
    status !== 0 ||
    times.length !== count ||
    times.some((t, i) => !Number.isFinite(t) || t < 0 || t > duration || t < times[i - 1])
  )
    throw Error();
  const tiles = Array.from({ length: Math.ceil(count / 64) }, (_, i) =>
    Buffer.from(f.FS.readFile('/grid-' + (i + 1) + '.jpg')).toString('base64'),
  );
  let pcm;
  if (audio) {
    const samples = Buffer.from(f.FS.readFile('/audio.raw'));
    if (!samples.length || samples.length / 32000 + 0.08 < Number(audio.duration)) throw Error();
    pcm = samples.toString('base64');
  }
  return { duration, times, tiles, ...(pcm ? { pcm } : {}) };
}
try {
  parentPort.postMessage(await run());
} catch {
  parentPort.postMessage(null);
}
