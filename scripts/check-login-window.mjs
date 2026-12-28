// A closing installer must not leave a window waiting for input or an orphaned process.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { nativeCommand } from './login-window.mjs';
import { workerEnvironment } from '../src/platform.mjs';

const [exe, args] = await nativeCommand();
const script = args
  .pop()
  .replace('$form.SuspendLayout()', '$form.SuspendLayout()\n$form.Opacity = 0\n$form.ShowInTaskbar = $false');
if (!script.includes('$form.Opacity = 0')) throw new Error('无法创建隐藏的离线测试窗口。');
const child = spawn(exe, [...args, script], {
  env: workerEnvironment(),
  stdio: ['pipe', 'pipe', 'ignore'],
  windowsHide: true,
});
const timer = setTimeout(() => child.kill(), 20000);
let ready = false;
const lines = createInterface({ input: child.stdout, terminal: false });
lines.once('line', (line) => {
  ready = line === 'ready';
  child.stdin.end();
});
child.stdin.on('error', () => {});
child.stdin.write('G');
const [code] = await once(child, 'close');
clearTimeout(timer);
if (!ready || code !== 0) {
  console.log(
    '::error::' + (ready ? 'Windows login did not exit on disconnect' : 'Windows login did not start'),
  );
  process.exitCode = 1;
}
