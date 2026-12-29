import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { check, hash, plan, publicPlan, validateFiles, unique, Tickets } from './domain.mjs';
import { id } from './http.mjs';
import {
  tree,
  tagChoices,
  selectTag,
  binding,
  conversations,
  conversationsList,
  projects,
  findProject,
  history,
  taskDetail,
  taskRow,
  videoSource,
  pollTask,
  taskState,
  listAssets,
  getAsset,
} from './api-history.mjs';
import { models, selectVideo, modelChoices, validateMedia, videoRequest } from './api-models.mjs';
import { kinds, upload, saveMedia } from './api-media.mjs';
import { previewTask, taskPlayback, shotPlan, noPlayback } from './playback.mjs';
import { ParagraphStore, lookupParagraph } from './paragraphs.mjs';
import { directorInput } from './parameters.mjs';
import { TagMemory, requireTag, scriptTag, askTag } from './tags.mjs';
import { linkTake, cutAction, saveSegmentName, pickSummary } from './cuts.mjs';
import { invalidate, remember, withFresh } from './cache.mjs';
import {
  canvas,
  canvasAction,
  canvasIdentity,
  prepareNode,
  markSubmitted,
  finishNode,
} from './api-canvas.mjs';

// One state per MCP connection. Only scoped playback URLs can reach the renderer.
export class ApiRuntime {
  constructor(
    client,
    api,
    deliveries,
    media = { upload, save: saveMedia },
    paragraphs = new ParagraphStore(),
    receipts = null,
  ) {
    this.client = client;
    this.api = api;
    this.deliveries = deliveries;
    this.media = media;
    this.paragraphs = paragraphs;
    this.tags = new TagMemory();
    this.tickets = new Tickets();
    this.keys = new Map();
    this.receipts = receipts;
    this.uploads = new Map();
    this.hints = new Map();
  }
  async open(area) {
    let session;
    if (area === 'generate') {
      const items = await conversationsList(this.api);
      const match = items.find((r) => id(r.id) === this.current) ?? items[0];
      this.current = match ? id(match.id) : undefined;
      this.currentTitle = match?.title;
      session = this.currentTitle;
    } else if (area === 'canvas') await canvasAction(this.api, 'spark_canvas_projects', {});
    else await listAssets(this.api, this.keys, { offset: 0, limit: 1 });
    return { area, session, ready: true, mode: 'api', browserRequired: false };
  }
  // Select by exact name, or keep the current session. Preparing a new draft may
  // move to a named session, but never away from a draft that is still pending.
  async session(name, { fresh = false, move = false } = {}) {
    const list = await conversationsList(this.api, { fresh });
    const current = name
      ? unique(list, (c) => c.title === name, '会话')
      : this.current
        ? list.find((c) => id(c.id) === this.current)
        : list[0];
    check(current, '没有选定会话，请列出会话或新建已打标签的会话。');
    if (this.current && !(move && !this.draft))
      check(id(current.id) === this.current, '请先用 spark_switch_session 切换到指定会话。');
    this.current = id(current.id);
    this.currentTitle = current.title;
    return current;
  }
  async createSession(title, tag, tags) {
    const api = this.api;
    const result = await api.post(conversations, {
      title,
      tagIds: [selectTag(tags, tag)],
      isPinned: false,
    });
    this.current = id(result?.id ?? result);
    this.currentTitle = title;
    this.draft = null;
    this.tickets.invalidate('generate');
    // Verify the new ID, not its title. An older session may share the name.
    const saved = (await conversationsList(api, { fresh: true })).find((c) => id(c.id) === this.current);
    check(saved, '会话「' + title + '」已创建，但尚未出现在列表。请用 spark_sessions 核对，不要重复新建。');
    const bound = binding(tags, saved, tag);
    this.tags.remember({ session: title }, tag);
    return { session: saved, tag: bound };
  }
  async bind(tool, a) {
    const api = this.api;
    if (tool === 'spark_tags') {
      if (a.primary)
        return withFresh(api, async (fresh) => tagChoices(await tree(api, { fresh: fresh || a.refresh }), a.primary));
      // A new project can make a familiar name ambiguous. Match scripts live.
      const tags = await tree(api, { fresh: a.refresh || !!a.script });
      const known = this.tags.recall(a);
      const tag = known?.tag ?? (a.script && scriptTag(tags, a.script));
      if (tag) {
        selectTag(tags, tag);
        if (known?.source !== 'paragraph') this.tags.remember(a, tag);
        return {
          tag,
          source: known?.source ?? 'script',
          next: '已识别项目标签，直接沿用，无需向用户重复询问。',
        };
      }
      return {
        ...tagChoices(tags),
        ...(a.script || a.paragraphId || a.supersedes || a.session || a.project
          ? { status: 'needs_tag' }
          : {}),
      };
    }
    if (tool === 'spark_new_session') {
      check(!this.draft, '请先处理本连接中未提交的草稿。');
      const tags = await withFresh(api, async (fresh) => {
        const found = await tree(api, { fresh });
        selectTag(found, a.tag);
        return found;
      });
      const { tag } = await this.createSession(a.title, a.tag, tags);
      return { changed: true, title: a.title, tag };
    }
    // Bindings decide where credits are charged. Always read them live here.
    const live = { fresh: true };
    const read = () => (a.project ? findProject(api, a.project, live) : this.session(undefined, live));
    const [current, tags] = await Promise.all([read(), tree(api, live)]);
    if (tool === 'spark_binding') return binding(tags, current);
    const tagId = selectTag(tags, a.tag),
      key = id(current.id);
    check(a.confirmChange === true, '改绑需要单独授权。');
    if (a.project) await api.put(projects + '/' + key + '/ip', { ipId: tagId });
    else {
      check((current.tags || []).length <= 1, '原会话有多个标签，无法安全改绑。');
      await api.put(conversations + '/' + key, {
        id: key,
        title: current.title,
        tagIds: [tagId],
        isPinned: current.isPinned,
      });
      this.draft = null;
    }
    this.tickets.invalidate(a.project ? 'canvas' : 'generate');
    invalidate(api, 'sessions', 'projects');
    const updated = await read();
    check(id(updated.id) === key, '改绑结果须核实，禁止自动重试。');
    const tag = binding(tags, updated, a.tag);
    this.tags.rebind({ project: a.project, session: updated.title }, a.tag);
    return { changed: true, title: updated.title, tag };
  }
  issue(draft, scope, tag) {
    return {
      ...draft.result,
      tag,
      ...this.tickets.issue(this.client, scope, draft.identity, { draft, tag }),
      next: '展示标签、素材、参数和提示词，不再询问标签。用户确认本次额度消耗后，用返回的 ticket 和 tag 提交。',
    };
  }
  async prepare(a, review = false) {
    const api = this.api;
    if (a.newSession) return this.prepareInNewSession(a);
    const [session, tags, list, tag] = await withFresh(api, async (fresh) => {
      const [session, tags, list] = await Promise.all([
        // The binding decides who pays. Never verify it against a cached list.
        this.session(a.session, { fresh: true, move: !review }),
        tree(api, { fresh }),
        review ? null : models(api, { fresh }),
      ]);
      return [session, tags, list, binding(tags, session, a.tag)];
    });
    this.tags.remember({ ...a, session: session.title }, a.tag);
    const identity = [id(session.id), session.title, selectTag(tags, a.tag), tag];
    this.tickets.invalidate('generate');
    if (review) {
      check(
        this.draft && hash(this.draft.identity) === hash(identity),
        '没有本连接准备的草稿。请使用 spark_prepare 准备后再复核。',
      );
      for (const [k, v] of Object.entries(this.draft.result.settings))
        check(a[k] == null || a[k] === v, '复核参数有变化，请重新准备。');
      return this.issue(this.draft, 'generate', a.tag);
    }
    check(!this.draft || a.replace, 'API 草稿已存在，请先核对，确认覆盖后传 replace=true。');
    const build = plan(a.prompt, a.references);
    await validateFiles(build.files);
    const options = selectVideo(list, a, session.title);
    if (options.pending) return options.pending;
    const { m, settings } = options;
    validateMedia(
      m,
      settings,
      build.files.map((f) => ({ kind: kinds[f.kind] })),
    );
    return this.compose(a, { build, m, settings, session, identity, tag });
  }
  // Check everything that can fail before creating the session, so a missing
  // parameter or a wrong file never leaves an empty session behind.
  async prepareInNewSession(a) {
    const api = this.api,
      title = a.newSession;
    check(!a.session, 'session 和 newSession 只能传一个。');
    check(!this.draft || a.replace, 'API 草稿已存在，请先核对，确认覆盖后传 replace=true。');
    const [tags, list] = await withFresh(api, async (fresh) => {
      const found = await Promise.all([tree(api, { fresh }), models(api, { fresh })]);
      selectTag(found[0], a.tag);
      return found;
    });
    const build = plan(a.prompt, a.references);
    await validateFiles(build.files);
    const options = selectVideo(list, a);
    if (options.pending) return options.pending;
    const { m, settings } = options;
    validateMedia(
      m,
      settings,
      build.files.map((f) => ({ kind: kinds[f.kind] })),
    );
    const { session, tag } = await this.createSession(title, a.tag, tags);
    this.tags.remember({ ...a, session: title }, a.tag);
    const identity = [id(session.id), session.title, selectTag(tags, a.tag), tag];
    try {
      const draft = await this.compose(a, { build, m, settings, session, identity, tag });
      return { ...draft, sessionCreated: true };
    } catch (error) {
      throw new Error(error.message + ' 会话「' + title + '」已创建，重试时传 session，不要再传 newSession。');
    }
  }
  // Reuse an upload only while the same file is unchanged on disk, within this
  // login. Storage keys belong to the account and space, never to a signed URL.
  async uploadFiles(files) {
    const known = files.map((f) => f.stamp && this.uploads.get(f.stamp));
    const usable = known.map((k) => (k && Date.now() - k.at < 30 * 60000 ? k.ref : null));
    const missing = files.filter((_, i) => !usable[i]);
    const sent = missing.length ? await this.media.upload(this.api, missing) : [];
    let next = 0;
    return files
      .map((file, i) => {
        if (usable[i]) return { ...usable[i] };
        const ref = sent[next++];
        if (ref && file.stamp) remember(this.uploads, file.stamp, { ref: { ...ref }, at: Date.now() }, 100);
        return ref;
      })
      .filter(Boolean);
  }
  async compose(a, { build, m, settings, session, identity, tag }) {
    const files = await this.uploadFiles(build.files);
    const request = videoRequest(m, settings, build.canonical, files, { conversationId: id(session.id) });
    const result = {
      ...publicPlan(build),
      ...(a.paragraphId ? { paragraphId: a.paragraphId } : {}),
      ...(a.segmentName ? { segmentName: a.segmentName } : {}),
      session: session.title,
      tag,
      settings,
      uploaded: files.length > 0,
    };
    this.draft = { result, identity, request, isVideo: true, supersedes: a.supersedes };
    return this.issue(this.draft, 'generate', a.tag);
  }
  async submit(a) {
    check(a.deliveryMode === undefined || a.deliveryMode === 'online', '仅支持专属播放器回传，未提交。');
    const item = this.tickets.take(this.client, a.ticket),
      { draft } = item;
    check(a.confirmSpend === true && hash(item.tag) === hash(a.tag), '项目标签或额度确认不一致，未提交。');
    const api = this.api,
      onCanvas = item.scope === 'canvas';
    let board;
    const playbackOptions = {
      model: draft.result.settings.model,
      resolution: draft.result.settings.resolution,
    };
    if (onCanvas) {
      board = await canvas(api, draft.args, { fresh: true });
      this.tickets.verify(item, canvasIdentity(board));
    } else {
      check(this.draft === draft, '草稿已变化。');
      const live = { fresh: true };
      const [current, tags] = await Promise.all([this.session(draft.result.session, live), tree(api, live)]);
      this.tickets.verify(item, [
        id(current.id),
        current.title,
        selectTag(tags, a.tag),
        binding(tags, current, a.tag),
      ]);
    }
    // Leave a trace first. If the service stops mid-request, the conversation
    // can still tell that this task may exist and must not be submitted again.
    const record = this.receiptFor(draft, a.tag, onCanvas, playbackOptions);
    await this.keep(record);
    // This is the only chargeable request. Never replay it, including on an unknown response.
    let taskId;
    try {
      const created = await api.post(draft.request.path, draft.request.body);
      taskId = id(created.taskId);
    } catch {
      if (!onCanvas) this.draft = null;
      await this.keep(record, { state: 'unknown' });
      return {
        submission: 'unknown',
        retry: false,
        warning: '提交结果未确认，请核对任务列表或画布，禁止自动重试或再次提交。',
      };
    }
    await this.keep(record, { state: 'submitted', taskId });
    remember(this.hints, taskId, record.scope.conversationId ?? '', 300);
    const result = {
      submission: 'observed',
      id: taskId,
      retry: false,
      tag: draft.result.tag,
      session: draft.result.session,
    };
    // A local write failure must never conceal an accepted generation or cause a second POST.
    if (draft.result.paragraphId) {
      result.paragraphId = draft.result.paragraphId;
      try {
        await this.paragraphs.record(api.session, result.paragraphId, taskId, draft.request.body, {
          ...shotPlan(draft.result.prompt),
          ...playbackOptions,
        });
        result.paragraphLinked = true;
        try {
          await linkTake(
            this.paragraphs,
            api.session,
            result.paragraphId,
            taskId,
            draft.supersedes ?? draft.args?.supersedes,
          );
        } catch {
          result.warning = '段落已关联，跨版本索引更新失败。请保留任务 ID，勿重复生成。';
        }
      } catch {
        result.paragraphLinked = false;
        result.warning = '任务已创建，但本机未能保存段落关联。请保留任务 ID，禁止重新提交。';
      }
    }
    if (draft.isVideo && draft.result.segmentName) {
      try {
        result.segmentName = await saveSegmentName(
          this.paragraphs,
          api.session,
          taskId,
          draft.result.segmentName,
        );
      } catch {
        result.warning = (result.warning ?? '') + ' 本机片段名称未保存，可在播放器补填，勿重复提交。';
      }
    }
    let key,
      sync = onCanvas;
    if (onCanvas) {
      result.nodeId = draft.args.nodeId;
      key = hash([board.scope, draft.args.nodeId]);
      this.deliveries.supersede(key);
      try {
        await markSubmitted(api, board, draft.args.nodeId, taskId);
      } catch {
        sync = false;
        result.warning = (result.warning ?? '') + '任务已创建，但画布写回未确认，请核对原节点，不要重提。';
      }
    } else this.draft = null;
    const deliver = draft.isVideo && a.autoDeliver !== false;
    if (!sync && !deliver) return result;
    let missingUrl = 0;
    const poll = async () => {
      const task = await pollTask(api, taskId, onCanvas);
      const state = taskState(task.status);
      if (!['ready', 'cancelled', 'failed', 'expired'].includes(state)) return { state };
      // A status change may arrive just before the playback URL. Only repeat
      // read-only status requests, never POST the generation again.
      if (
        !onCanvas &&
        state === 'ready' &&
        deliver &&
        !task.videoPlayUrl &&
        !task.result?.url &&
        missingUrl++ < 2
      )
        return { state: 'preparing_preview' };
      const preview =
        state === 'ready' && deliver
          ? previewTask(api, task, onCanvas ? task.result?.url : undefined, {
              prompt: draft.result.prompt,
              ...playbackOptions,
              source: onCanvas ? 'canvas' : 'session',
            })
          : null;
      let warning;
      if (sync) {
        try {
          await finishNode(api, draft, task);
        } catch {
          warning = '画布结果同步未确认，请核对节点，不要重新提交。';
        }
      }
      if (state !== 'ready') return { state, warning };
      if (!deliver) return { state: 'synced', warning };
      return { ...(await preview), warning };
    };
    const receipt = this.deliveries.start(this.client, poll, key, {
      independent: !onCanvas,
      paragraphId: result.paragraphId,
      deliveryId: record.deliveryId,
      changed: (state) => this.keep(record, { state }),
    });
    return deliver ? { ...result, ...receipt } : result;
  }
  receiptFor(draft, tag, onCanvas, { model, resolution }) {
    const { result, request, args = {} } = draft;
    const { conversationId, projectId, canvasId, canvasNodeId } = request.body;
    const short = (v) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
    const now = new Date().toISOString();
    return {
      deliveryId: randomUUID(),
      account: this.receipts?.account(this.api.session),
      state: 'confirmed',
      submittedAt: now,
      updatedAt: now,
      scope: onCanvas ? { projectId, canvasId, canvasNodeId } : { conversationId },
      tag,
      isVideo: !!draft.isVideo,
      session: short(result.session),
      project: short(args.project),
      board: short(args.board),
      paragraphId: result.paragraphId,
      supersedes: draft.supersedes ?? args.supersedes,
      segmentName: result.segmentName,
      model: short(model),
      resolution: short(resolution),
      ...shotPlan(result.prompt),
      references: result.references?.map((r) => short(r.label + ' ' + basename(r.name))),
    };
  }
  // Recovery is a convenience. Its failure must never affect a paid task.
  async keep(record, change = {}) {
    if (!this.receipts) return;
    const states = { playable: 'ready', synced: 'ready', no_preview: 'ready', preparing_preview: 'running' };
    const state = states[change.state] ?? change.state ?? record.state;
    // Local endings such as a timeout say nothing about the remote task.
    if (['timeout', 'stopped', 'waiting'].includes(state)) return;
    Object.assign(record, change, { state, updatedAt: new Date().toISOString() });
    const copy = { ...record };
    const write = (this.writes ?? Promise.resolve()).then(async () => {
      await this.receipts.save(copy);
      if (copy.state === 'submitted') await this.receipts.prune();
    });
    this.writes = write.catch(() => {});
    await this.writes;
  }
  // Continue a known task after a restart. Reads only: no submission and no
  // canvas write-back, because the original draft is no longer in memory.
  follow(record) {
    const api = this.api,
      onCanvas = !!record.scope.canvasId;
    const poll = async () => {
      const task = await pollTask(api, record.taskId, onCanvas);
      for (const [field, value] of Object.entries(record.scope))
        check(task[field] == null || id(task[field]) === value, '任务与原会话或画布不匹配。');
      const state = taskState(task.status);
      if (!['ready', 'cancelled', 'failed', 'expired'].includes(state)) return { state };
      const warning = onCanvas ? '服务重启后不再自动写回画布，请核对原节点。' : undefined;
      if (state !== 'ready') return { state, warning };
      if (!record.isVideo) return { state: 'synced', warning };
      const { shotStarts, shotCount, model, resolution } = record;
      return {
        ...(await previewTask(api, task, onCanvas ? task.result?.url : undefined, {
          shotStarts,
          shotCount,
          model,
          resolution,
          recover: true,
          source: onCanvas ? 'canvas' : 'session',
        })),
        warning,
      };
    };
    const { projectId, canvasId, canvasNodeId } = record.scope;
    const key = onCanvas ? hash([{ projectId, canvasId }, canvasNodeId]) : undefined;
    this.deliveries.start(this.client, poll, key, {
      independent: true,
      paragraphId: record.paragraphId,
      deliveryId: record.deliveryId,
      changed: (state) => this.keep(record, { state }),
    });
  }
  async resume({ deliveryId, taskId, paragraphId, limit }) {
    const { session } = this.api;
    const found = this.receipts
      ? await this.receipts.list(
          session,
          (r) =>
            (!deliveryId || r.deliveryId === deliveryId) &&
            (!taskId || r.taskId === taskId) &&
            (!paragraphId || r.paragraphId === paragraphId || r.supersedes === paragraphId),
        )
      : [];
    const rows = found.slice(0, limit);
    const picks = await pickSummary(
      this.paragraphs,
      session,
      rows.map((r) => r.taskId),
    ).catch(() => ({}));
    const tasks = rows.map(({ account, scope, updatedAt, isVideo, shotCount, shotStarts, resolution, ...row }) => ({
      ...row,
      state: ['confirmed', 'unknown'].includes(row.state) ? 'submission_unknown' : row.state,
      ...(row.references?.length ? {} : { references: undefined }),
      ...(scope.canvasNodeId ? { nodeId: scope.canvasNodeId } : {}),
      ...(picks[row.taskId] ? { picks: picks[row.taskId] } : {}),
    }));
    const { draft } = this;
    return {
      tasks,
      ...(found.length > rows.length ? { total: found.length } : {}),
      ...(draft
        ? {
            draft: {
              state: 'prepared',
              session: draft.result.session,
              paragraphId: draft.result.paragraphId,
              next: '未提交。用 spark_review 取得新凭据，仍需用户确认额度。',
            },
          }
        : {}),
      next: !tasks.length
        ? '本机没有该账号的匹配记录。请查原会话的 spark_tasks，勿直接重新生成。'
        : tasks.some((t) => t.state === 'submission_unknown')
          ? 'submission_unknown 可能已扣费，先用 spark_tasks 核对，禁止直接重提。'
          : '未完成的用 deliveryId 调 spark_delivery，已完成的用 spark_replay 播放。',
    };
  }
  // Find the label without another model round trip. Every source is checked
  // against the live binding before a draft or a ticket is created.
  async resolveTag(tool, a) {
    if (a.tag) return { tag: a.tag };
    const session = a.newSession ?? a.session ?? this.currentTitle;
    const known = this.tags.recall({ ...a, session });
    if (known) return known;
    const ids = [a.paragraphId, a.supersedes].filter(Boolean);
    if (ids.length && this.receipts) {
      const past = await this.receipts.list(this.api.session, (r) => ids.includes(r.paragraphId));
      if (past.length) return { tag: past[0].tag, source: 'paragraph' };
    }
    if (tool !== 'spark_prepare') return {};
    const tags = await tree(this.api, { fresh: true });
    const tag = scriptTag(tags, [a.segmentName, a.newSession, a.prompt].filter(Boolean).join('\n'));
    if (tag) return { tag, source: 'script' };
    const names = tags.map((t) => t.name).slice(0, 40);
    throw new Error(askTag + (names.length ? '可选一级项目 ' + names.join('、') : ''));
  }
  async call(tool, a) {
    if (tool === 'spark_resume') return this.resume(a);
    if (tool.endsWith('_download')) check(a.confirmDownload === true, '请先取得用户对本次下载的明确授权。');
    const api = this.api;
    if (tool === 'spark_prepare' || tool === 'spark_canvas_prepare') {
      a = directorInput(a);
      const { tag, source } = await this.resolveTag(tool, a);
      requireTag(tag);
      a = { ...a, tag };
      if (source === 'script') {
        const result = await this.prepare(a);
        return result.ticket ? { ...result, tagSource: 'script' } : result;
      }
    }
    if (tool.startsWith('spark_cut_')) return cutAction(api, this.paragraphs, tool, a);
    if (tool === 'spark_paragraph') return lookupParagraph(api, this.paragraphs, a, this.current);
    if (['spark_tags', 'spark_binding', 'spark_new_session', 'spark_bind'].includes(tool))
      return this.bind(tool, a);
    if (tool === 'spark_sessions' || tool === 'spark_switch_session') {
      const find = async (fresh) => {
        const list = await conversationsList(api, { fresh });
        return [list, a.name && unique(list, (s) => s.title === a.name, '会话')];
      };
      const [list, next] = await withFresh(api, find);
      if (next) {
        check(!this.draft || id(next.id) === this.current, '存在尚未提交的草稿，未切换。');
        this.current = id(next.id);
        this.currentTitle = next.title;
      }
      const active = list.find((s) => id(s.id) === this.current) ?? (!this.current ? list[0] : null);
      if (active) {
        this.current = id(active.id);
        this.currentTitle = active.title;
      }
      return { current: active?.title, names: list.map((s) => s.title) };
    }
    if (tool === 'spark_controls') {
      const list = await models(api, { fresh: a.refresh });
      const shown = a.model ? [modelChoices(list, a.model).m] : list;
      return {
        choices: { model: list.map((m) => m.label) },
        byModel: shown.map((m) => ({ model: m.label, ...modelChoices(list, m.label).choices })),
      };
    }
    if (tool === 'spark_prepare' || tool === 'spark_review') return this.prepare(a, tool === 'spark_review');
    if (tool === 'spark_canvas_prepare') {
      this.tickets.invalidate('canvas');
      const draft = await prepareNode(api, a);
      this.tags.remember(a, a.tag);
      return draft.pending ?? this.issue(draft, 'canvas', a.tag);
    }
    if (tool === 'spark_submit') return this.submit(a);
    if (['spark_tasks', 'spark_download', 'spark_task'].includes(tool)) {
      // The detail endpoint validates the selected ID and returns the live title.
      const current = this.current ? { id: this.current, title: this.currentTitle } : await this.session();
      if (tool === 'spark_tasks') return history(api, current, a);
      const raw = await taskDetail(api, current, a, a.preview ? taskPlayback : videoSource, this.hints);
      const row = taskRow(raw);
      if (a.preview && row.state === 'ready')
        return {
          session: raw.sessionTitle,
          ...(await previewTask(api, raw, undefined, { ...a, model: row.model, resolution: row.resolution })),
        };
      if (tool === 'spark_task') return { session: raw.sessionTitle, ...row };
      check(row.canDownload, '当前任务尚不能下载。');
      return this.media.save(api, videoSource(raw), 'task-' + a.id);
    }
    if (tool === 'spark_assets') return listAssets(api, this.keys, a);
    if (tool === 'spark_asset' || tool === 'spark_asset_download') {
      const { assetKey } = a;
      const { asset, task } = await getAsset(api, this.keys, assetKey);
      if (tool === 'spark_asset_download')
        return this.media.save(api, asset.ossObjectKey || videoSource(task || {}), 'asset-' + assetKey);
      if (a.preview) {
        if (!task?.taskId || taskState(task.status) !== 'ready') return noPlayback();
        const expected = asset.ossObjectKey || task.ossVideoObjectKey || task.videoOssObjectKey;
        const result = await previewTask(api, { ...task, taskId: id(task.taskId) }, expected, {
          shotStarts: a.shotStarts,
        });
        // An unmatched asset must not be retried as an unrelated task.
        return result.state === 'playable' ? result : noPlayback();
      }
      return {
        assetKey,
        prompt: task?.promptText ?? '',
        parameters: task ? taskRow(task) : { duration: asset.duration },
      };
    }
    if (tool.startsWith('spark_canvas_')) return canvasAction(api, tool, a, this.media.save);
    throw new Error('未知的 SparkAI 操作。');
  }
}
