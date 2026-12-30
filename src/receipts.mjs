import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstat, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { check, hash } from './domain.mjs';
import { system } from './platform.mjs';

const key = z.string().regex(/^[\w-]{1,120}$/);
const text = z.string().max(200);
// The smallest state that lets a restarted service or a compacted conversation
// find its task again. No prompt, credential, ticket, file path or URL.
const receipt = z.strictObject({
  deliveryId: z.uuid(),
  account: z.string().length(64),
  // confirmed: the paid request was about to be sent and its result is unknown.
  state: z.enum(['confirmed', 'unknown', 'submitted', 'queued', 'pending', 'running', 'ready', 'failed', 'cancelled', 'expired']),
  submittedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  scope: z.union([
    z.strictObject({ conversationId: key }),
    z.strictObject({ projectId: key, canvasId: key, canvasNodeId: key }),
  ]),
  tag: z.strictObject({ primary: text, secondary: text.optional(), primaryOnly: z.boolean().optional() }),
  isVideo: z.boolean(),
  taskId: key.optional(),
  session: text.optional(),
  project: text.optional(),
  board: text.optional(),
  paragraphId: key.optional(),
  supersedes: key.optional(),
  segmentName: text.optional(),
  model: text.optional(),
  resolution: text.optional(),
  shotCount: z.number().int().optional(),
  shotStarts: z.array(z.number()).max(120).optional(),
  references: z.array(text).max(60).optional(),
  // Shows that a canvas node still holds the submitted prompt.
  promptHash: z.string().length(64).optional(),
  // Decides which unit price applies.
  withVideo: z.boolean().optional(),
});
const name = /^receipt-([a-f0-9-]{36})\.json$/;
// Long enough to find the segments of a whole production again.
const keepFor = 180 * 24 * 3600000;
const keepAtMost = 600;

export class ReceiptStore {
  constructor(dir = system.dir) {
    this.dir = dir;
  }
  account(session) {
    return hash(['receipt', String(session.uid), session.spaceId || '']);
  }
  file(deliveryId) {
    return join(this.dir, 'receipt-' + deliveryId + '.json');
  }
  async save(record) {
    const file = this.file(record.deliveryId),
      tmp = file + '.' + randomUUID();
    try {
      await writeFile(tmp, JSON.stringify(receipt.parse(record)), { flag: 'wx', mode: 0o600 });
      await rename(tmp, file);
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }
  async #read(deliveryId) {
    try {
      const file = this.file(deliveryId);
      const info = await lstat(file);
      check(
        info.isFile() && (system.windows || (info.uid === process.getuid() && !(info.mode & 0o077))),
        '回执权限异常。',
      );
      return receipt.parse(JSON.parse(await readFile(file, 'utf8')));
    } catch {
      return null; // An unreadable receipt is never a reason to generate again.
    }
  }
  // A receipt of another account or space is reported as missing.
  async load(session, deliveryId) {
    if (!z.uuid().safeParse(deliveryId).success) return null;
    const record = await this.#read(deliveryId);
    return record?.account === this.account(session) ? record : null;
  }
  async list(session, matches = () => true) {
    const ids = (await readdir(this.dir).catch(() => [])).map((f) => name.exec(f)?.[1]).filter(Boolean);
    const records = await Promise.all(ids.map((id) => this.load(session, id)));
    return records
      .filter((r) => r && matches(r))
      .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
  }
  async prune() {
    const files = (await readdir(this.dir).catch(() => [])).filter((f) => name.test(f));
    const rows = await Promise.all(
      files.map(async (f) => ({ f, at: (await lstat(join(this.dir, f)).catch(() => null))?.mtimeMs ?? Infinity })),
    );
    rows.sort((a, b) => b.at - a.at);
    const old = rows.filter((r, i) => i >= keepAtMost || Date.now() - r.at > keepFor);
    await Promise.all(old.map((r) => unlink(join(this.dir, r.f)).catch(() => {})));
  }
}
