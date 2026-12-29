import { objectKey } from './api-media.mjs';
import { pollTask, taskState } from './api-history.mjs';

const bucket = 'xh-sparkprogram',
  region = 'oss-cn-hangzhou';
export const mediaOrigin = 'https://' + bucket + '.' + region + '.aliyuncs.com';
const storageKey = (s) => objectKey(s, bucket, region);

// Accept the website's scoped GET only. Do not sign arbitrary keys, forward STS
// credentials, guess a URL from an object key, or accept a URL in tool arguments.
export function playback(source, ...expected) {
  try {
    const url = new URL(source);
    const query = url.searchParams;
    const expires = Number(query.get('Expires')) * 1000;
    if (
      url.origin !== mediaOrigin ||
      url.hash ||
      url.username ||
      url.password ||
      !query.get('Signature') ||
      !query.get('OSSAccessKeyId') ||
      !Number.isSafeInteger(expires) ||
      expires <= Date.now() + 30000 ||
      [...query.keys()].some(
        (k) => !['Signature', 'Expires', 'OSSAccessKeyId'].includes(k) || query.getAll(k).length !== 1,
      )
    )
      return null;
    const key = storageKey(url.href);
    if (expected.some((v) => v && storageKey(v) !== key)) return null;
    // Internal worker field. The server removes it before building model-visible content.
    return { state: 'playable', _playback: url.href, expiresAt: new Date(expires).toISOString() };
  } catch {
    return null;
  }
}

export function noPlayback() {
  return {
    state: 'no_preview',
    next: '未取得与原视频匹配的有效播放地址。请在原任务查看或稍后刷新播放链接，不要重新生成或自动下载。',
  };
}

export function taskPlayback(row, canvasKey) {
  return playback(
    row.videoPlayUrl || row.result?.url,
    row.ossVideoObjectKey,
    row.videoOssObjectKey,
    canvasKey,
  );
}

export async function previewTask(api, task, canvasKey) {
  let ready = taskPlayback(task, canvasKey);
  // Canvas status sometimes returns only a key. Request the original video
  // task's playback URL once and require it to refer to that same result.
  if (!ready && canvasKey && task.taskId) {
    try {
      const original = await pollTask(api, task.taskId);
      if (taskState(original.status) === 'ready') ready = taskPlayback(original, canvasKey);
    } catch {
      // A missing optional preview must not lose a successful submission receipt.
    }
  }
  return { id: task.taskId, ...(ready ?? noPlayback()) };
}

export async function previewElement(container, expectedHash) {
  const sources = await container
    .locator('video')
    .evaluateAll((els) =>
      els.map((v) => v.currentSrc || v.getAttribute('src') || v.querySelector('source')?.src),
    );
  if (sources.length !== 1 || (expectedHash && !expectedHash(sources[0]))) return noPlayback();
  return playback(sources[0]) ?? noPlayback();
}
