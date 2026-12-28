import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const version = '0.5.1';
const isFile = (file) => {
  try {
    return statSync(file).isFile();
  } catch {
    return false;
  }
};
export function platformInfo(
  platform = process.platform,
  env = process.env,
  userHome = homedir(),
  fileExists = isFile,
) {
  const windows = platform === 'win32';
  const paths = windows ? win32 : posix;
  const { join } = paths;
  const supported = windows || platform === 'darwin';
  const name = windows ? 'Windows' : platform === 'darwin' ? 'macOS' : platform;
  const roaming = windows
    ? env.APPDATA || join(userHome, 'AppData', 'Roaming')
    : join(userHome, 'Library', 'Application Support');
  const local = windows ? env.LOCALAPPDATA || join(userHome, 'AppData', 'Local') : roaming;
  const dir = join(local, 'SparkProgram MCP');
  const profile = env.SPARK_PROFILE_DIR || join(dir, 'Chrome');
  const drive = env.SYSTEMDRIVE || env.SystemDrive || 'C:';
  const candidates = windows
    ? [
        env.ProgramW6432,
        env.PROGRAMFILES || env.ProgramFiles,
        env['ProgramFiles(x86)'],
        local,
        join(drive + '\\', 'Program Files'),
        join(drive + '\\', 'Program Files (x86)'),
      ]
        .filter(Boolean)
        .map((root) => join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'))
    : [
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        join(userHome, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome'),
      ];
  const chromeCandidates = env.SPARK_CHROME_PATH ? [env.SPARK_CHROME_PATH] : [...new Set(candidates)];
  const chrome = supported
    ? chromeCandidates.find((f) => isLocalPath(f, windows) && fileExists(f))
    : undefined;
  const folders = ['Desktop', 'Documents', 'Downloads', windows ? 'Videos' : 'Movies', 'Pictures', 'Music'];
  const defaultRoots = folders.map((f) => join(userHome, f));
  const uploadRoots = env.SPARK_UPLOAD_ROOTS?.split(paths.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
  const download = env.SPARK_DOWNLOAD_DIR || join(userHome, 'Downloads', 'SparkProgram');
  const desktop = join(roaming, 'Claude', 'claude_desktop_config.json');
  const code = join(env.CLAUDE_CONFIG_DIR || userHome, '.claude.json');
  return {
    windows,
    supported,
    name,
    dir,
    profile,
    chrome,
    chromeCandidates,
    desktop,
    code,
    download,
    defaultRoots,
    uploadRoots,
  };
}

// Relative drive paths, network shares, device paths and NTFS alternate streams are not local media paths.
export function isLocalPath(file, windows = process.platform === 'win32') {
  return windows ? /^[A-Za-z]:[\\/][^:\0]*$/u.test(file) : posix.isAbsolute(file);
}
export function ipcAddress(os) {
  // An active browser-only worker cannot handle API calls from a newer client.
  const digest = createHash('sha256')
    .update(JSON.stringify([version, os.dir, os.profile]))
    .digest('hex');
  return os.windows
    ? '\\\\.\\pipe\\sparkprogram-' + digest.slice(0, 32)
    : posix.join(os.dir, 'worker-' + digest.slice(0, 10) + '.sock');
}
export function workerEnvironment(env = process.env) {
  const allowed = new Set([
    'PATH',
    'HOME',
    'USER',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'SHELL',
    'LOGNAME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'PROGRAMDATA',
    'HOMEDRIVE',
    'HOMEPATH',
    'USERNAME',
    'SYSTEMROOT',
    'SYSTEMDRIVE',
    'WINDIR',
    'TEMP',
    'TMP',
    'COMSPEC',
    'PATHEXT',
    'PROGRAMFILES',
    'PROGRAMFILES(X86)',
    'PROGRAMW6432',
    'PROCESSOR_ARCHITECTURE',
    'SPARK_PROFILE_DIR',
    'SPARK_UPLOAD_ROOTS',
    'SPARK_DOWNLOAD_DIR',
    'SPARK_CHROME_PATH',
  ]);
  return Object.fromEntries(Object.entries(env).filter(([key]) => allowed.has(key.toUpperCase())));
}
export const system = platformInfo();
export function requirePlatform() {
  if (!system.supported)
    throw new Error(
      '当前运行环境为 ' +
        system.name +
        '，请使用 Windows 原生 Node.js 或 macOS，在 Windows 上请从 PowerShell 运行，不使用 WSL。',
    );
}
export function requireChrome() {
  requirePlatform();
  if (!system.chrome)
    throw new Error(
      '未找到 Google Chrome，请先安装，或设置 SPARK_CHROME_PATH 为 Chrome 可执行文件的绝对路径。',
    );
  return system.chrome;
}
