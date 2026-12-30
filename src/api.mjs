import { randomInt, randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { check, compact, hash, plan, publicPlan, validateFiles, unique, Tickets, sleep } from './domain.mjs';
import { id, transientRead, verifyLogin, needsLogin } from './http.mjs';
import {
  tree,
  tagChoices,
  selectTag,
  binding,
  conversations,
  conversationsList,
  projects,
  projectList,
  canvasBillingIndex,
  canvasMaterials,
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
import { kinds, missing, saveMedia, thumbnails, upload } from './api-media.mjs';
import { previewTask, taskPlayback, shotPlan, noPlayback } from './playback.mjs';
import { ParagraphStore, lookupParagraph } from './paragraphs.mjs';
import { confirmQuestion, directorInput, showQuestion } from './parameters.mjs';
import { TagMemory, requireTag, scriptTag, askTag } from './tags.mjs';
import { askSession, checkReplace, misplaced, placeSession, readChoice, segmentKey, sessionQuestion } from './sessions.mjs';
import { watch } from './watch.mjs';
import { Retakes } from './retake.mjs';
import { allSegments, linkTake, cutAction, saveBoard, saveOrigin, saveSegmentName, pickSummary, storyboardOf } from './cuts.mjs';
import { planBoard, reviewSummary } from './storyboard.mjs';
import { failed, findSegments } from './segments.mjs';
import { draftSource, hasVideoInput, madeAt, tokensOf } from './spend.mjs';
import { invalidate, remember, withFresh } from './cache.mjs';
import {
  canvas,
  canvasAction,
  canvasIdentity,
  prepareNode,
  markSubmitted,
  finishNode,
} from './api-canvas.mjs';

// The user may take a while to answer. A check holds no right to spend.
const checkFor = 60 * 60000;
function optionalBillingData(error) {
  if (needsLogin(error.message)) throw error;
  return null;
}
const contentOf = (a, build, settings) =>
  hash([a.tag, settings, build.canonical, build.files.map((f) => [f.label, f.stamp])]);
function sameContent(agreed, a, build, settings) {
  check(
    agreed.digest === contentOf(a, build, settings),
    '素材文件或参数在用户同意后有变化。请重新调用 spark_check 并再次确认，未上传或提交。',
  );
}
// A new version needs an ID of its own. The user never has to think of one.
const newParagraph = () => 'SD-' + Array.from({ length: 6 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[randomInt(32)]).join('');
const segmentLabel = ({ segmentName, paragraphId }) =>
  segmentName && paragraphId ? segmentName + '（' + paragraphId + '）' : (segmentName ?? paragraphId);
// One state per MCP connection. Only scoped playback URLs can reach the renderer.
export class ApiRuntime {
  constructor(
    client,
    api,
    deliveries,
    media = { upload, save: saveMedia, missing, thumbnails },
    paragraphs = new ParagraphStore(),
    receipts = null,
    spend = null,
  ) {
    this.client = client;
    this.api = api;
    this.deliveries = deliveries;
    this.media = media;
    this.paragraphs = paragraphs;
    this.tags = new TagMemory();
    this.tickets = new Tickets();
    // One draft per segment, so preparing the next never cancels the last.
    this.drafts = new Map();
    this.keys = new Map();
    this.checks = new Map();
    this.made = new Map();
    this.receipts = receipts;
    this.spend = spend;
    this.uploads = new Map();
    this.hints = new Map();
  }
  get draft() {
    return [...this.drafts.values()].at(-1) ?? null;
  }
  // An unnamed draft cannot be told apart from a rewrite. Keep it in place.
  get retakes() {
    return new Retakes({ api: this.api, store: this.paragraphs, receipts: this.receipts, media: this.media });
  }
  get held() {
    return this.drafts.has('');
  }
  drop(key) {
    this.drafts.delete(key);
    this.tickets.invalidate('generate:' + key);
  }
  others(draft) {
    return [...this.drafts.values()].filter((d) => d !== draft).map(({ result }) => ({
      segment: result.segmentName ?? result.paragraphId ?? '未命名',
      session: result.session,
    }));
  }
  async open(area) {
    let session;
    if (area === 'generate') {
      const items = await conversationsList(this.api, { fresh: true });
      const match = items.find((r) => id(r.id) === this.current) ?? items[0];
      this.current = match ? id(match.id) : undefined;
      this.currentTitle = match?.title;
      session = this.currentTitle;
    } else if (area === 'canvas') await projectList(this.api, { fresh: true });
    else await listAssets(this.api, this.keys, { offset: 0, limit: 1 });
    return { area, session, ready: true, mode: 'api', browserRequired: false };
  }
  // Select by exact name, or keep the current session. Preparing a new draft may
  // move to a named session, but never away from a draft that is still pending.
  async session(name, { fresh = false, move = false, named = false } = {}) {
    const list = await conversationsList(this.api, { fresh });
    const current = name
      ? unique(list, (c) => c.title === name, '会话')
      : this.current
        ? list.find((c) => id(c.id) === this.current)
        : list[0];
    check(current, '没有选定会话，请列出会话或新建已打标签的会话。');
    if (this.current && !(move && (named || !this.held)))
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
      check(!this.held, '请先处理本连接中未提交的草稿。');
      const tags = await withFresh(api, async (fresh) => {
        const found = await tree(api, { fresh });
        selectTag(found, a.tag);
        return found;
      });
      const place = await this.place({ ...a, newSession: a.title }, tags);
      if (place.ask)
        return {
          status: 'needs_choice',
          changed: false,
          options: place.ask.options,
          next: '问用户放进哪个会话。沿用时在 spark_prepare 传 session，确认新建时传 separateSession=true 再调用本工具。',
        };
      if (place.use) {
        this.current = id(place.use.id);
        this.currentTitle = place.use.title;
        return { changed: false, sessionReused: true, title: place.use.title, tag: binding(tags, place.use, a.tag) };
      }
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
      for (const key of [...this.drafts.keys()]) this.drop(key);
    }
    if (a.project) this.tickets.invalidate('canvas');
    invalidate(api, 'sessions', 'projects');
    const updated = await read();
    check(id(updated.id) === key, '改绑结果须核实，禁止自动重试。');
    const tag = binding(tags, updated, a.tag);
    this.tags.rebind({ project: a.project, session: updated.title }, a.tag);
    return { changed: true, title: updated.title, tag };
  }
  issue(draft, scope, tag, confirmed = false) {
    const waiting = scope === 'canvas' ? [] : this.others(draft);
    return {
      ...draft.result,
      tag,
      ...this.tickets.issue(this.client, scope, draft.identity, { draft, tag }),
      ...(waiting.length ? { alsoPrepared: waiting } : {}),
      ...(confirmed
        ? {
            confirmed: true,
            next:
              '用户已同意这份内容，用本次的 ticket 和 tag 调 spark_submit，不再重复询问。' +
              (waiting.length ? '其他已同意的段也各用自己的 ticket 提交一次。' : ''),
          }
        : {
            question: confirmQuestion({
              name: segmentLabel(draft.result),
              tag,
              session: draft.result.session,
              settings: draft.result.settings,
              sources: draft.sources,
            }),
            next:
              showQuestion + '用户同意后用 ticket 和 tag 提交。' +
              (waiting.length ? '其他段的凭据仍然有效，可合并成一次询问，再逐段提交。' : ''),
          }),
    };
  }
  // Called by the MCP server while its form waits for the user. This only moves the
  // time limit: use is still single, and the content is still compared live.
  settle({ checkId, ticket, keep }) {
    const item = checkId && this.checks.get(checkId);
    if (item) {
      if (!keep) this.checks.delete(checkId);
      else item.at = Date.now();
      return { valid: keep };
    }
    const expiresAt = ticket && this.tickets.renew(this.client, ticket, keep);
    return { valid: Boolean(expiresAt), ...(expiresAt ? { expiresAt } : {}) };
  }
  // Everything is known and nothing has been sent. Hold exactly this content
  // until the user agrees, then prepare it only if it is still the same.
  async propose(a, { build, settings, sources, session, tag }) {
    const key = segmentKey(a);
    const shots = a.storyboard ? await this.planShots(a) : a.lines && { lines: a.lines };
    for (const [checkId, item] of this.checks) {
      if (item.key !== key || Date.now() - item.at > checkFor) continue;
      check(
        key || a.replace || item.args.prompt === a.prompt,
        '有另一段尚未命名的内容在等用户确认。多段一起生成时，每段传各自的 paragraphId 或 segmentName。改写同一段才传 replace=true。',
      );
      this.checks.delete(checkId);
    }
    const checkId = randomUUID();
    const sessionId = session && id(session.id);
    const item = { key, args: a, board: shots?.board, at: Date.now(), sessionId, digest: contentOf(a, build, settings), retake: a.retake };
    remember(this.checks, checkId, item, 60);
    const { references, unused, prompt } = publicPlan(build);
    // The agent chooses the files of a retake. One without a use in the text
    // was most likely needed by another shot only.
    check(
      !a.retake || !unused.length,
      unused.map((label) => label + '（' + references.find((r) => r.label === label)?.name + '）').join('、') +
        ' 没有写进提示词。这一镜用得到就用 @ 引用，用不到就从 references 去掉，编号重新排。',
    );
    const added = references.filter((_, i) => !a.references?.[i]?.from);
    const waiting = [...this.checks.values()].filter((v) => v !== item && Date.now() - v.at < checkFor).length;
    return {
      status: 'needs_confirmation',
      checkId,
      submitted: false,
      uploaded: false,
      ...(prompt === a.prompt ? {} : { prompt }),
      ...(unused.length ? { unused } : {}),
      // Numbers change when files are left out, so show what each one is now.
      ...(a.retake && references.length
        ? { materials: references.map((r, i) => r.label + '：' + r.name + (a.references[i]?.from ? '（原' + a.references[i].from + '）' : '')) }
        : {}),
      question: confirmQuestion({
        name: segmentLabel(a),
        tag,
        tagSource: a.tagSource,
        session: session?.title ?? a.newSession,
        create: !session,
        settings,
        sources,
        // Files of the earlier version are already stored there.
        uploads: added,
        shots: shots?.lines,
        continuity: a.continuity,
      }),
      next:
        showQuestion +
        (references.length && !added.length ? '素材全部沿用 SparkAI 里已有的文件，不会再上传。' : '') +
        '同意后用 checkId 和相同的 references 调 spark_prepare。要修改就带新参数重新 spark_check。' +
        (waiting ? '还有 ' + waiting + ' 段在等确认，可合并成一次询问，每段的内容都要列全。' : ''),
    };
  }
  // Shots that are already good are not paid for again. Work out which ones are
  // made, and refuse anything that was never kept.
  async planShots({ storyboard, prompt, supersedes, paragraphId }) {
    check(supersedes || paragraphId, '传 storyboard 时需要 supersedes 指明上一版。');
    const now = await storyboardOf(this.paragraphs, this.api.session, { paragraphId: supersedes ?? paragraphId });
    return planBoard(storyboard, now, shotPlan(prompt).shotCount);
  }
  async prepareChecked({ checkId, references = [], ...rest }) {
    const again = '请重新调用 spark_check，未上传或提交。';
    const item = this.checks.get(checkId);
    check(item && Date.now() - item.at < checkFor, '核对结果已失效或已使用。' + again);
    const extra = Object.keys(rest).filter((k) => rest[k] !== undefined && rest[k] !== false);
    check(!extra.length, '参数以用户同意的内容为准，不能在这一步改 ' + extra.join('、') + '。要改' + again);
    const paths = (list) => hash(list.map((r) => r.path ?? 'from:' + r.from));
    check(paths(references) === paths(item.args.references), 'references 与用户同意的素材不一致，请传相同的素材。');
    let args = item.args;
    // The files of the earlier task may be gone, or the account may differ.
    if (args.retake) args = { ...args, ...(await this.retakes.apply(args)).args };
    // Another segment of this batch may have created the same session meanwhile.
    const target = item.sessionId ?? this.made.get(hash([args.newSession, args.tag]))?.after(item.at);
    if (target) {
      check(!this.held || this.current === target, '存在尚未提交的草稿，未切换会话。');
      this.current = target;
      args = { ...args, session: undefined, newSession: undefined, separateSession: undefined, pinned: true };
    }
    const result = await this.prepare(args, { agreed: item });
    check(result.ticket, '会话或参数情况已变化。' + again);
    this.checks.delete(checkId);
    return result;
  }
  // Binding and titles must be live: a wrong guess mixes projects or episodes.
  async place(a, tags) {
    if (a.separateSession) return { create: true };
    return placeSession(await conversationsList(this.api, { fresh: true }), {
      tag: a.tag,
      tagId: selectTag(tags, a.tag),
      segmentName: a.segmentName,
      title: a.newSession,
      current: this.current,
    });
  }
  async review(a) {
    const api = this.api;
    const found = [...this.drafts].filter(
      ([, { result }]) =>
        result.session === a.session &&
        (!a.paragraphId || result.paragraphId === a.paragraphId) &&
        (!a.segmentName || result.segmentName === a.segmentName),
    );
    check(found.length, '没有本连接准备的草稿。请使用 spark_prepare 准备后再复核。');
    check(
      found.length === 1,
      '该会话有多段草稿，请传 paragraphId 或 segmentName 指定一段：' +
        found.map(([, { result }]) => result.segmentName ?? result.paragraphId ?? '未命名').join('、'),
    );
    const [[key, draft]] = found;
    this.tickets.invalidate('generate:' + key);
    const identity = await this.identify(draft, a.tag);
    check(hash(draft.identity) === hash(identity), '会话或标签已变化，请使用 spark_prepare 重新准备。');
    for (const [k, v] of Object.entries(draft.result.settings))
      check(a[k] == null || a[k] === v, '复核参数有变化，请重新准备。');
    return this.issue(draft, 'generate:' + key, a.tag);
  }
  // A draft knows its own conversation. Read it live by ID, never by title.
  async identify(draft, tag) {
    const live = { fresh: true };
    const [list, tags] = await Promise.all([conversationsList(this.api, live), tree(this.api, live)]);
    const session = list.find((c) => id(c.id) === draft.identity[0]);
    check(session, '草稿所在的会话已不存在，请重新准备。');
    return [id(session.id), session.title, selectTag(tags, tag), binding(tags, session, tag)];
  }
  // dry: check only, without any upload, write or change to a waiting draft.
  async prepare(a, { dry = false, agreed } = {}) {
    const api = this.api;
    if (a.newSession) return this.prepareInNewSession(a, { dry, agreed });
    let question;
    const [session, tags, list, tag] = await withFresh(api, async (fresh) => {
      let [session, tags, list] = await Promise.all([
        // The binding decides who pays. Never verify it against a cached list.
        this.session(a.session, { fresh: true, move: true, named: !!segmentKey(a) }),
        tree(api, { fresh }),
        models(api, { fresh }),
      ]);
      if (!a.session && !a.pinned && !this.held) {
        const { bound, other } = misplaced(session, { ...a, tagId: selectTag(tags, a.tag) });
        const place = bound && !other ? {} : await this.place(a, tags);
        if (place.use) {
          session = place.use;
          this.current = id(session.id);
          this.currentTitle = session.title;
        } else if (other && bound) question = place.ask ?? sessionQuestion([session.title], a);
      }
      return [session, tags, list, binding(tags, session, a.tag)];
    });
    // No conversation of this episode exists yet. Creating one is the user's call.
    const taken = checkReplace(this.drafts, a);
    a = { ...a, isNew: await this.isNew(a, taken) };
    if (question) return askSession(question, selectVideo(list, a).pending);
    this.tags.remember({ ...a, session: session.title }, a.tag);
    const identity = [id(session.id), session.title, selectTag(tags, a.tag), tag];
    if (!dry) for (const key of taken) this.tickets.invalidate('generate:' + key);
    const build = plan(a.prompt, a.references);
    await validateFiles(build.files);
    const options = selectVideo(list, a, session.title);
    if (options.pending) return options.pending;
    const { m, settings, sources: own } = options;
    const sources = { ...own, ...a.inherited };
    validateMedia(
      m,
      settings,
      build.files.map((f) => ({ kind: kinds[f.kind] })),
    );
    if (dry) return this.propose(a, { build, settings, sources, session, tag });
    if (agreed) sameContent(agreed, a, build, settings);
    return this.compose(a, { build, m, settings, sources, session, identity, tag, taken, agreed });
  }
  // Check everything that can fail before creating the session, so a missing
  // parameter or a wrong file never leaves an empty session behind.
  async prepareInNewSession(a, { dry, agreed }) {
    const api = this.api,
      title = a.newSession;
    const taken = checkReplace(this.drafts, a);
    a = { ...a, isNew: await this.isNew(a, taken) };
    const [tags, list] = await withFresh(api, async (fresh) => {
      const found = await Promise.all([tree(api, { fresh }), models(api, { fresh })]);
      selectTag(found[0], a.tag);
      return found;
    });
    const build = plan(a.prompt, a.references);
    await validateFiles(build.files);
    const [options, place] = [selectVideo(list, a), await this.place(a, tags)];
    if (place.ask) return askSession(place.ask, options.pending);
    if (options.pending) return options.pending;
    const { m, settings, sources: own } = options;
    const sources = { ...own, ...a.inherited };
    validateMedia(
      m,
      settings,
      build.files.map((f) => ({ kind: kinds[f.kind] })),
    );
    if (dry) {
      const tag = place.use ? binding(tags, place.use, a.tag) : a.tag;
      return this.propose(a, { build, settings, sources, session: place.use, tag });
    }
    if (agreed) sameContent(agreed, a, build, settings);
    if (place.use) {
      // Same project and episode. Continue there instead of adding another.
      const session = place.use,
        tag = binding(tags, session, a.tag);
      this.current = id(session.id);
      this.currentTitle = session.title;
      this.tags.remember({ ...a, session: session.title }, a.tag);
      const identity = [id(session.id), session.title, selectTag(tags, a.tag), tag];
      return { ...(await this.compose(a, { build, m, settings, sources, session, identity, tag, taken, agreed })), sessionReused: true };
    }
    const { session, tag } = await this.createSession(title, a.tag, tags);
    const madeAt = Date.now(),
      madeId = id(session.id);
    remember(this.made, hash([title, a.tag]), { after: (at) => (madeAt >= at ? madeId : undefined) }, 40);
    this.tags.remember({ ...a, session: title }, a.tag);
    const identity = [id(session.id), session.title, selectTag(tags, a.tag), tag];
    try {
      const draft = await this.compose(a, { build, m, settings, sources, session, identity, tag, taken, agreed });
      return { ...draft, sessionCreated: true };
    } catch (error) {
      throw new Error(
        error.message +
          ' 会话「' + title + '」已创建，' +
          (agreed ? '用户同意重试后再用同一个 checkId 调 spark_prepare，会沿用该会话。' : '重试时传 session，不要再传 newSession。'),
      );
    }
  }
  // Reuse an upload only while the same file is unchanged on disk, within this
  // login. Storage keys belong to the account and space, never to a signed URL.
  async uploadFiles(files) {
    const known = files.map((f) => f.stamp && this.uploads.get(f.stamp));
    const usable = known.map((k, i) =>
      files[i].key ? { kind: kinds[files[i].kind], url: files[i].key } : k && Date.now() - k.at < 30 * 60000 ? k.ref : null,
    );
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
  // A known segment already has its own frame. The default is for new ones.
  async isNew(a, taken) {
    if (a.supersedes || taken.length) return false;
    if (!a.paragraphId || !this.receipts) return true;
    return !(await this.receipts.list(this.api.session, (r) => r.paragraphId === a.paragraphId)).length;
  }
  async compose(a, { build, m, settings, sources, session, identity, tag, taken, agreed }) {
    const files = await this.uploadFiles(build.files);
    const request = videoRequest(m, settings, build.canonical, files, { conversationId: id(session.id) });
    const result = {
      ...publicPlan(build),
      ...(a.paragraphId ? { paragraphId: a.paragraphId } : {}),
      ...(a.segmentName ? { segmentName: a.segmentName } : {}),
      session: session.title,
      tag,
      settings,
      uploaded: build.files.some((f) => !f.key),
    };
    for (const old of taken) this.drop(old);
    const key = segmentKey(a);
    const draft = { key, result, identity, request, sources, isVideo: true, supersedes: a.supersedes, board: agreed?.board, retake: agreed?.retake };
    this.drafts.set(key, draft);
    return this.issue(draft, 'generate:' + key, a.tag, !!agreed);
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
      check(this.drafts.get(draft.key) === draft, '草稿已变化。');
      this.tickets.verify(item, await this.identify(draft, a.tag));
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
      if (!onCanvas) this.drop(draft.key);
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
          if (draft.board) await saveBoard(this.paragraphs, api.session, taskId, draft.board);
          const retake = draft.retake ?? draft.args?.retake;
          if (retake) {
            await saveOrigin(this.paragraphs, api.session, taskId, retake);
            result.retakeOf = retake;
          }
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
    } else this.drop(draft.key);
    const deliver = draft.isVideo && a.autoDeliver !== false;
    if (!sync && !deliver) return result;
    const poll = this.watcher({ ...record, taskId }, {
      deliver,
      board: sync ? { ...draft, promptHash: record.promptHash } : undefined,
      preview: { prompt: draft.result.prompt, ...playbackOptions },
    });
    const receipt = this.deliveries.start(this.client, poll, key, {
      independent: true,
      paragraphId: result.paragraphId,
      segmentName: draft.result.segmentName,
      announce: deliver,
      deliveryId: record.deliveryId,
      account: record.account,
      source: record.scope.canvasId ? 'canvas' : 'session',
      changed: (state) => this.keep(record, { state }),
    });
    if (!deliver) return result;
    const waiting = onCanvas ? [] : this.others();
    return {
      ...result,
      ...receipt,
      ...(waiting.length
        ? {
            unsubmitted: waiting,
            next: '还有 ' + waiting.length + ' 段已准备未提交。用户已确认的，先用各自的 ticket 逐段提交，全部提交后再逐个调用 spark_delivery。',
          }
        : {}),
    };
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
      ...(onCanvas ? { promptHash: hash(result.prompt) } : {}),
      references: result.references?.map((r) => short(r.label + ' ' + basename(r.name))),
      withVideo: hasVideoInput({ materialsJson: request.body.content }),
    };
  }
  // Failed videos are free. Counting is separate from delivery and never delays it.
  async videoUsage(record) {
    const task = await pollTask(this.api, record.taskId);
    if (record.scope?.canvasId) {
      for (const [key, value] of Object.entries(record.scope))
        check(task[key] == null || id(task[key]) === value, '用量记录与原画布不匹配。');
    }
    return task;
  }
  async billingTask(task, record) {
    if (draftSource(task) !== undefined || hasVideoInput(task, record) !== undefined) return task;
    let row;
    if (task.canvasNodeId != null && task.videoAssetId != null)
      row = await canvasMaterials(this.api, task).catch(optionalBillingData);
    else if (!record?.scope?.canvasId && task.conversationId != null)
      row = await history(this.api, { id: id(task.conversationId) }, { id: task.taskId, scrolls: 8 }).catch(optionalBillingData);
    if (!row) return task;
    return { ...task, materialsJson: row.materialsJson ?? task.materialsJson,
      draftSourceTaskId: row.draftSourceTaskId ?? task.draftSourceTaskId,
      model: task.model ?? row.model, resolution: task.resolution ?? row.resolution };
  }
  // The final and its source draft are separate, billable tasks. The draft
  // itself isn't a video reference. Only its original materials set both rates.
  async draftInput(task, source, model, record) {
    if (!source) return;
    const draft = await pollTask(this.api, source).catch(optionalBillingData);
    if (draft?.isDraft !== true || taskState(draft.status) !== 'ready' || draftSource(draft) !== undefined) return;
    if (task.conversationId != null) {
      if (String(draft.conversationId) !== String(task.conversationId)) return;
    } else {
      if (!task.canvasNodeId || !draft.canvasNodeId || draft.conversationId != null || !draft.videoAssetId) return;
      const original = await canvasMaterials(this.api, draft).catch(optionalBillingData);
      if (!original) return;
      draft.materialsJson = original.materialsJson;
    }
    const original = await this.billingTask(draft);
    const withVideo = hasVideoInput(original);
    const tokens = tokensOf(draft);
    if (withVideo === undefined || !tokens) return;
    await this.spend.record(this.api.session, {
      taskId: source, at: madeAt(draft), tokens, withVideo,
      model: /seedance/i.test(original.model) ? original.model : model,
      resolution: '480p', project: record.tag?.primary,
    });
    return withVideo;
  }
  charge(task, record) {
    if (!this.spend || record.isVideo === false) return;
    const { session } = this.api,
      taskId = record.taskId ?? task.taskId;
    return this.spend.start(session, taskId, async () => {
      let tokens = tokensOf(task);
      if (!tokens && record.scope?.canvasId) {
        // The canvas endpoint usually only contains status and result.url.
        task = await this.videoUsage(record);
        if (taskState(task.status) !== 'ready') return;
        tokens = tokensOf(task);
      }
      // The amount can follow shortly after the status.
      if (!tokens) {
        await sleep(this.usageDelay ?? 2500);
        task = { ...task, ...(await this.videoUsage(record)) };
        if (taskState(task.status) !== 'ready') return;
        tokens = tokensOf(task);
      }
      if (!tokens) return;
      task = await this.billingTask(task, record);
      let model = record.model ?? task.model;
      if (!/seedance/i.test(model) && /seedance/i.test(task.model)) model = task.model;
      if (model && !/seedance/i.test(model))
        model = (await models(this.api).catch(optionalBillingData))?.find((m) => !m.draft && m.endpoint === model)?.label ?? model;
      const source = draftSource(task);
      const withVideo = source === undefined ? hasVideoInput(task, record) : await this.draftInput(task, source, model, record);
      return {
        taskId,
        at: record.submittedAt ?? madeAt(task),
        tokens,
        model,
        resolution: task.isDraft === true ? '480p' : task.resolution ?? record.resolution,
        withVideo,
        segmentName: record.segmentName,
        project: record.tag?.primary,
      };
    });
  }
  // Count the videos that finished while nobody was listening.
  async spending({ period, remindEvery, taskId }) {
    check(this.spend, '本机没有费用记录。');
    const { session } = this.api;
    // Do not read a cached ledger or change reminders on an unverified session.
    try {
      await verifyLogin(session, this.api.transport, AbortSignal.timeout(6000));
    } catch (error) {
      if (needsLogin(error.message)) throw error;
      throw new Error('暂时无法核验 SparkAI 登录，请检查网络后重试。不得用本机缓存或旧对话估算费用。');
    }
    await this.api.verify();
    const { known, incomplete } = await this.spend.taskIndex(session);
    const over = ['failed', 'cancelled', 'expired'];
    const receipts = this.receipts
      ? await this.receipts.list(session, (r) => r.isVideo && r.taskId && !over.includes(r.state) && !known.has(r.taskId))
      : [];
    const pending = new Map(receipts.map((r) => [r.taskId, r]));
    // A targeted lookup should not require a full library scan.
    const library = taskId ? new Map() : await canvasBillingIndex(this.api).catch(optionalBillingData);
    for (const [key, assetId] of library ?? []) {
      if (!known.has(key) && !pending.has(key)) pending.set(key, { taskId: key, assetId });
    }
    for (const key of incomplete.keys())
      if (!pending.has(key)) pending.set(key, { taskId: key });
    // Keep moving through this account's queue when early tasks are still
    // running or have no usage. Retry them on the next complete pass.
    const pass = !taskId && this.billingPass && Date.now() - this.billingPass.at < 300000
      ? this.billingPass : { seen: new Set(), missing: new Set() };
    const rows = taskId
      ? (known.has(taskId) ? [] : [pending.get(taskId) ?? { taskId }])
      : [...pending.values()].filter((r) => !pass.seen.has(r.taskId));
    const batch = rows.slice(0, 40);
    const missing = new Set([...pass.missing].filter((key) => !known.has(key)));
    const next = async () => {
      for (let r; (r = batch.shift()); ) {
        try {
          const task = await this.videoUsage(r);
          if (r.assetId && (!task.canvasNodeId || task.conversationId != null || String(task.videoAssetId) !== r.assetId)) continue;
          const state = taskState(task.status);
          if (state === 'ready') {
            const saved = incomplete.get(r.taskId);
            if (!tokensOf(task) && !saved) { missing.add(r.taskId); continue; }
            const error = await this.charge(tokensOf(task) ? task : { ...task, usageCompletionTokens: saved.tokens }, r);
            if (error instanceof Error) throw error;
          } else check(r.taskId !== taskId, '这个任务还没有生成成功，没有费用。');
        } catch (error) {
          if (needsLogin(error.message) || (r.taskId === taskId && !incomplete.has(r.taskId))) throw error;
          missing.add(r.taskId);
        }
      }
    };
    await Promise.all([next(), next(), next(), next()]);
    await this.spend.reprice(session).catch(() => {});
    await this.api.verify();
    const result = await this.spend.summary(session, { period, remindEvery, taskId });
    await this.api.verify();
    check(!taskId || result.task, 'SparkAI 未返回该任务的 token 用量，待后续查询补算，无需询问单价。');
    if (!taskId) {
      if (rows.length > 40) {
        for (const row of rows.slice(0, 40)) pass.seen.add(row.taskId);
        this.billingPass = { seen: pass.seen, missing, at: Date.now() };
      } else this.billingPass = undefined;
    }
    const unread = missing.size;
    return {
      ...result,
      ...(!library ? { canvasHistoryIncomplete: true } : {}),
      ...(rows.length > 40 ? { waiting: rows.length - 40 } : {}),
      ...(unread ? { unread } : {}),
      next:
        '用元和 token 简短告诉用户。费用按火山引擎 Seedance 官方刊例价估算，SparkAI 的实际扣费可能不同。不要向用户询问每百万 token 单价。' +
        (result.prices.warning ? result.prices.warning : '') +
        (result.unpriced ? result.unpriced + ' 条待补算，金额未计入合计，不能当成免费。' : '') +
        (result.legacyUnverified ? '旧版有 ' + result.legacyUnverified + ' 条归档记录只剩合计，缺少任务 ID，不能重复叠加。请说明历史统计可能不完整。' : '') +
        '按 byInput 区分含视频参考和不含视频参考，样片转正片按原样片输入判定，两次任务分别计入。' +
        (unread ? unread + ' 条用量暂未读到，不计为免费。' : '') +
        (!library ? '网页画布历史暂未完整核对，请说明统计范围。' : '') +
        '统计本机 MCP 视频、已查过的任务及个人作品库可核实的画布视频，按任务去重。' +
        (rows.length > 40 ? 'waiting 段还没统计，再调用一次继续。' : ''),
    };
  }
  // People remember 8-5-1, not SD-K7M2QX. Play only an unambiguous match.
  async paragraph({ segmentName, ...a }) {
    check(!segmentName !== !a.paragraphId, '请传 paragraphId 或 segmentName 中的一个。');
    if (!segmentName) return lookupParagraph(this.api, this.paragraphs, a, this.current);
    const groups = await allSegments(this.paragraphs, this.api.session, this.receipts);
    const want = compact(segmentName);
    const named = (test) => groups.filter((g) => g.segmentName && test(compact(g.segmentName)));
    let found = named((n) => n === want);
    // The project prefix may be left out, but never a part of the number.
    if (!found.length) found = named((n) => n.endsWith(want) && !/[\d-]$/.test(n.slice(0, -want.length)));
    if (a.taskId) found = found.filter((g) => g.tasks.some((t) => t.taskId === a.taskId));
    if (!found.length) return { state: 'not_found', ...findSegments(groups, { keyword: segmentName, limit: 10 }) };
    if (found.length > 1)
      return {
        state: 'multiple',
        ...findSegments(found, { limit: 10 }),
        next: '这个片段名对应多个项目或会话。编号列给用户选，再传 segmentName 和选中的 taskId。',
      };
    const [group] = found;
    const records = group.tasks.filter((t) => t.taskId === a.taskId || !failed(t)).reverse();
    check(records.length, '该片段还没有生成成功的视频。');
    return lookupParagraph(this.api, this.paragraphs, a, this.current, {
      segmentName: group.segmentName,
      records: records.map((t) => ({ ...t, createdAt: t.at })),
    });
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
  // One status read of a submitted task, for sessions and canvases alike.
  watcher(record, { deliver, board, note, preview }) {
    const api = this.api,
      onCanvas = !!record.scope.canvasId,
      source = onCanvas ? 'canvas' : 'session';
    let missing = 0,
      written;
    return async () => {
      const task = await pollTask(api, record.taskId, onCanvas);
      for (const [field, value] of Object.entries(record.scope))
        check(task[field] == null || id(task[field]) === value, '任务与原会话或画布不匹配。');
      const state = taskState(task.status);
      if (!['ready', 'cancelled', 'failed', 'expired'].includes(state)) return { state };
      if (state === 'ready') this.charge(task, record);
      // The film must not wait for the board, and the board not for the film.
      if (board) written ??= this.writeBack(board, task);
      let film;
      if (state === 'ready' && deliver) {
        film = await previewTask(api, task, undefined, { ...preview, source });
        // A status change may arrive before the playback URL. Only repeat
        // read-only status requests, never POST the generation again.
        if (film.state !== 'playable' && missing++ < 10) return { state: 'preparing_preview' };
      }
      const warning = !written
        ? note
        : deliver
          ? await Promise.race([written, sleep(3000).then(() => '画布节点正在写回，稍后核对，不要重新提交。')])
          : await written;
      if (state !== 'ready') return { state, warning };
      return deliver ? { ...film, warning } : { state: 'synced', warning };
    };
  }
  // Resolves to a warning, or to nothing. Every attempt reads the board again
  // and writes only while the node still belongs to this very task.
  async writeBack(board, task) {
    const gap = this.usageDelay ?? 2500;
    try {
      for (let n = 0; n < 6 && taskState(task.status) === 'ready' && !task.result?.url && !task.result?.urls?.length; n++) {
        await sleep(gap);
        task = await pollTask(this.api, task.taskId, true);
      }
      for (let n = 0; ; n++) {
        try {
          await this.deliveries.enqueue(() => finishNode(this.api, board, task));
          return;
        } catch (e) {
          // Refused, not unknown: the website saved the same board first.
          // A failed read is safe to repeat as well. A failed write is not.
          if (!(/版本冲突/.test(e.message) || transientRead(e)) || n >= 3) throw e;
          await sleep(gap / 5);
        }
      }
    } catch {
      return '画布结果同步未确认，请核对节点，不要重新提交。';
    }
  }
  // Continue a known task after a restart. Never submits again.
  follow(record) {
    const onCanvas = !!record.scope.canvasId;
    const { shotStarts, shotCount, model, resolution } = record;
    const poll = this.watcher(record, {
      deliver: record.isVideo,
      // A receipt from before 0.18.3 cannot prove that the node is unchanged.
      board:
        onCanvas && record.promptHash && record.project
          ? {
              args: { project: record.project, board: record.board, tag: record.tag, nodeId: record.scope.canvasNodeId },
              request: { body: record.scope },
              isVideo: record.isVideo,
              promptHash: record.promptHash,
            }
          : undefined,
      note: onCanvas ? '画布节点没有自动写回，请核对原节点。' : undefined,
      preview: { shotStarts, shotCount, model, resolution, recover: true },
    });
    const { projectId, canvasId, canvasNodeId } = record.scope;
    const key = onCanvas ? hash([{ projectId, canvasId }, canvasNodeId]) : undefined;
    this.deliveries.start(this.client, poll, key, {
      independent: true,
      paragraphId: record.paragraphId,
      segmentName: record.segmentName,
      deliveryId: record.deliveryId,
      account: record.account,
      source: record.scope.canvasId ? 'canvas' : 'session',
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
    const drafts = [...this.drafts.values()].map(({ result }) => ({
      state: 'prepared',
      session: result.session,
      paragraphId: result.paragraphId,
      segmentName: result.segmentName,
    }));
    const next = '未提交。用 spark_review 取得新凭据，仍需用户确认额度。';
    return {
      tasks,
      ...(found.length > rows.length ? { total: found.length } : {}),
      ...(drafts.length === 1 ? { draft: { ...drafts[0], next } } : {}),
      ...(drafts.length > 1 ? { drafts, draftsNext: next } : {}),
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
    if (!['spark_check', 'spark_prepare'].includes(tool)) return {};
    const tags = await tree(this.api, { fresh: true });
    const tag = scriptTag(tags, [a.segmentName, a.newSession ?? a.titleHint, a.prompt].filter(Boolean).join('\n'));
    if (tag) return { tag, source: 'script' };
    const names = tags.map((t) => t.name).slice(0, 40);
    throw new Error(askTag + (names.length ? '可选一级项目 ' + names.join('、') : ''));
  }
  async call(tool, a) {
    if (tool === 'spark_resume') return this.resume(a);
    if (tool === 'spark_spend') return this.spending(a);
    if (tool.endsWith('_download')) check(a.confirmDownload === true, '请先取得用户对本次下载的明确授权。');
    const api = this.api;
    if (tool === 'spark_prepare' && a.checkId) return this.prepareChecked(a);
    if (['spark_check', 'spark_prepare', 'spark_canvas_prepare'].includes(tool)) {
      const dry = tool === 'spark_check';
      a = readChoice(directorInput(a));
      let made;
      if (a.retake) {
        a = { ...a, paragraphId: a.paragraphId ?? newParagraph() };
        made = await this.retakes.apply(a, { canvas: tool === 'spark_canvas_prepare' });
        if (made.conversationId) {
          check(!this.held || this.current === made.conversationId, '存在尚未提交的草稿，未切换会话。');
          this.current = made.conversationId;
          this.currentTitle = undefined;
        }
        a = { ...made.args, lines: made.lines, inherited: made.sources };
      }
      const { tag, source } = await this.resolveTag(tool, a);
      requireTag(tag);
      a = { ...a, tag };
      if (source === 'script') {
        const result = await this.prepare({ ...a, tagSource: source }, { dry });
        return result.ticket ? { ...result, tagSource: 'script' } : result;
      }
    }
    if (tool.startsWith('spark_cut_')) return cutAction(api, this.paragraphs, tool, a, { receipts: this.receipts, shot: (v) => this.retakes.show(v) });
    if (tool === 'spark_shot') return this.retakes.describe(a);
    if (tool === 'spark_watch') return watch(api, this.paragraphs, this.receipts, a);
    if (tool === 'spark_segments')
      return findSegments(await allSegments(this.paragraphs, api.session, this.receipts), a);
    if (tool === 'spark_paragraph') {
      const result = await this.paragraph(a);
      const taskId = result.id ?? result.versions?.[0]?.taskId;
      const paragraphId = result.paragraphId ?? a.paragraphId;
      if (!paragraphId || result.match === 'prompt') return result;
      // Which shots are kept decides what the next revision has to make.
      const kept = await storyboardOf(this.paragraphs, api.session, { paragraphId, taskId }).catch(() => null);
      if (!kept?.shots.some((s) => s.adopted.length || s.backup.length)) return result;
      return { ...result, storyboard: reviewSummary(kept) };
    }
    if (['spark_tags', 'spark_binding', 'spark_new_session', 'spark_bind'].includes(tool))
      return this.bind(tool, a);
    if (tool === 'spark_sessions' || tool === 'spark_switch_session') {
      const find = async (fresh) => {
        const list = await conversationsList(api, { fresh });
        return [list, a.name && unique(list, (s) => s.title === a.name, '会话')];
      };
      const [list, next] = await withFresh(api, find);
      if (next) {
        check(!this.held || id(next.id) === this.current, '存在尚未提交的草稿，未切换。');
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
    if (tool === 'spark_check' || tool === 'spark_prepare') return this.prepare(a, { dry: tool === 'spark_check' });
    if (tool === 'spark_review') return this.review(a);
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
