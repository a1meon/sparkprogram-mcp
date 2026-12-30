import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerEnvironment } from './platform.mjs';

const feed = 'https://persistent.oaistatic.com/codex-app-prod/';
const store = 'ms-windows-store://pdp/?productid=9PLM9XGG6VKS';
const run = promisify(execFile);
const versionText = /^\d+(?:\.\d+){1,4}$/;
const exec = async (file, args) =>
  (await run(file, args, { timeout: 15000, windowsHide: true, env: workerEnvironment(), maxBuffer: 65536 })).stdout.trim();

export function older(a, b) {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++)
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) < (y[i] ?? 0);
  return false;
}
const powershell = (command, ask) =>
  ask(win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'), [
    '-NoLogo',
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    command,
  ]);

// The desktop app that started this server, or nothing for a plain CLI.
export async function installed({ platform = process.platform, pid = process.ppid, ask = exec } = {}) {
  if (platform === 'win32') {
    const found = await powershell(
      "(Get-AppxPackage -Name 'OpenAI.Codex' | Sort-Object { [version]$_.Version } | Select-Object -Last 1).Version",
      ask,
    );
    return versionText.test(found) ? found : undefined;
  }
  if (platform !== 'darwin') return;
  for (let n = 0; n < 4 && pid > 1; n++) {
    const line = await ask('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)]);
    const app = /^\s*\d+\s+(\/.*?\.app)\//.exec(line)?.[1];
    if (app) {
      const plist = app + '/Contents/Info.plist';
      const value = (key) => ask('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist]);
      if ((await value('CFBundleIdentifier')) !== 'com.openai.codex') return;
      const found = await value('CFBundleShortVersionString');
      return versionText.test(found) ? found : undefined;
    }
    pid = Number(/^\s*(\d+)/.exec(line)?.[1]);
  }
}
// Public release lists. The request carries nothing about the user.
export async function newest({ platform = process.platform, arch = process.arch, transport = fetch } = {}) {
  const get = async (name) => {
    const res = await transport(feed + name, { redirect: 'error', signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error('unavailable');
    return res;
  };
  if (platform === 'win32') {
    const found = (await (await get('windows-store-update.json')).json()).buildVersion;
    return versionText.test(found) ? found : undefined;
  }
  const text = await (await get(arch === 'x64' ? 'appcast-x64.xml' : 'appcast.xml')).text();
  return [...text.matchAll(/<sparkle:shortVersionString>([\d.]+)</g)]
    .map((m) => m[1])
    .filter((v) => versionText.test(v))
    .reduce((best, v) => (best && !older(best, v) ? best : v), undefined);
}

export class ClientVersion {
  constructor(options = {}) {
    this.options = options;
  }
  // At most one check in six hours. A failed check says nothing and may repeat.
  check(name) {
    if (!/codex|chatgpt/i.test(name ?? '')) return Promise.resolve(undefined);
    if (!this.job || Date.now() - this.at > (this.failed ? 60000 : 6 * 3600000)) {
      this.at = Date.now();
      this.failed = false;
      this.job = Promise.all([installed(this.options), newest(this.options)])
        .then(([version, latest]) =>
          version && latest ? { name: 'Codex', version, latest, outdated: older(version, latest) } : undefined,
        )
        .catch(() => {
          this.failed = true;
        });
    }
    return this.job;
  }
  // Never hold a result back for this.
  within(name, ms) {
    return Promise.race([this.check(name), new Promise((resolve) => setTimeout(resolve, ms).unref())]);
  }
}
export const outdatedNote = ({ version, latest }) =>
  'Codex 客户端 ' +
  version +
  ' 不是最新版 ' +
  latest +
  '，可能影响视频回传。告诉用户并询问是否现在升级，同意后调用 spark_update，target 传 client。升级会重启 Codex，先等生成中的任务回传。';

export async function updateClient(state, { platform = process.platform, ask = exec } = {}) {
  if (state && !state.outdated)
    return { changed: false, client: state, message: 'Codex 客户端已是最新版 ' + state.version + '，不需要升级。' };
  if (platform === 'win32') {
    await powershell("Start-Process '" + store + "'", ask);
    return {
      changed: false,
      opened: true,
      ...(state ? { client: state } : {}),
      message: '已打开 Microsoft Store 的 Codex 页面。请用户点「更新」，完成后重新打开 Codex。',
    };
  }
  return {
    changed: false,
    ...(state ? { client: state } : {}),
    message: '请用户在 Codex 顶部菜单点「检查更新…」，安装后重新打开 Codex。',
  };
}
