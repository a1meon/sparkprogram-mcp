import { mountOpinions } from './opinions.mjs';
import { arrangeFilm, aroundShot, filmMarks } from './film-order.mjs';
import { mountRetake } from './retake-panel.mjs';
import { clipLabel } from './shot-controls.mjs';

// Embedded in the player. User-provided notes and site labels are always text.
export function mountDesk(video, root, shots, request, replaceVideo, sendOpinions, ahead) {
  const doc = root.ownerDocument;
  const get = (id) => root.querySelector('#' + id);
  const links = new Map();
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
    split:
      'M12 3v18M8.5 6h-4A1.5 1.5 0 0 0 3 7.5v9A1.5 1.5 0 0 0 4.5 18h4m7-12h4A1.5 1.5 0 0 1 21 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-4',
    previousFrame: 'M5 5v14M19 5.5 9 12l10 6.5z',
    nextFrame: 'M19 5v14M5 5.5 15 12 5 18.5z',
    segments: 'M8 6h13M8 12h13M8 18h13M3 6h1M3 12h1M3 18h1',
    all: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    keep: 'M4 12l5 5L20 6',
    maybe: 'M6 4h12v17l-6-4-6 4z',
    // One frame of film with a pencil on it: change this shot only.
    remake: 'M20 9V6.5A1.5 1.5 0 0 0 18.500 5h-14A1.500 1.500 0 0 0 3 6.500v10A1.500 1.500 0 0 0 4.500 18H9M6.500 5v13M12 19.500l.7-3L19 10.200l2.300 2.300-6.300 6.300z',
    undo: 'M8.500 5 4 9.500 8.500 14M4.500 9.500H14a5.500 5.500 0 0 1 0 11h-3',
    versus: 'M12 3v18M3.500 7H9v10H3.500zM15 7h5.500v10H15z',
    around: 'M9 6h6v12H9zM5.500 8.500v7M18.500 8.500v7M2.500 10.500v3M21.500 10.500v3',
    image: 'M4 5h16v14H4zM4 16l5-5 4 4 2.500-2.500L20 17M15.500 9h.01',
    film: 'M4 5h16v14H4zM8 5v14M16 5v14',
    sound: 'M9 18V6l10-2v12M9 18a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0Zm10-2a2.500 2.500 0 1 1-5 0 2.500 2.500 0 0 1 5 0Z',
    drop: 'M6 6l12 12m0-12L6 18',
    download: 'M12 3v12m-4.5-4.5L12 15l4.5-4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3',
    folder: 'M3 7V5a1 1 0 0 1 1-1h5l2 3h9a1 1 0 0 1 1 1v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Zm0 3h18',
    edit: 'M5 19l4-1L20 7l-3-3L6 15zM14 7l3 3',
    memo: 'M5 4h14v10l-5 6H5zM14 20v-6h5M8.5 8.5h7M8.5 12h3.5',
    left: 'M14.5 6l-6 6 6 6',
    right: 'M9.5 6l6 6-6 6',
    plus: 'M12 6v12M6 12h12',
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
  // “不用” is no longer offered. Marks that were made with it stay readable.
  const offered = ['keep', 'maybe'];
  const tabs = { all: 'all', keep: 'kept', maybe: 'backup', drop: 'rejected' };
  const time = (n) => Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0');
  const pad = (i) => String(i).padStart(2, '0');
  const stamp = (n) => time(n) + '.' + String(Math.floor(n * 10) % 10);
  const normalize = (s) =>
    String(s ?? '')
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s_\-‐‑‒–—−]+/gu, '');
  const report = (s) => {
    get('feedback').textContent = get('feedback').title = s;
  };
  let meta = {},
    takes = [],
    catalog = [],
    lastTab = 'keep',
    editing,
    lastRead = 0,
    recent = [],
    others = [],
    board,
    filmState,
    gone = [],
    saving,
    saved,
    dragging,
    timelineKey,
    items = [],
    revision,
    tab = 'keep',
    scope = 'keep',
    canEdit = false,
    writing = false,
    loading = false,
    compare = 0,
    waiting,
    queue,
    home,
    playing,
    stepping = false,
    lag,
    job,
    poll,
    generation = 0,
    readId = 0,
    playId = 0;
  // Every shot has a lasting slot in the storyboard of its segment. Numbers
  // are positions in that storyboard, also in a take that leaves shots out.
  const takeOf = (taskId) => takes.find((t) => t.taskId === taskId);
  const numberOf = (shot, taskId = meta.id) => takeOf(taskId)?.numbers?.[shot - 1] ?? shot;
  // The whole of a take that was made for one shot is that shot.
  const alone = (v) => v.shot === 'whole' && !!takeOf(v.taskId)?.origin;
  const slotsOf = (v) => {
    const slots = takeOf(v.taskId)?.slots;
    return !slots ? [] : v.shot === 'whole' ? slots : [slots[v.shot - 1]];
  };
  const place = (v) => Math.min(...slotsOf(v).map((s) => board?.indexOf(s) ?? -1).filter((i) => i >= 0));
  const index = () => takes.findIndex((t) => t.taskId === meta.id);
  const identity = (v) => {
    const own = takes.findIndex((t) => t.taskId === v.taskId);
    const known = own >= 0 ? takes[own] : catalog.find((t) => t.taskId === v.taskId);
    const version = known?.version ?? v.version ?? (own >= 0 ? own + 1 : undefined);
    const paragraphId = known?.paragraphId ?? v.paragraphId;
    const name =
      paragraphId ||
      known?.segmentName ||
      v.segmentName ||
      (v.taskId === meta.id ? '当前版本' : '未命名片段');
    const segmentName = known?.segmentName ?? v.segmentName;
    const clip = v.shot ? clipLabel({ ...v, shot: alone(v) ? 1 : v.shot, segmentName, paragraphId, version, numbers: takeOf(v.taskId)?.numbers }) : '';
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
  // The finished film has its own saved order. What the newest version contains
  // does not change it. The server and the card use the same function.
  const arranged = (act, list = items, from = filmState) => arrangeFilm(from, list, takes, act);
  const orderOf = ({ cells, out }) => ({ cells, out });
  const film = () => arranged().clips;
  // Kept shots by storyboard position, for a revision that skips them.
  const brief = () => {
    const now = arranged();
    const inFilm = (slot) => now.clips.find((c) => now.slotsOf(c).includes(slot));
    return {
    ...identity(current()),
    numberOf,
    slots: takeOf(meta.id)?.slots,
    // The last revision left kept shots out, so later ones do so by default.
    partial: (takes.findLast((t) => t.slots && !t.origin)?.slots.length ?? 0) < (board?.length ?? 0),
    choices: (board ?? []).map((slot, i) => {
      const last = takes.findLast((t) => t.slots?.includes(slot));
      const source = last && { version: last.version, shot: last.slots.indexOf(slot) + 1 };
      const versions = new Map();
      for (const v of items) {
        const at = takeOf(v.taskId)?.slots?.indexOf(slot) ?? -1;
        if (v.decision !== 'keep' || at < 0 || (v.shot !== 'whole' && v.shot !== at + 1)) continue;
        versions.set(takeOf(v.taskId).version, { version: takeOf(v.taskId).version, shot: at + 1 });
      }
      // What the film really uses comes first, then the newest version.
      const used = takeOf(inFilm(slot)?.taskId)?.version;
      const first = (v) => (v.version === used ? Infinity : v.version);
      return { n: i + 1, slot, source, kept: [...versions.values()].sort((a, b) => (first(b) > first(a) ? 1 : -1)) };
    }),
    };
  };
  const selection = () =>
    shots.range() ??
    (Number.isFinite(video.duration) && video.duration > 0
      ? { shot: 'whole', start: 0, end: video.duration }
      : null);
  const clipName = (shot, taskId) => (alone({ shot, taskId: taskId ?? meta.id }) ? '镜头 ' + pad(numberOf(1, taskId)) : shot === 'whole' ? '整段' : '镜头 ' + pad(numberOf(shot, taskId)));
  const countLabel = (clips) => {
    const whole = clips.filter((c) => c.shot === 'whole' && !alone(c)).length;
    const singles = clips.length - whole;
    return [whole && whole + ' 条整段', singles && singles + ' 镜'].filter(Boolean).join(' + ') || '0 镜';
  };
  const length = (clips) => clips.reduce((s, c) => s + c.end - c.start, 0);
  const fill = (el, v) => el.style.setProperty('--fill', Math.max(0, Math.min(1, v)) * 100 + '%');
  const write = (el, text) => {
    if (el.textContent !== text) el.textContent = text;
  };
  // The media clock only reports four times a second. Follow it on every
  // frame while playing, and leave labels for assistive tools to the event.
  let frame, live;
  const smooth = typeof requestAnimationFrame === 'function';
  function follow() {
    frame = undefined;
    if (video.paused || video.ended) return;
    progress(true);
    frame = requestAnimationFrame(follow);
  }
  const glide = () => {
    if (smooth && frame === undefined) frame = requestAnimationFrame(follow);
  };
  // Motion explains a change. Skip it when the system asks for less.
  const calm = () => !!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const ease = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const motion = (el, frames, duration = 240) => {
    if (el?.animate && !calm()) el.animate(frames, { duration, easing: ease });
  };
  function nowPlaying() {
    const shot = shots.range() ? 0 : (shots.at?.(video.currentTime) ?? 0);
    const buttons = get('numbers').children;
    if (shot === live && (!shot || buttons[shot - 1]?.dataset.live)) return;
    live = shot;
    for (const [i, b] of Array.from(buttons).entries()) {
      if (i + 1 === shot) b.dataset.live = 'true';
      else delete b.dataset.live;
    }
  }
  function progress(frameOnly = false) {
    // The rail always spans the film, so a chosen shot keeps its place in it.
    const length = video.duration;
    if (!Number.isFinite(length) || length <= 0) return;
    const elapsed = Math.max(0, Math.min(video.currentTime, length));
    write(get('time'), time(elapsed));
    write(get('duration'), time(length));
    const rail = get('seek');
    const ratio = elapsed / length;
    rail.value = String(ratio);
    if (frameOnly !== true) rail.setAttribute('aria-valuetext', stamp(video.currentTime) + ' 秒');
    fill(rail, ratio);
    nowPlaying();
  }
  function highlight() {
    const range = shots.range(),
      length = video.duration;
    const on = !!range && range.shot !== 'whole' && length > 0;
    get('seekFocus').hidden = !on;
    if (!on) return;
    get('seekSpan').style.left = (100 * range.start) / length + '%';
    get('seekSpan').style.width = (100 * (range.end - range.start)) / length + '%';
  }
  function volume() {
    const silent = video.muted || video.volume === 0;
    icon(get('sound'), silent ? 'muted' : 'level', silent ? '取消静音' : '静音');
    const rail = get('volume');
    rail.value = String(silent ? 0 : video.volume);
    fill(rail, Number(rail.value));
  }
  let shown;
  function transport() {
    if (!video.paused) glide();
    if (shown === video.paused) return;
    shown = video.paused;
    icon(get('toggle'), shown ? 'play' : 'pause', shown ? '播放' : '暂停');
  }
  function toggle(event) {
    if (!get('trim').hidden) return;
    // Confirm a click on the picture where the eyes are.
    if (event?.currentTarget === video) {
      const pulse = get('pulse');
      icon(pulse, video.paused ? 'play' : 'pause', '');
      motion(
        pulse,
        [
          { opacity: 0, transform: 'translate(-50%, -50%) scale(0.7)' },
          { opacity: 1, transform: 'translate(-50%, -50%) scale(1)', offset: 0.3 },
          { opacity: 0, transform: 'translate(-50%, -50%) scale(1.18)' },
        ],
        520,
      );
    }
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
    on('timeupdate', () => progress());
    on('seeked', () => progress());
  }
  bind(video);
  get('seek').oninput = (e) => {
    const length = video.duration;
    if (Number.isFinite(length) && shots.seek(Math.min(length - 0.02, Number(e.target.value) * length)) && queue) {
      halt();
      draw();
    }
    progress();
  };
  // Preview the time and shot under the pointer before seeking.
  get('seekRuler').addEventListener('pointermove', (e) => {
    const box = get('seek').getBoundingClientRect();
    if (!Number.isFinite(video.duration) || !(box.width > 10)) return;
    const x = Math.max(0, Math.min(1, (e.clientX - box.left - 5) / (box.width - 10)));
    const at = x * video.duration;
    const shot = shots.at?.(at) ?? 0;
    const peek = get('peek');
    write(peek, stamp(at) + (shot ? '  ' + clipName(shot) : ''));
    const half = peek.offsetWidth / 2;
    const left = Math.max(half, Math.min(box.width - half, 5 + x * (box.width - 10)));
    peek.style.setProperty('--x', left + 'px');
  });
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
  // The client can independently expand its card. The film's fullscreen
  // control always launches native playback, never a host display-mode request.
  function screen(context = {}) {
    if (context.displayMode === 'fullscreen') root.dataset.fullscreen = 'true';
    else if (context.displayMode) delete root.dataset.fullscreen;
  }
  const full = get('full');
  icon(full, 'full', '电脑全屏播放 · Esc 退出');
  full.onclick = async () => {
    if (!canEdit || loading || full.disabled) return;
    const track = video,
      wasPlaying = !track.paused,
      token = generation;
    const { taskId, source } = current();
    const { paragraphId } = identity(current());
    const range = shots.range();
    full.disabled = true;
    full.setAttribute('aria-busy', 'true');
    track.pause();
    full.title = '正在打开电脑全屏…';
    try {
      const { structuredContent } = await request('spark_cut_fullscreen', {
        taskId,
        source,
        ...(paragraphId ? { paragraphId } : {}),
        ...(range && range.shot !== 'whole' ? { start: range.start, end: range.end } : {}),
        position: track.currentTime,
        rate: track.playbackRate,
        muted: track.muted,
        volume: track.volume,
        confirmFullscreen: true,
      });
      if (!structuredContent?.opened) throw Error();
      if (structuredContent.cancelled && token === generation && track === video && wasPlaying)
        track.play()?.catch(() => {});
      if (token === generation && track === video && !job) report('');
    } catch {
      if (token === generation && track === video) {
        report('未能打开电脑全屏。请检查系统播放权限或刷新视频链接。');
        if (wasPlaying) track.play()?.catch(() => {});
      }
    } finally {
      if (token === generation) {
        full.setAttribute('aria-busy', 'false');
        full.title = '电脑全屏播放 · Esc 退出';
        full.disabled = loading;
      }
    }
  };
  function switching(target) {
    clearTimeout(lag);
    loading = !!target;
    const label = get('switchLabel');
    if (loading) {
      const version = identity(target).version;
      label.textContent = (version ? 'V' + version + ' ' : '') + '加载中';
      root.dataset.switching = 'true';
    } else {
      label.textContent = '';
      delete root.dataset.switching;
    }
    label.hidden = !loading;
    get('version').setAttribute('aria-busy', String(loading));
    full.disabled = loading || full.getAttribute?.('aria-busy') === 'true';
  }
  function details() {
    const item = current();
    const model = [item.model, meta.model].find(
      (value) => value && value !== meta.id && !/^ep-[\w-]+$/i.test(value),
    );
    const res =
      item.resolution ||
      meta.resolution ||
      (video.videoWidth && video.videoHeight ? video.videoWidth + ' × ' + video.videoHeight : '');
    const spec = get('spec');
    get('modelName').textContent = model || '';
    get('resolution').textContent = res;
    spec.title = [model, res].filter(Boolean).join(' · ');
    const menu = get('version');
    const options = menuSources();
    const info = identity(item);
    get('vLabel').textContent = info.version ? 'V' + info.version : '';
    get('idLabel').textContent = info.paragraphId || info.segmentName || '当前版本';
    menu.hidden = !meta.id;
    menu.title = [info.title, info.segmentName, spec.title].filter(Boolean).join(' · ');
    menu.setAttribute('aria-label', loading ? get('switchLabel').textContent : '切换版本，' + menu.title);
    menu.disabled = writing || loading;
    drawSegments();
    if (get('versions').hidden) return;
    get('menuTitle').textContent = info.segmentName || '切换版本';
    const list = get('options');
    const choices = options.map((take) => {
      const marks = items.filter((v) => v.taskId === take.taskId);
      const whole = marks.find((v) => v.shot === 'whole');
      const n = marks.filter((v) => v.decision === 'keep').length;
      const status = whole ? '整段' + decisions[whole.decision] : n ? '采用 ' + n : '';
      const count =
        take.shotCount ??
        catalog.find((t) => t.taskId === take.taskId)?.shotCount ??
        recent.find((t) => t.taskId === take.taskId)?.shotCount ??
        (take.taskId === meta.id ? meta.shotCount : undefined);
      const name = identity(take).title;
      const labels = take.numbers ?? (take.slots && take.slots.length < (take.order?.length ?? 0) ? take.slots.map((_, i) => i + 1) : null);
      const shotsText = labels?.length
        ? '镜头 ' + labels.slice(0, 4).map(pad).join('、') + (labels.length > 4 ? '…' : '')
        : count && count + ' 镜';
      const detail = [shotsText, take.resolution, status].filter(Boolean).join(' · ');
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
    // Earlier takes of this segment that no paragraph ID links to it.
    choices.push(...elsewhere(true).map((v) => otherRow(v, closeVersions)));
    const top = list.scrollTop;
    list.replaceChildren(...choices);
    list.scrollTop = top;
  }
  // `versions` is 0 for a take of the segment that is open now.
  function elsewhere(own) {
    const shown = new Set(menuSources().map((o) => o.taskId));
    return others.filter((v) => !v.versions === own && !shown.has(v.taskId));
  }
  function otherRow(v, close) {
    const b = create('button');
    const name = v.versions ? v.segmentName || v.paragraphId || '未命名片段' : identity(v).title;
    const detail = [v.pending && '生成未回传', v.versions ? v.versions + ' 版' : v.shotCount && v.shotCount + ' 镜', v.resolution, v.session]
      .filter(Boolean)
      .join(' · ');
    b.value = v.taskId;
    b.title = [name, v.versions ? v.paragraphId !== name && v.paragraphId : v.segmentName, detail].filter(Boolean).join(' · ');
    b.disabled = writing || loading;
    b.append(create('span', name, 'takeCode'), create('span', detail, 'muted'));
    b.onclick = () => {
      close();
      switchTo({ taskId: v.taskId, source: v.source, paragraphId: v.paragraphId, segmentName: v.segmentName });
    };
    return b;
  }
  // Other segments have a panel of their own, away from the version menu, so
  // that a slip while comparing versions cannot leave the current segment.
  function drawSegments() {
    const rows = elsewhere(false);
    get('segments').hidden = !rows.length;
    get('segments').disabled = writing || loading;
    if (!rows.length) return closeSegments(false);
    if (get('segmentPanel').hidden) return;
    get('segmentFind').hidden = rows.length < 7;
    const words = normalize(get('segmentQuery').value);
    const found = rows.filter((v) => normalize([v.segmentName, v.paragraphId, v.session].join(' ')).includes(words));
    get('segmentRows').replaceChildren(
      ...(found.length ? found.map((v) => otherRow(v, closeSegments)) : [create('p', '没有匹配的片段', 'muted')]),
    );
  }
  function closeSegments(focus = true) {
    if (get('segmentPanel').hidden) return;
    get('segmentPanel').hidden = true;
    get('segments').setAttribute('aria-expanded', 'false');
    if (focus) get('segments').focus({ preventScroll: true });
  }
  const opinions = mountOpinions(get, create, request, sendOpinions, brief, report);
  function ratings() {
    const range = selection();
    const chosen = marked(range?.shot);
    const buttons = Array.from(get('numbers').children);
    for (const [i, b] of [get('whole'), ...buttons].entries()) {
      const entry = marked(i || 'whole');
      if (!i) b.title = '从头播放整段';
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
    for (const key of offered) {
      const text = decisions[key];
      const b = get(key);
      b.disabled = !range || writing;
      b.setAttribute('aria-pressed', String(chosen?.decision === key));
      b.title = !range
        ? '正在读取视频时长'
        : chosen?.decision === key
          ? correctsRange(chosen, range)
            ? '更新为当前镜头范围'
            : '取消标记'
          : text + clipName(range.shot) + (key === 'keep' ? replaces(range) : '');
    }
    remakeTools();
    opinions.select(range?.shot ?? 'whole');
    get('ideas').inert = loading;
    get('ratings').inert = loading;
    get('shots').inert = loading;
    get('memo').disabled = !range || writing;
    get('memo').title = chosen?.note || (range ? '给' + clipName(range.shot) + '写备注' : '正在读取视频时长');
    const total = items.length ? String(items.length) : '';
    if (get('trayCount').textContent !== total) {
      get('trayCount').textContent = total;
      motion(get('trayCount'), [{ transform: 'translateY(-5px)', opacity: 0 }, { transform: 'none', opacity: 1 }]);
    }
    get('library').setAttribute('aria-label', '选片夹，' + items.length + ' 条');
    if (!range || get('note').dataset.key !== meta.id + ':' + range.shot) get('noteLine').hidden = true;
    progress();
    if (compare && range?.shot === 'whole' && buttons[compare - 1] && !buttons[compare - 1].disabled) {
      const target = buttons[compare - 1];
      compare = 0;
      target.click();
    }
  }
  // A take with one shot is that shot, also while it plays as a whole.
  const oneShot = () => {
    const r = selection();
    if (!r) return;
    const single = takeOf(meta.id)?.origin || (takeOf(meta.id)?.slots?.length ?? meta.shotCount) === 1;
    return r.shot === 'whole' ? (single ? { ...r, shot: 1 } : undefined) : r;
  };
  const around = (v) => aroundShot(arranged(), board, v);
  // Keeping a shot that was made again puts it in the place of the old one.
  function replaces(r) {
    if (!takeOf(meta.id)?.origin) return '';
    const { position, now } = around({ taskId: meta.id, shot: r.shot === 'whole' ? 1 : r.shot });
    return now && now.taskId !== meta.id ? '，替换成片 ' + pad(position) + ' 的 V' + identity(now).version : '';
  }
  // The version it was made from, or the newest one that was made from it.
  function counterpart() {
    const r = oneShot();
    const own = takeOf(meta.id);
    if (!r || !own) return;
    if (own.origin) return { ...own.origin, version: takeOf(own.origin.taskId)?.version };
    const made = takes.findLast((t) => t.origin?.taskId === meta.id && t.origin.shot === r.shot);
    return made && { taskId: made.taskId, shot: 1, version: made.version };
  }
  function remakeTools() {
    const r = oneShot();
    const b = get('remake');
    b.hidden = !canEdit;
    b.disabled = !r || loading;
    b.title = r ? '修改并单独生成' : '修改并单独生成，请先选一个镜头';
    b.setAttribute('aria-label', '修改并单独生成');
    b.setAttribute('aria-expanded', String(!get('retake').hidden));
    // Other versions were opened from this shot. Offer one way back to it.
    if (home && meta.id === home.taskId && !queue && !loading && !waiting) home = undefined;
    get('homeward').hidden = !home || !canEdit;
    if (home) {
      const name = 'V' + identity(home).version + ' · ' + pad(numberOf(home.shot, home.taskId));
      icon(get('homeward'), 'undo', '回到 ' + name);
      get('homeward').append(create('span', '回到 ' + name, 'label'));
    }
    const other = canEdit && !home ? counterpart() : undefined;
    get('versus').hidden = get('context').hidden = !other?.version;
    if (!other?.version) return;
    icon(get('versus'), 'versus', '对比 V' + other.version + ' 的这一镜');
    get('versus').append(create('span', 'V' + other.version, 'label'));
    icon(get('context'), 'around', '连着成片里的前后镜头看');
  }
  // Play the shot between the ones it will really stand between.
  function playAround(clip) {
    const { before, after } = around(clip);
    const { taskId, source = 'session', paragraphId } = takeOf(clip.taskId) ?? current();
    const own = { taskId, source, paragraphId, shot: clip.shot, start: clip.start, end: clip.end, note: '' };
    halt();
    home = own;
    queue = [before, own, after].filter(Boolean).map(({ part, cell, ...v }) => v);
    queue.back = own;
    next();
  }
  function goHome() {
    const item = home;
    home = undefined;
    if (item) switchTo(item);
  }
  const slotOf = (v) => arranged().slotsOf(v)[0];
  // The field takes the place of the title, so the menu keeps its size.
  function naming(on) {
    for (const id of ['menuTitle', 'editName']) get(id).hidden = on || (id === 'editName' && !canEdit);
    for (const id of ['segmentName', 'saveName']) get(id).hidden = !on;
  }
  function closeVersions(focus = true) {
    get('versions').hidden = true;
    naming(false);
    get('version').setAttribute('aria-expanded', 'false');
    if (focus) get('version').focus({ preventScroll: true });
  }
  let exported;
  function showTray(open, ideas = false, again = false) {
    closeVersions(false);
    closeSegments(false);
    if (!ideas) opinions.close();
    if (open) root.dataset.panel = again ? 'retake' : ideas ? 'ideas' : 'tray';
    else delete root.dataset.panel;
    get('tray').hidden = !open;
    get('ideas').hidden = !ideas;
    get('retake').hidden = !again;
    get('remake').setAttribute('aria-expanded', String(again));
    get('suggest').setAttribute('aria-expanded', String(ideas));
    get('library').setAttribute('aria-expanded', String(open && !ideas && !again));
    if (ideas) opinions.draw();
    get('alert').hidden = true;
    editing = undefined;
    if (open) draw();
  }
  const matches = (v, query) => {
    if (!query) return true;
    const { version, title, clip } = identity(v);
    const source = normalize(
      [
        title,
        clip,
        clipName(v.shot, v.taskId),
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
        return numberOf(v.shot, v.taskId) === Number(shot[1]);
      return source.includes(term);
    });
  };
  function missing(clips) {
    if (!board) return '';
    const found = new Set(clips.flatMap(arranged().slotsOf));
    const list = board.flatMap((slot, i) => (found.has(slot) ? [] : [pad(i + 1)]));
    return list.length ? '  ·  还缺 ' + list.join('、') : '';
  }
  // A kept clip that is not in the film, and why.
  const leftOut = (v, now) => (now.aside.some((o) => o.taskId === v.taskId && o.shot === v.shot) ? '已换下' : '已包含在整段中');
  const rowNodes = new Map();
  const actions = {
    keep: '采用',
    maybe: '备选',
    only: '只用这版',
    add: '放回成片',
    omit: '移出成片',
    join: '合回整段',
    clear: '移除',
    close: '关闭',
  };
  function draw() {
    if (dragging) return;
    const blocked = !canEdit || !!job || !!saving || writing || loading || !revision;
    get('render').disabled = blocked;
    get('render').setAttribute('aria-busy', String(!!job));
    get('render').title = job ? '正在导出…' : !canEdit ? '当前客户端不支持导出' : '导出完整原片和选片索引';
    const save1 = get('saveFilm');
    const there = saved?.taskId === meta.id;
    icon(save1, there ? 'folder' : 'download', saving || (there ? '已保存 ' + saved.file + '，打开所在文件夹' : '仅保存当前视频'));
    if (!canEdit) save1.title = '当前客户端不支持保存';
    save1.disabled = !canEdit || !!job || !!saving || loading;
    save1.setAttribute('aria-busy', String(!!saving));
    if (there) save1.dataset.saved = 'true';
    else delete save1.dataset.saved;
    if (get('tray').hidden || !get('ideas').hidden || !get('retake').hidden) return;
    const query = get('search').value?.trim().toLowerCase();
    const now = arranged();
    const sequence = now.clips;
    if (tab === 'drop' && !items.some((v) => v.decision === 'drop')) tab = lastTab = 'keep';
    const results = items.filter((v) => matches(v, query));
    const count = (key) => (key === 'all' ? results.length : results.filter((v) => v.decision === key).length);
    for (const [key, id] of Object.entries(tabs)) {
      const button = get(id);
      button.children[1].textContent = String(count(key));
      button.setAttribute('aria-label', button.title + '，' + count(key) + ' 条');
      button.setAttribute('aria-pressed', String(key === tab));
      if (key === 'drop') button.hidden = !items.some((v) => v.decision === 'drop');
    }
    // 采用 lists the film itself, then kept clips that are not in it.
    const own = (c) => c.part ?? items.find((v) => v.taskId === c.taskId && v.shot === c.shot);
    const used = new Set(sequence.map(own));
    const parts = now.aside.filter((o) => o.part).map((o) => ({ ...items.find((v) => v.taskId === o.taskId && v.shot === 'whole'), ...o, aside: o }));
    const listed =
      tab === 'keep'
        ? [
            ...sequence.filter((c) => results.includes(own(c))).map((c) => ({ ...c, item: own(c) })),
            ...parts.map((v) => ({ ...v, item: items.find((m) => m.taskId === v.taskId && m.shot === 'whole') })),
            ...results
              .filter((v) => v.decision === 'keep' && !used.has(v))
              .map((v) => ({ ...v, item: v, aside: now.aside.find((o) => !o.part && o.taskId === v.taskId && o.shot === v.shot) })),
          ]
        : results.filter((v) => tab === 'all' || v.decision === tab).map((v) => ({ ...v, item: v }));
    const rows = get('rows');
    const children = listed.map((v) => {
      const { item, aside } = v;
      const i = now.cells.findIndex((c) => c.id === v.cell && !aside);
      const covered = tab === 'keep' && i < 0;
      const key = i >= 0 ? 'cell:' + v.cell : v.taskId + ':' + v.shot + (v.part ? ':part' : '');
      const row = rowNodes.get(key) ?? create('div', null, 'take line');
      rowNodes.set(key, row);
      row.dataset.mark = v.decision;
      if (i >= 0) row.dataset.cell = String(v.cell);
      if (covered) row.dataset.aside = 'true';
      else delete row.dataset.aside;
      const link = row.children[1] ?? create('button', null, 'clip');
      link.disabled = writing || (!canEdit && v.taskId !== meta.id);
      link.setAttribute('aria-disabled', String(loading || link.disabled));
      link.setAttribute('aria-pressed', String(v.taskId === meta.id && v.shot === selection()?.shot));
      const info = identity(v);
      const title = info.clip + '  ·  ' + info.title + '  ·  ' + clipName(v.shot, v.taskId);
      const span = stamp(v.start ?? 0) + ' – ' + stamp(v.end ?? 0);
      const slots = now.slotsOf(v);
      // Two versions of what may be one shot. Only the user can tell.
      const twin =
        i >= 0 && slots.length === 1 && sequence.some((c) => c.cell !== v.cell && now.slotsOf(c).length === 1 && now.slotsOf(c)[0] === slots[0]);
      const warning = spansWhole(v)
        ? '范围覆盖整段'
        : covered
          ? leftOut(v, now)
          : twin
            ? '可能与另一版是同一镜'
            : i >= 0 && slots.every((s) => gone.includes(s))
              ? clipName(v.shot, v.taskId) + ' · 已留在成片'
              : '';
      if (!link.children.length) link.append(create('span'), create('span', null, 'muted'));
      link.children[0].textContent = info.clip;
      link.setAttribute('aria-label', title + '，' + decisions[v.decision]);
      link.children[1].textContent = [info.title, warning, v.note].filter(Boolean).join(' · ');
      link.title = title + '   ' + (warning ? warning + ' · ' : '') + span + '   ' + v.note;
      link.onclick = () => {
        if (loading) return;
        halt();
        const { item: _, aside: __, part, cell, ...clip } = v;
        switchTo(clip);
      };
      if (!row.children.length) row.append(create('b'), link, create('button', null, 'rating'));
      const grip = row.children[0];
      grip.textContent = i >= 0 ? pad(i + 1) : '';
      const movable = i >= 0 && !query && sequence.length > 1;
      grip.title = movable ? '拖动调整成片顺序' : '';
      if (movable) grip.dataset.grip = 'true';
      else delete grip.dataset.grip;
      grip.onpointerdown = (e) => movable && !writing && !loading && drag(e, row);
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
          b = create('button', null, 'step');
          icon(b, step < 0 ? 'up' : 'down', step < 0 ? '上移' : '下移');
          row.append(b);
        }
        b.hidden = i < 0 || !!query;
        b.disabled = !now.cells[i + step] || writing;
        b.inert = loading;
        b.onclick = () => {
          const ids = now.cells.map((c) => c.id);
          [ids[i], ids[i + step]] = [ids[i + step], ids[i]];
          arrange({ do: 'order', cells: ids });
        };
      }
      let choices = row.children[5];
      if (!choices) {
        choices = create('div', null, 'choices');
        row.append(choices, create('button', null, 'own'), create('button', null, 'own'));
      }
      if (editing === key) {
        if (!choices.children.length)
          for (const [decision, name] of Object.entries(actions)) {
            const option = create('button', name);
            option.dataset.choice = decision;
            choices.append(option);
          }
        const shown = {
          keep: !v.part,
          maybe: !v.part,
          only: twin,
          add: !!aside,
          omit: i >= 0 && !!v.part,
          join: i >= 0 && !!v.part,
          clear: !v.part,
          close: true,
        };
        for (const option of choices.children) {
          const decision = option.dataset.choice;
          option.hidden = !shown[decision];
          option.setAttribute('aria-pressed', String(decision === v.decision));
          option.onclick = () => {
            editing = undefined;
            if (decision === 'close' || decision === v.decision) return draw();
            if (decision === 'add') return arrange({ do: 'add', taskId: aside.taskId, shot: aside.shot });
            // Nothing of the film would be left, so its mark goes as well.
            const last = v.part && now.cells.filter((c) => c.part && c.taskId === v.taskId).length === 1;
            if (decision === 'omit' && last) return save(items.filter((m) => m !== item));
            if (['only', 'omit', 'join'].includes(decision)) return arrange({ do: decision, cell: v.cell });
            save(
              decision === 'clear'
                ? items.filter((m) => m !== item)
                : items.map((m) => (m === item ? { ...item, decision } : m)),
            );
          };
        }
      }
      choices.hidden = editing !== key;
      // One shot can be made again on its own. A whole film can be split at its
      // known cuts, and a clip that was replaced can come back.
      const [again, extra] = row.children.slice?.(6) ?? Array.from(row.children).slice(6);
      again.hidden = v.shot === 'whole' && !takeOf(v.taskId)?.origin;
      if (!again.children.length) icon(again, 'remake', '修改并单独生成');
      again.disabled = !canEdit || writing;
      again.inert = loading;
      again.onclick = () => openRetake({ ...v, shot: v.shot === 'whole' ? 1 : v.shot });
      const splits = i >= 0 && v.shot === 'whole' && takeOf(v.taskId)?.ends?.length > 1;
      extra.hidden = !(aside || splits);
      const kind = aside ? 'undo' : 'split';
      if (!extra.hidden && extra.dataset.kind !== kind) {
        icon(extra, kind, aside ? '恢复这一版，换回成片' : '拆成单个镜头排序');
        extra.dataset.kind = kind;
      }
      extra.disabled = writing;
      extra.inert = loading;
      extra.onclick = () => arrange(aside ? { do: 'restore', taskId: aside.taskId, shot: aside.shot } : { do: 'split', cell: v.cell });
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
      // Let a reordered row travel to its new place, and new rows settle in.
      const before = new Map(Array.from(rows.children).map((row) => [row, row.offsetTop]));
      rows.replaceChildren(...children);
      rows.scrollTop = top;
      for (const row of children) {
        const moved = before.get(row) - row.offsetTop;
        if (moved) motion(row, [{ transform: `translateY(${moved}px)` }, { transform: 'none' }], 280);
        else if (!before.has(row))
          motion(row, [{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], 200);
      }
      const visible = new Set(children);
      for (const [key, row] of rowNodes) if (!visible.has(row)) rowNodes.delete(key);
    }
    const showSequence = !query && tab === 'keep' && sequence.length > 0;
    // The finished folder takes the place of the count until the marks change.
    const latest = !!exported && exported.revision === revision;
    const folder = get('openFolder');
    folder.hidden = !exported || !!job;
    if (latest) delete folder.dataset.compact;
    else folder.dataset.compact = 'true';
    if (exported) folder.title = '打开 ' + exported.path;
    get('total').hidden = !job && (!showSequence || latest);
    get('total').textContent = job || countLabel(sequence) + '  ·  ' + length(sequence).toFixed(1) + ' 秒' + missing(sequence);
    get('sequence').hidden = !showSequence && !queue;
    get('sequence').textContent = queue ? '停止预览' : '预览成片';
    // Only offered where the storyboard knows the place of every clip.
    const rank = (c) => Math.min(...now.slotsOf(c).map((s) => board?.indexOf(s) ?? -1));
    const sorted = sequence.slice().sort((a, b) => rank(a) - rank(b));
    const sortable = showSequence && !queue && sequence.every((c) => rank(c) >= 0) && sorted.some((v, k) => v !== sequence[k]);
    get('sortShots').hidden = !sortable;
    get('sortShots').disabled = writing;
    get('sortShots').onclick = () => arrange({ do: 'order', cells: sorted.map((c) => c.cell) });
    get('sequence').disabled = writing;
    get('sequence').inert = loading;
    if (!get('alert').hidden) exportSummary();
  }
  // Drag a row by its number. The other rows move around it, so the row that
  // holds the pointer never leaves the page.
  function drag(event, row) {
    if (event.button) return;
    event.preventDefault?.();
    const rows = get('rows');
    const film = () => Array.from(rows.children).filter((r) => r.dataset.cell && !r.dataset.aside);
    const from = film().map((r) => r.dataset.cell).join();
    let y = event.clientY,
      base = y,
      top = rows.scrollTop;
    dragging = true;
    row.dataset.dragging = 'true';
    const shift = () => (row.style.transform = 'translateY(' + (y - base + rows.scrollTop - top) + 'px)');
    const move = (e) => {
      y = e.clientY;
      const box = rows.getBoundingClientRect();
      if (y < box.top + 18) rows.scrollTop -= 8;
      if (y > box.bottom - 18) rows.scrollTop += 8;
      for (const side of ['previousElementSibling', 'nextElementSibling']) {
        const other = row[side];
        if (!other?.dataset.cell || other.dataset.aside) continue;
        const { top: edge, height } = other.getBoundingClientRect();
        const middle = edge + height / 2;
        if (side === 'previousElementSibling' ? y > middle : y < middle) continue;
        const was = other.offsetTop,
          mine = row.offsetTop;
        if (side === 'previousElementSibling') row.after(other);
        else row.before(other);
        base += row.offsetTop - mine;
        motion(other, [{ transform: `translateY(${was - other.offsetTop}px)` }, { transform: 'none' }], 160);
        break;
      }
      shift();
    };
    const stop = (e) => {
      for (const [name, fn] of [['pointermove', move], ['pointerup', stop], ['pointercancel', stop], ['keydown', escape]])
        doc.removeEventListener(name, fn, true);
      dragging = undefined;
      delete row.dataset.dragging;
      row.style.transform = '';
      const ids = film().map((r) => r.dataset.cell);
      if (e.type === 'pointerup' && ids.join() !== from) arrange({ do: 'order', cells: ids.map(Number) });
      else draw();
    };
    const escape = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      stop(e);
    };
    for (const [name, fn] of [['pointermove', move], ['pointerup', stop], ['pointercancel', stop], ['keydown', escape]])
      doc.addEventListener(name, fn, true);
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
  async function refresh(initial, attempt = 0) {
    if (!canEdit || writing) return;
    const seq = ++readId;
    try {
      const newList = await (initial ?? preload(meta, canEdit));
      if (seq !== readId) return;
      if (!newList) throw Error();
      ({ revision, items, takes, timelineKey, recent = [], catalog = [], others = [], board, film: filmState, gone = [] } = newList);
      shots.labels(takeOf(meta.id)?.numbers);
      opinions.restore(meta.id, newList);
      lastRead = Date.now();
      render();
      return true;
    } catch {
      if (seq === readId) {
        // An older conversation may still be reconnecting. Ask again quietly.
        if (attempt < 3) {
          const token = generation;
          setTimeout(() => token === generation && seq === readId && refresh(undefined, attempt + 1), 2000 * 2 ** attempt);
          return;
        }
        if (!timelineKey) opinions.restore(meta.id, {});
        report('选片夹暂时无法读取，请点刷新。');
      }
    }
  }
  const wholeOf = (taskId) => items.some((v) => v.taskId === taskId && v.shot === 'whole' && v.decision === 'keep');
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
          taskId: meta.id,
          items: next,
          revision,
          baseItems: items,
        });
        if (token !== generation) return;
        accept(response.structuredContent);
        report('');
        // A film without a known number of shots gets its place only now.
        reload = takes.some((t) => !t.slots && wholeOf(t.taskId));
      } else {
        filmState = orderOf(arranged(undefined, next, orderOf(arranged())));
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
  function accept(data) {
    // Without a saved order the card keeps its own, so nothing moves.
    filmState = data.film ?? orderOf(arranged(undefined, data.items, orderOf(arranged())));
    ({ items, revision, board = board, gone = [] } = data);
  }
  // Change the order of the film, or what stands in one of its places.
  async function arrange(act) {
    if (writing || loading) return;
    const before = filmState;
    filmState = orderOf(arranged(act));
    if (!canEdit) return draw();
    const token = generation;
    writing = true;
    readId++;
    render();
    let reload = false;
    try {
      const { structuredContent } = await request('spark_cut_film', { taskId: meta.id, act });
      if (token !== generation) return;
      accept(structuredContent);
      report('');
    } catch {
      if (token !== generation) return;
      filmState = before;
      reload = true;
      report('成片顺序未保存，正在同步。请核对后重试。');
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
    if (prev) return save(items.map((m) => (m === prev ? entry : m)));
    // A kept shot joins the film where it belongs. An order set by hand stays.
    const at = place(entry);
    const after = decision === 'keep' && at < Infinity ? items.findIndex((m) => m.decision === 'keep' && place(m) > at) : -1;
    save(after < 0 ? [...items, entry] : [...items.slice(0, after), entry, ...items.slice(after)]);
  }

  function next() {
    if (!queue) return;
    const item = queue.shift();
    if (item) return switchTo(item, true);
    const { back } = queue;
    halt();
    // After its neighbours, the shot itself is on screen again.
    if (back) return switchTo(back);
    video.pause();
    video.loop = true;
    report('预览结束');
    render();
  }
  function halt() {
    queue = null;
    ahead?.drop();
    if (!stepping) return;
    // The next film was still loading. It must not take over after a stop.
    stepping = false;
    playId++;
    waiting = null;
    ahead?.cancel();
    switching(null);
  }
  // Two shots that touch in one film need no switch at all.
  const touches = (a, b) =>
    !!a && !!b && a.taskId === b.taskId && a.shot !== 'whole' && b.shot !== 'whole' && Math.abs(a.end - b.start) < 0.05;
  next.flows = () => touches(playing, queue?.[0]);
  // A mark may come from rough cuts. Look at the film itself, once per mark.
  // Playback never waits for this: the marked times are used until it is done.
  const measured = new Map();
  function edges(payload, item, follower) {
    if (item.shot === 'whole') return Promise.reject();
    item.marked ??= [item.taskId, item.start, item.end].join();
    if (!measured.has(item.marked)) measured.set(item.marked, ahead.edges(payload, { ...item }));
    // Nothing to correct where the film plays on into the next shot.
    return measured.get(item.marked).then(({ start, end }) => (touches(item, follower) ? { start } : { start, end }));
  }
  // Look up a playback link once per film, and only while it stays valid.
  function link(item) {
    const { taskId, source } = item;
    const { paragraphId } = identity(item);
    const known = links.get(taskId);
    if (known && known.until > Date.now() + 60000) return known.answer;
    const entry = { until: Infinity };
    entry.answer = request('spark_cut_play', { taskId, source, ...(paragraphId ? { paragraphId } : {}) }).then(
      (payload) => {
        const { id, display } = payload.structuredContent;
        if (id !== taskId || display !== 'inline') throw Error();
        entry.until = Number(new URL(payload._meta['sparkprogram/video']).searchParams.get('Expires')) * 1000;
        return payload;
      },
    );
    entry.answer.catch(() => links.get(taskId) === entry && links.delete(taskId));
    links.set(taskId, entry);
    return entry.answer;
  }
  // While one clip plays, find the next films and decode the first frame of
  // the next two clips. A failure here only means a normal switch later.
  function lookAhead() {
    if (!queue || !canEdit || !ahead) return;
    const list = queue;
    // The film on screen already has a link. Its later clips can use it too.
    if (!links.has(meta.id)) {
      const until = Number(new URL(video.src).searchParams.get('Expires')) * 1000;
      const answer = Promise.resolve({ structuredContent: meta, _meta: { 'sparkprogram/video': video.src } });
      links.set(meta.id, { until, answer });
    }
    const films = [...new Set(list.map((v) => v.taskId))].filter((id) => id !== meta.id).slice(0, 3);
    for (const id of films) link(list.find((v) => v.taskId === id)).catch(() => {});
    const jumps = list.filter((v, i) => !touches(i ? list[i - 1] : playing, v)).slice(0, 2);
    ahead.drop(jumps);
    const now = playing;
    link(now)
      .then((payload) => edges(copy(payload, now), now, list[0]))
      .then(({ end }) => {
        if (!end || queue !== list || playing !== now) return;
        now.end = end;
        shots.retime(end);
      })
      .catch(() => {});
    for (const item of jumps) {
      link(item)
        .then((payload) => {
          const waiting = () => queue === list && list.includes(item);
          if (!waiting()) return;
          const film = copy(payload, item);
          ahead.prepare(film, item);
          return edges(film, item, list[list.indexOf(item) + 1]).then((range) => waiting() && ahead.move(item, range));
        })
        .catch(() => {});
    }
  }
  function copy(payload, { taskId }) {
    const known = takes.find((t) => t.taskId === taskId) ?? recent.find((t) => t.taskId === taskId);
    const result = { ...payload.structuredContent };
    result.shotCount ??= known?.shotCount;
    return { ...payload, structuredContent: result };
  }
  function compareFor(item) {
    const related = index() >= 0 && takes.some((t) => t.taskId === item.taskId);
    const now = item.shot || !related ? undefined : oneShot()?.shot;
    if (!now || (!shots.range() && !takeOf(meta.id)?.origin)) return 0;
    // The same shot can have another number in a version with fewer shots.
    const slots = takeOf(item.taskId)?.slots;
    const own = takeOf(meta.id);
    if (slots && own?.slots) return slots.indexOf(slotOf({ taskId: meta.id, shot: now })) + 1;
    return own?.origin ? 0 : now;
  }
  function applyClip(item, continuous) {
    playing = item;
    // Early cards sometimes saved the entire duration as shot 1. Only the
    // individual preview follows the recovered cut. Never rewrite a pick here.
    if (!continuous && spansWhole(item)) {
      compare = 1;
      return shots.chooseWhole();
    }
    const ok = shots.cue(item, continuous ? next : undefined);
    if (!ok) {
      halt();
      report('来源时长有变化，请核对镜头。');
    }
    draw();
    if (ok && continuous) lookAhead();
  }
  async function switchTo(item, continuous = false) {
    const { taskId } = item;
    if (!continuous) halt();
    // Someone who picks another version by hand is not on the way back.
    if (!continuous && home && taskId !== home.taskId && !item.visit) home = undefined;
    const same = taskId === meta.id;
    if (continuous && !touches(playing, item) && ahead?.ready(item)) {
      playId++;
      if (!same) waiting = { item, continuous, compare: 0 };
      ahead.swap(item);
      if (same) applyClip(item, true);
      return;
    }
    if (same && item.shot) return applyClip(item, continuous);
    if (!canEdit || writing) return;
    get('alert').hidden = true;
    const seq = ++playId;
    // Hold the last frame quietly. Only a real wait needs a label.
    if (continuous) {
      stepping = true;
      video.pause();
      clearTimeout(lag);
      lag = setTimeout(() => seq === playId && switching(item), 350);
    } else switching(item);
    render();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        // A second attempt never reuses the link that has just failed.
        if (!continuous || attempt) links.delete(taskId);
        const payload = copy(await link(item), item);
        if (seq !== playId) return;
        waiting = { item, continuous, compare: compareFor(item) };
        await replaceVideo(payload, item);
        return;
      } catch {
        if (seq !== playId) return;
      }
    }
    switching(null);
    halt();
    waiting = null;
    report('该版本暂时无法播放。可刷新选片夹或切换版本。');
    render();
  }
  const scopes = { keep: 'scopeKeep', usable: 'scopeUsable', all: 'scopeAll' };
  function exportSummary() {
    for (const [name, id] of Object.entries(scopes))
      get(id).setAttribute('aria-pressed', String(name === scope));
    // Without old rejected marks this would be the same choice twice.
    get('scopeAll').hidden = !items.some((v) => v.decision === 'drop');
    get('exportContext').textContent = get('search').value?.trim() ? '本段 · 不受搜索限制' : '本段各版本';
    const marks = filmMarks(arranged(), items, scope);
    const files = new Set(marks.map((m) => m.taskId)).size;
    get('summary').textContent = !items.length
      ? '请先标记整段或镜头'
      : files + ' 条原片 · ' + marks.length + ' 条标记';
    get('confirm').disabled = !files || get('render').disabled;
  }
  async function runExport() {
    if (get('alert').hidden || get('confirm').disabled || get('render').disabled) return;
    const selection = scope;
    get('alert').hidden = true;
    const token = generation;
    job = '正在准备导出';
    exported = null;
    report('');
    draw();
    const update = async (name, args) => {
      try {
        const { structuredContent: result } = await request(name, args);
        if (token !== generation) return;
        // Progress and the result stay in the action row. Only a problem, or a
        // closed tray, needs the line below the player.
        const quiet = !get('tray').hidden && get('ideas').hidden && get('retake').hidden && (!result.done || result.path);
        report(quiet ? '' : result.message);
        job = result.message;
        if (!result.done) draw();
        if (result.done) {
          job = null;
          if (result.path) exported = { jobId: result.jobId, path: result.path, revision };
          draw();
        } else {
          poll = setTimeout(() => update('spark_cut_status', { jobId: result.jobId }), 1100);
        }
      } catch {
        if (token === generation) {
          job = null;
          report('无法确认导出结果。请先检查所选文件夹，并刷新选片夹。');
          draw();
        }
      }
    };
    await update('spark_cut_export', { taskId: meta.id, revision, selection, confirmExport: true });
  }
  for (const [key, id] of Object.entries(tabs)) {
    const button = get(id);
    icon(button, key, decisions[key] || '全部');
    button.append(create('span', '0'));
    button.onclick = () => {
      if (tab !== key) get('rows').scrollTop = 0;
      tab = lastTab = key;
      showTray(true);
    };
  }
  for (const key of offered) {
    icon(get(key), key, decisions[key]);
    get(key).onclick = () => mark(key);
  }
  icon(get('split'), 'split', '调整切点');
  icon(get('numbersBack'), 'left', '前面的镜头');
  icon(get('numbersOn'), 'right', '后面的镜头');
  icon(get('remake'), 'remake', '修改并单独生成');
  icon(get('framePrev'), 'previousFrame', '上一帧');
  icon(get('frameNext'), 'nextFrame', '下一帧');
  icon(get('suggest'), 'edit', '修改');
  get('suggest').append(create('span', '修改', 'label'));
  icon(get('ideaIcon'), 'edit', '修改意见');
  icon(get('cutPrev'), 'left', '上一个切点');
  icon(get('cutNext'), 'right', '下一个切点');
  icon(get('cutNew'), 'plus', '添加新切点');
  icon(get('exportIcon'), 'download', '导出');
  icon(get('render'), 'download', '导出', true);
  icon(get('cancel'), 'close', '返回选片夹');
  icon(get('confirm'), 'folder', '选择文件夹', true);
  icon(get('closeIdeas'), 'close', '关闭修改意见');
  get('suggest').onclick = () => {
    const open = get('ideas').hidden;
    showTray(open, open);
    if (open) get('changeText').focus({ preventScroll: true });
  };
  get('closeIdeas').onclick = () => {
    showTray(false);
    get('suggest').focus({ preventScroll: true });
  };
  icon(get('memo'), 'memo', '选片备注');
  get('memo').onclick = () => {
    const r = selection();
    if (!r) return;
    const note = get('note');
    note.dataset.key = meta.id + ':' + r.shot;
    const v = marked(r.shot);
    note.value = v?.note || '';
    note.placeholder = v ? clipName(r.shot) + ' 的选片备注' : '添加选片备注，并存为备选';
    const panel = get('noteLine');
    panel.hidden = !panel.hidden;
    if (!panel.hidden) note.focus();
  };
  get('note').onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) get('saveNote').click();
    if (e.key === 'Escape') {
      get('noteLine').hidden = true;
      get('memo').focus({ preventScroll: true });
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
    showTray(get('tray').hidden || !get('ideas').hidden || !get('retake').hidden);
    if (!get('tray').hidden) refresh();
  };
  icon(get('closeTray'), 'close', '收起选片夹');
  icon(get('closeVersions'), 'close', '关闭版本列表');
  get('closeTray').onclick = () => {
    showTray(false);
    get('library').focus({ preventScroll: true });
  };
  get('closeVersions').onclick = closeVersions;
  icon(get('editName'), 'edit', '修改片段名称');
  icon(get('saveName'), 'keep', '保存名称 · Enter');
  const rename = () => {
    if (!canEdit) return;
    const field = get('segmentName');
    field.value = identity(current()).segmentName || '';
    naming(true);
    field.focus({ preventScroll: true });
    field.select?.();
  };
  get('editName').onclick = get('menuTitle').onclick = rename;
  get('segmentName').onkeydown = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      naming(false);
      get('editName').focus({ preventScroll: true });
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
      naming(false);
      report('');
      await refresh();
    } catch {
      if (token === generation && taskId === meta.id)
        report('名称未保存，请使用项目简称和集、场、段，例如 示例8-5-1。');
    } finally {
      get('saveName').disabled = false;
    }
  };
  get('version').onclick = () => {
    if (!get('versions').hidden) return closeVersions();
    closeSegments(false);
    get('versions').hidden = false;
    naming(false);
    get('version').setAttribute('aria-expanded', 'true');
    details();
    if (Date.now() - lastRead > 5000) refresh();
  };
  icon(get('segments'), 'segments', '其他片段');
  icon(get('closeSegments'), 'close', '关闭片段列表');
  get('closeSegments').onclick = () => closeSegments();
  get('segmentQuery').oninput = drawSegments;
  get('segments').onclick = () => {
    if (!get('segmentPanel').hidden) return closeSegments();
    closeVersions(false);
    get('segmentQuery').value = '';
    get('segmentPanel').hidden = false;
    get('segments').setAttribute('aria-expanded', 'true');
    drawSegments();
    if (Date.now() - lastRead > 5000) refresh();
  };
  const dismissMenu = (event) => {
    if (!get('noteLine').contains(event.target) && !get('memo').contains(event.target)) get('noteLine').hidden = true;
    if (!get('segmentPanel').contains(event.target) && !get('segments').contains(event.target))
      closeSegments(false);
    if (
      !get('versions').hidden &&
      !get('versions').contains(event.target) &&
      !get('version').contains(event.target)
    )
      closeVersions(false);
  };
  doc.addEventListener?.('pointerdown', dismissMenu);
  doc.addEventListener?.('focusin', dismissMenu);
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    if (!get('versions').hidden) closeVersions();
    else if (!get('segmentPanel').hidden) closeSegments();
    else if (editing) {
      editing = undefined;
      draw();
    } else if (!get('alert').hidden) get('cancel').click();
    else if (!get('ideas').hidden) get('closeIdeas').click();
    else if (!get('retake').hidden) get('closeRetake').click();
    else if (!get('tray').hidden) get('closeTray').click();
  });
  // The pointer arrives before the click. Use that time to find the first film.
  get('sequence').onpointerenter = get('sequence').onfocus = () => {
    const first = !queue && canEdit && film()[0];
    if (first && first.taskId !== meta.id) link(first).catch(() => {});
  };
  get('sequence').onclick = () => {
    if (queue) {
      halt();
      shots.chooseWhole();
      video.pause();
      draw();
      return;
    }
    queue = film().map(({ part, cell, ...v }) => v);
    next();
  };
  get('render').onclick = () => {
    if (get('render').disabled) return;
    const hasKeep = items.some((v) => v.decision === 'keep');
    const hasMaybe = items.some((v) => v.decision === 'maybe');
    scope = (tab === 'maybe' || !hasKeep) && hasMaybe ? 'usable' : 'keep';
    get('alert').hidden = false;
    exportSummary();
    get(scopes[scope]).focus({ preventScroll: true });
  };
  // Only the film on screen, whole and unchanged. The tray keeps the export.
  get('saveFilm').onclick = async () => {
    if (saving || get('saveFilm').disabled) return;
    const token = generation;
    if (saved?.taskId === meta.id) {
      const { jobId, path } = saved;
      saved = null;
      draw();
      return request('spark_cut_reveal', { jobId, confirmOpen: true }).catch(() => report('文件夹没有打开，位置是 ' + path));
    }
    const { taskId, paragraphId, source } = current();
    saved = null;
    saving = '请选择保存位置';
    report('');
    draw();
    try {
      let { structuredContent: v } = await request('spark_cut_save', {
        taskId,
        source,
        ...(paragraphId ? { paragraphId } : {}),
        confirmSave: true,
      });
      v = await finish(v, token, (now) => {
        saving = now.message;
        draw();
      });
      if (!v) return;
      saving = null;
      if (v.path) saved = { taskId, jobId: v.jobId, path: v.path, file: v.file };
      report(v.failed ? v.message : '');
    } catch {
      if (token !== generation) return;
      saving = null;
      report('无法确认是否已保存，请检查所选位置。');
    }
    draw();
  };
  // Ask until a native window or a download is done.
  async function finish(result, token, tell = () => {}) {
    while (!result.done) {
      tell(result);
      await new Promise((resolve) => setTimeout(resolve, 900));
      if (token !== generation) return;
      result = (await request('spark_cut_status', { jobId: result.jobId })).structuredContent;
    }
    return token === generation ? result : undefined;
  }
  // One shot of the version on screen, or of any row in the tray.
  const again = mountRetake({
    get,
    create,
    icon,
    request,
    send: sendOpinions,
    report,
    pick: async () => {
      const token = generation;
      const { structuredContent } = await request('spark_cut_pick', { confirmPick: true });
      return finish(structuredContent, token);
    },
    around: (v) => playAround(v),
    describe: (v) => ({ ...identity(v), storyboardShot: numberOf(v.shot, v.taskId), position: around(v).position }),
  });
  async function openRetake(v) {
    const text = v.taskId === meta.id ? opinions.text(v.shot) : '';
    showTray(true, false, true);
    again.open(v, text);
  }
  get('remake').onclick = () => {
    if (!get('retake').hidden) return get('closeRetake').click();
    const r = oneShot();
    if (r) openRetake({ ...current(), ...r });
  };
  get('closeRetake').onclick = () => {
    showTray(false);
    get('remake').focus({ preventScroll: true });
  };
  get('versus').onclick = () => {
    const other = counterpart();
    const take = other && takeOf(other.taskId);
    if (!take) return;
    const { source = 'session', paragraphId } = current();
    home = { taskId: meta.id, source, paragraphId, ...oneShot(), note: '' };
    switchTo({ taskId: take.taskId, source: take.source, paragraphId: take.paragraphId, visit: true });
  };
  get('homeward').onclick = goHome;
  get('context').onclick = () => {
    const r = oneShot();
    if (r) playAround({ taskId: meta.id, ...r });
  };
  for (const [name, id] of Object.entries(scopes)) {
    get(id).onclick = () => {
      scope = name;
      exportSummary();
    };
  }
  get('cancel').onclick = () => {
    get('alert').hidden = true;
    get('render').focus({ preventScroll: true });
  };
  get('confirm').onclick = runExport;
  icon(get('openFolder'), 'folder', '打开导出文件夹');
  get('openFolder').append(create('span', '已导出 · 打开文件夹', 'label'));
  get('openFolder').onclick = async () => {
    const target = exported;
    if (!target) return;
    get('openFolder').disabled = true;
    try {
      await request('spark_cut_reveal', { jobId: target.jobId, confirmOpen: true });
    } catch {
      report('文件夹没有打开，位置是 ' + target.path);
    } finally {
      get('openFolder').disabled = false;
    }
  };
  shots.persist(async (timeline, key = timelineKey) => {
    const taskId = meta.id,
      token = generation;
    if (!canEdit || !taskId) return;
    try {
      if (!key) throw Error();
      await request('spark_cut_timeline', { key, timeline: { taskId, ...timeline } });
      // Now the number of its shots is known, also for the list of kept shots.
      if (token === generation && meta.id === taskId && takeOf(taskId) && !takeOf(taskId).shotCount && wholeOf(taskId)) refresh();
    } catch {
      if (token === generation && meta.id === taskId) report('切点未保存到本机，下次打开可能需要重新识别。');
    }
  });
  shots.changed(() => {
    highlight();
    ratings();
    if (!get('tray').hidden) draw();
  });
  get('shots').addEventListener('click', () => {
    halt();
    compare = 0;
    draw();
  });
  function reset() {
    opinions.reset();
    rowNodes.clear();
    full.setAttribute('aria-busy', 'false');
    switching(null);
    generation++;
    readId++;
    playId++;
    clearTimeout(poll);
    halt();
    links.clear();
    job = waiting = playing = null;
    home = undefined;
    compare = 0;
    takes = [];
    catalog = [];
    lastRead = 0;
    editing = undefined;
    lastTab = 'keep';
    recent = [];
    others = [];
    board = filmState = saving = saved = dragging = undefined;
    gone = [];
    again.reset();
    timelineKey = undefined;
    items = [];
    revision = undefined;
    meta = {};
    tab = 'keep';
    canEdit = loading = writing = false;
    root.hidden = true;
    get('search').value = '';
    get('noteLine').hidden = true;
    exported = null;
    showTray(false);
    report('');
  }
  function open(result, connected, review) {
    if (meta === result && !root.hidden) return;
    const target = waiting;
    waiting = null;
    stepping = false;
    switching(null);
    timelineKey = undefined;
    opinions.reset();
    meta = result;
    canEdit = connected && !!meta.id;
    root.hidden = false;
    delete root.dataset.loading;
    if (!canEdit) opinions.restore(meta.id, {});
    full.hidden = !canEdit;
    get('ratings').hidden = !meta.id;
    compare = target?.compare ?? 0;
    if (takes.length && index() < 0) {
      takes = [];
      board = filmState = undefined;
    }
    if (!job) report(meta.id && !connected ? '此客户端仅支持本卡临时选片，无法跨版本或导出。' : '');
    shown = live = undefined;
    transport();
    volume();
    render();
    if (target?.item.shot) applyClip(target.item, target.continuous);
    else if (target) video.play()?.catch(() => {});
    refresh(review);
  }
  return { open, reset, preload, bind, screen };
}
