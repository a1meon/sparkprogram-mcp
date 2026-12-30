import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// The package file is the only place where the version is written.
export const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
// Only the updater publishes this marker, after verification. No file watcher,
// git subprocess or network request is needed by an idle conversation.
export function verifiedBuild() {
  try {
    const build = JSON.parse(readFileSync(new URL('../.git/sparkprogram-verified.json', import.meta.url), 'utf8'));
    if (/^[a-f0-9]{40,64}$/.test(build.commit) && typeof build.version === 'string') return build;
  } catch { /* first install, source archive or manual checkout */ }
}
const build = verifiedBuild();
export function platformInfo(platform = process.platform, env = process.env, userHome = homedir()) {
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
  // Never reuse the IPC channel of a different server version.
  const digest = createHash('sha256')
    .update(JSON.stringify([version, os.dir, build?.version === version ? build.commit : '']))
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
    'SPARK_UPLOAD_ROOTS',
    'SPARK_DOWNLOAD_DIR',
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
