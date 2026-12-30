// A short real film with sound and hard cuts, made by the bundled decoder.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
let made;
export const shots = [0, 1.5, 3];
export const filmSeconds = 4.5;
export function film() {
  return (made ??= build());
}
async function build() {
  const before = globalThis.self;
  globalThis.self = { location: { href: 'file:///ffmpeg-core.js' } };
  try {
    const core = await require('@ffmpeg/core')({ wasmBinary: readFileSync(require.resolve('@ffmpeg/core/wasm')) });
    const size = 's=320x180:r=24:d=1.5';
    const picture = `color=red:${size}[a];testsrc=${size}[b];color=blue:${size}[c];[a][b][c]concat=n=3:v=1`;
    const code = core.exec(
      ...['-loglevel', 'error', '-f', 'lavfi', '-i', picture, '-f', 'lavfi', '-i', 'sine=frequency=450:duration=' + filmSeconds],
      ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '12', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '/film.mp4'],
    );
    if (code) throw new Error('could not make the test film');
    return Buffer.from(core.FS.readFile('/film.mp4'));
  } finally {
    if (before === undefined) delete globalThis.self;
    else globalThis.self = before;
  }
}
