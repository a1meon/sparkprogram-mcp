// Embedded in the card. A draft belongs to one take, independently of ratings.
export function mountOpinions(get, create, request, send, info, report) {
  const input = get('changeText'),
    sendButton = get('sendIdeas'),
    copy = get('copyIdeas'),
    output = get('copyText');
  const cache = new Map();
  let active,
    shot = 'whole';
  const pad = (n) => String(n).padStart(2, '0');
  // A one-shot retake still uses the player's "whole" tab. Resolve it to
  // the take's only local shot before mapping it to the storyboard.
  const localShot = (id, slots) => id === 'whole' && slots?.length === 1 ? 1 : id;
  const label = (id) => {
    const { numberOf, slots } = info();
    const local = localShot(id, slots);
    return local === 'whole' ? '整段' : '镜头 ' + pad(numberOf(local));
  };
  const chips = new Map();
  // Kept shots need not be made again. A shot with a new opinion always is. d.reuse
  // holds what the user changed here: a version, or 0 to make the shot again.
  function reuse(d) {
    const { choices = [], slots = [], partial } = info();
    const edited = new Set(entries(d).map(({ shot }) => slots[localShot(shot, slots) - 1]).filter(Boolean));
    const state = choices.map((c) => {
      const locked = edited.has(c.slot);
      const wish = d.reuse.get(c.slot);
      const version = c.kept.some((k) => k.version === wish) ? wish : wish !== 0 && partial ? c.kept[0]?.version : 0;
      return { ...c, locked, use: locked ? undefined : c.kept.find((k) => k.version === version) };
    });
    return {
      state,
      chosen: state.filter((c) => c.use).map(({ n, slot, use }) => ({ n, slot, ...use })),
      rest: state.filter((c) => !c.use),
      again: state.filter((c) => !c.use && !c.locked && c.kept.length && (d.reuse.get(c.slot) === 0 || partial)),
    };
  }
  // Fade the last row while there are more shots below it.
  function more() {
    const box = get('reuseShots');
    if (box.scrollHeight - box.clientHeight - box.scrollTop > 4) box.dataset.more = '';
    else delete box.dataset.more;
  }
  get('reuseShots').addEventListener('scroll', more);
  function drawReuse(d) {
    const { state, chosen, rest, again } = d ? reuse(d) : { state: [], chosen: [], rest: [], again: [] };
    const kept = state.filter((c) => c.kept.length);
    get('reuse').hidden = !kept.length;
    const choose = (pairs) => {
      for (const [slot, version] of pairs) d.reuse.set(slot, version);
      changed(d);
    };
    const nodes = kept.flatMap((c) =>
      c.kept.map((k, i) => {
        const key = c.slot + ':' + k.version;
        const chip = chips.get(key) ?? create('button', '', 'chip');
        chips.set(key, chip);
        const on = c.use === k;
        const name = '镜头 ' + pad(c.n);
        // Every chip says what will happen, not only which version was kept.
        chip.textContent =
          pad(c.n) +
          (on ? ' 沿用 V' + k.version : c.use || i ? ' · V' + k.version : c.locked ? ' 按意见重出' : ' 重新生成');
        chip.setAttribute('aria-pressed', String(on));
        chip.disabled = c.locked || !!d.sending;
        chip.title = c.locked
          ? name + ' 写了修改意见，会重新生成，清空意见后可沿用 V' + k.version
          : on
            ? name + ' 沿用 V' + k.version + '，不再生成。点一下改为重新生成'
            : name + (c.use ? ' 改用 V' : ' 会重新生成。点一下沿用已采用的 V') + k.version;
        chip.setAttribute('aria-label', chip.title);
        chip.onclick = () => choose([[c.slot, on ? 0 : k.version]]);
        return chip;
      }),
    );
    const box = get('reuseShots');
    if (box.children.length !== nodes.length || nodes.some((n, i) => n !== box.children[i])) box.replaceChildren(...nodes);
    if (nodes.length > 8) get('reuse').dataset.many = '';
    else delete get('reuse').dataset.many;
    more();
    const all = get('reuseAll');
    const free = kept.filter((c) => !c.locked);
    all.hidden = free.length < 2;
    all.disabled = !!d?.sending;
    all.textContent = chosen.length ? '全部重出' : '全部沿用';
    all.onclick = () => choose(free.map((c) => [c.slot, chosen.length ? 0 : c.kept[0].version]));
    return { chosen, rest, again };
  }
  function entries(draft) {
    const order = (v) => (v.shot === 'whole' ? 0 : v.shot);
    return [...draft.values]
      .map(([shot, text]) => ({ shot, text: text.trim() }))
      .filter((v) => v.text)
      .sort((a, b) => order(a) - order(b));
  }
  function flush(d = active) {
    if (!d) return;
    clearTimeout(d.timer);
    if (!d.dirty || d.busy || !d.revision) return;
    d.busy = true;
    d.dirty = false;
    const opinions = entries(d);
    const reuse = [...d.reuse].map(([slot, version]) => ({ slot, version }));
    request('spark_cut_opinions', { taskId: d.taskId, opinionRevision: d.revision, opinions, ...(reuse.length ? { reuse } : {}) })
      .then(({ structuredContent }) => {
        d.revision = structuredContent.opinionRevision;
        d.failed = false;
      })
      .catch(() => {
        d.failed = true;
      })
      .finally(() => {
        d.busy = false;
        if (d.dirty) flush(d);
        if (active === d) draw();
      });
  }
  function changed(d) {
    d.dirty = true;
    clearTimeout(d.timer);
    d.timer = setTimeout(() => flush(d), 550);
    fallback();
    draw();
  }
  function fallback(text = '') {
    output.value = text;
    output.hidden = copy.hidden = !text;
  }
  function draw() {
    const d = active;
    const rows = d ? entries(d) : [];
    const { chosen, rest, again } = drawReuse(d);
    const sent = !!d?.sent && d.sent === JSON.stringify([rows, chosen, again.map((c) => c.slot)]);
    const trigger = get('suggest');
    trigger.title = rows.length ? '修改 · ' + rows.length + ' 条意见' : '修改';
    trigger.setAttribute('aria-label', trigger.title);
    if (rows.length) trigger.dataset.opinion = 'true';
    else delete trigger.dataset.opinion;
    for (const [i, b] of [get('whole'), ...get('numbers').children].entries()) {
      if (d?.values.get(i || 'whole')?.trim()) b.dataset.opinion = 'true';
      else delete b.dataset.opinion;
    }
    const text = d?.values.get(shot) ?? '';
    if (input.value !== text) input.value = text;
    input.disabled = !d || !!d.sending;
    if (get('ideas').hidden) return;
    get('ideaTitle').textContent = label(shot) + ' · 修改意见';
    input.placeholder = localShot(shot, info().slots) === 'whole' ? '写下整段的调整方向…' : '希望这个镜头怎么改？';
    get('draftState').textContent = !d
      ? '读取中'
      : d.failed
        ? '未保存，请先复制'
        : !d.revision
          ? '仅本卡'
          : d.dirty || d.busy
            ? '保存中'
            : rows.length
              ? '已保存'
              : '';
    const allReused = !!chosen.length && !rest.length;
    sendButton.disabled = (!rows.length && (allReused || !(chosen.length || again.length))) || !!d?.sending || sent;
    get('sendLabel').textContent = d?.sending
      ? '正在提交…'
      : sent
        ? '已提交到对话'
        : allReused && !rows.length
          ? '全部沿用，不需要生成'
          : '提交到对话' + (rows.length ? ' · ' + rows.length : '');
    const list = get('ideaRows');
    const top = list.scrollTop;
    list.replaceChildren(
      ...rows.map((v) => {
        const button = create('button');
        button.append(create('span', label(v.shot), 'shotTag'), create('span', v.text, 'excerpt'));
        button.title = label(v.shot) + ' · ' + v.text;
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-pressed', String(v.shot === shot));
        button.onclick = () => {
          const target = v.shot === 'whole' ? get('whole') : get('numbers').children[v.shot - 1];
          if (target && !target.disabled) target.click();
          else select(v.shot);
          input.focus({ preventScroll: true });
        };
        return button;
      }),
    );
    list.scrollTop = top;
  }
  function select(next) {
    if (shot !== next) {
      flush();
      shot = next;
      fallback();
    }
    draw();
  }
  function restore(taskId, data) {
    const id = data.timelineKey || taskId;
    const old = cache.get(id);
    const d = old ?? { taskId, reuse: new Map() };
    if (
      !old ||
      (!d.dirty && !d.busy && !d.failed && data.opinionRevision && data.opinionRevision !== d.revision)
    ) {
      d.values = new Map((data.opinions ?? []).map((v) => [v.shot, v.text]));
      d.revision = data.opinionRevision;
      if (data.reuse) d.reuse = new Map(data.reuse.map((v) => [v.slot, v.version]));
    }
    cache.set(id, d);
    active = d;
    draw();
  }
  function reset() {
    flush();
    active = null;
    shot = 'whole';
    fallback();
    draw();
  }
  const text = (id) => active?.values.get(id)?.trim() ?? '';
  input.oninput = () => {
    if (!active) return;
    active.values.set(shot, input.value);
    changed(active);
  };
  input.onblur = () => flush();
  sendButton.onclick = async () => {
    const d = active;
    if (!d || sendButton.disabled || d.sending) return;
    const rows = entries(d);
    const { chosen, rest, again } = reuse(d);
    if (!rows.length && !chosen.length && !again.length) return;
    const { version, paragraphId, segmentName, slots = [], numberOf, choices = [] } = info();
    const target = [segmentName, paragraphId, version ? 'V' + version : '当前版本']
      .filter(Boolean)
      .join(' · ');
    // A take that skipped shots counts its own prompt from 1 again. Give both
    // numbers, so that nobody has to guess which one is meant.
    // The version on screen comes first, since the opinions are about it.
    const origin = (c) => (slots.includes(c.slot) ? { version, shot: slots.indexOf(c.slot) + 1 } : c.source);
    const shifted =
      slots.some((_, i) => numberOf(i + 1) !== i + 1) ||
      rest.some((c) => origin(c) && (origin(c).shot !== c.n || origin(c).version !== version));
    const from = (v, n) => '（V' + v + ' 提示词的镜头 ' + n + '）';
    const ref = (id) => {
      id = localShot(id, slots);
      if (id === 'whole' || !version) return label(id);
      const slot = slots[id - 1];
      if (slot && choices.length) {
        const current = choices.find((c) => c.slot === slot)?.n;
        const original = 'V' + version + ' 分镜 ' + pad(numberOf(id));
        if (!current) return original + '（提示词镜头 ' + id + '，已不在当前分镜，请先核对拆合来源，勿套用同号镜头）';
        if (current !== numberOf(id)) return '镜头 ' + pad(current) + '（' + original + '，提示词镜头 ' + id + '）';
      }
      return label(id) + (shifted ? from(version, id) : '');
    };
    const source = (c) => pad(c.n) + (shifted && origin(c) ? from(origin(c).version, origin(c).shot) : '');
    const text = [
      (rows.length
        ? '请按以下意见修改「' + target + '」的视频提示词，保留未提及的内容。'
        : '请为「' + target + '」重新生成下面列出的镜头，提示词内容保持不变。') + '请先给我修改稿，等我确认后再生成。',
      ...(shifted ? ['镜头号都是整段分镜的编号。按注明的来源版本和提示词镜号找原文，避免把旧意见套到同号的新镜头。'] : []),
      ...rows.map((v) => ref(v.shot) + '  ' + v.text),
      ...(rows.length && slots.length === 1
        ? ['本版只有这一镜，请以本版为修改来源。保留旧版和采用标记，不要因旧版已采用而跳过修改。']
        : []),
      ...(rows.length && chosen.length && !rest.length
        ? ['已采用的版本和标记都保留。请先根据意见给出修改稿，说明哪些镜头需要重出，等待我确认。']
        : []),
      ...(again.length
        ? ['之前采用过、这次要重新生成：镜头 ' + again.map((c) => pad(c.n)).join('、') + '。旧版和标记都保留。']
        : []),
      ...(rest.length && (chosen.length || again.length)
        ? [
            ...(chosen.length
              ? [
                  '不再生成，沿用已采用的：' +
                    chosen.map((c) => '镜头 ' + pad(c.n) + ' 用 V' + c.version + '（该版第 ' + c.shot + ' 镜）').join('、'),
                ]
              : []),
            '需要重新生成：镜头 ' + rest.map(source).join('、'),
            '先用 spark_paragraph 读取本段 storyboard 的规则。请先看相邻镜头的实际画面，判断站位、动作、情绪、道具、服装和光线能不能接上。接不上就补写分镜和人物状态并提醒我。缺了会接错的镜头请强烈建议保留，由我决定。' +
              (rows.some((v) => v.shot === 'whole') ? '整段意见如果会让沿用的镜头不一致，也请提醒我。' : ''),
            '提示词的镜头从 1 连续编号，修改稿里标明原镜头号。先发修改稿和衔接提醒，再调 spark_check，我只在弹出的选择框里确认一次。',
          ]
        : []),
    ].join('\n');
    flush(d);
    d.sending = true;
    draw();
    try {
      await send(text);
      d.sent = JSON.stringify([rows, chosen, again.map((c) => c.slot)]);
      if (active === d) report('修改意见已提交到对话。');
    } catch {
      if (active === d) {
        fallback(text);
        report('未确认送达，请检查对话。需要时复制意见后粘贴。');
      }
    } finally {
      d.sending = false;
      if (active === d) draw();
    }
  };
  copy.onclick = async () => {
    try {
      await navigator.clipboard.writeText(output.value);
      report('已复制，请粘贴到当前对话。');
      fallback();
    } catch {
      output.focus();
      output.select();
      report('文字已选中，请复制到对话。');
    }
  };
  return {
    text,
    select,
    restore,
    reset,
    draw,
    close() {
      flush();
      fallback();
    },
  };
}
