// Embedded in the card. A draft belongs to one take, independently of ratings.
export function mountOpinions(get, create, request, send, info, report) {
  const input = get('changeText'),
    sendButton = get('sendIdeas'),
    copy = get('copyIdeas'),
    output = get('copyText');
  const cache = new Map();
  let active,
    shot = 'whole';
  const label = (id) => (id === 'whole' ? '整片' : '镜头 ' + String(id).padStart(2, '0'));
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
    const sent = d?.sent === JSON.stringify(rows);
    const trigger = get('suggest');
    trigger.title = rows.length ? '修改意见 · ' + rows.length + ' 条' : '修改意见';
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
    sendButton.disabled = !rows.length || !!d?.sending || sent;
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
    const d = old ?? { taskId };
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
    if (!rows.length) return;
    const { version, paragraphId, segmentName } = info();
    const target = [segmentName, paragraphId, version ? 'V' + version : '当前版本']
      .filter(Boolean)
      .join(' · ');
    const text = [
      '请按以下意见修改「' + target + '」的视频提示词，保留未提及的内容。请先给我修改稿，等我确认后再生成。',
      ...rows.map((v) => label(v.shot) + '  ' + v.text),
    ].join('\n');
    flush(d);
    d.sending = true;
    draw();
    try {
      await send(text);
      d.sent = JSON.stringify(rows);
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
