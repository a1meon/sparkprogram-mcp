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

// One plain message with the settings that will be charged. The user asked to
// leave out the prompt and the file list: both are already in the conversation.
export function confirmQuestion({ name, tag, tagSource, session, create, settings, sources = {}, uploads = [], shots = [], continuity = {} }) {
  const note = (key) => (sources[key] ? '（' + sources[key] + '）' : '');
  const { model, capability, ratio, resolution, duration, quality, count } = settings;
  const lines = [
    name && '段落：' + name,
    '项目标签：' + [tag.primary, tag.secondary].filter(Boolean).join(' / ') + (tagSource === 'script' ? '（从提示词识别，请核对）' : ''),
    session && '会话：' + session + (create ? '（新建）' : ''),
    '模型：' + model + note('model'),
    capability && '模式：' + capability + note('capability'),
    '比例：' + (ratio === 'adaptive' ? '自适应' : ratio) + note('ratio'),
    resolution && '分辨率：' + resolution + note('resolution'),
    duration && '时长：' + (duration === -1 ? '由原片决定' : duration + ' 秒' + note('duration')),
    quality && '画质：' + quality,
    count && '张数：' + count,
    ...shots,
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

const agrees = (choice) => /^(确认同意|仍按以上内容)/.test(choice);
// setTimeout cannot hold more than this. The SDK would close the form after 60 seconds.
const forever = 2 ** 31 - 1;

// Show one form and wait for as long as the user needs. A new message or a stop
// aborts the call. null means this client cannot show it, so ask in text.
async function ask(server, extra, message, properties, fast) {
  if (!server.getClientCapabilities()?.elicitation?.form) return null;
  const started = Date.now();
  let response;
  try {
    response = await server.elicitInput(
      { mode: 'form', message, requestedSchema: { type: 'object', properties, required: Object.keys(properties) } },
      { signal: extra.signal, relatedRequestId: extra.requestId, timeout: forever },
    );
  } catch {
    extra.signal.throwIfAborted();
    return null;
  }
  extra.signal.throwIfAborted();
  // Nobody reads and closes a form this quickly. The client refused by itself.
  if (response.action !== 'accept' && Date.now() - started < fast) return null;
  return response;
}

// Re-enter only the pre-upload preparation gate, never a submit or an uncertain request.
// settle(result, keep) keeps a waiting confirmation valid, or drops it.
export async function withSelections(server, tool, input, invoke, extra, settle, { fast = 800, every = 4 * 60000 } = {}) {
  let args = input;
  let result = await invoke(args);
  if (!['spark_check', 'spark_prepare', 'spark_canvas_prepare', 'spark_review'].includes(tool)) return result;
  const selected = {};
  for (let round = 0; result.status === 'needs_parameters'; round++) {
    const pending = { ...result, selected };
    if (round >= 4) return pending;
    const properties = Object.fromEntries(
      result.questions.map(({ key, title, options }) => [key, { type: 'string', title, enum: options.map(String) }]),
    );
    const response = await ask(server, extra, '请选择 SparkAI 生成参数。选完后还会请你做一次最终确认。', properties, fast);
    if (!response) return pending;
    if (response.action !== 'accept')
      return { status: 'cancelled', submitted: false, uploaded: false, next: '用户取消了选择，停止准备，等用户说明。' };
    for (const { key, options } of result.questions) {
      const value = options.find((x) => String(x) === response.content?.[key]);
      check(value !== undefined && args[key] == null, '参数选项已变化，请重新选择。');
      selected[key] = value;
    }
    args = { ...args, ...selected, ...(result.session ? { session: result.session } : {}) };
    result = await invoke(args);
  }
  return settle ? confirmInForm(server, result, () => invoke(args), extra, settle, { fast, every }) : result;
}

// The user answers here, not the model. Only this answer turns a check into consent.
async function confirmInForm(server, result, again, extra, settle, { fast, every }) {
  for (let round = 0; result.question && (result.checkId || result.ticket); round++) {
    const { question, next, ...rest } = result;
    if (round >= 3) return result;
    // The local service must neither stop nor forget this while the form is open.
    const alive = setInterval(() => void settle(result, true).catch(() => {}), every);
    let response;
    try {
      const choice = { type: 'string', title: '请选择', enum: question.options };
      response = await ask(server, extra, question.text.split('\n请选择：')[0].replaceAll('**', ''), { choice }, fast);
    } catch (e) {
      void settle(result, false).catch(() => {});
      throw e;
    } finally {
      clearInterval(alive);
    }
    if (!response) return result;
    const choice = response.action === 'accept' ? response.content?.choice : '取消';
    if (question.options.includes(choice) && agrees(choice)) {
      const kept = await settle(result, true).catch(() => null);
      if (!kept?.valid) {
        // The computer slept or the service restarted. Check again and ask again.
        result = await again();
        continue;
      }
      return {
        ...rest,
        ...(rest.status ? { status: 'confirmed' } : {}),
        ...(kept.expiresAt ? { expiresAt: kept.expiresAt } : {}),
        confirmed: true,
        userChoice: choice,
        agreed: question.text.split('\n请选择：')[0],
        next: rest.checkId
          ? '用户已在选择框里亲自同意。用 checkId 和相同的 references 调 spark_prepare，再 spark_submit，不再重复询问。'
          : '用户已在选择框里亲自同意。用 ticket 和 tag 调 spark_submit，不再重复询问。',
      };
    }
    await settle(result, false).catch(() => {});
    const stopped = !question.options.includes(choice) || choice === '取消';
    return {
      status: stopped ? 'cancelled' : 'changes_requested',
      submitted: false,
      uploaded: false,
      ...(stopped ? {} : { userChoice: choice }),
      next: stopped
        ? '用户取消了，不上传、不提交，等用户说明。'
        : choice === '修改参数'
          ? '用户要修改。简短问用户改哪一项，改好后重新核对，会再次弹出选择框。'
          : '按 continuity.keep 的建议把镜头加回提示词和 storyboard，重新 spark_check，会再次弹出选择框。',
    };
  }
  return result;
}
