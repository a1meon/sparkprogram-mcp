// Windows CI checks that a form starts with the installer pipe held open
// and exits when its parent disconnects. No account, file or service traffic.
import { spawn } from 'node:child_process';
import { nativeCommand } from './login-window.mjs';
import { workerEnvironment } from '../src/platform.mjs';
import { once } from 'node:events';

if (process.platform !== 'win32') throw new Error('Windows only');
const [exe, args] = await nativeCommand();
const stages = [
  '$inPipe =',
  'if ($inPipe.ReadByte()',
  '$outPipe =',
  '$outPipe.AutoFlush',
  'Add-Type -AssemblyName System.Windows.Forms',
  'Add-Type -AssemblyName System.Drawing',
  '[System.Windows.Forms.Application]::EnableVisualStyles()',
  '$form =',
  '$state.read =',
  '$timer.Add_Tick',
  'try { [System.Windows.Forms.Application]::Run',
  '  $form.Activate()',
  '  $timer.Start()',
];
let src = args.pop();
for (const [i, marker] of stages.entries()) {
  const offset = src.indexOf(marker);
  if (offset < 0) throw new Error('Check the window startup sequence');
  src = src.slice(0, offset) + "[Console]::Error.WriteLine('stage-" + i + "')\n" + src.slice(offset);
}
src = src.replace('$form.SuspendLayout()', '$form.SuspendLayout()\n$form.Opacity = 0\n$form.ShowInTaskbar = $false');
async function check(name, script, env=workerEnvironment()) {
const child = spawn(exe, [...args,script], {
  env, stdio:['pipe','pipe','pipe'], windowsHide:true,
});
const timer = setTimeout(() => child.kill(), 12000);
let ready = false;
let markers = '';
child.stderr.setEncoding('utf8').on('data', chunk => {markers += chunk;});
child.stdout.setEncoding('utf8').on('data', chunk => {
  if (chunk.includes('ready')) {ready = true; child.stdin.end();}
});
child.stdin.on('error',()=>{});
child.stdin.write('G');
const [code, signal] = await once(child, 'close');
clearTimeout(timer);
const stagesSeen = markers.match(/stage-\d+/g) || [];
console.log('::notice::' + name + ' ' + stagesSeen.join(' ') + ' ready=' + ready + ' exit=' + (signal || code));
return code === 0 && ready;
}
const [passed] = await Promise.all([
  check('default', src),
  check('console', src.replace(/\$outPipe = .*\n/, "[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n$outPipe = [Console]::Out\n").replace('$outPipe.AutoFlush = $true','')),
  check('standard environment', src,process.env),
  check('direct output', src.replace('$outPipe.AutoFlush = $true', '$outPipe.AutoFlush = $false').replace("$outPipe.WriteLine('ready')","$outPipe.WriteLine('ready'); $outPipe.Flush()")),
  check('assembly loader', src.replaceAll(/Add-Type -AssemblyName ([A-Za-z.]+)/g, (_,name) => "$null = [Reflection.Assembly]::Load('" + name + ", Version=4.0.0.0, Culture=neutral, PublicKeyToken=" + (name.endsWith("Forms") ? "b77a5c561934e089" : "b03f5f7f11d50a3a") + "')")),
]);
if(!passed) process.exitCode = 1;
