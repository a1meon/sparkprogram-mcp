import { selectedClips } from './shot-controls.mjs';

// Embedded in the player. User-provided notes and site labels are always text.
export function mountDesk(video, root, shots, request, replaceVideo) {
  const doc = root.ownerDocument;
  const get = (id) => root.querySelector('#' + id);
  const create = (tag, label, cls) => {
    const el = doc.createElement(tag);
    if (label != null) el.textContent = label;
    if (cls) el.className = cls;
    return el;
  };
  const icons = {
    play: 'M6 4l13 8-13 8z',
    pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
    level: 'M3 9h4l5-5v16l-5-5H3zM16 8a6 6 0 010 8M19 5a10 10 0 010 14',
    muted: 'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m0-6-6 6',
    full: 'M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5',
    keep: 'M4 12l5 5L20 6',
    maybe: 'M6 4h12v17l-6-4-6 4z',
    drop: 'M6 6l12 12m0-12L6 18',
    memo: 'M5 19l4-1L20 7l-3-3L6 15zM14 7l3 3',
    sync: 'M4 11a8 8 0 0114-4l2 2m0-5v5h-5M20 13a8 8 0 01-14 4l-2-2m0 5v-5h5',
    up: 'M6 15l6-6 6 6',
    down: 'M6 9l6 6 6-6',
  };
  const icon = (el, key, label, visible = false) => {
    const node = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    node.setAttribute('viewBox', '0 0 24 24');
    node.setAttribute('aria-hidden', 'true');
    const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
    p.setAttribute('d', icons[key]);
    node.append(p);
    el.replaceChildren(node);
    if (visible) el.append(label);
    el.setAttribute('aria-label', label);
    el.title = label;
  };
  const decisions = { keep: '采用', maybe: '备选', drop: '不用' };
  const tabs = { keep: 'kept', maybe: 'backup', drop: 'rejected' };
  const time = (n) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
  const pad = (i) => String(i).padStart(2, '0');
  const stamp = (n) => time(n) + '.' + String(Math.floor(n * 10) % 10);
  const label = (v) => v.paragraphId || '任务 ' + String(v.taskId || '').slice(-6);
  const report = (s) => (get('feedback').textContent = s);
  let meta = {},
    takes = [],
    recent = [],
    timelineKey,
    items = [],
    revision,
    tab = 'keep',
    canEdit = false,
    writing = false,
    loading = false,
    compare = 0,
    waiting,
    queue,
    job,
    poll,
    generation = 0,
    readId = 0,
    playId = 0;
  const index = () => takes.findIndex((t) => t.taskId === meta.id);
  const current = () =>
    takes[index()] || {
      taskId: meta.id,
      paragraphId: meta.match === 'prompt' ? undefined : meta.paragraphId,
      source: meta.source ?? 'session',
    };
  const marked = (shot) => items.find((m) => m.taskId === meta.id && m.shot === shot);
  // Other previews and previous marks can be reopened even without a paragraph
  // link. Only the linked group is numbered as revisions of this paragraph.
  function menuSources() {
    const options = index() >= 0 ? takes.slice() : [current()];
    const seen = new Set(options.map((v) => v.taskId));
    for (const { taskId, source, paragraphId } of [...items, ...recent]) {
      if (!taskId || seen.has(taskId)) continue;
      seen.add(taskId);
      options.push({ taskId, source, paragraphId });
    }
    return options;
  }
  const spansWhole = (v) =>
    v &&
    v.taskId === meta.id &&
    v.shot === 1 &&
    v.start === 0 &&
    (meta.shotCount > 1 || get('numbers').children.length > 1) &&
    Math.abs(v.end - video.duration) < 0.1;
  const correctsRange = (v, r) => spansWhole(v) && r?.shot === 1 && r.end < v.end - 0.04;
  const kept = () => selectedClips(items);
  const selection = () =>
    shots.range() ??
    (Number.isFinite(video.duration) && video.duration > 0
      ? { shot: 'whole', start: 0, end: video.duration }
      : null);
  const clipName = (shot) => (shot === 'whole' ? '整片' : '镜头 ' + pad(shot));
  const countLabel = (clips) => {
    const whole = clips.filter((c) => c.shot === 'whole').length;
    const singles = clips.length - whole;
    return [whole && whole + ' 条整片', singles && singles + ' 镜'].filter(Boolean).join(' + ') || '0 镜';
  };
  const length = (clips) => clips.reduce((s, c) => s + c.end - c.start, 0);
  const fill = (el, v) => el.style.setProperty('--fill', Math.max(0, Math.min(1, v)) * 100 + '%');
  function progress() {
    const focus = shots.range(),
      start = focus?.start ?? 0,
      end = focus?.end ?? video.duration;
    if (!Number.isFinite(end) || end <= start) return;
    const elapsed = Math.max(0, Math.min(video.currentTime - start, end - start));
    get('time').textContent = time(elapsed) + ' / ' + time(end - start);
    const rail = get('seek');
    rail.value = String(elapsed / (end - start));
    rail.setAttribute('aria-valuetext', stamp(video.currentTime) + ' 秒');
    fill(rail, Number(rail.value));
  }
  function volume() {
    const silent = video.muted || video.volume === 0;
    icon(get('sound'), silent ? 'muted' : 'level', silent ? '取消静音' : '静音');
    const rail = get('volume');
    rail.value = String(silent ? 0 : video.volume);
    fill(rail, Number(rail.value));
  }
  const transport = () =>
    icon(get('toggle'), video.paused ? 'play' : 'pause', video.paused ? '播放' : '暂停');
  function toggle() {
    if (video.paused) video.play()?.catch(() => report('无法起播，请再点一次播放。'));
    else video.pause();
  }
  get('toggle').onclick = toggle;
  function bind(track) {
    video = track;
    video.onclick = toggle;
    video.onkeydown = (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        toggle();
      }
    };
    const on = (event, handler) =>
      track.addEventListener(event, () => {
        if (video === track) handler();
      });
    on('play', transport);
    on('pause', transport);
    on('volumechange', volume);
    on('timeupdate', progress);
  }
  bind(video);
  get('seek').oninput = (e) => {
    const r = shots.range(),
      a = r?.start ?? 0,
      b = r?.end ?? video.duration;
    if (Number.isFinite(b)) video.currentTime = Math.min(b - 0.02, a + Number(e.target.value) * (b - a));
    progress();
  };
  get('volume').oninput = (e) => {
    video.volume = Number(e.target.value);
    video.muted = !video.volume;
    volume();
  };
  get('sound').onclick = () => {
    video.muted = !video.muted && video.volume > 0;
    if (!video.volume) video.volume = 1;
    volume();
  };
  get('speed').onclick = () => {
    const speeds = [1, 1.25, 1.5, 2, 0.5, 0.75];
    const speed = speeds[(speeds.indexOf(video.playbackRate) + 1) % speeds.length];
    video.defaultPlaybackRate = video.playbackRate = speed;
    get('speed').textContent = speed + '×';
  };
  icon(get('full'), 'full', '切换全屏');
  get('full').hidden = !doc.fullscreenEnabled;
  get('full').onclick = async () => {
    try {
      if (doc.fullscreenElement) await doc.exitFullscreen();
      else await doc.documentElement.requestFullscreen();
    } catch {
      report('客户端限制全屏，请使用卡片的展开按钮。');
    }
  };
  function details() {
    const item = current();
    const model = item.model || meta.model;
    const res =
      item.resolution ||
      meta.resolution ||
      (video.videoWidth && video.videoHeight ? video.videoWidth + ' × ' + video.videoHeight : '');
    const spec = get('spec');
    spec.textContent = [model || '模型未记录', res].filter(Boolean).join('  ·  ');
    spec.title = spec.textContent;
    const menu = get('version');
    const options = menuSources();
    const show = options.length > 1;
    get('idLabel').textContent = show ? '' : item.paragraphId || meta.paragraphId || '';
    menu.hidden = !show;
    if (show) {
      menu.replaceChildren(
        ...options.map((take, i) => {
          const marks = items.filter((v) => v.taskId === take.taskId);
          const whole = marks.find((v) => v.shot === 'whole');
          const n = marks.filter((v) => v.decision === 'keep').length;
          const status = whole ? '整片' + decisions[whole.decision] : n ? '采用 ' + n : '';
          const related = index() >= 0 && i < takes.length;
          const count = recent.find((v) => v.taskId === take.taskId)?.shotCount;
          const prefix = related
            ? 'V' + (i + 1)
            : take.taskId === meta.id
              ? '当前'
              : marks.length
                ? '已标记'
                : '最近';
          const name = label(take) + (!related && take.paragraphId ? '  #' + take.taskId.slice(-5) : '');
          const o = create(
            'option',
            prefix +
              '   ' +
              name +
              (!related && count ? ' · ' + count + ' 镜' : '') +
              (status ? '  ·  ' + status : ''),
          );
          o.value = take.taskId;
          return o;
        }),
      );
      menu.value = meta.id;
    }
    menu.disabled = writing;
    menu.inert = loading;
  }
  function ratings() {
    const range = selection();
    const chosen = marked(range?.shot);
    const buttons = Array.from(get('numbers').children);
    for (const [i, b] of [get('whole'), ...buttons].entries()) {
      const entry = marked(i || 'whole');
      if (!i) b.title = '从头播放整片';
      if (entry) {
        b.dataset.mark = entry.decision;
        b.title =
          b.title.split('  ·  ')[0] +
          '  ·  ' +
          decisions[entry.decision] +
          (entry.note ? '  ' + entry.note : '');
      } else {
        delete b.dataset.mark;
        b.title = b.title.split('  ·  ')[0];
      }
      b.setAttribute('aria-label', b.title);
    }
    for (const [key, text] of Object.entries(decisions)) {
      const b = get(key);
      b.disabled = !range || writing;
      b.setAttribute('aria-pressed', String(chosen?.decision === key));
      b.title = !range
        ? '正在读取视频时长'
        : chosen?.decision === key
          ? correctsRange(chosen, range)
            ? '更新为当前镜头范围'
            : '取消标记'
          : text + clipName(range.shot);
    }
    get('ratings').inert = loading;
    get('shots').inert = loading;
    get('memo').disabled = !range || writing;
    get('memo').title = chosen?.note || (range ? '给' + clipName(range.shot) + '写备注' : '正在读取视频时长');
    get('library').textContent = '选片夹' + (items.length ? '  ' + items.length : '');
    if (!range || get('note').dataset.key !== meta.id + ':' + range.shot) get('noteLine').hidden = true;
    progress();
    if (compare && range?.shot === 'whole' && buttons[compare - 1] && !buttons[compare - 1].disabled) {
      const target = buttons[compare - 1];
      compare = 0;
      target.click();
    }
  }
  function showTray(open) {
    get('tray').hidden = !open;
    get('library').setAttribute('aria-expanded', String(open));
    get('alert').hidden = true;
    if (open) draw();
  }
  const rowNodes = new Map();
  function draw() {
    if (get('tray').hidden) return;
    const query = get('search').value?.trim().toLowerCase();
    const sequence = kept();
    const listed = items.filter(
      (v) =>
        v.decision === tab &&
        (!query ||
          [label(v), v.taskId, clipName(v.shot).replace(' ', ''), v.note]
            .join(' ')
            .toLowerCase()
            .includes(query)),
    );
    for (const [key, id] of Object.entries(tabs)) {
      get(id).textContent = decisions[key] + ' ' + items.filter((v) => v.decision === key).length;
      get(id).setAttribute('aria-pressed', String(key === tab));
    }
    const rows = get('rows');
    const children = listed.map((v) => {
      const i = sequence.indexOf(v);
      const covered = tab === 'keep' && i < 0;
      const key = v.taskId + ':' + v.shot;
      const row = rowNodes.get(key) ?? create('div', null, 'take line');
      rowNodes.set(key, row);
      row.dataset.mark = v.decision;
      const link = row.children[1] ?? create('button', null, 'clip');
      link.disabled = writing || (!canEdit && v.taskId !== meta.id);
      link.setAttribute('aria-disabled', String(loading || link.disabled));
      link.setAttribute('aria-pressed', String(v.taskId === meta.id && v.shot === selection()?.shot));
      const ver = takes.findIndex((t) => t.taskId === v.taskId);
      const title =
        label(v) +
        '  ·  ' +
        (ver >= 0 ? 'V' + (ver + 1) : '#' + v.taskId.slice(-5)) +
        '  ·  ' +
        clipName(v.shot);
      const span = stamp(v.start) + ' – ' + stamp(v.end);
      const warning = spansWhole(v) ? '范围覆盖整片 · ' : covered ? '已包含在整片中 · ' : '';
      if (!link.children.length) link.append(create('span'), create('span', null, 'muted'));
      link.children[0].textContent = title;
      link.children[1].textContent = warning + (v.note || span);
      link.title = title + '   ' + warning + span + '   ' + v.note;
      link.onclick = () => {
        if (loading) return;
        queue = null;
        switchTo(v);
      };
      if (!row.children.length) row.append(create('b'), link, create('select'));
      row.children[0].textContent = tab === 'keep' && !covered ? pad(i + 1) : '▶';
      const select = row.children[2];
      select.setAttribute('aria-label', title + ' 选择用途');
      if (!select.children.length)
        for (const [value, text] of Object.entries({ ...decisions, clear: '移除' })) {
          const o = create('option', text);
          o.value = value;
          select.append(o);
        }
      select.value = v.decision;
      select.disabled = writing;
      select.inert = loading;
      select.onchange = () =>
        save([
          ...items.filter((m) => m !== v),
          ...(select.value === 'clear' ? [] : [{ ...v, decision: select.value }]),
        ]);
      for (const step of [-1, 1]) {
        let b = row.children[step < 0 ? 3 : 4];
        if (!b) {
          b = create('button');
          icon(b, step < 0 ? 'up' : 'down', step < 0 ? '上移' : '下移');
          row.append(b);
        }
        b.hidden = tab !== 'keep' || !!query || covered;
        const other = sequence[i + step];
        b.disabled = !other || writing;
        b.inert = loading;
        b.onclick = () => save(items.map((m) => (m === v ? other : m === other ? v : m)));
      }
      return row;
    });
    if (!children.length)
      children.push(
        create('p', query ? '没有匹配的选片。' : '选中整片或单镜，再点“' + decisions[tab] + '”。', 'muted'),
      );
    if (rows.children.length !== children.length || children.some((row, i) => row !== rows.children[i])) {
      const top = rows.scrollTop;
      rows.replaceChildren(...children);
      rows.scrollTop = top;
      const visible = new Set(children);
      for (const [key, row] of rowNodes) if (!visible.has(row)) rowNodes.delete(key);
    }
    get('actions').hidden = tab !== 'keep' || !listed.length || !!query;
    get('total').textContent = countLabel(sequence) + '  ·  ' + length(sequence).toFixed(1) + ' 秒';
    get('sequence').textContent = queue ? '停止连播' : '连播';
    get('sequence').disabled = writing;
    get('sequence').inert = loading;
    get('render').disabled = !canEdit || !!job || writing || !revision;
  }
  const render = () => {
    details();
    ratings();
    draw();
  };
  function preload(result, connected) {
    if (!connected || !result?.id) return null;
    return request('spark_cut_list', {
      taskId: result.id,
      ...(result.paragraphId && result.match !== 'prompt' ? { paragraphId: result.paragraphId } : {}),
    })
      .then(({ structuredContent: data }) => {
        if (data.timeline && data.timeline.taskId !== result.id) throw Error();
        return data;
      })
      .catch(() => null);
  }
  async function refresh(initial) {
    if (!canEdit || writing) return;
    const seq = ++readId;
    try {
      const newList = await (initial ?? preload(meta, canEdit));
      if (seq !== readId) return;
      if (!newList) throw Error();
      ({ revision, items, takes, timelineKey, recent = [] } = newList);
      render();
    } catch {
      if (seq === readId) report('选片夹暂时无法读取，请点刷新。');
    }
  }
  async function save(next) {
    if (writing) return;
    if (canEdit && !revision) {
      report('请先刷新选片夹。');
      return;
    }
    const token = generation;
    let reload = false;
    writing = true;
    readId++;
    get('alert').hidden = true;
    render();
    try {
      if (canEdit) {
        const response = await request('spark_cut_edit', { items: next, revision, baseItems: items });
        if (token !== generation) return;
        ({ items, revision } = response.structuredContent);
        report('');
      } else {
        items = next;
        report('当前客户端仅在本卡临时保留选片，无法跨版本或导出。');
      }
    } catch {
      if (token !== generation) return;
      reload = true;
      report('未保存，正在同步选片夹。请核对后重试。');
    } finally {
      if (token === generation) {
        writing = false;
        render();
        if (reload) refresh();
      }
    }
  }
  function mark(decision, note) {
    const r = selection();
    if (!r || !meta.id) return;
    const prev = marked(r.shot);
    if (prev?.decision === decision && note === undefined && !correctsRange(prev, r)) {
      save(items.filter((v) => v !== prev));
      return;
    }
    const { taskId, paragraphId, source } = current();
    const entry = {
      taskId,
      ...(paragraphId ? { paragraphId } : {}),
      source,
      shot: r.shot,
      start: r.start,
      end: r.end,
      decision,
      note: note ?? prev?.note ?? '',
    };
    save(prev ? items.map((m) => (m === prev ? entry : m)) : [...items, entry]);
  }

  function next() {
    if (!queue) return;
    const item = queue.shift();
    if (item) return switchTo(item, true);
    queue = null;
    video.pause();
    video.loop = true;
    report('连播结束');
    render();
  }
  function applyClip(item, continuous) {
    const ok = shots.cue(item, continuous ? next : undefined);
    if (!ok) {
      queue = null;
      report('来源时长有变化，请核对镜头。');
    } else if (spansWhole(item) && !continuous) report('旧标记覆盖整片。只要第 1 镜时，请点 01 后重新标记。');
    draw();
  }
  async function switchTo(item, continuous = false) {
    const { paragraphId, taskId, source } = item;
    if (!continuous) queue = null;
    if (taskId === meta.id && item.shot) return applyClip(item, continuous);
    if (!canEdit || writing) return;
    const seq = ++playId;
    loading = true;
    root.dataset.switching = 'true';
    video.pause();
    render();
    try {
      const payload = await request('spark_cut_play', {
        taskId,
        source,
        ...(paragraphId ? { paragraphId } : {}),
      });
      if (seq !== playId) return;
      if (payload.structuredContent.id !== taskId || payload.structuredContent.display !== 'inline')
        throw Error();
      const related = index() >= 0 && takes.some((t) => t.taskId === taskId);
      const known = takes.find((t) => t.taskId === taskId) ?? recent.find((t) => t.taskId === taskId);
      payload.structuredContent.shotCount ??= known?.shotCount;
      waiting = { item, continuous, compare: item.shot || !related ? 0 : shots.range()?.shot };
      await replaceVideo(payload, item);
    } catch {
      if (seq !== playId) return;
      loading = false;
      delete root.dataset.switching;
      queue = waiting = null;
      report('该版本暂时无法播放。可刷新选片夹或切换版本。');
      render();
    }
  }
  async function runExport() {
    get('alert').hidden = true;
    if (job || !canEdit || !revision || writing || !kept().length) return;
    const token = generation;
    job = true;
    get('output').textContent = '';
    draw();
    const update = async (name, args) => {
      try {
        const { structuredContent: result } = await request(name, args);
        if (token !== generation) return;
        report(result.message);
        if (result.done) {
          job = null;
          if (result.path) get('output').textContent = result.path;
          draw();
        } else {
          poll = setTimeout(() => update('spark_cut_status', { jobId: result.jobId }), 1100);
        }
      } catch {
        if (token === generation) {
          job = null;
          report('无法确认导出结果。请先检查下载目录，并刷新选片夹。');
          draw();
        }
      }
    };
    await update('spark_cut_export', { revision, confirmExport: true });
  }
  for (const [key, text] of Object.entries(decisions)) {
    icon(get(key), key, text, true);
    get(key).onclick = () => mark(key);
    get(tabs[key]).onclick = () => {
      tab = key;
      showTray(true);
    };
  }
  icon(get('memo'), 'memo', '备注', true);
  get('memo').onclick = () => {
    const r = selection();
    if (!r) return;
    const note = get('note');
    note.dataset.key = meta.id + ':' + r.shot;
    const v = marked(r.shot);
    note.value = v?.note || '';
    note.placeholder = v ? clipName(r.shot) + ' 的备注' : '添加备注并存为备选';
    const panel = get('noteLine');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) note.focus();
  };
  get('note').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) get('saveNote').click();
    if (e.key === 'Escape') get('noteLine').hidden = true;
  };
  get('saveNote').onclick = () => {
    const r = selection();
    if (!r) return;
    mark(marked(r.shot)?.decision || 'maybe', get('note').value.trim());
    get('noteLine').hidden = true;
  };
  icon(get('sync'), 'sync', '刷新版本和选片');
  get('search').oninput = () => {
    get('alert').hidden = true;
    draw();
  };
  get('sync').onclick = () => {
    if (!job) report('');
    get('alert').hidden = true;
    refresh();
  };
  get('library').onclick = () => {
    showTray(get('tray').hidden);
    if (!get('tray').hidden) refresh();
  };
  get('version').onchange = (e) => {
    const target = menuSources().find((t) => t.taskId === e.target.value);
    if (target) switchTo(target);
  };
  get('sequence').onclick = () => {
    if (queue) {
      queue = null;
      shots.chooseWhole();
      video.pause();
      draw();
      return;
    }
    queue = kept();
    next();
  };
  get('render').onclick = () => {
    if (get('render').disabled) return;
    get('summary').textContent =
      '按上方顺序导出 ' +
      countLabel(kept()) +
      '，共 ' +
      length(kept()).toFixed(1) +
      ' 秒，来自 ' +
      new Set(kept().map((m) => m.taskId)).size +
      ' 条视频。会临时下载源视频，以首段画幅保存为本地 MP4。';
    get('alert').hidden = false;
  };
  get('cancel').onclick = () => (get('alert').hidden = true);
  get('confirm').onclick = runExport;
  shots.persist(async (timeline, key = timelineKey) => {
    const taskId = meta.id,
      token = generation;
    if (!canEdit || !taskId) return;
    try {
      if (!key) throw Error();
      await request('spark_cut_timeline', { key, timeline: { taskId, ...timeline } });
    } catch {
      if (token === generation && meta.id === taskId) report('切点未保存到本机，下次打开可能需要重新识别。');
    }
  });
  shots.changed(() => {
    ratings();
    if (!get('tray').hidden) draw();
  });
  get('shots').addEventListener('click', () => {
    queue = null;
    compare = 0;
    draw();
  });
  function reset() {
    rowNodes.clear();
    delete root.dataset.switching;
    generation++;
    readId++;
    playId++;
    clearTimeout(poll);
    job = waiting = queue = null;
    compare = 0;
    takes = [];
    recent = [];
    timelineKey = undefined;
    items = [];
    revision = undefined;
    meta = {};
    tab = 'keep';
    canEdit = loading = writing = false;
    root.hidden = true;
    get('search').value = '';
    get('noteLine').hidden = true;
    get('output').textContent = '';
    showTray(false);
    report('');
  }
  function open(result, connected, review) {
    if (meta === result && !root.hidden) return;
    const target = waiting;
    waiting = null;
    loading = false;
    timelineKey = undefined;
    meta = result;
    canEdit = connected && !!meta.id;
    root.hidden = false;
    delete root.dataset.loading;
    delete root.dataset.switching;
    get('ratings').hidden = !meta.id;
    compare = target?.compare ?? 0;
    if (takes.length && index() < 0) takes = [];
    if (!job) report(meta.id && !connected ? '此客户端仅支持本卡临时选片，无法跨版本或导出。' : '');
    transport();
    volume();
    render();
    if (target?.item.shot) applyClip(target.item, target.continuous);
    else if (target) video.play()?.catch(() => {});
    refresh(review);
  }
  return { open, reset, preload, bind };
}
