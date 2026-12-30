import { check, hash, directTools } from './domain.mjs';
import { requireTag } from './tags.mjs';
import { Deliveries } from './delivery.mjs';
import { tools } from './tools.mjs';
import { watch } from './watch.mjs';
import { ApiRuntime } from './api.mjs';
import { loadSession, SparkHTTP, signIn, needsLogin, verifyLogin } from './http.mjs';

export class Runtime {
  constructor({ enqueue = (fn) => fn(), read = loadSession, receipts = null, review, spend = null } = {}) {
    this.receipts = receipts;
    this.spend = spend;
    this.review = review;
    this.read = read;
    this.clients = new Map();
    this.pending = new Map();
    this.enqueue = enqueue;
    this.deliveries = new Deliveries(enqueue);
  }
  async call(client, tool, input, disconnected) {
    const execute = () => (disconnected?.() ? undefined : this.#execute(client, tool, input));
    // Fullscreen and film reads look up one task and then wait for the film.
    // They must neither wait for, nor hold up, other requests from the client.
    if (['spark_delivery', 'spark_health', 'spark_cut_fullscreen', 'spark_cut_shot', 'spark_watch'].includes(tool))
      return execute();
    // Protect draft and session changes within one connection. Reserve the
    // shared queue for submissions and versioned canvas mutations.
    const previous = this.pending.get(client) ?? Promise.resolve();
    const current = previous.then(() => {
      const exclusive =
        tool === 'spark_submit' ||
        tool === 'spark_cut_edit' ||
        tool === 'spark_cut_film' ||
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
  #connect(client, credentials) {
    let active = this.clients.get(client);
    if (!active || hash(credentials) !== hash(active.api.session))
      active = new ApiRuntime(
        client,
        new SparkHTTP(credentials, fetch, this.read),
        this.deliveries,
        undefined,
        undefined,
        this.receipts,
        this.spend,
      );
    // Keep the most recently used connections. Never drop one with a draft.
    this.clients.delete(client);
    this.clients.set(client, active);
    if (this.clients.size > 40)
      for (const [key, item] of this.clients)
        if (key !== client && !item.draft && !this.pending.has(key)) {
          this.clients.delete(key);
          break;
        }
    return active;
  }
  // A reloaded client has a new identity, and a restarted worker has no jobs.
  // The private receipt proves the account and space before anything is read.
  async #recover(client, deliveryId) {
    const credentials = this.receipts && (await this.read().catch(() => null));
    const record = credentials && (await this.receipts.load(credentials, deliveryId));
    if (!record) return;
    check(record.taskId, '该次提交结果未知，可能已扣费。请用 spark_tasks 核对原会话，禁止重新提交。');
    const active = this.#connect(client, credentials);
    if (this.deliveries.has(deliveryId) && !this.deliveries.endedEarly(deliveryId)) this.deliveries.adopt(deliveryId, client);
    else active.follow(record);
  }
  // Only the agent is told. A card would use up the reminder unseen.
  async #withSpend(result, deliveryId, owner) {
    if (!this.spend || !this.receipts || !['playable', 'no_preview', 'synced'].includes(result.state)) return result;
    try {
      const session = await this.read();
      if (!session || (owner && this.receipts.account(session) !== owner)) return result;
      const taskId = result.id ?? (await this.receipts.load(session, deliveryId))?.taskId;
      if (!taskId) return result;
      // A completed delivery may be replayed long after its original login expired.
      await verifyLogin(session, fetch, AbortSignal.timeout(3000));
      const spend = taskId && (await this.spend.report(session, taskId));
      if (hash(await this.read()) !== hash(session)) return result;
      return spend ? { ...result, spend } : result;
    } catch (error) {
      if (needsLogin(error.message)) throw error;
      return result; // The film matters more than its price.
    }
  }
  #warm(active, result) {
    if (!this.review || !active || result?.state !== 'playable' || !result.id || !result._playback) return;
    // Start independently of the host, its player visibility and the model's next turn.
    // A decoding error must never change the delivery or trigger an MP4 download.
    void watch(
      active.api,
      active.paragraphs,
      active.receipts,
      { taskId: result.id },
      { ...this.review, take: result },
    ).catch(() => {});
  }
  async #execute(client, tool, input) {
    // Not a tool: only the MCP server sends this, for a form it is showing.
    if (tool === 'settle') return this.clients.get(client)?.settle(input) ?? { valid: false };
    check(Object.hasOwn(tools, tool), '未知操作。');
    if (
      ['spark_check', 'spark_prepare', 'spark_canvas_prepare'].includes(tool) &&
      !input?.tag &&
      !input?.prompt &&
      !input?.checkId &&
      !this.clients.has(client)
    )
      requireTag(input?.tag);
    const a = tools[tool].schema.parse(input);
    if (a.tag) requireTag(a.tag);
    let active = this.clients.get(client);
    if (tool === 'spark_health') return { mode: active ? 'api' : null, recent: this.deliveries.recent() };
    if (tool === 'spark_delivery') {
      if (!this.deliveries.has(a.deliveryId, client) || this.deliveries.endedEarly(a.deliveryId)) await this.#recover(client, a.deliveryId);
      const result = await this.deliveries.read(client, a);
      const owner = this.deliveries.owner(a.deliveryId);
      const connection = this.clients.get(client);
      if (owner && result.state === 'playable') {
        const session = await this.read();
        check(session && this.receipts?.account(session) === owner, '账号或空间已切换，请在原账号查看成片。');
      }
      if (!owner || (connection && this.receipts?.account(connection.api.session) === owner))
        this.#warm(connection, result);
      return a.watchState || !result.done ? result : this.#withSpend(result, a.deliveryId, owner);
    }
    if (
      tool === 'spark_open' ||
      tool === 'spark_paragraph' ||
      tool === 'spark_segments' ||
      tool === 'spark_watch' ||
      tool === 'spark_shot' ||
      tool === 'spark_resume' ||
      tool === 'spark_spend' ||
      tool.startsWith('spark_cut_') ||
      (!active && directTools.has(tool))
    ) {
      const credentials = await this.read();
      if (!credentials) {
        this.clients.delete(client);
        if (['spark_check', 'spark_prepare', 'spark_canvas_prepare'].includes(tool) && !a.checkId) requireTag(a.tag);
        check(tool === 'spark_open', '尚未登录 SparkAI。' + signIn);
        return { area: a.area, mode: 'api', ready: false, loginRequired: true, message: signIn };
      }
      active = this.#connect(client, credentials);
      if (tool === 'spark_open') return active.open(a.area);
    }
    check(
      active,
      tool === 'spark_submit'
        ? '确认凭据无效或连接已断开。请先核对原任务，禁止自动重试。'
        : '请先调用 spark_open 连接 SparkAI 接口。',
    );
    if (tool === 'spark_watch' && this.review)
      return watch(active.api, active.paragraphs, active.receipts, a, this.review);
    const result = await active.call(tool, a);
    if (['spark_task', 'spark_paragraph', 'spark_canvas_node', 'spark_asset'].includes(tool))
      this.#warm(active, result);
    return { ...result, mode: 'api' };
  }
}
