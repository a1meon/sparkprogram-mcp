import { basename } from 'node:path';
import { check, compact } from './domain.mjs';
import { objectKey, kinds } from './api-media.mjs';
import { history, pollTask } from './api-history.mjs';
import { promptShots, shotPlan } from './playback.mjs';
import { savedShots, segmentOf } from './cuts.mjs';
import { aroundShot } from './film-order.mjs';
import { modelChoices, models } from './api-models.mjs';

const bucket = 'xh-sparkprogram',
  region = 'oss-cn-hangzhou';
const pad = (n) => String(n).padStart(2, '0');
const round = (n) => Math.round(n * 1000) / 1000;

// What was sent with a finished task, as labels and storage keys. The task was
// read for the signed-in account just now, so the keys belong to it as well.
export function materialsOf(row, names = []) {
  let content = row.materialsJson;
  try {
    if (typeof content === 'string') content = JSON.parse(content);
  } catch {
    content = null;
  }
  const counts = { 图片: 0, 视频: 0, 音频: 0 };
  return (Array.isArray(content) ? content : []).flatMap((c) => {
    const kind = Object.keys(kinds).find((k) => c?.type === kinds[k] + '_url');
    if (!kind) return [];
    const label = kind + ++counts[kind];
    const known = names.find((n) => n.startsWith(label + ' '))?.slice(label.length + 1);
    try {
      const key = objectKey(c[c.type]?.url, bucket, region);
      return [{ label, kind, name: known || basename(key), key }];
    } catch {
      return [{ label, kind, name: known || '无法读取的素材' }];
    }
  });
}

// Travels with the shot, so it costs nothing in other work.
export const retakeRules = [
  '先用 spark_watch 按 watch.shot 实际看这一镜，再看 watch.before、watch.after 的前后镜头。它们取自当前成片，可能来自别的版本，不能换成同编号的其他镜头。动作复杂就增加 frames 或缩短时间段再看。画面读不到就直接告诉用户，不能当作看过。',
  '看清人物身份、服装发型、道具、左右位置、前后景、朝向、视线、姿态、手部动作、起止状态、情绪、景别、机位、运镜、光影和群演，并对照原提示词找出差异。',
  '以 prompt.shot 为底稿只改用户说的。用户满意而原文没写的画面效果，补写进提示词。没提到的构图、运镜、表演、台词和场景保持原样，不加剧情、动作或台词。只换人物参考时，只改人物身份相关的描述。',
  '只写这一个镜头，编号为镜头1。带上 prompt.global 里对它有效的约束。「延续上一镜」「保持刚才的姿势」「看向对面」等说法，按画面改写成能独立理解的具体描述，并与前后镜头接上。',
  '素材默认全部沿用，references 写 {from:"图片1"}，新素材写 {path}。按新顺序重新核对 @图片N。只去掉用户要求去掉的，或确实与这一镜无关的。',
  '需要衔接参考图时，用 spark_watch 的 still 存首帧或末帧，再放进 references。原画面的人物或服装是错的，就不能拿它当参考图。',
  '秒数按 settings.seconds，用户指定的优先。原镜头短于模型最短时长时，在这一镜内留出剪辑余量，不加别的镜头。',
  '先发修改稿，说明保留了什么、改了什么。然后调 spark_check，传 retake、prompt、references 和秒数。模型、分辨率和比例自动沿用，不要重复询问。',
];

export class Retakes {
  constructor({ api, store, receipts, media }) {
    Object.assign(this, { api, store, receipts, media });
  }
  // One shot of one exact version. Nothing falls back to another version.
  async find({ taskId, shot }) {
    const { api, store } = this;
    const segment = await segmentOf(store, api.session, { taskId });
    const take = segment.takes.find((t) => t.taskId === taskId);
    check(take, '这个视频没有段落记录，不能关联到原镜头。请先用 spark_paragraph 找到它所在的段落。');
    const onCanvas = take.source === 'canvas';
    let row = await pollTask(api, taskId, onCanvas);
    // The status of an older task may leave out its text and files.
    if (!onCanvas && (row.promptText == null || row.materialsJson == null)) {
      const listed = await history(api, { id: take.scope.conversationId }, { id: taskId, scrolls: 20 }).catch(() => null);
      if (listed) row = { ...listed, ...row, promptText: row.promptText ?? listed.promptText, materialsJson: row.materialsJson ?? listed.materialsJson };
    }
    const [receipt] = (await this.receipts?.list(api.session, (r) => r.taskId === taskId)) ?? [];
    const parts = promptShots(row.promptText);
    const count = parts?.shots.length ?? 1;
    const known = take.slots?.length ?? take.shotCount ?? count;
    check(shot <= Math.max(known, count), 'V' + take.version + ' 没有镜头 ' + shot + '，共 ' + known + ' 镜。');
    const starts = (await savedShots(store, api.session, taskId)) ?? shotPlan(row.promptText).shotStarts;
    const mark = segment.items.find((v) => v.taskId === taskId && v.shot === shot);
    const range = starts?.[shot - 1] === undefined ? mark && { start: mark.start, end: mark.end } : { start: starts[shot - 1], end: starts[shot] ?? mark?.end };
    return { take, row, receipt, parts, segment, range, materials: materialsOf(row, receipt?.references) };
  }
  // The place in the film, and what is really next to it there.
  place({ takes, state, board }, target) {
    const { position, before, after } = aroundShot(state, board, target);
    const row = (clip, edge) =>
      clip && {
        version: takes.find((t) => t.taskId === clip.taskId)?.version,
        taskId: clip.taskId,
        shot: clip.shot,
        start: round(clip.start),
        end: round(clip.end),
        edge,
      };
    return { position, before: row(before, 'last'), after: row(after, 'first') };
  }
  async settings({ row, receipt, take }, range) {
    const list = await models(this.api);
    const wanted = receipt?.model ?? take.model ?? row.model;
    let model;
    try {
      model = modelChoices(list, wanted).m;
    } catch {
      model = undefined;
    }
    const seconds = range?.end > range?.start ? range.end - range.start : undefined;
    const { min = 4, max = 15 } = model?.duration ?? {};
    const resolution = compact(row.resolution ?? receipt?.resolution ?? take.resolution);
    return {
      ...(model ? { model: model.label } : { modelNote: '原模型现在不可用，请让用户选择。' }),
      ...(resolution && (!model || model.resolution.includes(resolution)) ? { resolution } : {}),
      ...(/^\d{1,3}:\d{1,3}$/.test(row.ratio ?? '') ? { ratio: row.ratio } : {}),
      ...(seconds ? { seconds: Math.min(max, Math.max(min, Math.ceil(seconds - 0.05))), originalSeconds: round(seconds) } : {}),
      range: { min, max },
      ...(seconds < min ? { note: '原镜头短于模型最短的 ' + min + ' 秒，多出的部分在本镜内留作剪辑余量。' } : {}),
    };
  }
  async describe(a) {
    const found = await this.find(a);
    const { take, parts, range, materials, segment } = found;
    const { position, before, after } = this.place(segment, a);
    const { shots = [], global } = parts ?? {};
    const text = shots.length ? shots[a.shot - 1] : found.row.promptText;
    const used = (label) => (part) => typeof part === 'string' && new RegExp('[@＠]' + label + '(?!\\d)').test(part);
    const seconds = range?.end > range?.start ? range.end - range.start : undefined;
    const near = (c) =>
      c && {
        taskId: c.taskId,
        // Clear of the cut itself, where a decoder may return its neighbour.
        ...(c.edge === 'last'
          ? { start: round(Math.max(c.start, c.end - 1)), end: round(c.end - 0.05) }
          : { start: round(c.start + 0.05), end: round(Math.min(c.end, c.start + 1)) }),
        frames: 3,
      };
    return {
      taskId: a.taskId,
      shot: a.shot,
      version: 'V' + take.version,
      paragraphId: take.paragraphId,
      segmentName: take.segmentName,
      ...(take.source === 'canvas' ? { canvas: true } : {}),
      ...(position ? { filmShot: position } : {}),
      ...(range ? { start: round(range.start), ...(range.end ? { end: round(range.end) } : {}) } : {}),
      prompt: {
        ...(global ? { global } : {}),
        shot: text ?? '',
        ...(shots[a.shot - 2] ? { previous: shots[a.shot - 2] } : {}),
      },
      references: materials.map(({ label, name, key }) => ({
        label,
        name,
        used: used(label)(text) || used(label)(global),
        ...(key ? {} : { unavailable: true }),
      })),
      settings: await this.settings(found, range),
      ...(before ? { before } : {}),
      ...(after ? { after } : {}),
      watch: {
        shot: {
          taskId: a.taskId,
          ...(range
            ? { start: round(range.start), ...(range.end ? { end: round(range.end - 0.05) } : {}), frames: Math.min(16, Math.max(6, Math.ceil((seconds ?? 4) * 2))) }
            : { shot: a.shot }),
        },
        ...(before ? { before: near(before) } : {}),
        ...(after ? { after: near(after) } : {}),
      },
      ...(take.source === 'canvas'
        ? { canvasNote: '这一镜在画布节点里生成。用 spark_canvas_prepare 在原节点重拍，传 retake 和 supersedes，素材用节点已连接的。' }
        : {}),
      rules: retakeRules,
    };
  }
  // For the card only: the same facts, and small pictures instead of names.
  async show(a) {
    const found = await this.find(a);
    const about = await this.describe(a);
    const pictures = await this.media?.thumbnails?.(this.api, found.materials).catch(() => []);
    const { taskId, shot, version, filmShot, settings, before, after, canvas } = about;
    return {
      taskId,
      shot,
      version,
      filmShot,
      settings,
      canvas,
      before: before && { version: before.version, shot: before.shot },
      after: after && { version: after.version, shot: after.shot },
      references: about.references.map((r, i) => ({ ...r, kind: found.materials[i].kind })),
      _pictures: about.references.map((_, i) => pictures?.[i] ?? ''),
    };
  }
  // Turn a request into an ordinary generation of exactly one shot.
  async apply(a, { canvas = false } = {}) {
    const { retake } = a;
    check(!a.storyboard, '单独重拍一个镜头时不传 storyboard。');
    const count = shotPlan(a.prompt).shotCount ?? 1;
    check(count === 1, '单独重拍只能有一个镜头，提示词里有 ' + count + ' 个。请只保留要重拍的这一镜，编号写镜头1。');
    const found = await this.find(retake);
    const { take, materials, segment, range } = found;
    const { position } = this.place(segment, retake);
    const lines = ['单独重拍：V' + take.version + ' 镜头 ' + retake.shot + (position ? '（成片 ' + pad(position) + '）' : '') + '，其他镜头不参与生成'];
    if (canvas) {
      check(take.source === 'canvas' && take.scope.canvasNodeId === a.nodeId, '请在生成原镜头的画布节点里重拍。');
      return { args: { ...a, supersedes: a.supersedes ?? take.paragraphId }, lines };
    }
    check(take.source !== 'canvas', '这一镜在画布节点里生成，请用 spark_canvas_prepare 在原节点重拍。');
    const references = (a.references ?? []).map((r) => {
      if (!r.from) return r;
      const m = materials.find((x) => x.label === r.from);
      check(m, 'V' + take.version + ' 没有素材 ' + r.from + '，请按 spark_shot 的 references 填写。');
      check(m.key, r.from + ' 现在无法读取，请换成本机文件。');
      return { from: r.from, alias: r.alias, kind: m.kind, key: m.key, name: m.name };
    });
    const keys = references.filter((r) => r.key);
    const lost = keys.length ? await this.media?.missing?.(this.api, keys.map((r) => r.key)) : [];
    check(!lost?.length, keys.filter((r) => lost?.includes(r.key)).map((r) => r.from).join('、') + ' 已不在 SparkAI 的存储里，请换成本机文件。');
    const settings = await this.settings(found, range);
    const from = '沿用 V' + take.version;
    const sources = {};
    const inherit = (key) => {
      if (a[key] != null || settings[key] == null) return a[key];
      sources[key] = from;
      return settings[key];
    };
    const next = { ...a, references, model: inherit('model'), ratio: inherit('ratio'), resolution: inherit('resolution') };
    if (a.duration == null && a.suggestedDuration == null && settings.seconds) {
      next.duration = settings.seconds;
      sources.duration = '按原镜头时长';
    }
    return {
      // The version history of a segment stays inside one conversation.
      args: { ...next, session: undefined, newSession: undefined, pinned: true, supersedes: a.supersedes ?? take.paragraphId, segmentName: a.segmentName ?? take.segmentName },
      conversationId: take.scope.conversationId,
      sources,
      lines,
    };
  }
}
