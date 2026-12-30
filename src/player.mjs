import { readFileSync } from 'node:fs';
import { mediaOrigin, playback, noPlayback } from './playback.mjs';
import { clipLabel, detectCuts, mountShots, selectedClips } from './shot-controls.mjs';
import { cutFinder, frameDistance } from './exact.mjs';
import { mountTrim } from './trim.mjs';
import { arrangeFilm, aroundShot, filmMarks } from './film-order.mjs';
import { mountOpinions } from './opinions.mjs';
import { mountRetake } from './retake-panel.mjs';
import { mountDesk } from './desk.mjs';

// Use a fresh URI so clients don't reuse a cached, non-interactive receipt.
const uri = 'ui://sparkprogram/player-v18.html';
const mimeType = 'text/html;profile=mcp-app';
const _meta = { ui: { csp: { resourceDomains: [mediaOrigin] } } };
export const playerTools = [
  'spark_submit',
  'spark_replay',
  'spark_task',
  'spark_asset',
  'spark_canvas_node',
  'spark_paragraph',
];
export const playerMeta = { ui: { resourceUri: uri } };
export const showFirst =
  '仅用 SparkProgram 专属播放器在原对话立即展示。禁止使用普通播放器、文件链接或下载来代替。禁止转发。';

export function supportsPlayer(capabilities) {
  const formats = capabilities?.extensions?.['io.modelcontextprotocol/ui']?.mimeTypes;
  return Array.isArray(formats) && formats.includes(mimeType);
}

export function playerDocument() {
  // MCP Apps loads one self-contained resource under a restrictive CSP.
  return readFileSync(new URL('./player.html', import.meta.url), 'utf8').replace('/* SHOT_CONTROLS */', () =>
    [clipLabel, selectedClips, arrangeFilm, aroundShot, filmMarks, frameDistance, cutFinder, detectCuts, mountTrim, mountShots, mountOpinions, mountRetake, mountDesk]
      .map(String)
      .join('\n'),
  );
}
export function registerPlayer(server) {
  const text = playerDocument();
  // Historical chat cards can request the URI that was advertised at creation.
  const resources = [
    uri,
    'ui://sparkprogram/player-v17.html',
    'ui://sparkprogram/player-v16.html',
    'ui://sparkprogram/player-v15.html',
    'ui://sparkprogram/player-v14.html',
    'ui://sparkprogram/player-v13.html',
    'ui://sparkprogram/player-v12.html',
    'ui://sparkprogram/player-v11.html',
    'ui://sparkprogram/player-v10.html',
    'ui://sparkprogram/player-v9.html',
    'ui://sparkprogram/player-v8.html',
    'ui://sparkprogram/player-v7.html',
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
    '视频已生成，当前客户端未声明支持 SparkProgram 专属播放器。请保留原任务，在支持 MCP Apps 的客户端重播。禁止改用普通播放器、下载、发送文件链接或重新生成。';
}
