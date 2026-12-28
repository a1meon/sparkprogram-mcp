import { check } from './domain.mjs';

const titles = {
  model: '模型',
  capability: '模型能力',
  resolution: '分辨率',
  ratio: '画面比例',
  duration: '时长（秒）',
  count: '生成张数',
  quality: '画质（auto 自动，low 低，medium 标准，high 高）',
};

// Do not turn the website's current setting into a user choice.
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
      '无法读取可用的' + titles[key] + '选项，未上传或提交，请核对网页。',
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
    next: '用客户端的可点击单选题逐项展示 questions，等用户选择后将答案与已有参数合并，再次调用原准备工具。无点选功能时按编号询问。不要代选或提交。',
  };
}

// Re-enter only the pre-upload preparation gate, never a submit or an uncertain request.
export async function withSelections(server, tool, input, invoke, extra) {
  let args = input;
  let result = await invoke(args);
  if (!['spark_prepare', 'spark_canvas_prepare', 'spark_review'].includes(tool)) return result;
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
          message: '请选择 SparkAI 生成参数。选完后仍需单独确认生成。',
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
