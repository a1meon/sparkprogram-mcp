// Native helpers exchange UTF-8 JSON over private child-process pipes only.
// Never expose the helper's output, credentials or HTTP exceptions to the installer.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join, win32 } from 'node:path';
import { open, readFile, unlink, stat } from 'node:fs/promises';
import { authenticate, verifyLogin, saveSession, loadSession, needsLogin } from '../src/http.mjs';
import { privateDir } from '../src/ipc.mjs';
import { system, workerEnvironment, requirePlatform } from '../src/platform.mjs';

const native = fileURLToPath(new URL('./native/', import.meta.url));
const script = fileURLToPath(new URL('./login.mjs', import.meta.url));
// Only the user's own terminal is sure to be on the visible desktop.
export const manual =
  '请用户自己打开' +
  (system.windows ? ' PowerShell' : '「终端」') +
  '运行 ' + (system.windows ? '& ' : '') + '"' + process.execPath + '" "' +
  script +
  '" --terminal，在里面登录。不要由智能体代为执行，也不要在对话里发送密码。';
const unavailable = '无法打开独立登录窗口。' + manual;

export async function nativeCommand(platform = process.platform) {
  if (platform === 'darwin') return ['/usr/bin/osascript', ['-l', 'JavaScript', join(native, 'mac.js')]];
  if (platform !== 'win32' || !process.env.SystemRoot) throw new Error(unavailable);
  const exe = win32.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Only the bundled, static source is passed to PowerShell. No interpolation or user input.
  const script = await readFile(join(native, 'windows.ps1'), 'utf8');
  return [exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script]];
}

export async function signInAttempt(input, { signal, transport = fetch, save = saveSession } = {}) {
  if (
    typeof input?.account !== 'string' ||
    typeof input?.password !== 'string' ||
    !input.account.trim() ||
    !input.password
  )
    return 'A';
  let stage = 'A';
  try {
    signal?.throwIfAborted();
    const session = await authenticate(input.account, input.password, transport, signal);
    input.password = '';
    signal?.throwIfAborted();
    stage = 'V';
    await verifyLogin(session, transport, signal);
    signal?.throwIfAborted();
    stage = 'W';
    await save(session);
    return 'S';
  } catch (error) {
    return error?.code === 'SPARK_TRANSPORT' ? 'N' : stage;
  } finally {
    input.password = '';
  }
}

export async function interact([exe, args], attempt = signInAttempt, shown = () => {}) {
  const child = spawn(exe, args, {
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
    shell: false,
    env: workerEnvironment(),
  });
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  child.stdin.on('error', abort);
  child.stdout.on('error', abort);
  child.once('error', abort);
  child.once('exit', abort);
  const startup = setTimeout(() => child.kill(), 30000);
  const closed = new Promise((resolve) =>
    child.once('close', (code) => {
      clearTimeout(startup);
      resolve(code);
    }),
  );
  let ready = false,
    hidden = false,
    saved = false,
    cancelled = false;
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
  // No input prompts on the caller's terminal, including when launched by an agent.
  child.stdin.write('G');
  try {
    for await (const line of lines) {
      if (line === 'ready' && !ready) {
        clearTimeout(startup);
        ready = true;
        await shown();
        continue;
      }
      if (line === 'hidden' && !ready) {
        hidden = true;
        break;
      }
      if (line === 'cancel') {
        cancelled = true;
        break;
      }
      if (!ready || saved || line.length > 65536) throw new Error(unavailable);
      const status = await attempt(JSON.parse(line), { signal });
      saved = status === 'S';
      if (signal.aborted) break;
      child.stdin.write(status);
      if (saved) break;
    }
  } catch {
    child.kill();
    throw new Error(unavailable);
  } finally {
    lines.close();
    child.stdin.end();
  }
  // Give the form time to process success and close itself, even on a slow desktop.
  const timeout = setTimeout(() => child.kill(), 5000);
  const code = await closed;
  clearTimeout(timeout);
  // Running is not the same as being seen. Never tell the user to look for it.
  if (hidden) throw Object.assign(new Error('当前环境无法显示登录窗口。' + manual), { code: 'WINDOW_HIDDEN' });
  if (saved && code === 0) return 'success';
  if (saved) throw new Error('本机会话已保存，请确认登录窗口已关闭。');
  if (cancelled || (ready && code === 0)) return 'cancelled';
  throw new Error(unavailable);
}

// One window per OS user, including installs targeting several clients at once.
const lockPath = () => join(system.dir, 'login-window.lock');
export async function windowHeld(path = lockPath()) {
  const [owner, ready] = (await readFile(path, 'utf8').catch(() => '')).split('\n');
  const pid = Number(owner);
  const age = Date.now() - (await stat(path).catch(() => null))?.mtimeMs;
  // A process can die between exclusive creation and writing its PID.
  if (!Number.isSafeInteger(pid) || pid <= 0) return age < 2000 ? 'starting' : false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
  }
  return ready === 'ready' ? true : age < 45000 ? 'starting' : false;
}
export async function lockDialog(path = lockPath()) {
  if (path === lockPath()) await privateDir();
  for (let i = 0; i < 2; i++) {
    let file;
    try {
      file = await open(path, 'wx', 0o600);
      await file.writeFile(String(process.pid));
      const release = async () => {
        await file.close();
        await unlink(path).catch(() => {});
      };
      release.ready = () => file.writeFile('\nready');
      return release;
    } catch (error) {
      await file?.close();
      if (error.code !== 'EEXIST') throw error;
      if (await windowHeld(path)) return null;
      await unlink(path).catch(() => {});
    }
  }
  return null;
}

export async function showLogin({
  afterSetup = false,
  read = loadSession,
  verify = (s) => verifyLogin(s, fetch, AbortSignal.timeout(6000)),
  launch = interact,
  lock = lockDialog,
  say = console.log,
  shown = () => {},
} = {}) {
  requirePlatform();
  const release = await lock();
  if (!release) return '其他进程正在处理登录，请等待窗口就绪。';
  try {
    if (afterSetup) {
      try {
        const session = await read();
        if (session) {
          await verify(session);
          return '已向 SparkAI 核验本机登录，跳过登录窗口。';
        }
      } catch (error) {
        if (!needsLogin(error.message))
          return '客户端已注册，暂时无法核验登录。请检查网络及会话文件权限，之后用 spark_open 检查登录。';
      }
    }
    const result = await launch(await nativeCommand(), signInAttempt, async () => {
      await release.ready?.();
      say('登录窗口已显示。请用户在 SparkProgram MCP 窗口中登录 SparkAI，请勿在对话中发送账号和密码。');
      shown();
    });
    return result === 'success'
      ? '已登录并验证账号，登录窗口已关闭。现在可使用 SparkAI。'
      : '已取消登录，保留原有配置。需要时运行 node scripts/login.mjs 重新打开。';
  } finally {
    await release();
  }
}

export async function afterRegistration() {
  try {
    console.log(await showLogin({ afterSetup: true }));
  } catch (error) {
    console.warn(
      error.code === 'WINDOW_HIDDEN'
        ? '客户端已注册，尚未登录。安装环境无法显示窗口。连接 MCP 后请立即调用 spark_open 并传 login=true，由桌面客户端打开窗口。'
        : '客户端已注册，尚未完成登录。请调用 spark_open 并传 login=true 重试。' + manual,
    );
  }
}
