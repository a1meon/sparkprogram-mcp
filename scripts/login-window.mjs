// Native helpers exchange UTF-8 JSON over private child-process pipes only.
// Never expose the helper's output, credentials or HTTP exceptions to the installer.
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join, win32 } from 'node:path';
import { open, readFile, unlink } from 'node:fs/promises';
import { authenticate, verifyLogin, saveSession, loadSession } from '../src/http.mjs';
import { privateDir } from '../src/ipc.mjs';
import { system, workerEnvironment, requirePlatform } from '../src/platform.mjs';

const native = fileURLToPath(new URL('./native/', import.meta.url));
const manual =
  '请在本机桌面运行 node scripts/login.mjs 重开窗口，或在自己的交互终端运行 node scripts/login.mjs --terminal。';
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

export async function interact([exe, args], attempt = signInAttempt) {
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
        continue;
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
  if (saved && code === 0) return 'success';
  if (saved) throw new Error('本机会话已保存，请确认登录窗口已关闭。');
  if (ready && (cancelled || code === 0)) return 'cancelled';
  throw new Error(unavailable);
}

// One window per OS user, including installs targeting several clients at once.
async function lockDialog() {
  await privateDir();
  const path = join(system.dir, 'login-window.lock');
  for (let i = 0; i < 2; i++) {
    let file;
    try {
      file = await open(path, 'wx', 0o600);
      await file.writeFile(String(process.pid));
      return async () => unlink(path).catch(() => {});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await readFile(path, 'utf8').catch(() => ''));
      if (!Number.isSafeInteger(pid) || pid <= 0) return null;
      try {
        process.kill(pid, 0);
        return null;
      } catch (err) {
        if (err.code !== 'ESRCH') return null;
        await unlink(path).catch(() => {});
      }
    } finally {
      await file?.close();
    }
  }
  return null;
}

export async function showLogin({
  afterSetup = false,
  read = loadSession,
  launch = interact,
  lock = lockDialog,
} = {}) {
  requirePlatform();
  const release = await lock();
  if (!release) return '登录窗口已打开，请在原窗口继续。';
  try {
    if (afterSetup && (await read())) return '已检测到本机登录记录，跳过登录窗口。';
    console.log('请在独立的 SparkProgram MCP 窗口中登录 SparkAI。请勿在对话中发送账号和密码。');
    const result = await launch(await nativeCommand());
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
  } catch {
    console.warn('客户端已注册，尚未完成登录。' + manual);
  }
}
