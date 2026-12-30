import { randomUUID } from 'node:crypto';
import { check, hash, plan, publicPlan, unique } from './domain.mjs';
import { id } from './http.mjs';
import { binding, findProject, projectList, projects, taskState, tree } from './api-history.mjs';
import { cached, withFresh } from './cache.mjs';
import { models, rows, selectVideo, mediaLabels, validateMedia, videoRequest } from './api-models.mjs';
import { askParameters } from './parameters.mjs';
import { previewTask } from './playback.mjs';

const canvases = '/sys/v1/canvases/';
const videoModes = {
  全能参考: 'reference_image',
  首尾帧: 'first_last_frame',
  视频延长: 'video_extend',
  视频编辑: 'video_edit',
};
export const getNode = (data, nodeId) => unique(data.nodes, (n) => n.id === nodeId, '画布节点');
export const media = (d) => (d.kind === 'image' ? d.results?.[d.mainIndex ?? 0] || d.url : d.result || d.url);
const nodeSummary = (n) => ({
  id: n.id,
  type: n.type,
  position: { x: n.position?.x, y: n.position?.y },
  name: n.data.name,
  state: ['running', 'failed', 'expired', 'cancelled'].includes(taskState(n.data.status))
    ? taskState(n.data.status)
    : media(n.data)
      ? 'media'
      : 'unknown',
});
// Names and board lists may be a few seconds old. The board itself is always
// read again, every write is guarded by its version, and a call that relies on
// the project label (live) reads the current binding.
export async function canvas(api, args, { fresh = false, live = false } = {}) {
  const locate = async (reload) => {
    const options = { fresh: reload };
    const [project, tags] = await Promise.all([
      findProject(api, args.project, { fresh: reload || live }),
      tree(api, options),
    ]);
    const tag = binding(tags, project, args.tag);
    const boards = await cached(
      api,
      'boards:' + id(project.id),
      15000,
      async () => rows(await api.get(projects + '/' + id(project.id) + '/canvases')),
      options,
    );
    const selection = args.board
      ? unique(boards, (x) => x.name === args.board, '分画布')
      : boards.find((b) => b.recentlyUsed) || boards[0];
    check(selection, '项目没有分画布。');
    return { project, tag, boards, selection };
  };
  const { project, tag, boards, selection } = await (fresh ? locate(true) : withFresh(api, locate));
  const path = canvases + id(selection.id);
  const record = await api.get(path);
  check(
    id(record.id) === id(selection.id) &&
      id(record.projectId) === id(project.id) &&
      record.name === selection.name,
    '画布身份不一致。',
  );
  const { version, data } = record;
  check(Array.isArray(data?.nodes) && Array.isArray(data.edges), '未识别画布节点与连线。');
  const scope = { projectId: id(project.id), canvasId: id(selection.id) };
  const summary = {
    project: project.name,
    board: selection.name,
    boards: boards.map((b) => b.name),
    tag,
    version,
  };
  return { scope, summary, data, version, path };
}

async function save(api, c) {
  check(Number.isSafeInteger(c.version) && c.version >= 0, '无法确认画布版本，未写入。');
  const result = await api.put(c.path, { version: c.version, data: c.data });
  check(
    Number.isSafeInteger(result?.version) && result.version > c.version,
    '画布保存结果不明确，请重新读取，禁止直接重试。',
  );
  c.version = result.version;
}
function refsFor(node, data) {
  return (node.data.references ?? []).map((ref) => {
    const source = ref.sourceNodeId ? getNode(data, ref.sourceNodeId).data : null;
    const kind = ref.kind || 'image';
    if (kind === 'text') return { kind, text: source?.text || '' };
    check(
      !source?.arkAssetId && !source?.sourceKind && !ref.arkAssetId && !ref.sourceKind,
      '当前接口暂不支持该人像素材，未提交。',
    );
    const url = source ? media(source) : ref.url;
    check(url && !/^(blob|data|file):/i.test(url), '已连接素材尚未生成完成。');
    return { kind, url };
  });
}
function preparedInput(node, data) {
  const {
    prompt,
    model,
    resolution,
    ratio,
    count,
    quality,
    duration,
    imageReferenceMode,
    draftMode,
    status,
  } = node.data;
  return hash([
    node.type,
    prompt,
    model,
    resolution,
    ratio,
    count,
    quality,
    duration,
    imageReferenceMode,
    !!draftMode,
    status,
    (node.data.references ?? []).map((ref) => [ref.sourceNodeId, ref.role]),
    refsFor(node, data),
  ]);
}
function nodeInfo(n, c) {
  const d = n.data;
  return {
    ...nodeSummary(n),
    prompt: d.prompt ?? d.text ?? '',
    parameters: {
      model: d.model,
      ...(n.type === 'videoAI'
        ? {
            capability: Object.keys(videoModes).find(
              (key) => videoModes[key] === (d.imageReferenceMode || 'reference_image'),
            ),
          }
        : {}),
      duration: d.duration,
      resolution: d.resolution,
      ratio: d.ratio,
      count: d.count,
      quality: d.quality,
    },
    materials: (d.references || []).map((r) => ({ source: r.sourceNodeId, kind: r.kind, role: r.role })),
    incoming: c.data.edges.filter((e) => e.target === n.id).map((e) => e.source),
  };
}
function addNode(c, type, model) {
  const kind = { 文本: 'text', 图片: 'image', 视频: 'video' }[type];
  const position = {
    x: Math.max(0, ...c.data.nodes.map((n) => (n.position?.x || 0) + (n.data.width || 350) + 176)),
    y: 0,
  };
  const data = { kind, name: type + '节点' };
  if (kind === 'text') data.text = '';
  else
    Object.assign(
      data,
      { source: 'ai_generated', prompt: '', ratio: '16:9', references: [], status: 'idle' },
      kind === 'image'
        ? { model: 'image2', quality: 'auto', count: 1, results: [], mainIndex: 0 }
        : { model, resolution: '720p', duration: 4 },
    );
  const node = {
    id: 'n_' + randomUUID().slice(0, 8),
    type: kind === 'text' ? kind : kind + 'AI',
    position,
    data,
  };
  c.data.nodes.push(node);
  return nodeSummary(node);
}
function connect(c, args) {
  const { source, target } = args;
  const src = getNode(c.data, source),
    dst = getNode(c.data, target);
  const { edges } = c.data;
  check(
    source !== target && !edges.some((e) => e.source === source && e.target === target),
    '不能重复连接或自连接。',
  );
  const visited = new Set([target]);
  for (const x of visited) for (const e of edges) if (e.source === x) visited.add(e.target);
  check(!visited.has(source), '不允许形成循环引用。');
  const kind = src.data.kind;
  check(
    ['videoAI', 'imageAI'].includes(dst.type) &&
      ['text', 'image', 'video', 'audio'].includes(kind) &&
      (dst.type === 'videoAI' || ['text', 'image'].includes(kind)),
    '当前接口不支持这组连线类型。',
  );
  const refs = (dst.data.references ??= []);
  check(
    !refs.some((r) => r.sourceNodeId === source) && dst.data.status !== 'generating',
    '节点已连接或正在生成。',
  );
  check(!src.data.arkAssetId && !src.data.sourceKind, '当前接口暂不支持该特殊素材连线。');
  if (dst.data.imageReferenceMode === 'first_last_frame')
    check(kind === 'image' && refs.length < 2, '首尾帧仅支持两张图片。');
  refs.push({
    sourceNodeId: source,
    kind,
    url: media(src.data) || '',
    role: 'reference_' + (kind === 'text' ? 'image' : kind),
  });
  const edge = {
    id: 'e_' + source + '_' + target + '_' + randomUUID().slice(0, 8),
    type: 'default',
    source,
    target,
  };
  edges.push(edge);
  return edge;
}

export async function canvasAction(api, tool, args, saveMedia) {
  if (tool === 'spark_canvas_projects') {
    const items = await projectList(api);
    return {
      projects: items.map((p, index) => ({
        index,
        name: p.name,
        tagText: [p.ipParentName, p.ipName].filter(Boolean).join(' › '),
      })),
    };
  }
  const c = await canvas(api, args, { live: !!args.tag });
  if (tool === 'spark_canvas_open' || tool === 'spark_canvas_graph')
    return {
      ...c.summary,
      nodes: c.data.nodes.map(nodeSummary),
      edges: c.data.edges.map(({ id, source, target }) => ({ id, source, target })),
    };
  if (tool === 'spark_canvas_add_node' || tool === 'spark_canvas_connect') {
    const creating = tool === 'spark_canvas_add_node';
    const model = creating && args.type === '视频' ? (await models(api))[0].endpoint : undefined;
    const change = creating ? addNode(c, args.type, model) : connect(c, args);
    await save(api, c);
    return creating ? { created: change } : change;
  }
  const n = getNode(c.data, args.nodeId);
  if (tool === 'spark_canvas_node' && args.preview) {
    const d = n.data;
    check(n.type === 'videoAI' && d.status === 'done' && d.result, '节点没有已完成的生成视频。');
    return {
      nodeId: n.id,
      ...(await previewTask(
        api,
        { taskId: d.taskId ? id(d.taskId) : undefined, result: { url: d.result } },
        d.result,
        {
          shotStarts: args.shotStarts,
          prompt: d.prompt,
          model: d.model,
          resolution: d.resolution,
          source: 'canvas',
        },
      )),
    };
  }
  if (tool === 'spark_canvas_node') return nodeInfo(n, c);
  if (tool === 'spark_canvas_download') {
    check(taskState(n.data.status) !== 'running', '节点仍在生成。');
    return saveMedia(api, media(n.data), 'node-' + id(n.id), n.data.kind);
  }
  throw new Error('未知画布操作。');
}

export async function prepareNode(api, args) {
  let sources;
  const c = await canvas(api, args, { live: true }),
    node = getNode(c.data, args.nodeId),
    d = node.data;
  check(
    ['imageAI', 'videoAI'].includes(node.type) &&
      !['running', 'queued', 'pending'].includes(taskState(d.status)),
    '需要空闲的图片或视频生成节点。',
  );
  check(args.replace || !d.prompt?.trim(), '节点已有提示词，覆盖前需获得用户明确同意。');
  const refs = refsFor(node, c.data),
    labels = mediaLabels(refs);
  const build = plan(args.prompt, [], labels),
    prompt = build.canonical;
  const scope = { ...c.scope, canvasNodeId: id(node.id) };
  const isVideo = node.type === 'videoAI';
  let request, settings;
  if (isVideo) {
    check(!args.count && !args.quality, '视频不支持图片参数。');
    check(
      !d.imageReferenceMode || Object.values(videoModes).includes(d.imageReferenceMode),
      '当前接口暂不支持此画布模式。',
    );
    const capability = args.capability ?? '全能参考';
    const mode = videoModes[capability];
    const options = selectVideo(await models(api), {
      ...args,
      capability: mode === 'first_last_frame' ? '全能参考' : capability,
      // A ratio already chosen on the node is not ours to replace.
      isNew: !args.supersedes && (!d.ratio || d.ratio === '16:9'),
    });
    if (options.pending) return { pending: options.pending };
    const { m } = options;
    settings = options.settings;
    sources = { ...options.sources, ...(args.capability ? {} : { capability: '默认' }) };
    validateMedia(m, settings, refs);
    if (mode === 'first_last_frame') {
      check(refs.length === 2 && refs.every((r) => r.kind === 'image'), '请连接首帧和尾帧两张图片。');
      refs[0].role = 'first_frame';
      refs[1].role = 'last_frame';
    }
    request = videoRequest(m, settings, prompt, refs, scope);
    settings = { ...settings, capability };
    for (const [i, ref] of refs.entries()) {
      if (ref.kind === 'image') d.references[i].role = ref.role ?? 'reference_image';
    }
    Object.assign(d, {
      imageReferenceMode: mode,
      model: m.endpoint,
      ratio: settings.ratio,
      duration: settings.duration,
      resolution: settings.resolution,
      draftMode: !!m.draft,
    });
  } else {
    check(
      !args.paragraphId && !args.suggestedDuration && !args.capability,
      '图片节点不支持视频段落、建议时长或参考模式。',
    );
    const choices = {
      model: ['image2'],
      ratio: ['1:1', '9:16', '16:9', '3:4', '4:3'],
      quality: ['auto', 'low', 'medium', 'high'],
      count: [1, 2, 4],
    };
    const pending = askParameters(choices, args);
    if (pending) return { pending };
    check(
      !args.duration &&
        !args.resolution &&
        Object.entries(choices).every(([k, values]) => values.includes(args[k])),
      '画布图片参数不支持。',
    );
    settings = { model: 'image2', ratio: args.ratio, quality: args.quality, count: args.count };
    Object.assign(d, settings);
    check(
      refs.every((r) => ['text', 'image'].includes(r.kind)),
      '图片节点只支持文本和图片引用。',
    );
    const content = refs.map((r) =>
      r.kind === 'text' ? { type: 'text', text: r.text } : { type: 'image_url', image_url: { url: r.url } },
    );
    request = { path: '/sys/v1/ai/image-generation/task', body: { ...scope, ...settings, prompt, content } };
  }
  d.prompt = prompt;
  const expected = preparedInput(node, c.data);
  await save(api, c);
  const updated = await canvas(api, args);
  check(
    updated.version === c.version &&
      hash(updated.scope) === hash(c.scope) &&
      preparedInput(getNode(updated.data, node.id), updated.data) === expected,
    '画布草稿回读有变化，未创建凭据。',
  );
  const result = {
    ...publicPlan(build),
    ...(args.paragraphId ? { paragraphId: args.paragraphId } : {}),
    ...(isVideo && args.segmentName ? { segmentName: args.segmentName } : {}),
    ...updated.summary,
    ...nodeInfo(getNode(updated.data, node.id), updated),
    settings,
    labels,
  };
  return { result, request, isVideo, args, sources, identity: canvasIdentity(updated) };
}
export function canvasIdentity(c) {
  return hash([c.scope, c.version, c.data, c.summary.tag]);
}
export async function markSubmitted(api, c, nodeId, taskId) {
  const node = getNode(c.data, nodeId);
  Object.assign(node.data, { taskId, status: 'generating', inputStale: false, dismissedFailure: false });
  await save(api, c);
}
// The prompt itself is not kept across a restart. Its hash proves the same thing.
export async function finishNode(api, draft, task) {
  const c = await canvas(api, draft.args);
  const { canvasId, projectId } = draft.request.body;
  check(c.scope.canvasId === canvasId && c.scope.projectId === projectId, '结果未写回，画布已切换。');
  const d = getNode(c.data, draft.args.nodeId).data;
  check(String(d.taskId) === task.taskId, '节点已关联其他任务，未覆盖。');
  if (d.status === 'done') return;
  check(d.status === 'generating' && hash(d.prompt) === draft.promptHash, '节点已变化，未覆盖。');
  if (taskState(task.status) === 'ready') {
    if (draft.isVideo) {
      check(task.result?.url, '缺少视频结果。');
      d.result = task.result.url;
      d.resultCoverUrl = task.result.coverUrl;
    } else {
      check(task.result?.urls?.length, '缺少图片结果。');
      d.results = task.result.urls;
      d.mainIndex = 0;
    }
    d.status = 'done';
  } else d.status = 'failed';
  await save(api, c);
}
