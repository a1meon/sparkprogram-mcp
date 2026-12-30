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
  const label = (id) => (id === 'whole' ? '整片' : '镜头 ' + pad(info().numberOf(id)));
  const chips = new Map();
  // Shots that are already kept need not be made again. A shot with a new
  // opinion always is, and each one is taken from a single version.
  function reuse(d) {
    const { choices = [], slots = [] } = info();
    const edited = new Set([...d.values].filter(([, text]) => text.trim()).map(([shot]) => slots[shot - 1]));
    const rows = choices.flatMap(({ kept, ...c }) => kept.map((k) => ({ ...c, ...k, locked: edited.has(c.slot) })));
    for (const [slot, version] of d.reuse)
      if (!rows.some((r) => r.slot === slot && r.version === version && !r.locked)) d.reuse.delete(slot);
    return {
      rows,
      chosen: rows.filter((r) => d.reuse.get(r.slot) === r.version),
      rest: choices.filter((c) => !d.reuse.has(c.slot)).map((c) => pad(c.n)),
    };
  }
  function drawReuse(d) {
    const { rows, chosen, rest } = d ? reuse(d) : { rows: [], chosen: [], rest: [] };
    get('reuse').hidden = !rows.length;
    const nodes = rows.map((r) => {
      const key = r.slot + ':' + r.version;
      const chip = chips.get(key) ?? create('button', '', 'chip');
      chips.set(key, chip);
      chip.textContent = pad(r.n) + ' · V' + r.version;
      const on = d.reuse.get(r.slot) === r.version;
      chip.setAttribute('aria-pressed', String(on));
      chip.disabled = r.locked || !!d.sending;
      chip.title = r.locked
        ? '镜头 ' + pad(r.n) + ' 写了修改意见，会重新生成'
        : '镜头 ' + pad(r.n) + (on ? ' 沿用 V' : ' 已采用 V') + r.version + (on ? '，不再生成' : '，点一下就不再生成');
      chip.setAttribute('aria-label', chip.title);
      chip.onclick = () => {
        if (on) d.reuse.delete(r.slot);
        else d.reuse.set(r.slot, r.version);
        fallback();
        draw();
      };
      return chip;
    });
    const box = get('reuseShots');
    if (box.children.length !== nodes.length || nodes.some((n, i) => n !== box.children[i])) box.replaceChildren(...nodes);
    get('reuseNote').textContent = !chosen.length
      ? ''
      : rest.length
        ? '重新生成 ' + rest.join('、')
        : '全部已采用，不用再生成';
    return { chosen, rest };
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
    request('spark_cut_opinions', { taskId: d.taskId, opinionRevision: d.revision, opinions })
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
  function fallback(text = '') {
    output.value = text;
    output.hidden = copy.hidden = !text;
  }
  function draw() {
    const d = active;
    const rows = d ? entries(d) : [];
    const { chosen, rest } = drawReuse(d);
    const sent = !!d?.sent && d.sent === JSON.stringify([rows, chosen]);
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
    input.placeholder = shot === 'whole' ? '写下整片的调整方向…' : '希望这个镜头怎么改？';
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
    sendButton.disabled = !(rows.length || chosen.length) || (!!chosen.length && !rest.length) || !!d?.sending || sent;
    get('sendLabel').textContent = d?.sending
      ? '正在提交…'
      : sent
        ? '已提交到对话'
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
  input.oninput = () => {
    if (!active) return;
    active.values.set(shot, input.value);
    active.dirty = true;
    clearTimeout(active.timer);
    const d = active;
    d.timer = setTimeout(() => flush(d), 550);
    fallback();
    draw();
  };
  input.onblur = () => flush();
  sendButton.onclick = async () => {
    const d = active;
    if (!d || sendButton.disabled || d.sending) return;
    const rows = entries(d);
    const { chosen, rest } = reuse(d);
    if (!rows.length && !chosen.length) return;
    const { version, paragraphId, segmentName } = info();
    const target = [segmentName, paragraphId, version ? 'V' + version : '当前版本']
      .filter(Boolean)
      .join(' · ');
    const text = [
      (rows.length
        ? '请按以下意见修改「' + target + '」的视频提示词，保留未提及的内容。'
        : '请为「' + target + '」重新生成没有采用的镜头，提示词内容保持不变。') + '请先给我修改稿，等我确认后再生成。',
      ...rows.map((v) => label(v.shot) + '  ' + v.text),
      ...(chosen.length
        ? [
            '不再生成，沿用已采用的：' +
              chosen.map((c) => '镜头 ' + pad(c.n) + ' 用 V' + c.version + '（该版第 ' + c.shot + ' 镜）').join('、'),
            '需要重新生成：镜头 ' + rest.join('、'),
            '先用 spark_paragraph 读取本段 storyboard 的规则。请先看相邻镜头的实际画面，判断站位、动作、情绪、道具、服装和光线能不能接上。接不上就补写分镜和人物状态并提醒我。缺了会接错的镜头请强烈建议保留，由我决定。' +
              (rows.some((v) => v.shot === 'whole') ? '整片意见如果会让沿用的镜头不一致，也请提醒我。' : ''),
            '提示词的镜头从 1 连续编号，修改稿里标明原镜头号。修改稿、衔接提醒和 spark_check 的确认清单放在同一条回复里，我只确认一次。',
          ]
        : []),
    ].join('\n');
    flush(d);
    d.sending = true;
    draw();
    try {
      await send(text);
      d.sent = JSON.stringify([rows, chosen]);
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
