import test from 'node:test';
import assert from 'node:assert/strict';
import { SignIn } from '../src/signin.mjs';
import { signIn } from '../src/http.mjs';
import { interact } from '../scripts/login-window.mjs';
import { ClientVersion, installed, newest, older, outdatedNote, updateClient } from '../src/client.mjs';

const later = (ms, value) => new Promise((resolve) => setTimeout(resolve, ms, value));
function setup(outcome, { session = null, waitMs = 300 } = {}) {
  const state = { session, opened: 0, runs: 0 };
  const login = new SignIn({
    waitMs,
    held: async () => state.held !== false,
    step: 5,
    read: async () => state.session,
    open: async ({ shown }) => {
      state.opened++;
      return outcome({ shown, state });
    },
  });
  const run = async () => {
    state.runs++;
    if (!state.session) throw new Error('尚未登录 SparkAI。' + signIn);
    return { ok: true };
  };
  const call = (tool = 'spark_sessions', more = {}) => login.around(run, { tool, mode: 'read', ...more });
  return { state, login, run, call };
}
const succeed = async ({ shown, state }) => {
  shown();
  await later(20);
  state.session = { token: 'new' };
  return '已登录并验证账号，登录窗口已关闭。';
};

test('the first use opens one window and continues by itself after signing in', async () => {
  const { state, call } = setup(succeed);
  assert.deepEqual(await Promise.all([call(), call('spark_prepare', { mode: 'write' })]), [{ ok: true }, { ok: true }]);
  assert.equal(state.opened, 1);
  assert.deepEqual(await call(), { ok: true });
  assert.equal(state.opened, 1);
});

test('the user is told about a window only when it can be seen', async () => {
  const open = setup(({ shown }) => (shown(), later(2000, '已取消登录')), { waitMs: 30 });
  const told = await open.login.around(async () => ({ loginRequired: true }), { tool: 'spark_open', mode: 'session' });
  assert.deepEqual([told.ready, told.loginWindow], [false, 'open']);
  assert.match(told.message, /已显示在用户桌面/);

  const hidden = setup(async () => {
    throw Object.assign(new Error('hidden'), { code: 'WINDOW_HIDDEN' });
  });
  const failed = await hidden.login.around(async () => ({ loginRequired: true }), { tool: 'spark_open', mode: 'session' });
  assert.equal(failed.loginWindow, 'unavailable');
  assert.match(failed.message, /没有显示出来.*login\.mjs" --terminal/);
  assert.doesNotMatch(failed.message, /已显示/);
});

test('a closed window stays closed until the user asks for it', async () => {
  const { state, call } = setup(async ({ shown }) => (shown(), '已取消登录'));
  await assert.rejects(call(), /login=true/);
  await assert.rejects(call(), /关闭了登录窗口/);
  assert.equal(state.opened, 1);
  assert.equal((await call('spark_open', { force: true })).loginWindow, 'cancelled');
  assert.equal(state.opened, 2);
});

test('a new expense request opens a cancelled login again and cannot show a stale local result', async () => {
  const { login, state, call } = setup(async (a) => a.state.opened === 1 ? '已取消登录' : succeed(a));
  await assert.rejects(call('spark_spend'), /关闭了登录窗口/);
  assert.deepEqual(await login.around(async () => ({ loggedIn: !!state.session }), { tool: 'spark_spend', mode: 'read' }), { loggedIn: true });
  assert.equal(state.opened, 2);
});

test('an expired login never repeats a write', async () => {
  for (const [mode, runs] of [['read', 2], ['write', 1], ['sensitive', 1]]) {
    let count = 0;
    const { state, login } = setup(succeed, { session: { token: 'old' } });
    const run = async () => {
      count++;
      if (state.session.token === 'old') throw new Error('登录已失效或账号无权限。' + signIn);
      return { ok: true };
    };
    const result = login.around(run, { tool: 'spark_x', mode });
    if (runs === 2) assert.deepEqual(await result, { ok: true });
    else await assert.rejects(result, /没有自动重做/);
    assert.equal(count, runs);
  }
  const { state, login } = setup(succeed, { session: { token: 'old' } });
  await assert.rejects(login.around(async () => Promise.reject(Error('其他错误')), { tool: 'a', mode: 'read' }), /其他错误/);
  assert.equal(state.opened, 0);
});

test('a window that another process holds is waited for, not reopened', async () => {
  const { state, call } = setup(async ({ state: s }) => {
    setTimeout(() => (s.session = { token: 'new' }), 30);
    return '登录窗口已打开，请在原窗口继续。';
  });
  assert.deepEqual(await call(), { ok: true });
  assert.equal(state.opened, 1);
  // Closed over there without signing in. Do not wait for nothing.
  const other = setup(async ({ state: s }) => {
    setTimeout(() => (s.held = false), 20);
    return '登录窗口已打开，请在原窗口继续。';
  }, { waitMs: 5000 });
  const began = Date.now();
  await assert.rejects(other.call(), /关闭了登录窗口/);
  assert.ok(Date.now() - began < 1000);
});

test('a helper on a hidden desktop is reported instead of being announced', async () => {
  let shown = 0;
  const script = "process.stdin.once('data',()=>{console.log('hidden');process.stdin.pause()})";
  await assert.rejects(
    interact([process.execPath, ['-e', script]], assert.fail, () => shown++),
    (e) => e.code === 'WINDOW_HIDDEN' && /--terminal/.test(e.message),
  );
  assert.equal(shown, 0);
});

test('a startup lock is not proof that the user can see a login window', async () => {
  const { login } = setup(async () => '登录窗口已打开', { waitMs: 20 });
  login.held = async () => 'starting';
  assert.equal(await login.request(), 'unavailable');
});

test('the client version is compared with the official list, and only for Codex', async () => {
  assert.ok(older('26.1218.9', '26.1218.10') && older('26.1', '26.1.1'));
  assert.ok(!older('26.1218.10', '26.1218.10') && !older('27.0', '26.9999.1'));
  const mac = async (file, args) =>
    file === '/bin/ps'
      ? args.at(-1) === '9'
        ? '    8 /usr/bin/env'
        : '    1 /Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
      : args[1] === 'CFBundleIdentifier'
        ? 'com.openai.codex'
        : args.at(-1) === '/Applications/ChatGPT.app/Contents/Info.plist' && '26.1200.1';
  assert.equal(await installed({ platform: 'darwin', pid: 9, ask: mac }), '26.1200.1');
  assert.equal(await installed({ platform: 'win32', ask: async () => '' }), undefined);
  const asked = [];
  const transport = async (url, options) => {
    asked.push(url);
    assert.equal(options.headers, undefined);
    return new Response(
      url.endsWith('.json')
        ? '{"buildVersion":"26.1218.14179.0"}'
        : '<sparkle:shortVersionString>26.1218.9</sparkle:shortVersionString><sparkle:shortVersionString>26.1218.10</sparkle:shortVersionString>',
    );
  };
  assert.equal(await newest({ platform: 'darwin', transport }), '26.1218.10');
  const windows = { platform: 'win32', transport, ask: async () => '26.1100.5.0' };
  const versions = new ClientVersion(windows);
  assert.equal(await versions.check('claude-code'), undefined);
  asked.length = 0;
  const [state] = await Promise.all([versions.check('codex-mcp-client'), versions.check('codex-mcp-client')]);
  assert.equal(asked.length, 1);
  assert.deepEqual([state.version, state.latest, state.outdated], ['26.1100.5.0', '26.1218.14179.0', true]);
  assert.match(outdatedNote(state), /询问是否现在升级/);
  const commands = [];
  const opened = await updateClient(state, { platform: 'win32', ask: async (_, args) => (commands.push(args.at(-1)), '') });
  assert.ok(opened.opened && /Microsoft Store/.test(opened.message));
  assert.match(commands[0], /^Start-Process 'ms-windows-store:/);
  assert.match((await updateClient({ ...state, outdated: false }, { ask: assert.fail })).message, /不需要升级/);
  const offline = new ClientVersion({ ...windows, transport: async () => Promise.reject(Error('offline')) });
  assert.equal(await offline.check('codex'), undefined);
});
