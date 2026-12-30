// Show the card in a real, invisible Chrome, embedded as a client would do it.
// Uses the browser's own debugging protocol, so no package is needed.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { storage } from './site.mjs';

const chrome = {
  darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'],
  win32: ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']
    .map((key) => process.env[key] && join(process.env[key], 'Google', 'Chrome', 'Application', 'chrome.exe'))
    .filter(Boolean),
}[process.platform]?.find(existsSync);
// Installed on the test machines of GitHub. There it may never be skipped.
export const noBrowser = !chrome && !process.env.CI && 'Chrome is not installed';

const origin = 'http://card.test';
const policy = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'media-src blob: https://' + storage,
].join('; ');
const hostPage = `<!doctype html><meta charset="utf-8"><body style="margin:0">
<iframe id="card" src="/player" style="border:0;width:100%;height:700px"></iframe><script>
const card = document.querySelector('#card');
const post = (m) => card.contentWindow.postMessage({ jsonrpc: '2.0', ...m }, '*');
addEventListener('message', ({ data: m }) => {
  if (m.method === 'ui/initialize')
    return post({ id: m.id, result: { protocolVersion: '2026-01-26', hostCapabilities: { serverTools: {} }, hostContext: {} } });
  if (m.method === 'ui/notifications/size-changed') return void (card.style.height = m.params.height + 'px');
  toHost(JSON.stringify(m));
});
</script>`;

export async function openBrowser(app) {
  const profile = join(app.home, 'chrome');
  const child = spawn(
    chrome,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      '--user-data-dir=' + profile,
      '--no-first-run',
      '--no-default-browser-check',
      '--use-mock-keychain',
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-background-networking',
      '--disable-component-update',
      '--disable-sync',
      '--disable-extensions',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  const waiting = new Map(),
    problems = [];
  let socket;
  app.onClose(async () => {
    const closed = child.exitCode === null && once(child, 'exit');
    if (socket?.readyState === 1) socket.send(JSON.stringify({ id: 0, method: 'Browser.close' }));
    else child.kill();
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
    await closed;
    clearTimeout(timer);
  });
  const wait = async (what, ready, ms = 20000) => {
    const end = Date.now() + ms;
    for (;;) {
      const value = await ready();
      if (value) return value;
      if (Date.now() > end) throw new Error('waited too long for: ' + what + (problems.length ? '\n' + problems.join('\n') : ''));
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const [port, path] = await wait('Chrome', async () => {
    const lines = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => '')).split('\n');
    return lines[1] && lines;
  }, 60000);
  socket = new WebSocket('ws://127.0.0.1:' + port + path);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('no connection to Chrome'));
  });
  let count = 0,
    page;
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++count;
      waiting.set(id, (m) => (m.error ? reject(new Error(method + ': ' + m.error.message)) : resolve(m.result)));
      socket.send(JSON.stringify({ id, method, params, ...(page ? { sessionId: page } : {}) }));
    });
  const listeners = {};
  socket.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    if (m.id) waiting.get(m.id)?.(m), waiting.delete(m.id);
    else listeners[m.method]?.(m.params);
  };
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  page = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;

  let html = '';
  const answer = ({ requestId, request }) => {
    const url = new URL(request.url);
    const reply = (code, headers, body) =>
      send('Fetch.fulfillRequest', {
        requestId,
        responseCode: code,
        responseHeaders: Object.entries(headers).map(([name, value]) => ({ name, value: String(value) })),
        body: Buffer.from(body).toString('base64'),
      }).catch(() => {}); // the page may have dropped the request
    const type = { 'content-type': 'text/html;charset=utf-8' };
    if (url.origin === origin && url.pathname === '/') return reply(200, type, hostPage);
    if (url.origin === origin && url.pathname === '/player') return reply(200, { ...type, 'content-security-policy': policy }, html);
    const film = url.host === storage && app.site.objects.get(url.pathname.slice(1));
    if (!film) {
      if (url.pathname !== '/favicon.ico') problems.push('request to ' + url.origin + url.pathname);
      return reply(404, {}, '');
    }
    const [, from = '0', to] = /bytes=(\d+)-(\d*)/.exec(request.headers.Range ?? request.headers.range ?? '') ?? [];
    const start = Number(from),
      end = Math.min(to ? Number(to) : Infinity, film.length - 1);
    return reply(
      206,
      {
        'content-type': 'video/mp4',
        'accept-ranges': 'bytes',
        'access-control-allow-origin': '*',
        'content-range': `bytes ${start}-${end}/${film.length}`,
        'content-length': end - start + 1,
      },
      film.subarray(start, end + 1),
    );
  };
  listeners['Fetch.requestPaused'] = answer;
  listeners['Runtime.exceptionThrown'] = ({ exceptionDetails: e }) => problems.push(e.exception?.description ?? e.text);
  listeners['Log.entryAdded'] = ({ entry }) => entry.level === 'error' && !/favicon/.test(entry.url ?? '') && problems.push(entry.text);
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await Promise.all(['Page', 'Runtime', 'Log'].map((name) => send(name + '.enable')));
  await send('Runtime.addBinding', { name: 'toHost' });

  // Run a function inside the card.
  const inside = async (fn, ...args) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', {
      expression: `(${fn})(document.querySelector('#card').contentDocument, ...${JSON.stringify(args)})`,
      awaitPromise: true,
      returnByValue: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return {
    problems,
    wait,
    inside,
    // Load the card and hand it the result of a tool, as a client does.
    async show({ client, raw }, result) {
      const { contents } = await client.readResource({ uri: 'ui://sparkprogram/player-v15.html' });
      html = contents[0].text;
      const messages = [];
      const deliver = (m) =>
        send('Runtime.evaluate', { expression: 'post(' + JSON.stringify(m) + ')' });
      let start;
      const started = new Promise((resolve) => (start = resolve));
      listeners['Runtime.bindingCalled'] = async ({ payload }) => {
        const m = JSON.parse(payload);
        if (m.method === 'ui/notifications/initialized') return start();
        if (m.method === 'ui/message') return messages.push(m.params.content[0].text), deliver({ id: m.id, result: {} });
        if (m.method !== 'tools/call') return;
        const reply = await raw(m.params.name, m.params.arguments).catch((e) => ({ isError: true, content: [{ type: 'text', text: e.message }] }));
        await deliver({ id: m.id, result: reply }).catch(() => {});
      };
      await send('Page.navigate', { url: origin });
      await started;
      await deliver({ method: 'ui/notifications/tool-result', params: result });
      return messages;
    },
    width: (width) => send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false }),
    // A real mouse click. It fails when something covers the control.
    async click(selector) {
      const at = await wait(selector + ' to be clickable', () =>
        inside((d, s) => {
          const el = d.querySelector(s);
          if (!el || el.disabled) return;
          el.scrollIntoView({ block: 'nearest' });
          const r = el.getBoundingClientRect(),
            frame = d.defaultView.frameElement.getBoundingClientRect();
          const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
          const top = d.elementFromPoint(x, y);
          return r.width && (el === top || el.contains(top)) ? { x: x + frame.x, y: y + frame.y } : undefined;
        }, selector),
      );
      for (const type of ['mousePressed', 'mouseReleased'])
        await send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
    },
    // Press on one element, move in small steps to just past another, release.
    async drag(from, to) {
      const middle = (selector) =>
        inside((d, s) => {
          const r = d.querySelector(s).getBoundingClientRect(),
            frame = d.defaultView.frameElement.getBoundingClientRect();
          return { x: r.x + r.width / 2 + frame.x, y: r.y + r.height / 2 + frame.y };
        }, selector);
      const [a, b] = [await middle(from), await middle(to)];
      const mouse = (type, y) => send('Input.dispatchMouseEvent', { type, x: a.x, y, button: 'left', buttons: 1, clickCount: 1 });
      await mouse('mousePressed', a.y);
      for (let n = 1; n <= 6; n++) await mouse('mouseMoved', a.y + ((b.y + Math.sign(b.y - a.y) * 5 - a.y) * n) / 6);
      await mouse('mouseReleased', b.y);
    },
    type: (text) => send('Input.insertText', { text }),
  };
}
