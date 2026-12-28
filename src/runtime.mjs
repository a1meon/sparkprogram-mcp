import { Session } from './ui.mjs';
import { Tickets, check, hash } from './domain.mjs';
import { inspectTags, requireTag, saveTags, tagChoices } from './tags.mjs';
import { sessions, scan, task, taskDownload, assets, asset } from './history.mjs';
import { listControls, prepare, review, send } from './generate.mjs';
import { projects, openBoard, projectCard, canvasAction, sendNode } from './canvas.mjs';
import { tools } from './tools.mjs';

export class Runtime {
  constructor(session = new Session()) {
    this.session = session;
    this.tickets = new Tickets();
  }
  async call(client, tool, input) {
    check(Object.hasOwn(tools, tool), '未知操作。');
    const a = tools[tool].schema.parse(input);
    if (a.tag) requireTag(a.tag);
    const session = this.session,
      tickets = this.tickets;
    const gen = () => session.page('generate'),
      works = () => session.page('assets'),
      list = () => session.page('canvas');
    if (tool === 'spark_open') return session.open(a.area);
    if (tool === 'spark_submit') {
      const item = tickets.take(client, a.ticket);
      check(hash(item.tag) === hash(a.tag), '标签与已核对的草稿不一致，未提交。');
      if (item.scope === 'canvas') return sendNode(session, item, tickets);
      check(item.page === session.pages.get('generate'), '生成窗口已更换。');
      return send(item.page, item, tickets);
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
