// Shape results for the model. Internal state, drafts and the player keep the
// complete data. Everything omitted here stays available through a parameter.
const clip = (text, n) => (text.length > n ? text.slice(0, n) + '…' : text);
function tidy(value) {
  if (Array.isArray(value)) return value.map(tidy);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, v]) => v !== undefined && v !== null && v !== '')
      .map(([k, v]) => [k, tidy(v)]),
  );
}
const withoutEmpty = (o) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => !Array.isArray(v) || v.length));

// The model wrote this prompt in the same call. Return it only if it changed,
// for example after aliases were replaced by @图片1.
function draft(result, input) {
  if (typeof result.prompt !== 'string') return result;
  const { prompt, boards, position, incoming, labels, name, type, state, id, version, ...rest } = result;
  const sent = typeof input.prompt === 'string' && input.prompt.includes(prompt);
  const text = sent
    ? { promptChars: prompt.length }
    : input.includePrompt || input.prompt
      ? { prompt }
      : { promptPreview: clip(prompt, 120), promptChars: prompt.length };
  return withoutEmpty({ ...text, ...(id ? { nodeId: id } : {}), ...rest });
}
function shorten(row, input) {
  if (input.includePrompt || typeof row.prompt !== 'string') return row;
  const { prompt, ...rest } = row;
  return prompt ? { ...rest, promptPreview: clip(prompt, 80), promptChars: prompt.length } : rest;
}
// One line of facts per task. canDownload only repeats state=ready.
function taskList(result, input) {
  if (input.includePrompt || !Array.isArray(result.tasks)) return result;
  return {
    ...result,
    tasks: result.tasks.map(({ id, state, model, duration, ratio, resolution, referenceCount, prompt, tokens }) => ({
      id,
      state,
      model,
      spec: [duration && duration + 's', ratio, resolution, referenceCount && referenceCount + '素材']
        .filter(Boolean)
        .join(' '),
      tokens,
      prompt: clip(prompt ?? '', 32),
    })),
  };
}
function graph(result, input) {
  if (input.detail || !result.nodes) return result;
  const names = { videoAI: '视频', imageAI: '图片', text: '文本' };
  return {
    ...result,
    nodes: result.nodes.map(({ id, type, name, state }) =>
      [id, names[type] ?? type, name ?? '', state === 'unknown' ? 'empty' : state].join('|'),
    ),
    edges: result.edges.map((e) => e.source + '>' + e.target),
    format: 'nodes=id|类型|名称|状态，edges=起点>终点，坐标用 detail=true',
  };
}
function controls(result) {
  const byModel = result.byModel?.map(({ duration, ...row }) => ({
    ...Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Array.isArray(v) ? v.join(' ') : v])),
    ...(duration ? { duration: duration.min + '-' + duration.max + ' 秒整数' } : {}),
  }));
  if (!(byModel?.length > 1)) return byModel ? { byModel } : result;
  const same = {};
  for (const key of Object.keys(byModel[0]).filter((k) => k !== 'model')) {
    const text = JSON.stringify(byModel[0][key]);
    if (byModel.every((m) => JSON.stringify(m[key]) === text)) same[key] = byModel[0][key];
  }
  const own = byModel.map((m) => Object.fromEntries(Object.entries(m).filter(([k]) => !(k in same))));
  return { ...(Object.keys(same).length ? { allModels: same } : {}), byModel: own };
}
function sessions(result, input) {
  const { names, current } = result;
  if (input.name) return { current };
  const word = input.keyword?.toLowerCase();
  const found = word ? names.filter((n) => String(n).toLowerCase().includes(word)) : names;
  const limit = input.limit ?? 20;
  return { current, names: found.slice(0, limit), ...(found.length > limit ? { total: found.length } : {}) };
}

export function present(tool, input, result) {
  // The player owns its spark_cut_* payloads. Pass them through untouched.
  if (!result || typeof result !== 'object' || tool.startsWith('spark_cut_') || tool === 'spark_health')
    return result;
  const { _playback, mode, ...data } = result;
  let out = data;
  if (tool === 'spark_prepare' || tool === 'spark_review' || tool === 'spark_canvas_prepare')
    out = draft(data, input);
  else if (tool === 'spark_task') out = shorten(data, input);
  else if (tool === 'spark_tasks') out = taskList(data, input);
  else if (tool === 'spark_asset' && data.parameters) {
    const { prompt, ...parameters } = data.parameters;
    out = { ...data, parameters };
  } else if (tool === 'spark_canvas_graph' || tool === 'spark_canvas_open') out = graph(data, input);
  else if (tool === 'spark_controls') out = controls(data);
  else if (tool === 'spark_sessions' || tool === 'spark_switch_session') out = sessions(data, input);
  else if (tool === 'spark_canvas_node' && !data.preview && data.position) {
    const { position, ...rest } = data;
    out = rest;
  }
  out = tidy(out);
  if (tool === 'spark_open' && mode !== undefined) out.mode = mode;
  return _playback ? { ...out, _playback } : out;
}
