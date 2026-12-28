import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { system } from './platform.mjs';
import { mediaOrigin, playback, noPlayback } from './playback.mjs';

const uri = 'ui://sparkprogram/player.html';
const mimeType = 'text/html;profile=mcp-app';
const _meta = { ui: { csp: { resourceDomains: [mediaOrigin] } } };
export const playerTools = ['spark_submit', 'spark_delivery', 'spark_task', 'spark_canvas_node'];
export const playerMeta = { ui: { resourceUri: uri } };
export const showFirst =
  '只在原对话立即展示。不要先下载、抽帧、转码或分析画面，等用户提出修改意见后再看画面。禁止转发。';

export function supportsPlayer(capabilities) {
  const formats = capabilities?.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes;
  return Array.isArray(formats) && formats.includes(mimeType);
}

export function registerPlayer(server) {
  const text = readFileSync(new URL('./player.html', import.meta.url), 'utf8');
  server.registerResource('SparkAI 视频', uri, { mimeType, _meta }, async () => ({
    contents: [{ uri, mimeType, text, _meta }],
  }));
}

// A file link is only needed on hosts without an inline view. The private
// directory is created and checked by callWorker. Never write video bytes here.
function localPlayer(url, expiresAt, dir) {
  const expiry = Date.parse(expiresAt);
  const path = join(dir, 'player-' + expiry + '-' + randomUUID() + '.html');
  const src = url.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
  const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; media-src ${mediaOrigin}; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
    <title>SparkAI · 在线播放</title>
    <style>body{margin:0;background:#101114;color:#ddd;display:grid;min-height:100svh;place-content:center;font:14px system-ui}video{width:min(100vw,1200px);max-height:88svh;background:black}p{text-align:center}</style>
    <video src="${src}" controls playsinline autoplay muted loop controlslist="nodownload"></video>
    <p>有效至 ${new Date(expiry).toLocaleString('zh-CN')}。到期后回到原对话说“刷新播放链接”。</p></html>`;
  writeFileSync(path, html, { flag: 'wx', mode: 0o600 });
  for (const file of readdirSync(dir)) {
    const stale = /^player-(\d+)-[a-f0-9-]{36}\.html$/.exec(file);
    if (stale && Number(stale[1]) <= Date.now()) {
      try {
        unlinkSync(join(dir, file));
      } catch {
        /* Already removed or in use. */
      }
    }
  }
  return {
    path,
    uri: pathToFileURL(path).href,
    mimeType: 'text/html',
    display: 'page',
    next: '请直接给出“在线播放”的本机播放页链接，不要读取或粘贴页面内容。' + showFirst,
  };
}

export function renderPlayer(result, source, { capabilities, page = false, dir = system.dir } = {}) {
  const video = playback(source);
  if (!video) {
    Object.assign(result, noPlayback());
    return;
  }
  if (!page && supportsPlayer(capabilities)) {
    result.display = 'inline';
    result.next = '视频已交给对话播放器。' + showFirst;
    return { 'sparkprogram/video': video._playback };
  }
  try {
    Object.assign(result, localPlayer(video._playback, video.expiresAt, dir));
  } catch {
    Object.assign(result, noPlayback(), {
      next: '视频已生成，但未能写入本机播放页。请核对目录权限后刷新，禁止重新提交。',
    });
  }
}
