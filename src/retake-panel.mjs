// Embedded in the card. Collects what to change in one shot, and hands it to
// the conversation. Nothing is generated or uploaded here.
export function mountRetake({ get, create, icon, request, send, report, pick, around, describe }) {
  const pad = (n) => String(n).padStart(2, '0');
  const drafts = new Map();
  const input = get('retakeText');
  const seconds = get('retakeSeconds');
  let active;
  const keyOf = (v) => v.taskId + ':' + v.shot;
  const type = { 图片: 'image', 视频: 'film', 音频: 'sound' };
  const frames = (d) => [
    { id: 'first', name: '原镜首帧', text: '这一镜原来的首帧' },
    { id: 'last', name: '原镜尾帧', text: '这一镜原来的末帧' },
    ...(d.about?.before
      ? [{ id: 'before', name: '上一镜尾帧', text: '成片上一镜的末帧（V' + d.about.before.version + ' 镜头 ' + d.about.before.shot + '）' }]
      : []),
    ...(d.about?.after
      ? [{ id: 'after', name: '下一镜首帧', text: '成片下一镜的首帧（V' + d.about.after.version + ' 镜头 ' + d.about.after.shot + '）' }]
      : []),
  ];
  function tile(d, m, i) {
    const box = create('div', null, 'asset');
    const main = create('button', null, 'thumb');
    const name = m.label ?? '新素材';
    if (m.picture && !m.file) {
      const image = create('img');
      image.src = m.picture;
      image.alt = '';
      main.append(image);
    } else icon(main, type[m.file?.kind ?? m.kind] ?? 'image', name);
    const shown = m.file?.name ?? m.name;
    main.title = [
      name + ' · ' + shown,
      m.off ? '已指定不用，点一下交回智能体判断' : m.unavailable && !m.file ? '现在读取不到，可以换一个' : m.file ? '已指定，点一下移除' : '由智能体判断，点一下指定不用',
    ].join('\n');
    main.setAttribute('aria-label', main.title);
    main.setAttribute('aria-pressed', String(!m.off));
    main.disabled = !!d.sending;
    main.onclick = () => {
      if (m.label) m.off = !m.off;
      else d.media.splice(i, 1);
      changed(d);
    };
    const swap = create('button', m.file && m.label ? '撤销' : m.label ? '替换' : '新增', 'swap');
    swap.disabled = !!d.sending || d.picking || !m.label || !!m.off;
    swap.title = m.file ? '换回原来的' + name : '换成本机文件，仍绑定原来 ' + name + ' 的对象';
    swap.setAttribute('aria-label', name + '，' + swap.title);
    swap.onclick = () => {
      if (!m.file) return choose(d, m);
      delete m.file;
      changed(d);
    };
    const label = create('span', name, 'assetName');
    if (m.off) box.dataset.off = 'true';
    if (m.file) box.dataset.changed = 'true';
    box.append(main, label, swap);
    return box;
  }
  async function choose(d, m) {
    d.picking = true;
    draw();
    try {
      const picked = await pick();
      if (picked?.failed) report(picked.message);
      else if (picked?.file) {
        report('');
        if (m) m.file = picked.file;
        else d.media.push({ kind: picked.file.kind, name: picked.file.name, file: picked.file });
        d.sent = false;
      }
    } catch {
      report('无法打开文件窗口，也可以在对话里直接说要换哪个素材。');
    }
    d.picking = false;
    draw();
  }
  function changed(d) {
    d.sent = false;
    output('');
    draw();
  }
  function output(text) {
    get('retakeCopy').value = text;
    get('retakeCopy').hidden = !text;
  }
  // Only what the user decided. Everything else is up to the agent.
  function chosen(d) {
    return [
      ...d.media.filter((m) => m.label && m.file && !m.off).map((m) => '换' + m.label),
      ...d.media.filter((m) => m.off).map((m) => '不用' + m.label),
      ...(d.media.some((m) => !m.label) ? ['新增 ' + d.media.filter((m) => !m.label).length + ' 个'] : []),
      ...frames(d).filter((f) => d.frames.has(f.id)).map((f) => f.name),
    ];
  }
  function touched(d) {
    return !!(d.text.trim() || d.media.some((m) => m.off || m.file) || d.frames.size || d.seconds);
  }
  function draw() {
    const d = active;
    if (!d || get('retake').hidden) return;
    const { settings, canvas } = d.about ?? {};
    const own = describe(d.clip);
    get('retakeTitle').textContent = '修改 V' + (own.version ?? 1) + ' 镜头 ' + pad(own.storyboardShot);
    get('retakeTitle').title = own.position ? '成片 ' + pad(own.position) : '';
    get('retakeState').textContent = d.about ? (own.position ? '成片 ' + pad(own.position) : '') : d.failed ? '素材没读到' : '正在读取';
    if (input.value !== d.text) input.value = d.text;
    input.disabled = !!d.sending;
    const mine = chosen(d);
    get('retakeAuto').textContent = mine.length
      ? '已指定 ' + mine.join('、') + (canvas ? '' : '，其余由智能体判断')
      : canvas
        ? '素材沿用画布节点，衔接画面由智能体判断'
        : '素材和衔接画面由智能体判断';
    get('retakeAuto').title = get('retakeAuto').textContent;
    get('retakeOwn').hidden = !d.about;
    get('retakeOwn').textContent = d.open ? '收起' : '自己指定';
    get('retakeOwn').setAttribute('aria-expanded', String(!!d.open));
    get('retakeChoice').hidden = !d.about || !d.open;
    const add = create('button', null, 'thumb');
    icon(add, 'plus', '添加本机素材');
    add.disabled = !!d.sending || d.picking || !!canvas;
    add.onclick = () => choose(d);
    const last = create('div', null, 'asset');
    last.append(add, create('span', '添加', 'assetName'));
    const box = get('retakeMedia');
    const left = box.scrollLeft;
    box.hidden = !d.about || !!canvas;
    box.replaceChildren(...d.media.map((m, i) => tile(d, m, i)), last);
    box.scrollLeft = left;
    get('retakeFrames').replaceChildren(
      ...frames(d).map((f) => {
        const chip = create('button', f.name, 'chip');
        const on = d.frames.has(f.id);
        chip.setAttribute('aria-pressed', String(on));
        chip.title = on ? '已指定作为衔接参考图，上传前仍会先核对' : '指定用作衔接参考图。人物或服装有错的画面不要选';
        chip.disabled = !!d.sending;
        chip.onclick = () => {
          if (on) d.frames.delete(f.id);
          else d.frames.add(f.id);
          changed(d);
        };
        return chip;
      }),
    );
    const { min = 4, max = 15 } = settings?.range ?? {};
    seconds.min = String(min);
    seconds.max = String(max);
    seconds.disabled = !settings || !!d.sending;
    const value = String(d.seconds || settings?.seconds || '');
    if (seconds.value !== value && seconds.ownerDocument?.activeElement !== seconds) seconds.value = value;
    get('retakeLength').textContent = settings?.originalSeconds
      ? '秒，原镜头 ' + settings.originalSeconds.toFixed(1) + ' 秒' + (settings.originalSeconds < min ? '，多出的留作剪辑余量' : '')
      : '秒';
    get('sendRetake').disabled = !touched(d) || !!d.sending || !!d.sent || !!d.picking;
    get('retakeLabel').textContent = d.sending ? '正在提交…' : d.sent ? '已提交到对话' : '提交到对话';
  }
  function message(d) {
    const own = describe(d.clip);
    const { taskId, shot, start, end } = d.clip;
    const label = 'V' + (own.version ?? 1) + ' 镜头 ' + pad(own.storyboardShot);
    const local = own.storyboardShot === shot ? '' : '（该版提示词镜头 ' + shot + '）';
    const media = [
      ...d.media.filter((m) => m.label && m.file && !m.off).map((m) => m.label + ' 换成 ' + m.file.path + '，仍对应原来 @' + m.label + ' 的对象'),
      ...d.media.filter((m) => m.off).map((m) => '去掉 ' + m.label),
      ...d.media.filter((m) => !m.label).map((m) => '新增 ' + m.file.path),
    ];
    const wanted = frames(d).filter((f) => d.frames.has(f.id));
    return [
      '请单独重拍一个镜头，这次只生成这 1 个镜头。',
      '来源：' + [own.segmentName, own.paragraphId, label + local].filter(Boolean).join(' · ') + (own.position ? '（成片 ' + pad(own.position) + '）' : ''),
      '任务 ID：' + taskId + (end > start ? '，这一镜在 ' + start.toFixed(2) + '–' + end.toFixed(2) + ' 秒' : ''),
      '修改要求：' + (d.text.trim() || '这一镜的内容不变，只按下面的素材或参数调整'),
      ...(media.length ? ['我指定的素材：' + media.join('；')] : []),
      ...(d.seconds ? ['时长：' + d.seconds + ' 秒'] : []),
      ...(wanted.length ? ['我指定的衔接参考图：' + wanted.map((f) => f.text).join('、')] : []),
      ...(d.about?.canvas
        ? []
        : [(media.length || wanted.length ? '其余素材' : '素材') + '由你根据修改要求和实际画面判断：这一镜用得到的沿用，只属于其他镜头的去掉，不用让我选。']),
      '最终提示词只写这一个镜头，编号镜头1。不要输出整段提示词，不要写出其他镜头，也不要写“其他镜头不变”。',
      '请先用 spark_shot 读取这一镜的原提示词和素材，再用 spark_watch 实际看这一镜，以及成片里它前后的镜头。读不到画面就直接告诉我。以这一版的原提示词为底稿，只改我说的，其他效果尽量保留。先给我修改稿，再用 spark_check 传 retake 核对，由我确认后生成。',
    ].join('\n');
  }
  input.oninput = () => {
    if (!active) return;
    active.text = input.value;
    changed(active);
  };
  seconds.onchange = () => {
    if (!active) return;
    const { min = 4, max = 15 } = active.about?.settings?.range ?? {};
    const n = Math.round(Number(seconds.value));
    const suggested = active.about?.settings?.seconds;
    const value = Number.isFinite(n) && n > 0 ? Math.min(max, Math.max(min, n)) : suggested;
    active.seconds = value === suggested ? undefined : value;
    seconds.value = String(value ?? '');
    changed(active);
  };
  get('retakeOwn').onclick = () => {
    if (!active) return;
    active.open = !active.open;
    draw();
  };
  get('retakeAround').onclick = () => active && around(active.clip);
  get('sendRetake').onclick = async () => {
    const d = active;
    if (!d || get('sendRetake').disabled) return;
    const text = message(d);
    d.sending = true;
    draw();
    try {
      await send(text);
      d.sent = true;
      report('');
    } catch {
      if (active === d) {
        output(text);
        report('没有提交成功，可以复制上面的内容发到对话。');
      }
    }
    d.sending = false;
    if (active === d) draw();
  };
  icon(get('retakeIcon'), 'remake', '单独修改');
  icon(get('closeRetake'), 'close', '关闭单独修改');
  icon(get('retakeAround'), 'around', '连着成片里的前后镜头看');
  return {
    // An opinion that was already written about this shot is a good start.
    open(clip, text = '') {
      const key = keyOf(clip);
      const d = drafts.get(key) ?? { text, media: [], frames: new Set() };
      drafts.set(key, d);
      d.clip = clip;
      active = d;
      output('');
      draw();
      input.focus({ preventScroll: true });
      if (d.about) return;
      d.failed = false;
      request('spark_cut_shot', { taskId: clip.taskId, shot: clip.shot })
        .then(({ structuredContent, _meta }) => {
          d.about = structuredContent;
          d.media = [...structuredContent.references.map((m, i) => ({ ...m, picture: _meta?.['sparkprogram/pictures']?.[i] })), ...d.media];
        })
        .catch(() => {
          // The conversation reads the shot again, so the text can still go out.
          d.failed = true;
        })
        .finally(() => active === d && draw());
    },
    draw,
    reset() {
      active = undefined;
      output('');
    },
  };
}
