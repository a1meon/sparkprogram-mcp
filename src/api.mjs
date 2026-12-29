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
import { TagMemory, requireTag, scriptTag } from './tags.mjs';
import { linkTake, cutAction, saveSegmentName } from './cuts.mjs';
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
  ) {
    this.client = client;
    this.api = api;
    this.deliveries = deliveries;
    this.media = media;
    this.paragraphs = paragraphs;
    this.tags = new TagMemory();
    this.tickets = new Tickets();
    this.keys = new Map();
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
  async session(name) {
    const list = await conversationsList(this.api);
    const current = name
      ? unique(list, (c) => c.title === name, '会话')
      : this.current
        ? list.find((c) => id(c.id) === this.current)
        : list[0];
    check(current, '没有选定会话，请列出会话或新建已打标签的会话。');
    if (this.current) check(id(current.id) === this.current, '请先用 spark_switch_session 切换到指定会话。');
    this.current = id(current.id);
    this.currentTitle = current.title;
    return current;
  }
  async bind(tool, a) {
    const api = this.api;
    if (tool === 'spark_tags') {
      const tags = await tree(api);
      if (a.primary) return tagChoices(tags, a.primary);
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
      const tags = await tree(api);
      const tagId = selectTag(tags, a.tag);
      const result = await api.post(conversations, { title: a.title, tagIds: [tagId], isPinned: false });
      this.current = id(result?.id ?? result);
      this.draft = null;
      this.tickets.invalidate('generate');
      const tag = binding(tags, await this.session(a.title), a.tag);
      this.tags.remember({ session: a.title }, a.tag);
      return { changed: true, title: a.title, tag };
    }
    const read = () => (a.project ? findProject(api, a.project) : this.session());
    const [current, tags] = await Promise.all([read(), tree(api)]);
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
      next: '展示已确定的项目标签、素材、参数和提示词，不要重复询问标签。仅在用户确认本次额度消耗后提交，沿用返回的 tag。',
    };
  }
  async prepare(a, review = false) {
    const api = this.api;
    const [session, tags, list] = await Promise.all([
      this.session(a.session),
      tree(api),
      review ? null : models(api),
    ]);
    const tag = binding(tags, session, a.tag);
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
    const files = await this.media.upload(api, build.files);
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
      board = await canvas(api, draft.args);
      this.tickets.verify(item, canvasIdentity(board));
    } else {
      check(this.draft === draft, '草稿已变化。');
      const [current, tags] = await Promise.all([this.session(draft.result.session), tree(api)]);
      this.tickets.verify(item, [
        id(current.id),
        current.title,
        selectTag(tags, a.tag),
        binding(tags, current, a.tag),
      ]);
    }
    // This is the only chargeable request. Never replay it, including on an unknown response.
    let taskId;
    try {
      const created = await api.post(draft.request.path, draft.request.body);
      taskId = id(created.taskId);
    } catch {
      if (!onCanvas) this.draft = null;
      return {
        submission: 'unknown',
        retry: false,
        warning: '提交结果未确认，请核对任务列表或画布，禁止自动重试或再次提交。',
      };
    }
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
    });
    return deliver ? { ...result, ...receipt } : result;
  }
  async call(tool, a) {
    if (tool.endsWith('_download')) check(a.confirmDownload === true, '请先取得用户对本次下载的明确授权。');
    const api = this.api;
    if (tool === 'spark_prepare' || tool === 'spark_canvas_prepare') {
      a = directorInput(a);
      const tag = a.tag ?? this.tags.recall({ ...a, session: a.session ?? this.currentTitle })?.tag;
      requireTag(tag);
      a = { ...a, tag };
    }
    if (tool.startsWith('spark_cut_')) return cutAction(api, this.paragraphs, tool, a);
    if (tool === 'spark_paragraph') return lookupParagraph(api, this.paragraphs, a, this.current);
    if (['spark_tags', 'spark_binding', 'spark_new_session', 'spark_bind'].includes(tool))
      return this.bind(tool, a);
    if (tool === 'spark_sessions' || tool === 'spark_switch_session') {
      const list = await conversationsList(api);
      if (a.name) {
        const next = unique(list, (s) => s.title === a.name, '会话');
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
      const list = await models(api);
      return {
        choices: { model: list.map((m) => m.label) },
        byModel: list.map((m) => ({ model: m.label, ...modelChoices(list, m.label).choices })),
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
      const raw = await taskDetail(api, current, a, a.preview ? taskPlayback : videoSource);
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
