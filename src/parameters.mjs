import { check } from './domain.mjs';

// A director may hand off one complete fenced response. Only read its footer,
// never timecodes, dialogue, previous IDs, or numbers inside the prompt.
export function directorInput(args) {
  const input = args.prompt.trim();
  if (!input.startsWith('```')) return args;
  const block = /^```(?:text)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*\r?\n([\s\S]+)$/i.exec(input);
  if (!block) return args;
  const [, body, footer] = block;
  const ids = [...footer.matchAll(/^段落\s*ID[ \t]*[：:][ \t]*(SD-[A-Z0-9]{6})[ \t]*\r?$/gim)];
  if (!ids.length) return args;
  const lines = footer
    .split(/\r?\n/)
    .filter((line) => line.startsWith('参数建议：') || line.startsWith('参数建议:'));
  check(
    ids.length === 1 && lines.length <= 1 && !footer.includes('```'),
    '检测到多段导演输出，请按段落 ID 分别准备，不能合并生成。',
  );
  const paragraphId = ids[0][1].toUpperCase();
  check(!args.paragraphId || args.paragraphId === paragraphId, '段落 ID 与本段导演输出不一致，请核对。');
  check(body.trim(), '段落提示词不能为空。');
  const match = lines[0]?.match(
    /^参数建议[：:]\s*(?:[^·秒\n]+·\s*)?(\d+(?:\.\d+)?)\s*秒\s*(?:[（(].*[）)])?\s*$/,
  );
  const seconds = match ? Number(match[1]) : undefined;
  return {
    ...args,
    prompt: body,
    paragraphId,
    suggestedDuration:
      args.suggestedDuration ?? (Number.isFinite(seconds) && seconds > 0 ? seconds : undefined),
  };
}

const titles = {
  model: '模型',
  capability: '模型能力',
  resolution: '分辨率',
  ratio: '画面比例',
  duration: '时长（秒）',
  count: '生成张数',
  quality: '画质（auto 自动，low 低，medium 标准，high 高）',
};

// One plain message with everything the user agrees to: which files leave this
// computer, where they go, and the settings that will be charged.
export function confirmQuestion({ name, tag, tagSource, session, create, settings, sources = {}, uploads = [], prompt, shots = [], continuity = {} }) {
  const note = (key) => (sources[key] ? '（' + sources[key] + '）' : '');
  const { model, capability, ratio, resolution, duration, quality, count } = settings;
  const lines = [
    name && '段落：' + name,
    '项目标签：' + [tag.primary, tag.secondary].filter(Boolean).join(' / ') + (tagSource === 'script' ? '（从提示词识别，请核对）' : ''),
    session && '会话：' + session + (create ? '（新建）' : ''),
    '模型：' + model,
    capability && '模式：' + capability + note('capability'),
    '比例：' + (ratio === 'adaptive' ? '自适应' : ratio) + note('ratio'),
    resolution && '分辨率：' + resolution,
    duration && '时长：' + (duration === -1 ? '由原片决定' : duration + ' 秒' + note('duration')),
    quality && '画质：' + quality,
    count && '张数：' + count,
    ...shots,
    '提示词：' + prompt.replace(/\s+/g, ' ').trim().slice(0, 40) + '…（共 ' + prompt.length + ' 字）',
    uploads.length
      ? '上传到 SparkAI（ai.sparkprogram.cn）的本机素材：' + uploads.map((f) => f.label + ' ' + f.name).join('、')
      : '本次不上传新素材',
  ].filter(Boolean);
  const kind = duration ? '视频' : '图片';
  const go = uploads.length ? '上传并生成' : '生成';
  const { adjusted, keep } = continuity;
  // A warning never takes the decision away. It only comes first.
  const options = keep
    ? ['按建议保留镜头，重新核对', '仍按以上内容' + go, '修改参数', '取消']
    : ['确认同意，' + go, '修改参数', '取消'];
  const notes = [adjusted && '衔接提醒：' + adjusted, keep && '强烈建议保留镜头：' + keep].filter(Boolean);
  return {
    // The choices are part of the text, so they survive in any client.
    text:
      '是否确认同意' + (uploads.length ? '上传素材并' : '') + '按以下参数生成' + kind + '？会消耗额度。\n' +
      lines.map((line) => '- ' + line).join('\n') +
      notes.map((note) => '\n**' + note + '**').join('') +
      '\n请选择：\n' + options.map((o, i) => i + 1 + '. ' + o).join('\n'),
    options,
  };
}
// Progress messages are folded away by some clients. The last reply is not.
export const showQuestion =
  '本轮最后一条回复必须完整包含 question.text，不缩写，不写“见上方”，发出后结束本轮，等用户亲自选，不代选。客户端有点选提问工具时，同时用它给出 options。';

// Do not turn an inferred setting into a user choice.
export function askParameters(choices, input, session) {
  const questions = [];
  for (const [key, raw] of Object.entries(choices)) {
    if (input[key] != null) continue;
    let options = raw;
    if (key === 'duration' && raw && !Array.isArray(raw)) {
      const { min, max, step = 1 } = raw;
      check(
        [min, max, step].every(Number.isInteger) && min > 0 && max <= 180 && max >= min && step > 0,
        '无法确认时长选项，未上传或提交。',
      );
      options = Array.from({ length: Math.floor((max - min) / step) + 1 }, (_, i) => min + i * step);
    }
    check(
      titles[key] && Array.isArray(options) && options.length,
      '无法读取可用的' + titles[key] + '选项，未上传或提交，请核对当前模型和权限。',
    );
    questions.push({ key, title: titles[key], options: [...new Set(options)] });
  }
  if (!questions.length) return null;
  return {
    status: 'needs_parameters',
    session,
    submitted: false,
    uploaded: false,
    questions,
    next: '本轮最后一条回复里，把 questions 每一项的全部选项编号列出，客户端有点选提问工具时同时使用，然后等用户选。将答案与已有参数合并，再次调用原工具。不要代选或提交。',
  };
}

// The upload step needs an agreed check. Without one, only check and ask.
export const stepFor = (tool, input) => (tool === 'spark_prepare' && !input.checkId ? 'spark_check' : tool);

// Re-enter only the pre-upload preparation gate, never a submit or an uncertain request.
export async function withSelections(server, tool, input, invoke, extra) {
  let args = input;
  let result = await invoke(args);
  if (!['spark_check', 'spark_prepare', 'spark_canvas_prepare', 'spark_review'].includes(tool)) return result;
  const selected = {};
  for (let round = 0; result.status === 'needs_parameters'; round++) {
    const pending = { ...result, selected };
    if (!server.getClientCapabilities()?.elicitation?.form || round >= 4) return pending;
    const properties = Object.fromEntries(
      result.questions.map(({ key, title, options }) => [
        key,
        { type: 'string', title, enum: options.map(String) },
      ]),
    );
    let response;
    try {
      response = await server.elicitInput(
        {
          mode: 'form',
          message: '请选择 SparkAI 生成参数。选完后仍会在对话中列出全部参数请你确认。',
          requestedSchema: { type: 'object', properties, required: Object.keys(properties) },
        },
        { signal: extra.signal, relatedRequestId: extra.requestId },
      );
    } catch {
      extra.signal.throwIfAborted();
      return pending;
    }
    extra.signal.throwIfAborted();
    if (response.action !== 'accept')
      return { status: 'cancelled', submitted: false, uploaded: false, next: '已取消选择，停止准备。' };
    for (const { key, options } of result.questions) {
      const value = options.find((x) => String(x) === response.content?.[key]);
      check(value !== undefined && args[key] == null, '参数选项已变化，请重新选择。');
      selected[key] = value;
    }
    args = { ...args, ...selected, ...(result.session ? { session: result.session } : {}) };
    result = await invoke(args);
  }
  return result;
}
