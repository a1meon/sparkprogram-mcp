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
    close: 'M6 6l12 12M18 6L6 18',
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
  const normalize = (s) =>
    String(s ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s_\-‐‑‒–—−]+/gu, '');
  const report = (s) => (get('feedback').textContent = s);
  let meta = {},
    takes = [],
    catalog = [],
    includeTasks = [],
    lastTab = 'keep',
    editing,
    returnToTray = false,
    lastRead = 0,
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
  const identity = (v) => {
    const own = takes.findIndex((t) => t.taskId === v.taskId);
    const known = own >= 0 ? takes[own] : catalog.find((t) => t.taskId === v.taskId);
    const version = known?.version ?? v.version ?? (own >= 0 ? own + 1 : undefined);
    const paragraphId = known?.paragraphId ?? v.paragraphId;
    const name = paragraphId || '任务 ' + String(v.taskId || '').slice(-6);
    const segmentName = known?.segmentName ?? v.segmentName;
    const clip = v.shot
      ? (segmentName || paragraphId || name) +
        '-' +
        (version ?? 1) +
        '-' +
        (v.shot === 'whole' ? '整片' : pad(v.shot))
      : '';
    return {
      version,
      paragraphId,
      segmentName,
      clip,
      title: (version ? 'V' + version + '  ·  ' : '') + name,
    };
  };
  const current = () =>
    takes[index()] ||
    catalog.find((v) => v.taskId === meta.id && v.source) || {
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
    for (const { taskId, source, paragraphId } of [...catalog, ...items, ...recent]) {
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
    const info = identity(item);
    get('vLabel').textContent = info.version ? 'V' + info.version : '';
    get('idLabel').textContent = info.paragraphId || '版本';
    menu.hidden = !meta.id;
    menu.title = [info.title, info.segmentName, spec.title].filter(Boolean).join(' · ');
    menu.setAttribute('aria-label', '切换版本，' + menu.title);
    menu.disabled = writing;
    menu.inert = loading;
    if (get('versions').hidden || root.dataset.panel === 'mix') return;
    get('menuTitle').textContent = info.segmentName || '切换版本';
    const list = get('options');
    const choices = options.map((take) => {
      const marks = items.filter((v) => v.taskId === take.taskId);
      const whole = marks.find((v) => v.shot === 'whole');
      const n = marks.filter((v) => v.decision === 'keep').length;
      const status = whole ? '整片' + decisions[whole.decision] : n ? '采用 ' + n : '';
      const count =
        take.shotCount ??
        catalog.find((t) => t.taskId === take.taskId)?.shotCount ??
        recent.find((t) => t.taskId === take.taskId)?.shotCount ??
        (take.taskId === meta.id ? meta.shotCount : undefined);
      const name = identity(take).title;
      const detail = [count && count + ' 镜', take.resolution, status].filter(Boolean).join(' · ');
      const b = create('button');
      b.value = take.taskId;
      b.title = [name, detail].filter(Boolean).join(' · ');
      b.setAttribute('aria-pressed', String(take.taskId === meta.id));
      b.disabled = writing || loading;
      b.append(create('span', name, 'takeCode'), create('span', detail || '查看此版本', 'muted'));
      b.onclick = () => {
        closeVersions();
        if (take.taskId !== meta.id) switchTo(take);
      };
      return b;
    });
    const top = list.scrollTop;
    list.replaceChildren(...choices);
    list.scrollTop = top;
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
    get('trayCount').textContent = items.length ? String(items.length) : '';
    get('library').setAttribute('aria-label', '选片夹，' + items.length + ' 条');
    if (!range || get('note').dataset.key !== meta.id + ':' + range.shot) get('noteLine').hidden = true;
    progress();
    if (compare && range?.shot === 'whole' && buttons[compare - 1] && !buttons[compare - 1].disabled) {
      const target = buttons[compare - 1];
      compare = 0;
      target.click();
    }
  }
  function panel(name) {
    if (name) root.dataset.panel = name;
    else delete root.dataset.panel;
    get('versions').hidden = name !== 'versions' && name !== 'mix';
    get('menuTitle').textContent = name === 'mix' ? '跨段拼接' : '切换版本';
    get('options').setAttribute('aria-label', name === 'mix' ? '选择拼接来源' : '选择视频版本');
    get('editName').hidden = name !== 'versions' || !canEdit;
    get('nameLine').hidden = true;
    get('tray').hidden = name !== 'tray';
    get('library').setAttribute('aria-expanded', String(name === 'tray'));
    get('version').setAttribute('aria-expanded', String(name === 'versions'));
    get('alert').hidden = true;
    editing = undefined;
    if (name === 'tray') draw();
    if (name === 'versions') details();
  }
  function showTray(open) {
    panel(open ? 'tray' : null);
  }
  function closeVersions() {
    showTray(returnToTray);
    returnToTray = false;
    get('version').focus({ preventScroll: true });
  }
  const matches = (v, query) => {
    if (!query) return true;
    const { version, title, clip } = identity(v);
    const source = normalize(
      [
        title,
        clip,
        v.taskId,
        clipName(v.shot),
        v.note,
        decisions[v.decision],
        version ? '第' + version + '版' : '',
      ].join(' '),
    );
    const terms = query
      .replace(/段落\s*id\s*[:：]?/iu, '')
      .trim()
      .split(/\s+/u);
    return terms.every((word) => {
      const term = normalize(word);
      const revision = term.match(/^(?:v(\d+)|第(\d+)版)$/u);
      if (revision) return version === Number(revision[1] ?? revision[2]);
      const shot = term.match(/^(?:镜头|第)?(\d{1,3})镜?$/u);
      if (shot && (terms.length > 1 || term.startsWith('镜头') || term.endsWith('镜')))
        return v.shot === Number(shot[1]);
      return source.includes(term);
    });
  };
  const rowNodes = new Map();
  function draw() {
    if (get('tray').hidden) return;
    get('mix').hidden = !canEdit;
    get('mix').disabled = writing || loading || !!job || !!queue;
    get('mix').textContent = includeTasks.length > 1 ? '跨段 ' + includeTasks.length : '跨段';
    get('mix').setAttribute('aria-pressed', String(includeTasks.length > 1));
    const query = get('search').value?.trim().toLowerCase();
    const sequence = kept();
    const results = items.filter((v) => matches(v, query));
    const listed = results.filter((v) => tab === 'all' || v.decision === tab);
    get('all').setAttribute('aria-pressed', String(tab === 'all'));
    for (const [key, id] of Object.entries(tabs)) {
      get(id).textContent = decisions[key] + ' ' + results.filter((v) => v.decision === key).length;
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
      const info = identity(v);
      const title = info.clip + '  ·  ' + info.title + '  ·  ' + clipName(v.shot);
      const span = stamp(v.start) + ' – ' + stamp(v.end);
      const warning = spansWhole(v) ? '范围覆盖整片 · ' : covered ? '已包含在整片中 · ' : '';
      if (!link.children.length) link.append(create('span'), create('span', null, 'muted'));
      link.children[0].textContent = info.clip;
      link.setAttribute('aria-label', title + '，' + decisions[v.decision]);
      link.children[1].textContent = [info.title, warning.trim().replace(/·$/u, ''), v.note]
        .filter(Boolean)
        .join(' · ');
      link.title = title + '   ' + warning + span + '   ' + v.note;
      link.onclick = () => {
        if (loading) return;
        queue = null;
        switchTo(v);
      };
      if (!row.children.length) row.append(create('b'), link, create('button', null, 'rating'));
      row.children[0].textContent = tab === 'keep' && !covered ? pad(i + 1) : '';
      const status = row.children[2];
      if (status.dataset.choice !== v.decision) {
        icon(status, v.decision, decisions[v.decision]);
        status.dataset.choice = v.decision;
      }
      status.setAttribute('aria-label', title + ' · ' + decisions[v.decision] + '，更改标记');
      status.setAttribute('aria-expanded', String(editing === key));
      status.disabled = writing;
      status.inert = loading;
      status.onclick = () => {
        editing = editing === key ? undefined : key;
        draw();
      };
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
      let choices = row.children[5];
      if (editing === key) {
        if (!choices) {
          choices = create('div', null, 'choices');
          row.append(choices);
          for (const [decision, name] of Object.entries({ ...decisions, clear: '移除', close: '关闭' })) {
            const option = create('button', name);
            option.dataset.choice = decision;
            choices.append(option);
          }
        }
        for (const option of choices.children) {
          const decision = option.dataset.choice;
          option.setAttribute('aria-pressed', String(decision === v.decision));
          option.onclick = () => {
            editing = undefined;
            if (decision === 'close' || decision === v.decision) return draw();
            save(
              decision === 'clear'
                ? items.filter((m) => m !== v)
                : items.map((m) => (m === v ? { ...v, decision } : m)),
            );
          };
        }
      }
      if (choices) choices.hidden = editing !== key;
      return row;
    });
    if (!children.length)
      children.push(
        create(
          'p',
          query ? '没有匹配的选片。' : tab === 'all' ? '还没有标记。' : '暂无' + decisions[tab] + '片段。',
          'muted',
        ),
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
  const scope = (taskId = meta.id, sources = includeTasks) => ({
    taskId,
    ...(sources.length ? { includeTasks: sources } : {}),
  });
  function preload(result, connected, sources = includeTasks, listGroups = false) {
    if (!connected || !result?.id) return null;
    return request('spark_cut_list', {
      ...scope(result.id, sources),
      ...(listGroups ? { listGroups: true } : {}),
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
      ({ revision, items, takes, timelineKey, recent = [], catalog = [], includeTasks = [] } = newList);
      lastRead = Date.now();
      render();
      return true;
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
        const response = await request('spark_cut_edit', {
          ...scope(),
          items: next,
          revision,
          baseItems: items,
        });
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
    const { taskId, source } = item;
    const { paragraphId } = identity(item);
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
    await update('spark_cut_export', { ...scope(), revision, confirmExport: true });
  }
  for (const [key, text] of Object.entries(decisions)) {
    icon(get(key), key, text);
    get(key).onclick = () => mark(key);
    get(tabs[key]).onclick = () => {
      tab = lastTab = key;
      showTray(true);
    };
  }
  icon(get('memo'), 'memo', '备注');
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
    if (e.key === 'Escape') {
      get('noteLine').hidden = true;
      e.preventDefault();
    }
  };
  get('saveNote').onclick = () => {
    const r = selection();
    if (!r) return;
    mark(marked(r.shot)?.decision || 'maybe', get('note').value.trim());
    get('noteLine').hidden = true;
  };
  icon(get('sync'), 'sync', '刷新版本和选片');
  get('search').oninput = () => {
    tab = get('search').value.trim() ? 'all' : lastTab;
    get('rows').scrollTop = 0;
    editing = undefined;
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
  get('all').onclick = () => {
    tab = lastTab = 'all';
    showTray(true);
  };
  icon(get('closeTray'), 'close', '收起选片夹');
  icon(get('closeVersions'), 'close', '关闭版本列表');
  get('closeTray').onclick = () => {
    showTray(false);
    get('library').focus({ preventScroll: true });
  };
  get('closeVersions').onclick = closeVersions;
  icon(get('editName'), 'memo', '编辑片段名称');
  get('editName').onclick = () => {
    const field = get('segmentName');
    field.value = identity(current()).segmentName || '';
    get('nameLine').hidden = !get('nameLine').hidden;
    if (!get('nameLine').hidden) field.focus();
  };
  get('segmentName').onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      get('nameLine').hidden = true;
    }
    if (e.key === 'Enter' && !e.isComposing) get('saveName').click();
  };
  get('saveName').onclick = async () => {
    if (!canEdit || !timelineKey || writing || loading) return;
    const taskId = meta.id,
      token = generation,
      segmentName = get('segmentName').value.trim();
    get('saveName').disabled = true;
    try {
      await request('spark_cut_name', { taskId, key: timelineKey, segmentName });
      if (token !== generation || taskId !== meta.id) return;
      get('nameLine').hidden = true;
      report('');
      await refresh();
    } catch {
      if (token === generation && taskId === meta.id)
        report('名称未保存，请使用项目简称和集、场、段，例如 示例8-5-1。');
    } finally {
      get('saveName').disabled = false;
    }
  };
  get('mix').onclick = async () => {
    returnToTray = true;
    panel('mix');
    const list = get('options'),
      seq = ++readId;
    list.replaceChildren();
    const data = await preload(meta, canEdit, includeTasks, true);
    if (seq !== readId || root.dataset.panel !== 'mix') return;
    if (!data?.groups) {
      list.append(create('p', '无法读取来源，请重试。', 'muted'));
      return;
    }
    const choose = async (ids) => {
      if (await refresh(preload(meta, canEdit, ids))) {
        tab = lastTab = 'keep';
        get('search').value = '';
        if (root.dataset.panel === 'mix') showTray(true);
      }
    };
    const local = create('button', '仅当前段落');
    local.setAttribute('aria-pressed', String(!includeTasks.length));
    local.onclick = () => choose([]);
    list.append(local);
    for (const g of data.groups.filter((g) => !g.current)) {
      const b = create('button');
      b.append(
        create('span', g.segmentName || g.paragraphId || '任务 ' + g.taskId.slice(-6)),
        create(
          'span',
          (g.segmentName && g.paragraphId ? g.paragraphId + ' · ' : '') + g.count + ' 条标记',
          'muted',
        ),
      );
      b.setAttribute('aria-pressed', String(g.selected));
      b.onclick = () =>
        choose(g.selected ? includeTasks.filter((id) => id !== g.taskId) : [...includeTasks, g.taskId]);
      list.append(b);
    }
    if (list.children.length === 1) list.append(create('p', '其他段落还没有选片。', 'muted'));
  };
  get('version').onclick = () => {
    if (!get('versions').hidden) return closeVersions();
    returnToTray = !get('tray').hidden;
    panel('versions');
    if (Date.now() - lastRead > 5000) refresh();
  };
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (editing) {
      editing = undefined;
      draw();
    } else if (!get('versions').hidden) closeVersions();
    else if (!get('alert').hidden) get('alert').hidden = true;
    else if (!get('tray').hidden) get('closeTray').click();
  });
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
    catalog = [];
    includeTasks = [];
    lastRead = 0;
    editing = undefined;
    lastTab = 'keep';
    returnToTray = false;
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
