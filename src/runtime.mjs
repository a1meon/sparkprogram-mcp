import { Session } from './ui.mjs';
import { Tickets, check, hash, directTools } from './domain.mjs';
import { inspectTags, requireTag, saveTags, tagChoices } from './tags.mjs';
import { sessions, scan, task, taskDownload, collectVideo, assets, asset } from './history.mjs';
import { listControls, prepare, review, send } from './generate.mjs';
import {
  projects,
  openBoard,
  projectCard,
  canvasAction,
  sendNode,
  collectNode,
  videoKey,
} from './canvas.mjs';
import { Deliveries } from './delivery.mjs';
import { tools } from './tools.mjs';
import { ApiRuntime } from './api.mjs';
import { loadSession, SparkHTTP, signIn } from './http.mjs';

export class Runtime {
  constructor(session = new Session(), enqueue = (fn) => fn(), read = loadSession) {
    this.session = session;
    this.read = read;
    this.clients = new Map();
    this.pending = new Map();
    this.enqueue = enqueue;
    this.tickets = new Tickets();
    this.deliveries = new Deliveries(enqueue);
  }
  async call(client, tool, input, disconnected) {
    const execute = () => (disconnected?.() ? undefined : this.#execute(client, tool, input));
    if (tool === 'spark_delivery' || tool === 'spark_health') return execute();
    // Protect draft and session changes within one connection. Reserve the
    // shared queue for Chrome, submissions and versioned canvas mutations.
    const previous = this.pending.get(client) ?? Promise.resolve();
    const current = previous.then(() => {
      const browser =
        tool === 'spark_open' ? input?.mode === 'browser' : this.clients.get(client)?.mode === 'browser';
      const exclusive =
        browser ||
        tool === 'spark_submit' ||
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
    const a = tools[tool].schema.parse(input);
    if (a.tag) requireTag(a.tag);
    const session = this.session,
      tickets = this.tickets;
    const gen = () => session.page('generate'),
      works = () => session.page('assets'),
      list = () => session.page('canvas');
    const active = this.clients.get(client);
    if (tool === 'spark_health') return { ...(await session.status()), mode: active?.mode ?? null };
    const direct = !active && session instanceof Session && directTools.has(tool);
    if (tool === 'spark_open' || direct) {
      if (a.mode === 'browser') {
        this.clients.set(client, { mode: 'browser' });
        return { ...(await session.open(a.area)), mode: 'browser' };
      }
      const credentials = await this.read();
      if (!credentials) {
        this.clients.delete(client);
        check(!direct, '请先调用 spark_open 连接 SparkAI。' + signIn);
        return { area: a.area, mode: 'api', ready: false, loginRequired: true, message: signIn };
      }
      const runtime =
        active?.mode === 'api' && hash(credentials) === hash(active.api.session)
          ? active
          : new ApiRuntime(client, new SparkHTTP(credentials, fetch, this.read), this.deliveries);
      runtime.mode = 'api';
      this.clients.set(client, runtime);
      if (direct) return { ...(await runtime.call(tool, a)), mode: 'api' };
      return runtime.open(a.area);
    }
    if (tool === 'spark_delivery') return this.deliveries.read(client, a);
    if (active?.mode === 'api') return { ...(await active.call(tool, a)), mode: 'api' };
    if (!active && session instanceof Session && tool !== 'spark_submit')
      throw new Error('请先调用 spark_open 连接 SparkAI 接口。');
    if (tool === 'spark_submit') {
      const item = tickets.take(client, a.ticket);
      check(hash(item.tag) === hash(a.tag), '标签与已核对的草稿不一致，未提交。');
      if (item.scope === 'canvas') {
        const { project, board, nodeId } = item.args;
        const key = hash([project, board, nodeId]);
        const before = a.autoDeliver && item.video ? await videoKey(item.page, nodeId) : null;
        const result = await sendNode(session, item, tickets);
        this.deliveries.supersede(key);
        if (!item.video || !a.autoDeliver || result.submission !== 'observed') return result;
        const poll = () => collectNode(session, item, before, a.deliveryMode);
        return { ...result, ...this.deliveries.start(client, poll, key) };
      }
      check(item.page === session.pages.get('generate'), '生成窗口已更换。');
      const result = await send(item.page, item, tickets);
      if (result.submission !== 'observed' || !a.autoDeliver) return result;
      let scans = 0;
      const poll = () => {
        check(item.page === session.pages.get('generate'), '原生成窗口已更换。');
        return collectVideo(item.page, result, ++scans % 4 === 0, a.deliveryMode);
      };
      return { ...result, ...this.deliveries.start(client, poll) };
    }
    if (tool === 'spark_binding' || tool === 'spark_bind') {
      const p = await (a.project ? list() : gen());
      const card = a.project ? await projectCard(p, a.project) : null;
      if (tool === 'spark_binding') return inspectTags(p, card);
      tickets.invalidate(card ? 'canvas' : 'generate');
      return saveTags(p, a, card);
    }
    switch (tool) {
      case 'spark_tags':
        return tagChoices(await gen(), a);
      case 'spark_new_session':
        tickets.invalidate('generate');
        return saveTags(await gen(), a);
      case 'spark_sessions':
        return sessions(await gen());
      case 'spark_switch_session':
        tickets.invalidate('generate');
        return sessions(await gen(), a.name);
      case 'spark_controls':
        return listControls(await gen());
      case 'spark_review':
        return review(await gen(), a, tickets, client);
      case 'spark_prepare':
        return prepare(await gen(), a, tickets, client);
      case 'spark_tasks':
        return scan(await gen(), a);
      case 'spark_task':
        return task(await gen(), a);
      case 'spark_download':
        return taskDownload(await gen(), a);
      case 'spark_assets':
        return assets(await works(), a);
      case 'spark_asset':
        return asset(await works(), a);
      case 'spark_asset_download':
        return asset(await works(), a, true);
      case 'spark_canvas_projects':
        return { projects: await projects(await list()) };
      case 'spark_canvas_open':
        return openBoard(session, a);
      default:
        check(tool.startsWith('spark_canvas_'), '未知操作。');
        return canvasAction(session, tool.slice('spark_canvas_'.length), a, tickets, client);
    }
  }
}
