// Loaded with --import into the real server and its worker during tests. Every
// address goes to the stand-in site of the test, every system window to
// window.mjs. Nothing else of the program is replaced.
import cp from 'node:child_process';
import http from 'node:http';
import https from 'node:https';
import { readFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const site = new URL(import.meta.url).searchParams.get('site');
const realFetch = globalThis.fetch;
const route = (url) => site + '/' + url.host + url.pathname + url.search;
globalThis.fetch = (address, options) => realFetch(route(new URL(address)), options);
// The storage library signs and sends its requests through https.
https.request = (options, done) => {
  const host = options.hostname ?? options.host;
  const { port } = new URL(site);
  return http.request(
    { method: options.method, headers: { ...options.headers }, timeout: options.timeout, hostname: '127.0.0.1', port, path: '/' + host + options.path },
    done,
  );
};

const windowFile = fileURLToPath(new URL('./window.mjs', import.meta.url));
const native = new URL('../scripts/native/', import.meta.url);
const windows = {
  login: ['mac.js', 'windows.ps1'],
  fullscreen: ['fullscreen-mac.js', 'fullscreen-windows.ps1'],
  frames: ['frames-mac.js', 'frames-windows.ps1'],
};
function windowKind(exe, args) {
  if (/(?:^\/usr\/bin\/open|explorer\.exe)$/i.test(exe)) return 'open';
  if (!/(?:osascript|powershell\.exe)$/i.test(exe)) return;
  const last = String(args.at(-1));
  const found = Object.entries(windows).find(([, [mac, win]]) =>
    process.platform === 'win32' ? last === readFileSync(new URL(win, native), 'utf8') : last === fileURLToPath(new URL(mac, native)),
  );
  if (!found) throw new Error('unexpected system program');
  return found[0];
}
const { spawn, execFile } = cp;
cp.spawn = (exe, args = [], options = {}) => {
  if (exe === process.execPath && /worker\.mjs$/.test(args[0]))
    return spawn(exe, ['--import', import.meta.url, ...args], {
      ...options,
      env: { ...options.env, ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}) },
    });
  const kind = windowKind(exe, args);
  return kind ? spawn(process.execPath, [windowFile, site, kind, ...(kind === 'open' ? args : [])], options) : spawn(exe, args, options);
};
// Folder picker and client version. Anything else may not run in a test.
const answer = async (exe, args) => {
  const res = await realFetch(site + '/__native', { method: 'POST', body: JSON.stringify({ exe, args }) });
  if (!res.ok) throw new Error('unexpected system program ' + exe);
  return { stdout: await res.text(), stderr: '' };
};
cp.execFile = Object.assign((exe, args, options, done) => (/^git/.test(exe) ? execFile(exe, args, options, done) : void answer(exe, args).then((r) => done(null, r.stdout, ''), done)), {
  [promisify.custom]: answer,
});
syncBuiltinESMExports();

// The worker outlives its clients by design. In a test it ends with the site.
if (/worker\.mjs$/.test(process.argv[1] ?? '')) {
  const end = () => process.exit(0);
  http.get(site + '/__alive', (res) => res.resume().once('close', end)).once('error', end);
}
