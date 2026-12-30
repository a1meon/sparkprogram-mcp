import { execFile } from 'node:child_process';
import { basename, extname, win32 } from 'node:path';
import { promisify } from 'node:util';
import { check, mediaKind, validateFiles } from './domain.mjs';

// Only a native, user-confirmed selection can provide a path. Neither a path
// nor executable code is accepted from the card. A proposed file name is data:
// an argument on macOS and an environment variable on Windows.
const macScript = (choice) =>
  ['on run argv', 'try', 'return POSIX path of (' + choice + ')', 'on error number -128', 'return ""', 'end try', 'end run'].join('\n');
const windowsScript = (dialog, answer, settings) =>
  [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
    'Add-Type -AssemblyName System.Windows.Forms',
    '$owner = [System.Windows.Forms.Form]::new()',
    '$dialog = [System.Windows.Forms.' + dialog + ']::new()',
    'try {',
    '$owner.TopMost = $true',
    ...settings,
    'if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) {',
    '[Console]::WriteLine($dialog.' + answer + ')',
    '}',
    '} finally { $dialog.Dispose(); $owner.Dispose() }',
  ].join('\n');

const folder = '选择保存 SparkAI 原片和选片索引的文件夹';
const types = 'png jpg jpeg webp gif bmp heic mp4 mov webm m4v mp3 wav m4a aac ogg flac'.split(' ');
const dialogs = {
  folder: [
    macScript('choose folder with prompt "' + folder + '"'),
    windowsScript('FolderBrowserDialog', 'SelectedPath', ["$dialog.Description = '" + folder + "'"]),
  ],
  target: [
    macScript('choose file name with prompt "保存当前视频" default name (item 1 of argv)'),
    windowsScript('SaveFileDialog', 'FileName', [
      "$dialog.Title = '保存当前视频'",
      "$dialog.Filter = '视频|*.mp4;*.mov;*.webm;*.m4v'",
      '$dialog.FileName = $env:SPARK_FILE_NAME',
      // An existing file is kept. The new one gets a number.
      '$dialog.OverwritePrompt = $false',
    ]),
  ],
  file: [
    macScript('choose file with prompt "选择这一镜的参考素材" of type {"public.image", "public.movie", "public.audio"}'),
    windowsScript('OpenFileDialog', 'FileName', [
      "$dialog.Title = '选择这一镜的参考素材'",
      "$dialog.Filter = '素材|" + types.map((t) => '*.' + t).join(';') + "'",
    ]),
  ],
};
async function show(kind, name, { platform = process.platform, execute = promisify(execFile), systemRoot = process.env.SystemRoot } = {}) {
  const mac = platform === 'darwin';
  check(mac || (platform === 'win32' && systemRoot), '请选择本机文件夹。');
  const [script, powershell] = dialogs[kind];
  const [command, args] = mac
    ? ['/usr/bin/osascript', ['-e', script, ...(name ? [name] : [])]]
    : [
        win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', powershell],
      ];
  const { stdout } = await execute(command, args, {
    windowsHide: true,
    timeout: 300000,
    encoding: 'utf8',
    ...(!mac && name ? { env: { ...process.env, SPARK_FILE_NAME: name } } : {}),
  });
  return stdout.replace(/\r?\n$/, '') || null;
}
export const chooseDirectory = (system) => show('folder', undefined, system);
export const chooseTarget = (name, system) => show('target', name, system);
// Check the file with the rules of an upload now, not after the prompt is written.
export async function chooseFile(system, allowed) {
  const path = await show('file', undefined, system);
  if (!path) return null;
  const file = { path, kind: mediaKind(path) };
  await validateFiles([file], allowed);
  return { file: { path: file.path, kind: file.kind, name: basename(file.path), type: extname(file.path).slice(1).toLowerCase() } };
}
