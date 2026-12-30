import { randomUUID } from 'node:crypto';
import { extname, join } from 'node:path';
import { createWriteStream } from 'node:fs';
import { mkdir, stat, unlink, link, copyFile, open } from 'node:fs/promises';
import { constants } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { check, downloadDir } from './domain.mjs';
import { isLocalPath } from './platform.mjs';
import { id } from './http.mjs';

export const kinds = { 图片: 'image', 视频: 'video', 音频: 'audio' };
// Only use identifiers returned by the selected SparkAI resource. Never accept a URL from MCP input.
export function objectKey(source, bucket, region) {
  let key = String(source || '').trim();
  if (/^https?:/i.test(key)) {
    const url = new URL(key);
    check(
      url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        url.host === bucket + '.' + region + '.aliyuncs.com',
      '媒体地址与当前 SparkAI 存储地址不匹配，已停止。',
    );
    key = decodeURIComponent(url.pathname.slice(1));
  }
  check(
    key && !/[\\\x00-\x1f?#:]/.test(key) && !key.split('/').some((x) => ['', '.', '..'].includes(x)),
    '作品存储路径不可用。',
  );
  return key;
}
async function storage(api) {
  const [s, { default: OSS }] = await Promise.all([api.get('/sys/v1/oss/sts'), import('ali-oss')]);
  const bucket = s.Bucket || 'xh-sparkprogram',
    region = s.Region || 'oss-cn-hangzhou';
  check(
    /^[a-z0-9-]{3,63}$/.test(bucket) &&
      /^oss-[a-z0-9-]+$/.test(region) &&
      s.AccessKeyId &&
      s.AccessKeySecret &&
      s.SecurityToken,
    '存储授权不可用。',
  );
  const store = new OSS({
    bucket,
    region,
    secure: true,
    authorizationV4: true,
    accessKeyId: s.AccessKeyId,
    accessKeySecret: s.AccessKeySecret,
    stsToken: s.SecurityToken,
    timeout: 120000,
  });
  return { store, bucket, region };
}
export async function upload(api, files, connect = storage) {
  if (!files.length) return [];
  const { store } = await connect(api);
  const { spaceId, uid } = api.session;
  const result = [];
  const small = (file) => file.bytes < 5 * 1024 * 1024;
  const send = async (file) => {
    const kind = kinds[file.kind];
    const key = [
      'users',
      id(spaceId || 'unknown'),
      id(uid),
      kind,
      randomUUID() + extname(file.path).toLowerCase(),
    ].join('/');
    if (small(file)) await store.put(key, file.path);
    else await store.multipartUpload(key, file.path, { parallel: 3, partSize: 2 * 1024 * 1024 });
    return { kind, url: key };
  };
  for (let start = 0; start < files.length;) {
    // Multipart already uses three sockets. Small objects share that budget.
    let end = start + 1;
    if (small(files[start])) while (end < files.length && end - start < 3 && small(files[end])) end++;
    const batch = files.slice(start, end);
    const settled = await Promise.allSettled(batch.map(send));
    const failed = [];
    for (const [i, item] of settled.entries()) {
      if (item.status === 'fulfilled') result.push(item.value);
      else failed.push(batch[i].label);
    }
    if (failed.length) {
      throw new Error(
        '素材 ' +
          failed.join('、') +
          ' 上传未确认，已成功 ' +
          result.length +
          ' 个，未提交生成。不要自动重传。',
      );
    }
    start = end;
  }
  return result;
}

// Small pictures of files that an earlier task used, for the card only. The
// storage makes them, and they travel as data, never as a signed address.
export async function thumbnails(api, files, connect = storage) {
  if (!files.some((f) => f.key && f.kind !== '音频')) return [];
  const { store } = await connect(api);
  const small = { 图片: 'image/resize,m_lfit,w_160/format,jpg', 视频: 'video/snapshot,t_0,f_jpg,w_160,m_fast' };
  return Promise.all(
    files.slice(0, 36).map(async ({ key, kind }) => {
      if (!key || !small[kind]) return;
      try {
        const { content } = await store.get(key, { process: small[kind], timeout: 8000 });
        const type = { ffd8: 'jpeg', '8950': 'png' }[Buffer.from(content).subarray(0, 2).toString('hex')];
        if (type && content.length < 120000) return 'data:image/' + type + ';base64,' + Buffer.from(content).toString('base64');
      } catch {
        // The name is shown instead.
      }
    }),
  );
}
// Keys that are certainly gone. Any other failure says nothing about the file.
export async function missing(api, keys, connect = storage) {
  const { store } = await connect(api);
  const found = await Promise.all(
    keys.map((key) => store.head(key).then(() => false, (e) => e.status === 404 || e.code === 'NoSuchKey')),
  );
  return keys.filter((_, i) => found[i]);
}

export async function verifyMedia(file, kind) {
  const info = await stat(file);
  check(info.size > 0, '文件为空。');
  if (kind === 'video') {
    const handle = await open(file, 'r');
    try {
      const buf = Buffer.alloc(16);
      await handle.read(buf, 0, 16, 0);
      check(
        /^(....ftyp|....moov|....mdat|\x1aE\xdf\xa3)/s.test(buf.toString('latin1')),
        '视频文件头不正确。',
      );
    } finally {
      await handle.close();
    }
  }
  return info;
}

export async function saveMedia(api, source, label, kind = 'video') {
  check(isLocalPath(downloadDir), '下载目录必须为本机绝对路径。');
  check(source, '没有可下载的成片。');
  const { store, bucket, region } = await storage(api);
  let key;
  try {
    key = objectKey(source, bucket, region);
  } catch {
    throw new Error('未识别的媒体来源，未下载。');
  }
  const ext = extname(key).toLowerCase();
  const suffix = /^\.(mp4|mov|webm|m4v|png|jpg|jpeg|gif|webp|wav|mp3)$/.test(ext)
    ? ext
    : { image: '.png', audio: '.wav', video: '.mp4' }[kind] || '.bin';
  const name = label.replace(/[^a-z0-9_-]/gi, '_') + '-' + randomUUID();
  await mkdir(downloadDir, { recursive: true, mode: 0o700 });
  const dest = join(downloadDir, name + suffix),
    temp = join(downloadDir, '.' + name + '.part');
  try {
    const { stream } = await store.getStream(key);
    await pipeline(stream, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    const info = await verifyMedia(temp, kind);
    try {
      await link(temp, dest);
    } catch (e) {
      if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM', 'EXDEV', 'ENOSYS', 'EINVAL'].includes(e.code)) throw e;
      await copyFile(temp, dest, constants.COPYFILE_EXCL);
    }
    return { path: dest, bytes: info.size };
  } catch {
    throw new Error('媒体下载未完成，请检查权限、有效期和下载目录。不要重复生成。');
  } finally {
    await unlink(temp).catch(() => {});
  }
}
