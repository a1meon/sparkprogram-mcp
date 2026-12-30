import { mountTrim } from './trim.mjs';
import { cutFinder, frameDistance } from './exact.mjs';

// These helpers are shared by the player and the local selection index.
export function clipLabel({ segmentName, paragraphId, version, shot, numbers }) {
  const prefix = segmentName || paragraphId || '未命名片段';
  return prefix + '-' + (version ?? 1) + '-' + (shot === 'whole' ? '整段' : String(numbers?.[shot - 1] ?? shot).padStart(2, '0'));
}

// Only continuous playback skips individual shots already covered by the whole take.
export function selectedClips(items) {
  const kept = items.filter((item) => item.decision === 'keep');
  const entire = new Set(kept.filter((item) => item.shot === 'whole').map((item) => item.taskId));
  return kept.filter((item) => item.shot === 'whole' || !entire.has(item.taskId));
}

// These self-contained functions are also embedded in the sandboxed player.
// Only two downsampled frames are retained, never sent to the MCP server.
export function detectCuts(onCut, onScore = () => {}) {
  let previous,
    before,
    previousTime,
    beforeTime,
    change = 0,
    noise = 0,
    candidate;
  return (frame, time) => {
    // Never compare the two sides of a seek or a loop.
    if (previous && time > previousTime && time - previousTime < 0.32) {
      const next = frameDistance(previous, frame);
      // A flash comes back to its original frame. Require the changed scene
      // to last, and the transition to stand out above ordinary motion.
      if (before && next < change * 0.8 && frameDistance(before, frame) > change * 0.65) {
        onScore(previousTime, change - next * 0.5, beforeTime);
        if (candidate) onCut(previousTime, beforeTime);
      }
      candidate = next > Math.max(0.115, noise * 2.5 + 0.035) && next > change * 1.45;
      noise = noise * 0.85 + Math.min(next, 0.18) * 0.15;
      change = next;
    } else {
      change = noise = 0;
      candidate = false;
    }
    before = previous;
    beforeTime = previousTime;
    previous = frame;
    previousTime = time;
  };
}

export function mountShots(video, root) {
  const get = (key) => root.querySelector(key);
  const marks = root.ownerDocument?.querySelector?.('#seekMarks');
  const whole = get('#whole'),
    list = get('#numbers'),
    split = get('#split'),
    merge = get('#merge'),
    back = get('#numbersBack'),
    on = get('#numbersOn'),
    hint = get('#hint');
  let starts = [],
    wanted = 0,
    selected = null,
    active = false,
    complete = false,
    restoring = false,
    interrupted = false,
    manual = false,
    exact = false,
    animation,
    scanner,
    resumeScan,
    interval,
    epoch = 0;
  const estimates = new Set();
  // A take that leaves shots out shows their numbers in the whole storyboard.
  let names;
  const name = (i) => String(names?.[i] ?? i + 1).padStart(2, '0');
  let saved,
    advance,
    slack = 0.001,
    onPersist = () => {},
    onChange = () => {};
  const duration = () => video.duration;
  const stamp = (s) => s.toFixed(3).replace(/\.?0+$/, '') + ' 秒';
  const end = () =>
    saved?.end ?? (selected === null ? undefined : starts[starts.indexOf(selected) + 1]) ?? duration();
  const range = () =>
    saved ?? (selected === null ? null : { shot: starts.indexOf(selected) + 1, start: selected, end: end() });
  const enabled = (i) => active && i < starts.length && (i + 1 < starts.length || complete);
  // The numbers stay in one row. Arrows appear only while some do not fit.
  function fit(show) {
    if (!back || !on) return;
    const arrows = back.hidden ? 0 : back.offsetWidth + on.offsetWidth + 4;
    const over = list.scrollWidth > list.clientWidth + arrows + 1;
    back.hidden = on.hidden = !over;
    if (!over) {
      list.scrollLeft = 0;
      delete list.dataset.more;
      return;
    }
    if (show) {
      const left = show.offsetLeft - 14,
        right = show.offsetLeft + show.offsetWidth + 14 - list.clientWidth;
      if (list.scrollLeft > left) list.scrollLeft = left;
      else if (list.scrollLeft < right) list.scrollLeft = right;
    }
    back.disabled = list.scrollLeft < 1;
    on.disabled = list.scrollLeft > list.scrollWidth - list.clientWidth - 1;
    list.dataset.more = [!back.disabled && 'back', !on.disabled && 'on'].filter(Boolean).join(' ');
  }
  function turn(way) {
    list.scrollLeft += way * Math.max(24, list.clientWidth - 40);
    fit();
  }
  if (back && on) {
    for (const [button, way] of [[back, -1], [on, 1]])
      button.onclick = (e) => {
        // Looking for a number does not stop what is playing.
        e?.stopPropagation?.();
        turn(way);
      };
    list.addEventListener?.('scroll', () => fit());
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => fit(shown)).observe(list);
  }
  let shown;
  function refresh() {
    if (marks) marks.hidden = starts.length < 2;
    whole.disabled = !active;
    whole.setAttribute('aria-pressed', String(selected === null));
    for (const [i, button] of Array.from(list.children).entries()) {
      button.disabled = !enabled(i);
      button.setAttribute('aria-pressed', String(saved ? saved.shot === i + 1 : starts[i] === selected));
      const range = button.disabled
        ? hint.textContent || '正在识别切点'
        : stamp(starts[i]) + ' – ' + stamp(starts[i + 1] ?? duration());
      if (button.textContent !== name(i)) button.textContent = name(i);
      button.title = '镜头 ' + name(i) + (names ? ' · 本版第 ' + (i + 1) + ' 镜' : '') + ' · ' + range;
      button.setAttribute('aria-label', button.title);
    }
    merge.hidden = !!saved || !!wanted || !(selected > 0);
    split.disabled = !active || restoring;
    split.hidden = wanted === 1;
    split.title = starts.length > 1 ? '逐帧调整切点' : '手动添加切点';
    split.setAttribute('aria-label', split.title);
    onChange(range());
    // Follow the selection, but leave the row alone while the user turns it.
    const now = Array.from(list.children).find((b) => b.getAttribute?.('aria-pressed') === 'true');
    fit(now === shown ? undefined : now);
    shown = now;
  }
  function render() {
    if (marks)
      marks.replaceChildren(
        ...starts.slice(1).map((t) => {
          const tick = root.ownerDocument.createElement('span');
          tick.style.left = (100 * t) / duration() + '%';
          return tick;
        }),
      );
    const n = wanted || starts.length;
    if (n !== list.children.length) {
      list.replaceChildren(
        ...Array.from({ length: n }, (_, i) => {
          const button = root.ownerDocument.createElement('button');
          button.type = 'button';
          button.textContent = name(i);
          button.addEventListener('click', () => {
            if (enabled(i)) choose(starts[i]);
          });
          return button;
        }),
      );
      if (n > 7) list.dataset.many = '';
      else delete list.dataset.many;
    }
    refresh();
  }
  function play() {
    video.play()?.catch(() => {});
  }
  function choose(start, clip, next) {
    saved = clip;
    advance = next;
    selected = start;
    video.loop = start === null && !next;
    // The next shot of the same film may already be running into view. Let it
    // play on instead of seeking to the frame that is about to appear.
    const flowing = next && start > 0 && !video.paused && Math.abs(video.currentTime - start) < 0.06;
    const placed = next && Math.abs(video.currentTime - (start ?? 0)) < 0.02;
    slack = flowing || placed ? 0.07 : 0.001;
    if (!flowing && !placed && video.currentTime !== (start ?? 0)) video.currentTime = start ?? 0;
    refresh();
    play();
    schedule();
  }
  function cue({ shot, start, end }, next) {
    if (
      !active ||
      !Number.isFinite(start) ||
      !Number.isFinite(end) ||
      start < 0 ||
      end <= start ||
      start >= duration() ||
      end > duration() + 0.1
    )
      return false;
    if (shot === 'whole') {
      if (start !== 0 || Math.abs(end - duration()) > 0.1) return false;
      choose(null, undefined, next);
    } else choose(start, { shot, start, end: Math.min(end, duration()) }, next);
    return true;
  }
  // Seeking inside the chosen shot keeps it. Anywhere else returns to the film.
  function seek(time) {
    const leave = active && selected !== null && (time < selected || time >= end() - 0.015);
    if (leave) {
      selected = null;
      saved = advance = undefined;
      video.loop = true;
    }
    video.currentTime = time;
    if (leave) refresh();
    return leave;
  }
  function advanceOnce() {
    const next = advance;
    advance = undefined;
    if (!next.flows?.()) video.pause?.();
    selected = null;
    saved = undefined;
    refresh();
    next();
  }
  function guard() {
    if (trim?.isEditing()) return;
    if (!active || selected === null) return;
    const now = video.currentTime;
    // The clock runs up to one frame behind the picture. Leave a frame early,
    // or the first frame of the next shot flashes by. A film that simply plays
    // on into the next shot needs no margin.
    const lead = video.paused || advance?.flows?.() ? 0.015 : 0.045;
    if (advance && now >= end() - lead) return advanceOnce();
    if (now < selected - slack || now >= end() - (video.paused ? 0 : lead)) video.currentTime = selected;
  }
  function schedule() {
    if (
      !active ||
      selected === null ||
      video.paused ||
      animation != null ||
      typeof requestAnimationFrame !== 'function'
    )
      return;
    const current = epoch;
    animation = requestAnimationFrame(() => {
      if (current !== epoch) return;
      animation = null;
      guard();
      schedule();
    });
  }
  function insert(time, gap = 0.26) {
    if (
      !Number.isFinite(time) ||
      time < gap ||
      time > duration() - gap ||
      starts.length >= (wanted || 120) ||
      starts.some((t) => Math.abs(time - t) < gap)
    )
      return false;
    starts.push(time);
    starts.sort((a, b) => a - b);
    return true;
  }
  function release() {
    if (interval != null) clearInterval(interval);
    interval = resumeScan = null;
    interrupted = false;
    if (scanner) {
      const s = scanner;
      scanner = null;
      s.onended = s.onerror = s.onseeked = null;
      s.pause();
      s.removeAttribute('src');
      s.load();
    }
  }
  // Fill missing transitions only at the end. Prefer weaker visual changes,
  // then interpolate in the largest unresolved interval. Mark both as estimates.
  function finish(candidates = [], noAccess = false, persist = false) {
    release();
    const missing = wanted - starts.length;
    if (noAccess && (missing > 0 || (!wanted && starts.length === 1 && !manual))) {
      hint.setAttribute('aria-live', 'polite');
      hint.textContent = '手动切分';
      render();
      return;
    }
    if (missing > 0) {
      const gap = Math.min(0.28, (duration() / wanted) * 0.45);
      for (const { time } of candidates.sort((a, b) => b.score - a.score)) {
        if (starts.length >= wanted) break;
        if (insert(time, gap)) estimates.add(time);
      }
      while (starts.length < wanted) {
        const edges = [...starts, duration()];
        let best = 0;
        for (let i = 1; i < starts.length; i++)
          if (edges[i + 1] - edges[i] > edges[best + 1] - edges[best]) best = i;
        const at = (edges[best] + edges[best + 1]) / 2;
        if (!insert(at, gap)) break;
        estimates.add(at);
      }
    }
    complete = true;
    if (persist && (!wanted || starts.length === wanted)) {
      store();
    }
    hint.setAttribute('aria-live', 'polite');
    hint.textContent = noAccess && !manual && !wanted ? '可手动切分' : '';
    render();
  }
  const store = (key) =>
    onPersist(
      {
        duration: duration(),
        shotStarts: starts.slice(),
        estimates: [...estimates],
        manual,
        ...(exact && !manual ? { exact } : {}),
      },
      ...(key ? [key] : []),
    );
  // Planned times and older records can be off by some frames, so a shot would
  // begin or end with a flash of its neighbour. Correct them once per film.
  async function sharpen(reach, back) {
    const doc = root.ownerDocument;
    const film = doc?.createElement('video');
    if (!film?.load || starts.length < 2) return;
    const current = epoch;
    const stale = () => current !== epoch || manual || !!scanner || trim?.isEditing();
    film.hidden = true;
    try {
      film.muted = true;
      film.preload = 'auto';
      film.crossOrigin = 'anonymous';
      await new Promise((resolve, reject) => {
        film.onloadeddata = resolve;
        film.onerror = reject;
        setTimeout(reject, 20000);
        film.src = video.currentSrc || video.src;
      });
      const finder = cutFinder(film, doc);
      const found = starts.slice();
      for (let i = 1; i < found.length; i++) {
        if (stale()) return;
        const from = Math.max(found[i - 1] + 0.1, found[i] - reach);
        const to = Math.min((found[i + 1] ?? duration()) - 0.1, found[i] + back);
        if (to > from) found[i] = (await finder.find(from, to)) ?? found[i];
      }
      if (stale()) return;
      const chosen = starts.indexOf(selected);
      for (const t of [...estimates]) {
        estimates.delete(t);
        estimates.add(found[starts.indexOf(t)]);
      }
      starts = found;
      if (chosen >= 0) selected = starts[chosen];
      exact = true;
      store();
      render();
    } catch {
      // The planned times stay usable.
    } finally {
      film.onloadeddata = film.onerror = film.onseeked = null;
      film.removeAttribute('src');
      film.load();
    }
  }
  function scan() {
    // Start only after the visible player has its first frame. The isolated
    // muted decoder never seeks the viewer's video and never writes a file.
    if (!video.src || !root.ownerDocument) {
      finish([], true);
      return;
    }
    hint.textContent = '识别中';
    hint.setAttribute('aria-live', 'off');
    const candidates = [],
      cuts = new Map();
    const s = root.ownerDocument.createElement('video');
    if (!s) {
      finish([], true);
      return;
    }
    scanner = s;
    const scanning = () => scanner === s && !interrupted;
    const fallback = () => {
      if (scanning()) finish(candidates, true);
    };
    try {
      const canvas = root.ownerDocument.createElement('canvas');
      canvas.width = 40;
      canvas.height = 24;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return fallback();
      const sample = detectCuts(
        (time, from) => {
          if (!insert(time)) return;
          cuts.set(time, from);
          render();
        },
        (time, score, from) => {
          if (score > 0.03) candidates.push({ time, score, from });
        },
      );
      let last = -1,
        unchanged = 0,
        stepping = false,
        percent = -1;
      let settled = false,
        refining = false;
      const settle = () => {
        settled = true;
        if (scanning()) finish(candidates, false, true);
      };
      // Every cut is known to one sample. Find its first frame before saving.
      const done = async () => {
        if (!scanning() || refining) return;
        refining = true;
        clearInterval(interval);
        s.onended = null;
        s.pause();
        const finder = cutFinder(s, root.ownerDocument);
        const chosen = new Set(starts);
        const spare = candidates
          .filter((c) => !chosen.has(c.time))
          .sort((a, b) => b.score - a.score)
          .slice(0, Math.max(0, wanted - starts.length));
        try {
          for (const [time, from] of cuts) {
            const n = starts.indexOf(time);
            const at = n > 0 ? await finder.first(from, time, starts[n - 1] + 0.08) : time;
            if (scanner !== s) return;
            const i = starts.indexOf(time);
            if (i > 0) {
              // A shot that is already chosen moves with its cut.
              if (selected === starts[i]) selected = at;
              starts[i] = at;
            }
          }
          for (const c of spare) {
            c.time = await finder.narrow(c.from, c.time);
            if (scanner !== s) return;
          }
          exact = true;
        } catch {
          if (scanner !== s) return;
        }
        settle();
      };
      const readFrame = () => {
        if (!scanning() || s.readyState < 2 || s.seeking || s.currentTime - last < 0.015) return;
        // A throttled timer can skip whole shots at 4x. Rewind this
        // decoder to the last sampled area instead of comparing a large gap.
        if (!stepping && s.currentTime - Math.max(0, last) >= 0.32) return seekInstead();
        unchanged = 0;
        last = s.currentTime;
        try {
          ctx.drawImage(s, 0, 0, 40, 24);
          sample(ctx.getImageData(0, 0, 40, 24).data, last);
          const progress = Math.min(99, Math.floor((100 * last) / duration()));
          if (percent !== progress) {
            percent = progress;
            hint.textContent = '识别 ' + percent + '%';
          }
          if (stepping) {
            if (last >= duration() - 0.035) return done();
            s.currentTime = Math.min(duration() - 0.005, last + 0.1);
          }
        } catch {
          fallback();
        }
      };
      // Some embedded clients allow decoding but block autoplay or suspend
      // detached media. Keep sampling this decoder, one completed seek at a time.
      const seekInstead = () => {
        if (!scanning() || stepping) return;
        stepping = true;
        unchanged = 0;
        s.pause();
        s.onseeked = readFrame;
        try {
          if (last < 0) {
            if (s.currentTime >= 0.32) s.currentTime = 0;
            else readFrame();
          } else if (last >= duration() - 0.035) done();
          else s.currentTime = Math.min(duration() - 0.005, last + 0.1);
        } catch {
          fallback();
        }
      };
      s.muted = true;
      s.playsInline = true;
      s.preload = 'auto';
      s.crossOrigin = 'anonymous';
      s.onerror = fallback;
      s.onended = () => {
        if (!scanning()) return;
        // A backgrounded card can receive 'ended' before its first timer tick.
        // Never save a synthetic timeline just because the stream ended.
        if (last < 0 || duration() - last >= 0.32) return seekInstead();
        done();
      };
      s.src = video.currentSrc || video.src;
      interval = setInterval(() => {
        if (!scanning()) return;
        readFrame();
        if (++unchanged > (stepping ? 130 : 60)) {
          if (stepping) fallback();
          else seekInstead();
        }
      }, 16);
      resumeScan = () => {
        interrupted = false;
        if (settled) return settle();
        if (refining) return;
        unchanged = 0;
        if (s.error) return fallback();
        if (stepping) return readFrame();
        if (s.ended) return s.onended();
        try {
          s.playbackRate = 4;
          s.play()?.catch(seekInstead);
        } catch {
          seekInstead();
        }
      };
      resumeScan();
    } catch {
      fallback();
    }
  }
  whole.addEventListener('click', () => choose(null));
  function commitCut(t, index) {
    if (index && !(t >= starts[index - 1] + 0.08 && t <= (starts[index + 1] ?? duration()) - 0.08))
      return false;
    const old = starts.slice();
    if (index) starts.splice(index, 1);
    if (!insert(t, 0.079999)) {
      starts = old;
      hint.textContent = '切点太近';
      return false;
    }
    for (const estimate of estimates) if (!starts.includes(estimate)) estimates.delete(estimate);
    saved = advance = undefined;
    selected = null;
    manual = true;
    if (interrupted && wanted > starts.length) {
      render();
      resumeScan();
    } else finish([], !complete, true);
    return true;
  }
  const trim = mountTrim(root.ownerDocument, commitCut, () => {
    if (interrupted) resumeScan();
  });
  split.addEventListener('click', () => {
    if (!trim || restoring || !active) return;
    interrupted = !!scanner;
    if (interrupted) scanner.pause();
    trim.open(video, starts, wanted);
  });
  merge.addEventListener('click', () => {
    if (wanted || !(selected > 0)) return;
    starts = starts.filter((t) => t !== selected);
    estimates.delete(selected);
    manual = true;
    saved = advance = undefined;
    selected = null;
    video.loop = true;
    finish([], false, true);
  });
  function bind(track) {
    video = track;
    const on = (event, handler) =>
      track.addEventListener(event, () => {
        if (video === track) handler();
      });
    on('play', schedule);
    on('timeupdate', guard);
    on('seeking', guard);
    on('seeked', schedule);
    on('ended', () => {
      if (trim?.isEditing()) return;
      if (active && advance) return advanceOnce();
      if (active && selected !== null) {
        video.currentTime = selected;
        play();
      }
    });
  }
  bind(video);
  function reset() {
    trim?.reset();
    epoch++;
    saved = advance = undefined;
    release();
    if (animation != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(animation);
    animation = null;
    active = complete = manual = restoring = interrupted = exact = false;
    names = undefined;
    marks?.replaceChildren();
    selected = null;
    starts = [];
    estimates.clear();
    wanted = 0;
    root.hidden = true;
    video.loop = true;
    hint.textContent = '';
    list.replaceChildren();
  }
  function prepare(count) {
    wanted = Number.isInteger(count) && count >= 1 && count <= 120 ? count : 0;
    if (wanted) {
      root.hidden = false;
      render();
    }
  }
  function open(timeline, count, review) {
    if (active || !Number.isFinite(duration()) || duration() <= 0) return;
    prepare(count);
    active = true;
    starts = [0];
    root.hidden = false;
    const current = epoch;
    const valid = (times, cached = false) =>
      Array.isArray(times) &&
      times.length >= (cached ? 1 : 2) &&
      times.length <= 120 &&
      (!wanted || times.length === wanted) &&
      times[0] === 0 &&
      times.every(
        (t, i) =>
          Number.isFinite(t) &&
          t < duration() &&
          (!i || (cached ? t > times[i - 1] : t - times[i - 1] >= 0.08)),
      );
    function resolve(snapshot) {
      if (current !== epoch || !active) return;
      restoring = false;
      const prior = snapshot?.timeline;
      const timed = valid(timeline);
      if (
        prior &&
        Math.abs(prior.duration - duration()) < 0.1 &&
        valid(prior.shotStarts, true) &&
        (!timed || ((prior.manual || prior.exact) && prior.shotStarts.length === timeline.length))
      ) {
        starts = prior.shotStarts.slice();
        manual = prior.manual;
        for (const t of prior.estimates) if (starts.includes(t)) estimates.add(t);
        exact = !!prior.exact;
        finish();
        if (!manual && !exact) sharpen(0.14, 0.03);
        return;
      }
      if (timed) starts = timeline.slice();
      if (timed || wanted === 1) {
        const unchanged =
          prior &&
          Math.abs(prior.duration - duration()) < 0.1 &&
          !prior.estimates.length &&
          prior.shotStarts.length === starts.length &&
          starts.every((t, i) => prior.shotStarts[i] === t);
        if (!unchanged && snapshot?.timelineKey)
          onPersist(
            { duration: duration(), shotStarts: starts.slice(), estimates: [], manual: false },
            snapshot.timelineKey,
          );
        finish();
        if (timed) sharpen(0.5, 0.5);
        return;
      }
      render();
      scan();
    }
    if (!review) return resolve();
    restoring = true;
    hint.textContent = '读取切点';
    render();
    review.then(resolve, () => resolve());
  }
  return {
    bind,
    prepare,
    reset,
    open,
    range,
    cue,
    seek,
    labels(list) {
      if (String(names) === String(list)) return;
      names = list;
      refresh();
    },
    // The clip that is playing ends at this time after all.
    retime(time) {
      if (saved && time > saved.start) saved = { ...saved, end: time };
    },
    // One-based shot at a time, or 0 while the film has no known cuts.
    at: (t) => (starts.length < 2 ? 0 : starts.filter((start) => start <= t + 0.001).length),
    chooseWhole: () => choose(null),
    persist(fn) {
      onPersist = fn;
    },
    changed(fn) {
      onChange = fn;
    },
  };
}
