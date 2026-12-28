import { system, version } from './platform.mjs';
import { pathToFileURL } from 'node:url';
import { userDir, inbox, roots, downloadDir } from './domain.mjs';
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
    apiSessionPresent: existsSync(join(system.dir, 'api-session.json')),
    browserRequired: false,
    chromeInstalled: Boolean(system.chrome),
    chromePath: system.chrome || null,
    userDir,
    inbox,
    roots,
    downloadDir,
    transport: 'stdio',
    site: 'https://ai.sparkprogram.cn',
    browserChecked: false,
    policy: '每次生成都需用户明确指定项目标签并二次确认消耗额度，不能自动套用历史标签。',
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(health(), null, 2));
