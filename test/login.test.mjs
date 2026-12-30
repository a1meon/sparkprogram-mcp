import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { platformInfo } from '../src/platform.mjs';
import { signIn } from '../src/http.mjs';
import { interact, showLogin, signInAttempt, nativeCommand, windowHeld, lockDialog } from '../scripts/login-window.mjs';

const fake = () => ({ account: '演示账号', password: 'offline-测试! 42' });
const session = { uid: '33', spaceId: '55', token: 'offline-session' };
const loginResult = () => Response.json({ status: 200, result: { ...session, refreshToken: 'unused' } });
const success = () => Response.json({ code: 200, data: [{ moduleCode: 'test' }] });

test('sign-in success requires both HTTPS checks and an awaited local save', async () => {
  const steps = [];
  const input = fake();
  const code = await signInAttempt(input, {
    transport: async (url, opts) => {
      steps.push(url.pathname);
      assert.equal(url.origin, 'https://apis.sparkprogram.cn');
      if (opts.method === 'POST') {
        assert.deepEqual(JSON.parse(opts.body), { userName: fake().account, passWord: fake().password });
        return loginResult();
      }
      assert.equal(opts.headers.t, session.token);
      assert.equal(input.password, '');
      return success();
    },
    save: async (data) => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.deepEqual(data, session);
      steps.push('saved');
    },
  });
  assert.equal(code, 'S');
  assert.deepEqual(steps, ['/sys/v1/user/login', '/sys/v1/module/user/list', 'saved']);
});

test('failed attempts and cancellation cannot save partial credentials or leak server messages', async () => {
  let writes = 0;
  const save = async () => {
    writes++;
    throw Error('private path');
  };
  const controller = new AbortController();
  const attempt = async (transport) => {
    const input = fake();
    const answer = await signInAttempt(input, { transport, save, signal: controller.signal });
    assert.equal(input.password, '');
    return answer;
  };
  assert.equal(await attempt(async () => Response.json({ code: 403, msg: 'secret' })), 'A');
  assert.equal(
    await attempt(async () => {
      throw Error('secret');
    }),
    'N',
  );
  assert.equal(
    await attempt(async (_, opts) =>
      opts.method === 'POST' ? loginResult() : Response.json({ code: 200, data: null }),
    ),
    'V',
  );
  assert.equal(writes, 0);
  assert.equal(await attempt(async (_, opts) => (opts.method === 'POST' ? loginResult() : success())), 'W');
  assert.equal(
    await attempt(async () => {
      controller.abort();
      return loginResult();
    }),
    'A',
  );
  assert.equal(writes, 1);
});

test('registration offers the first window only, while manual sign-in can switch accounts', async () => {
  let shown = 0,
    unlocked = 0;
  const start = {
    afterSetup: true,
    lock: async () => () => {
      unlocked++;
    },
    read: async () => session,
    verify: async () => {},
    launch: async () => {
      shown++;
      return 'cancelled';
    },
  };
  assert.match(await showLogin(start), /跳过/);
  assert.match(await showLogin({ ...start, lock: async () => null }), /其他进程/);
  assert.equal(shown, 0);
  assert.match(await showLogin({ ...start, read: async () => null }), /取消/);
  assert.match(await showLogin({ ...start, afterSetup: false }), /取消/);
  assert.equal(shown, 2);
  assert.equal(unlocked, 3);
});

test('registration cannot skip a window just because a saved session exists', async () => {
  let launched = 0;
  const options = { afterSetup: true, read: async () => session, lock: async () => () => {},
    launch: async () => { launched++; return 'cancelled'; } };
  const expired = () => { throw Error('已过期。' + signIn); };
  assert.match(await showLogin({ ...options, verify: expired }), /取消/);
  assert.match(await showLogin({ ...options, read: expired }), /取消/);
  assert.match(await showLogin({ ...options, verify: () => { throw Error('offline'); } }), /无法核验/);
  assert.equal(launched, 2);
});

async function temporary(t) {
  const tmp = await mkdtemp(join(tmpdir(), 'Spark GUI '));
  t.after(() => rm(tmp, { recursive: true, force: true, maxRetries: 4 }));
  return tmp;
}

test('crashed login helpers leave no permanent lock and a starting window is not announced as visible', async (t) => {
  const path = join(await temporary(t), 'window.lock');
  await writeFile(path, '');
  await utimes(path, new Date(0), new Date(0));
  const release = await lockDialog(path);
  assert.equal(typeof release, 'function');
  try {
    assert.equal(await windowHeld(path), 'starting');
    assert.equal(await lockDialog(path), null);
    await release.ready();
    assert.equal(await windowHeld(path), true);
  } finally {
    await release();
  }
  assert.equal(await windowHeld(path), false);
});

test(
  'installer registers in an isolated profile, opens the window once, then skips it',
  { timeout: 30000 },
  async (t) => {
    const tmp = await temporary(t);
    const env = {
      ...process.env,
      HOME: tmp,
      USERPROFILE: tmp,
      APPDATA: join(tmp, 'Roaming'),
      LOCALAPPDATA: join(tmp, 'Local'),
    };
    const system = platformInfo(process.platform, env, tmp);
    const setup = fileURLToPath(new URL('../scripts/setup.mjs', import.meta.url));
    // Replace only the GUI process in this disposable Node invocation. No production test switches.
    const fixture = join(tmp, 'fixture.mjs');
    await writeFile(
      fixture,
      `
    import cp from 'node:child_process';
    import {syncBuiltinESMExports} from 'node:module';
    const original = cp.spawn;
    cp.spawn = (exe, args, opts) => {
      if (!/(?:osascript|powershell[.]exe)$/i.test(exe)) return original(exe,args,opts);
      if (opts.shell || !opts.stdio.slice(0,2).every(s=>s==='pipe')) throw Error('bad transport');
      const program = "process.stdin.once('data',()=>{console.log('ready');console.log(JSON.stringify({account:'demo',password:'offline-example'}));process.stdin.once('data',b=>process.exit(String(b)==='S'?0:2))})";
      return original(process.execPath,['-e',program],opts);
    };
    syncBuiltinESMExports();
    globalThis.fetch = async (url,opts) => Response.json({status:200,result:opts.method==='POST'?{uid:'33',spaceId:'55',token:'offline-session',refreshToken:'private'}:[]});
  `,
    );
    const run = async (...args) => {
      const { stdout, stderr } = await promisify(execFile)(
        process.execPath,
        ['--import', pathToFileURL(fixture).href, setup, 'claude-desktop', ...args],
        { env, timeout: 12000, windowsHide: true },
      );
      assert.doesNotMatch(stdout + stderr, /offline-example|offline-session|private/);
      return stdout;
    };
    const file = join(system.dir, 'api-session.json');
    assert.doesNotMatch(await run('--skip-login'), /登录窗口|已登录/);
    await assert.rejects(readFile(file), { code: 'ENOENT' });
    assert.match(await run(), /登录窗口已关闭/);
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), session);
    assert.match(await run(), /跳过登录窗口/);
    assert.equal(
      JSON.parse(await readFile(system.desktop, 'utf8')).mcpServers.sparkprogram.command,
      process.execPath,
    );
  },
);

test(
  'native masked form retries in place, then automatically closes on saved response',
  { timeout: 25000 },
  async (t) => {
    const [exe, args] = await nativeCommand();
    // Test a hidden copy with synthetic input. No production helper accepts supplied credentials.
    if (process.platform === 'darwin') {
      const path = join(await temporary(t), 'smoke.js');
      const src = (await readFile(args.at(-1), 'utf8'))
        .replace('win.makeKeyAndOrderFront(null);', 'win.alphaValue = 0; win.orderFront(null);')
        .replace('return win.isVisible && win.isOnActiveSpace &&', 'return win.isVisible ||')
        .replace('app.activateIgnoringOtherApps(true);', '')
        .replace(
          'while (!done && win.isVisible) {',
          `
        let attempts = 0, deadline = Date.now()+10000;
        while (!done && win.isVisible) {
          if (Date.now()>deadline) throw Error('Window did not close');
          if (!busy && attempts < 2) {
            if (!password.isKindOfClass($.NSSecureTextField.class)) throw Error('Unmasked');
            if (attempts && (!password.enabled || ObjC.unwrap(password.stringValue) || ObjC.unwrap(status.stringValue) !== messages.A)) throw Error('Retry failed');
            account.stringValue = '演示账号';
            password.stringValue = 'offline-测试! 42';
            submit.performClick(null);
            attempts++;
          }
      `,
        );
      assert.ok(src.includes('win.alphaValue = 0') && src.includes('attempts++'));
      await writeFile(path, src);
      args[args.length - 1] = path;
    } else {
      const script = args.pop().replace(
        'try { [System.Windows.Forms.Application]::Run($form) }',
        `
      $form.Opacity = 0
      $form.ShowInTaskbar = $false
      $state.tries = 0
      $limit = [DateTime]::UtcNow.AddSeconds(12)
      $timer.Add_Tick({
        if ([DateTime]::UtcNow -gt $limit) { exit 3 }
        if (-not $state.busy -and $state.tries -lt 2) {
          if (-not $password.UseSystemPasswordChar) { exit 4 }
          if ($state.tries -and ($password.Text -or -not $password.Enabled -or $status.Text -ne $messages.A)) { exit 5 }
          $account.Text = '演示账号'
          $password.Text = 'offline-测试! 42'
          $state.tries++
          $submit.PerformClick()
        }
      })
      try { [System.Windows.Forms.Application]::Run($form) }
    `,
      );
      assert.ok(script.includes('$form.Opacity = 0'));
      args.push(script);
    }
    const received = [];
    const outcome = await interact([exe, args], async (data) => {
      received.push(data);
      return received.length === 1 ? 'A' : 'S';
    });
    assert.equal(outcome, 'success');
    assert.deepEqual(received, [fake(), fake()]);
  },
);

if (process.platform === 'darwin') {
  test(
    'Mac input reaches both editors, Tab switches fields, click submits and Return retries',
    { timeout: 15000 },
    async (t) => {
      const [exe, args] = await nativeCommand();
      const path = join(await temporary(t), 'input.js');
      const driver = String.raw`
  // App-local NSEvents only. No system keyboard, pointer, accessibility or network access.
  let phase = 0;
  const deadline = Date.now() + 3500;
  function key(text, code) {
    app.postEventAtStart($.NSEvent.keyEventWithTypeLocationModifierFlagsTimestampWindowNumberContextCharactersCharactersIgnoringModifiersIsARepeatKeyCode(
      $.NSEventTypeKeyDown, $.NSMakePoint(0, 0), 0, $.NSProcessInfo.processInfo.systemUptime,
      win.windowNumber, null, text, text, false, code,
    ), false);
  }
  function click(view) {
    const frame = view.frame;
    const point = $.NSMakePoint(frame.origin.x + frame.size.width/2, frame.origin.y + frame.size.height/2);
    for (const type of [$.NSEventTypeLeftMouseDown, $.NSEventTypeLeftMouseUp]) {
      app.postEventAtStart($.NSEvent.mouseEventWithTypeLocationModifierFlagsTimestampWindowNumberContextEventNumberClickCountPressure(
        type, point, 0, $.NSProcessInfo.processInfo.systemUptime, win.windowNumber, null, 1, 1, 1,
      ), false);
    }
  }
  while (!done && win.isVisible) {
    if (Date.now() > deadline) throw Error('No response at phase ' + phase);
    if (phase === 0) {
      phase++;
      key('x', 7);
    } else if (phase === 1 && ObjC.unwrap(account.stringValue) === 'x') {
      phase++;
      key('\t', 48);
    } else if (phase === 2 && !password.currentEditor.isNil()) {
      phase++;
      key('p', 35);
    } else if (phase === 3 && ObjC.unwrap(password.stringValue) === 'p') {
      phase++;
      click(submit);
    } else if (phase === 4 && !busy && ObjC.unwrap(status.stringValue) === messages.A) {
      if (ObjC.unwrap(password.stringValue) || ObjC.unwrap(account.stringValue) !== 'x') throw Error('bad retry');
      phase++;
      key('e', 14);
    } else if (phase === 5 && ObjC.unwrap(password.stringValue) === 'e') {
      phase++;
      key('\r', 36);
    }
`;
      const source = (await readFile(args.at(-1), 'utf8'))
        .replace('win.makeKeyAndOrderFront(null);', 'win.alphaValue = 0; win.makeKeyAndOrderFront(null);')
        .replace('return win.isVisible && win.isOnActiveSpace &&', 'return win.isVisible ||')
        .replace('app.activateIgnoringOtherApps(true);', '')
        .replace('while (!done && win.isVisible) {', driver);
      assert.ok(source.includes('win.alphaValue = 0;') && source.includes('let phase = 0;'));
      await writeFile(path, source);
      args[args.length - 1] = path;
      const received = [];
      const outcome = await interact([exe, args], async (data) => {
        received.push(data);
        return received.length === 1 ? 'A' : 'S';
      });
      assert.equal(outcome, 'success');
      assert.deepEqual(received, [
        { account: 'x', password: 'p' },
        { account: 'x', password: 'e' },
      ]);
    },
  );
}

test('a cancelled dialog performs no requests, and malformed output is never echoed', async () => {
  const simulate = (program) =>
    interact([process.execPath, ['-e', program]], async () => {
      throw Error('unexpected');
    });
  assert.equal(
    await simulate(
      "process.stdin.once('data',()=>{console.log('ready');console.log('cancel');process.exitCode=0;process.stdin.pause()})",
    ),
    'cancelled',
  );
  await assert.rejects(simulate("console.log('private')"), (e) => !e.message.includes('private'));
});
