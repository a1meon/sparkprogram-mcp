import { readFileSync } from 'node:fs';
import { mediaOrigin, playback, noPlayback } from './playback.mjs';
import { clipLabel, exportMarks, detectCuts, mountShots, selectedClips } from './shot-controls.mjs';
import { mountTrim } from './trim.mjs';
import { mountOpinions } from './opinions.mjs';
import { mountDesk } from './desk.mjs';

// Use a fresh URI so clients don't reuse a cached, non-interactive receipt.
const uri = 'ui://sparkprogram/player-v7.html';
const mimeType = 'text/html;profile=mcp-app';
const _meta = { ui: { csp: { resourceDomains: [mediaOrigin] } } };
export const playerTools = [
  'spark_submit',
  'spark_replay',
  'spark_task',
  'spark_canvas_node',
  'spark_paragraph',
];
export const playerMeta = { ui: { resourceUri: uri } };
export const showFirst =
  '只在原对话立即展示。不要先下载、抽帧、转码或分析画面，等用户提出修改意见后再看画面。禁止转发。';

export function supportsPlayer(capabilities) {
  const formats = capabilities?.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes;
  return Array.isArray(formats) && formats.includes(mimeType);
}

export function playerDocument() {
  // MCP Apps loads one self-contained resource under a restrictive CSP.
  return readFileSync(new URL('./player.html', import.meta.url), 'utf8').replace('/* SHOT_CONTROLS */', () =>
    [clipLabel, exportMarks, selectedClips, detectCuts, mountTrim, mountShots, mountOpinions, mountDesk]
      .map(String)
      .join('\n'),
  );
}
export function registerPlayer(server) {
  const text = playerDocument();
  // Historical chat cards can request the URI that was advertised at creation.
  const resources = [
    uri,
    'ui://sparkprogram/player-v6.html',
    'ui://sparkprogram/player-v5.html',
    'ui://sparkprogram/player-v4.html',
    'ui://sparkprogram/player-v3.html',
    'ui://sparkprogram/player-v2.html',
    'ui://sparkprogram/player.html',
  ];
  for (const [i, address] of resources.entries()) {
    server.registerResource(
      i ? 'SparkAI 视频（兼容 v' + (resources.length - i) + '）' : 'SparkAI 视频',
      address,
      { mimeType, _meta },
      async () => ({
        contents: [{ uri: address, mimeType, text, _meta }],
      }),
    );
  }
}

export function renderPlayer(result, source, { capabilities } = {}) {
  const video = playback(source);
  if (!video) {
    Object.assign(result, noPlayback());
    return;
  }
  if (supportsPlayer(capabilities)) {
    result.display = 'inline';
    result.next = '视频已交给对话播放器。' + showFirst;
    return { 'sparkprogram/video': video._playback };
  }
  result.display = 'unavailable';
  result.next =
    '视频已生成，当前客户端不支持内嵌播放。告知用户可在支持的客户端中播放，或按需保存视频。不要自动下载或转发。';
}
