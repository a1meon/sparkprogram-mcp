import { sleep } from './domain.mjs';
import { loadSession, signIn } from './http.mjs';
import { showLogin, windowHeld, manual } from '../scripts/login-window.mjs';

const reads = ['local', 'read', 'session'];
export const needsLogin = (text) => typeof text === 'string' && text.includes(signIn);

// The window belongs to this server, which the client starts on the user's own
// desktop. A command run by the agent may sit in a sandbox that nobody can see.
export class SignIn {
  constructor({ open = showLogin, read = loadSession, held = windowHeld, waitMs = 40000, step = 500 } = {}) {
    Object.assign(this, { open, read, held, waitMs, step });
  }
  // One window at a time. Later calls join the one that is already open.
  start() {
    if (this.current) return this.current;
    const job = { state: 'opening' };
    const shown = new Promise((resolve) => (job.show = resolve));
    job.closed = this.open({
      say() {},
      shown() {
        job.state = 'open';
        job.show();
      },
    })
      .then((text) => {
        job.state = /已打开/.test(text) ? 'elsewhere' : /已取消/.test(text) ? 'cancelled' : 'done';
      })
      .catch(() => {
        job.state = 'unavailable';
      })
      .finally(() => {
        if (this.current === job) this.current = undefined;
        this.last = job.state;
        job.show();
      });
    job.shown = shown;
    this.current = job;
    return job;
  }
  async #saved(before) {
    const session = await this.read().catch(() => null);
    return !!session && JSON.stringify(session) !== before;
  }
  // Returns done, open, cancelled or unavailable. Never throws.
  async request({ manually = false } = {}) {
    // A cancelled window comes back only when it is asked for.
    if (!manually && !this.current && this.last === 'cancelled') return 'cancelled';
    const before = JSON.stringify(await this.read().catch(() => null));
    const job = this.start();
    const deadline = Date.now() + this.waitMs;
    await job.shown;
    while (['open', 'elsewhere'].includes(job.state) && Date.now() < deadline) {
      if (job.state === 'open') await Promise.race([job.closed, sleep(this.step)]);
      else {
        // Opened by another conversation. It ends with a saved login or without.
        const open = await this.held();
        if (await this.#saved(before)) return 'done';
        if (!open) return (this.last = 'cancelled');
        await sleep(this.step);
      }
    }
    return job.state === 'elsewhere' ? 'open' : job.state;
  }
  message(state) {
    if (state === 'open')
      return '登录窗口已显示在用户桌面，标题为 SparkProgram MCP。请用户亲自填写，登录后再调用一次 spark_open 继续。不要在对话里索要账号密码。';
    if (state === 'cancelled')
      return '用户关闭了登录窗口，尚未登录。用户想登录时调用 spark_open 并传 login=true 重新打开。';
    return '登录窗口没有显示出来，不要让用户寻找登录框。' + manual + '登录后再调用 spark_open。';
  }
  // Run a call, and sign in first when it turns out to be necessary.
  async around(run, { tool, mode, force = false }) {
    const signedOut = async () => !(await this.read().catch(() => null));
    const fail = (state) => {
      if (tool !== 'spark_open') throw new Error(this.message(state));
      return { mode: 'api', ready: false, loginRequired: true, loginWindow: state, message: this.message(state) };
    };
    if (force) {
      const state = await this.request({ manually: true });
      return state === 'done' ? run() : fail(state);
    }
    let first, error;
    // Without a login nothing has been sent, so every call may run again.
    // An expired login can end a call half-way. Then repeat only plain reads.
    const fresh = await signedOut();
    try {
      first = await run();
      if (!first?.loginRequired) return first;
    } catch (e) {
      if (!needsLogin(e.message)) throw e;
      error = e;
    }
    const state = await this.request({ manually: tool === 'spark_open' && this.last !== 'cancelled' });
    if (state !== 'done') return fail(state);
    if (fresh || reads.includes(mode)) return run();
    throw new Error('已重新登录。' + (error ? '刚才的操作没有自动重做，请核对原任务后再继续。' : ''));
  }
}
