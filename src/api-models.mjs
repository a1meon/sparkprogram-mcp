import { check, compact, unique } from './domain.mjs';
import { askParameters } from './parameters.mjs';
import { kinds } from './api-media.mjs';
import { cached } from './cache.mjs';

export function rows(value) {
  const records = Array.isArray(value) ? value : value?.records;
  check(Array.isArray(records), '列表接口返回格式发生变化，已停止。');
  return records;
}
const permissions = {
  3: ['seedance_25', 'seedance_2.5'],
  4: ['seedance_2.6', 'seedance_26'],
  5: ['seedance_2.6_fast', 'seedance_26_fast'],
};
const ratios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
export const models = (api, options) => cached(api, 'models', 300000, () => readModels(api), options);
async function readModels(api) {
  const [configs, permissionsList] = await Promise.all([
    api.get('/sys/v1/space/config/seedance-model-list'),
    api.get('/sys/v1/module/user/list'),
  ]);
  const modules = new Set(rows(permissionsList).map((x) => x.moduleCode));
  const available = [];
  for (const model of rows(configs)) {
    const type = Number(model.modelType),
      label = model.modelTypeLabel,
      endpoint = model.endpointId;
    if (![1, 2, 3, 4, 5].includes(type) || !label || !endpoint) continue;
    if (permissions[type] && !permissions[type].some((key) => modules.has(key))) continue;
    const resolution = ['720p'];
    if (type !== 4) resolution.unshift('480p');
    if (type !== 2 && modules.has('1080p_permission')) resolution.push('1080p');
    if ([1, 3, 4].includes(type) && modules.has('4k_permission')) resolution.push('4k');
    const option = {
      type,
      label,
      endpoint,
      resolution,
      duration: { min: 4, max: type >= 3 ? 30 : 15 },
      capability: type >= 3 ? ['全能参考', '视频编辑', '视频延长'] : ['全能参考'],
    };
    available.push(option);
    if (type === 3)
      available.push({
        ...option,
        label: 'Seedance2.5（样片模式）',
        draft: true,
        resolution: ['480p'],
        capability: ['全能参考'],
      });
  }
  check(available.length, '当前空间没有可识别的视频模型，请检查账号与空间权限。');
  return available;
}
export function modelChoices(list, model) {
  const m = unique(
    list,
    (x) => compact(x.label) === compact(model) || (!x.draft && x.endpoint === model),
    '模型',
  );
  return {
    m,
    choices: { capability: m.capability, resolution: m.resolution, ratio: ratios, duration: m.duration },
  };
}
export function selectVideo(list, a, session) {
  if (!a.model) return { pending: askParameters({ model: list.map((m) => m.label) }, a, session) };
  const { m, choices } = modelChoices(list, a.model);
  const capability = a.capability ?? '全能参考';
  check(m.capability.includes(capability), '模型不支持所选能力。');
  delete choices.capability;
  const edit = capability === '视频编辑',
    extend = capability === '视频延长';
  if (edit || extend) delete choices.ratio;
  if (edit) delete choices.duration;
  check(
    !((edit || extend) && a.ratio) && !(edit && a.duration),
    '编辑和延长模式使用自适应比例，编辑时长由原片决定，请勿指定冲突的参数。',
  );
  const suggested = !edit && a.duration == null && a.suggestedDuration != null;
  const validSuggestion =
    suggested &&
    Number.isInteger(a.suggestedDuration) &&
    a.suggestedDuration >= m.duration.min &&
    a.suggestedDuration <= m.duration.max;
  const duration = validSuggestion ? a.suggestedDuration : a.duration;
  // Only a new segment has a default. A revision must keep its earlier frame.
  const assumed = !edit && !extend && a.ratio == null && a.isNew === true;
  const ratio = assumed ? '16:9' : a.ratio;
  const pending = askParameters(choices, { ...a, duration, ratio }, session);
  if (pending) {
    if (suggested && !validSuggestion) {
      const question = pending.questions.find((q) => q.key === 'duration');
      question.title = '建议的 ' + a.suggestedDuration + ' 秒不适用于该模型，请选择时长（秒）';
    }
    return { pending };
  }
  const resolution = compact(a.resolution);
  check(
    m.resolution.includes(resolution) &&
      (!ratio || ratios.includes(ratio)) &&
      (edit || (duration >= m.duration.min && duration <= m.duration.max)),
    '所选分辨率、比例或时长不适用于该模型。',
  );
  return {
    m,
    settings: {
      model: m.label,
      capability,
      resolution,
      ratio: ratio ?? 'adaptive',
      duration: edit ? -1 : duration,
    },
    // Shown next to the value, so that a default never passes unnoticed.
    sources: {
      ...(a.capability ? {} : { capability: '默认' }),
      ...(assumed ? { ratio: '默认' } : {}),
      ...(validSuggestion ? { duration: 'Skill 建议' } : {}),
    },
  };
}
export function mediaLabels(refs) {
  const counts = { image: 0, video: 0, audio: 0 };
  return refs
    .filter((r) => r.kind !== 'text')
    .map((r) => {
      const label = Object.keys(kinds).find((k) => kinds[k] === r.kind);
      check(label, '存在未识别的素材。');
      return label + ++counts[r.kind];
    });
}
export function validateMedia(m, settings, refs) {
  const max = m.type === 5 ? [10, 5, 5, 20] : m.type >= 3 ? [30, 10, 10, 50] : [9, 3, 3, 9];
  const kinds = ['image', 'video', 'audio'];
  const media = refs.filter((r) => r.kind !== 'text');
  check(
    media.length <= max[3] && kinds.every((kind, i) => media.filter((r) => r.kind === kind).length <= max[i]),
    '素材超过模型允许的数量。',
  );
  if (settings.capability !== '全能参考')
    check(media.filter((r) => r.kind === 'video').length === 1, '视频编辑或延长需明确提供一段源视频。');
}
export function videoRequest(m, settings, prompt, refs, scope) {
  const content = [{ type: 'text', text: prompt }];
  for (const ref of refs) {
    if (ref.kind === 'text') {
      if (ref.text?.trim()) content.push({ type: 'text', text: ref.text });
      continue;
    }
    check(ref.url && ['image', 'video', 'audio'].includes(ref.kind), '连接的素材尚未就绪。');
    const type = ref.kind + '_url';
    content.push({ type, [type]: { url: ref.url }, role: ref.role || 'reference_' + ref.kind });
  }
  const body = {
    ...scope,
    model: m.endpoint,
    content,
    resolution: settings.resolution,
    duration: settings.duration,
    watermark: false,
  };
  if (settings.capability === '视频延长')
    return { path: '/sys/v1/ai/video-generation/extend', body: { ...body, generateAudio: true } };
  return {
    path: '/sys/v1/ai/video-generation/task',
    body: {
      ...body,
      ratio: settings.ratio,
      generate_audio: true,
      ...(m.draft ? { draft: true } : {}),
      ...(settings.capability === '视频编辑' ? { omni_reference_task_type: 'edit' } : {}),
    },
  };
}
