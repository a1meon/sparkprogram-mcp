// Runs the real Windows helper twice: on the visible desktop, where it must be
// seen and close with its parent, and on a private one like a client's sandbox.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nativeCommand } from './login-window.mjs';
import { workerEnvironment } from '../src/platform.mjs';

const [exe, args] = await nativeCommand();
const script = args
  .pop()
  .replace('$form.SuspendLayout()', '$form.SuspendLayout()\n$form.Opacity = 0\n$form.ShowInTaskbar = $false');
if (!script.includes('$form.Opacity = 0')) throw new Error('无法创建隐藏的离线测试窗口。');

async function start(command, expected) {
  const child = spawn(exe, command, {
    env: workerEnvironment(),
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const started = Date.now();
  const seconds = () => ((Date.now() - started) / 1000).toFixed(1) + ' s';
  const timer = setTimeout(() => child.kill(), 40000);
  let first, after;
  createInterface({ input: child.stdout, terminal: false }).once('line', (line) => {
    first = line;
    after = seconds();
    child.stdin.end();
  });
  child.stdin.on('error', () => {});
  child.stdin.write('G');
  const [code] = await once(child, 'close');
  clearTimeout(timer);
  const passed = first === expected && code === 0;
  console.log((passed ? '' : '::error::') + 'Windows login: expected ' + expected + ', got ' + first + ' after ' + after + ', exit ' + code + ' after ' + seconds());
  if (!passed) process.exitCode = 1;
}

const dir = await mkdtemp(join(tmpdir(), 'spark-login-'));
try {
  const file = join(dir, 'login.ps1');
  await writeFile(file, '\ufeff' + script);
  const launcher = `
$ErrorActionPreference = 'Stop'
Import-Module -Assembly ([Reflection.Assembly]::Load('Microsoft.PowerShell.Commands.Utility, Version=3.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35'))
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class SparkDesktop {
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Startup {
    public int cb; public string reserved, desktop, title;
    public int x, y, width, height, columns, rows, fill, flags;
    public short show, extra; public IntPtr more, input, output, error;
  }
  [StructLayout(LayoutKind.Sequential)] struct Started { public IntPtr process, thread; public int pid, tid; }
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateDesktopW(string name, IntPtr a, IntPtr b, int flags, uint access, IntPtr c);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool CreateProcessW(string app, System.Text.StringBuilder line, IntPtr a, IntPtr b, bool inherit, uint flags, IntPtr env, string dir, ref Startup s, out Started p);
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr h, uint ms);
  [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h, out int code);
  public static int Run(string line) {
    var name = "SparkCheck" + Guid.NewGuid().ToString("N");
    if (CreateDesktopW(name, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero) == IntPtr.Zero) return 90;
    var s = new Startup { desktop = "WinSta0\\\\" + name, flags = 0x100, input = GetStdHandle(-10), output = GetStdHandle(-11), error = GetStdHandle(-12) };
    s.cb = Marshal.SizeOf(s);
    Started p;
    if (!CreateProcessW(null, new System.Text.StringBuilder(line), IntPtr.Zero, IntPtr.Zero, true, 0x08000000, IntPtr.Zero, null, ref s, out p)) return 91;
    if (WaitForSingleObject(p.process, 30000) != 0) return 92;
    int code;
    return GetExitCodeProcess(p.process, out code) ? code : 93;
  }
}
'@
exit [SparkDesktop]::Run('"${exe}" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "${file}"')
`;
  await start([...args, script], 'ready');
  await start([...args, launcher], 'hidden');
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 4 });
}
