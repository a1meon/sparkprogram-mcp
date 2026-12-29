import { check, hash, directTools } from './domain.mjs';
import { requireTag } from './tags.mjs';
import { Deliveries } from './delivery.mjs';
import { tools } from './tools.mjs';
import { ApiRuntime } from './api.mjs';
import { loadSession, SparkHTTP, signIn } from './http.mjs';

export class Runtime {
  constructor({ enqueue = (fn) => fn(), read = loadSession } = {}) {
    this.read = read;
    this.clients = new Map();
    this.pending = new Map();
    this.enqueue = enqueue;
    this.deliveries = new Deliveries(enqueue);
  }
  async call(client, tool, input, disconnected) {
    const execute = () => (disconnected?.() ? undefined : this.#execute(client, tool, input));
    if (tool === 'spark_delivery' || tool === 'spark_health') return execute();
    // Protect draft and session changes within one connection. Reserve the
    // shared queue for submissions and versioned canvas mutations.
    const previous = this.pending.get(client) ?? Promise.resolve();
    const current = previous.then(() => {
      const exclusive =
        tool === 'spark_submit' ||
        tool === 'spark_cut_edit' ||
        tool === 'spark_cut_opinions' ||
        tool === 'spark_cut_name' ||
        tool === 'spark_cut_timeline' ||
        (tool === 'spark_bind' && input?.project) ||
        ['spark_canvas_prepare', 'spark_canvas_connect', 'spark_canvas_add_node'].includes(tool);
      return exclusive ? this.enqueue(execute) : execute();
    });
    const tail = current.catch(() => {});
    this.pending.set(client, tail);
    try {
      return await current;
    } finally {
      if (this.pending.get(client) === tail) this.pending.delete(client);
    }
  }
  async #execute(client, tool, input) {
    check(Object.hasOwn(tools, tool), '未知操作。');
    if (
      (tool === 'spark_prepare' || tool === 'spark_canvas_prepare') &&
      !input?.tag &&
      !this.clients.has(client)
    )
      requireTag(input?.tag);
    const a = tools[tool].schema.parse(input);
    if (a.tag) requireTag(a.tag);
    let active = this.clients.get(client);
    if (tool === 'spark_health') return { mode: active ? 'api' : null };
    if (tool === 'spark_delivery') return this.deliveries.read(client, a);
    if (
      tool === 'spark_open' ||
      tool === 'spark_paragraph' ||
      tool.startsWith('spark_cut_') ||
      (!active && directTools.has(tool))
    ) {
      const credentials = await this.read();
      if (!credentials) {
        this.clients.delete(client);
        check(tool === 'spark_open', '请先调用 spark_open 连接 SparkAI。' + signIn);
        return { area: a.area, mode: 'api', ready: false, loginRequired: true, message: signIn };
      }
      if (!active || hash(credentials) !== hash(active.api.session)) {
        active = new ApiRuntime(client, new SparkHTTP(credentials, fetch, this.read), this.deliveries);
        this.clients.set(client, active);
      }
      if (tool === 'spark_open') return active.open(a.area);
    }
    check(
      active,
      tool === 'spark_submit'
        ? '确认凭据无效或连接已断开。请先核对原任务，禁止自动重试。'
        : '请先调用 spark_open 连接 SparkAI 接口。',
    );
    return { ...(await active.call(tool, a)), mode: 'api' };
  }
}
