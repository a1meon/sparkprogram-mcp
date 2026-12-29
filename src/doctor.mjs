import { system, version } from './platform.mjs';
import { pathToFileURL } from 'node:url';
import { inbox, roots, downloadDir } from './domain.mjs';
import { tools } from './tools.mjs';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
export function health() {
  return {
    version,
    platform: process.platform,
    os: system.name,
    supported: system.supported,
    architecture: process.arch,
    node: process.version,
    tools: Object.keys(tools).length,
    defaultMode: 'api',
    supportedModes: ['api'],
    apiSessionPresent: existsSync(join(system.dir, 'api-session.json')),
    browserRequired: false,
    inbox,
    roots,
    downloadDir,
    transport: 'stdio',
    site: 'https://ai.sparkprogram.cn',
    policy:
      '生成必须打标签，按剧本识别，同段修改沿用已确定的标签，不确定才问。每次提交仍需单独确认消耗额度。',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(health(), null, 2));
