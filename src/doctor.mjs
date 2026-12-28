import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { userDir, inbox, roots, downloadDir } from './domain.mjs';
import { tools } from './tools.mjs';
export function health() {
  return {
    version: '0.1.0',
    node: process.version,
    tools: Object.keys(tools).length,
    chromeInstalled: existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'),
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
