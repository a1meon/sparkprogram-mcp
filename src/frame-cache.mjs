import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { hash } from './domain.mjs';
import { system } from './platform.mjs';

const day = 24 * 60 * 60 * 1000;
const maxFile = 48 * 1024 * 1024;
const name = /^[a-f0-9]{64}\.json$/;
// Store only thumbnails, mono review audio and timing. Never cache playback links, prompts,
// user identifiers, auth data, tool instructions or the original video.
const sheet = z.strictObject({
  jpeg: z
    .string()
    .max(maxFile)
    .regex(/^\/9j\/[\w+/]+=*$/),
  times: z.array(z.number().nonnegative()).min(1).max(16),
  duration: z.number().positive(),
  shots: z.array(z.number().nonnegative()).max(120),
});
const movie = z
  .strictObject({
    times: z.array(z.number().nonnegative()).min(1).max(12000),
    tiles: z
      .array(
        z
          .string()
          .max(4 * 1024 * 1024)
          .regex(/^\/9j\/[\w+/]+=*$/),
      )
      .min(1)
      .max(188),
    pcm: z
      .string()
      .min(4)
      .max(8 * 1024 * 1024)
      .regex(/^[\w+/]+=*$/)
      .optional(),
    duration: z.number().positive().max(185),
  })
  .refine(
    (x) =>
      x.tiles.length === Math.ceil(x.times.length / 64) &&
      x.times.every((t, i) => t <= x.duration && (!i || t >= x.times[i - 1])),
  );
const media = z.union([sheet, movie]);
const safe = (info) => system.windows || (info.uid === process.getuid() && !(info.mode & 0o077));

export class FrameCache {
  #pending = new Map();
  #active = 0;
  #queue = [];
  constructor(dir = join(system.dir, 'watch-frames')) {
    this.dir = dir;
  }
  async #folder() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const info = await lstat(this.dir);
    return info.isDirectory() && safe(info);
  }
  async #load(file) {
    const info = await lstat(file);
    if (!info.isFile() || !safe(info) || info.size > maxFile) return;
    if (Date.now() - info.mtimeMs >= day) {
      await unlink(file).catch(() => {});
      return;
    }
    return media.parse(JSON.parse(await readFile(file, 'utf8')));
  }
  async #prune() {
    const entries = [];
    for (const f of await readdir(this.dir)) {
      if (!name.test(f)) continue;
      const file = join(this.dir, f);
      const info = await lstat(file).catch(() => null);
      if (info?.isFile() && safe(info)) entries.push({ file, time: info.mtimeMs, size: info.size });
    }
    let bytes = 0;
    for (const [i, entry] of entries.sort((a, b) => b.time - a.time).entries()) {
      bytes += entry.size;
      if (i >= 48 || bytes > 128 * 1024 * 1024 || Date.now() - entry.time >= day)
        await unlink(entry.file).catch(() => {});
    }
  }
  async #save(file, value) {
    const data = JSON.stringify(media.parse(value));
    if (Buffer.byteLength(data) > maxFile) return;
    const tmp = join(this.dir, randomUUID() + '.part');
    try {
      await writeFile(tmp, data, { mode: 0o600, flag: 'wx' });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
    await this.#prune();
  }
  async #run(key, load) {
    const file = join(this.dir, key + '.json');
    const disk = await this.#folder().catch(() => false);
    const saved = disk && (await this.#load(file).catch(() => null));
    if (saved) return { ...saved, cached: true };
    // Serialize memory-intensive decoders, without queuing status checks or playback.
    if (this.#active >= 1) await new Promise((resolve) => this.#queue.push(resolve));
    else this.#active++;
    try {
      const data = await load();
      if (disk) await this.#save(file, data).catch(() => {});
      return { ...data, cached: false };
    } finally {
      const next = this.#queue.shift();
      if (next) next();
      else this.#active--;
    }
  }
  get(session, identity, load) {
    const key = hash(['frames-v1', String(session.uid), session.spaceId || '', identity]);
    const pending = this.#pending.get(key);
    if (pending) return pending;
    const request = this.#run(key, load).finally(() => this.#pending.delete(key));
    this.#pending.set(key, request);
    return request;
  }
}
