// These two self-contained functions are also embedded in the sandboxed player.
// Only two downsampled frames are retained, never sent to the MCP server.
export function detectCuts(onCut, onScore = () => {}) {
  let previous,
    before,
    previousTime,
    change = 0,
    noise = 0,
    candidate;
  function distance(a, b) {
    let diff = 0;
    const histogram = new Int16Array(64);
    const bin = (p, i) => (p[i] >> 6) * 16 + (p[i + 1] >> 6) * 4 + (p[i + 2] >> 6);
    for (let i = 0; i < a.length; i += 4) {
      diff += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
      histogram[bin(a, i)]++;
      histogram[bin(b, i)]--;
    }
    const pixels = a.length / 4;
    const spatial = diff / (pixels * 3 * 255);
    const colors = histogram.reduce((sum, n) => sum + Math.abs(n), 0) / (2 * pixels);
    return spatial * 0.72 + Math.min(spatial, colors) * 0.28;
  }
  return (frame, time) => {
    // Never compare the two sides of a seek or a loop.
    if (previous && time > previousTime && time - previousTime < 0.32) {
      const next = distance(previous, frame);
      // A flash comes back to its original frame. Require the changed scene
      // to last, and the transition to stand out above ordinary motion.
      if (before && next < change * 0.8 && distance(before, frame) > change * 0.65) {
        onScore(previousTime, change - next * 0.5);
        if (candidate) onCut(previousTime);
      }
      candidate = next > Math.max(0.115, noise * 2.5 + 0.035) && next > change * 1.45;
      noise = noise * 0.85 + Math.min(next, 0.18) * 0.15;
      change = next;
    } else {
      change = noise = 0;
      candidate = false;
    }
    before = previous;
    previous = frame;
    previousTime = time;
  };
}

export function mountShots(video, root) {
  const get = (key) => root.querySelector(key);
  const whole = get('#whole'),
    list = get('#numbers'),
    split = get('#split'),
    merge = get('#merge'),
    hint = get('#hint');
  let starts = [],
    wanted = 0,
    selected = null,
    active = false,
    complete = false,
    animation,
    scanner,
    interval,
    epoch = 0;
  const estimates = new Set();
  let saved,
    advance,
    onChange = () => {};
  const duration = () => video.duration;
  const stamp = (s) => s.toFixed(2).replace(/\.?0+$/, '') + ' 秒';
  const end = () => saved?.end ?? starts[starts.indexOf(selected) + 1] ?? duration();
  const range = () =>
    saved ?? (selected === null ? null : { shot: starts.indexOf(selected) + 1, start: selected, end: end() });
  const enabled = (i) => active && i < starts.length && (i + 1 < starts.length || complete);
  function refresh() {
    whole.disabled = !active;
    whole.setAttribute('aria-pressed', String(selected === null));
    for (const [i, button] of Array.from(list.children).entries()) {
      button.disabled = !enabled(i);
      button.setAttribute('aria-pressed', String(saved ? saved.shot === i + 1 : starts[i] === selected));
      const range = button.disabled
        ? '正在识别切点'
        : stamp(starts[i]) + ' – ' + stamp(starts[i + 1] ?? duration());
      const inferred = estimates.has(starts[i]) || estimates.has(starts[i + 1]);
      button.title = '镜头 ' + button.textContent + ' · ' + range + (inferred ? '（估算）' : '');
      button.setAttribute('aria-label', button.title);
    }
    merge.hidden = !!saved || !!wanted || !(selected > 0);
    split.disabled = !active || (!wanted && starts.length >= 120);
    split.hidden = wanted === 1;
    split.title = wanted && starts.length >= wanted ? '将最近的切点移到当前位置' : '在当前位置切分镜头';
    split.setAttribute('aria-label', split.title);
    onChange(range());
  }
  function render() {
    const n = wanted || starts.length;
    if (n !== list.children.length) {
      list.replaceChildren(
        ...Array.from({ length: n }, (_, i) => {
          const button = root.ownerDocument.createElement('button');
          button.type = 'button';
          button.textContent = String(i + 1).padStart(2, '0');
          button.addEventListener('click', () => {
            if (enabled(i)) choose(starts[i]);
          });
          return button;
        }),
      );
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
    video.loop = start === null;
    video.currentTime = start ?? 0;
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
    choose(start, { shot, start, end: Math.min(end, duration()) }, next);
    return true;
  }
  function advanceOnce() {
    const next = advance;
    advance = undefined;
    video.pause?.();
    selected = null;
    saved = undefined;
    next();
  }
  function guard() {
    if (!active || selected === null) return;
    const now = video.currentTime;
    if (advance && now >= end() - 0.015) return advanceOnce();
    if (now < selected - 0.001 || now >= end() - (video.paused ? 0 : 0.015)) video.currentTime = selected;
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
    interval = null;
    if (scanner) {
      const s = scanner;
      scanner = null;
      s.onended = s.onerror = null;
      s.pause();
      s.removeAttribute('src');
      s.load();
    }
  }
  // Fill missing transitions only at the end. Prefer weaker visual changes,
  // then interpolate in the largest unresolved interval. Mark both as estimates.
  function finish(candidates = [], noAccess = false) {
    release();
    const missing = wanted - starts.length;
    if (noAccess && missing > 0) {
      hint.textContent = '请手动切分';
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
    hint.textContent = estimates.size ? '切点估算' : noAccess ? '可手动切分' : '';
    render();
  }
  function scan() {
    // Start only after the visible player has its first frame. The isolated
    // muted decoder never seeks the viewer's video and never writes a file.
    if (!video.src || !root.ownerDocument) {
      finish([], true);
      return;
    }
    const candidates = [];
    const s = root.ownerDocument.createElement('video');
    if (!s) {
      finish([], true);
      return;
    }
    scanner = s;
    const fallback = () => {
      if (scanner === s) finish(candidates, true);
    };
    try {
      const canvas = root.ownerDocument.createElement('canvas');
      canvas.width = 40;
      canvas.height = 24;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return fallback();
      const sample = detectCuts(
        (time) => {
          if (insert(time)) render();
        },
        (time, score) => {
          if (score > 0.03) candidates.push({ time, score });
        },
      );
      let last = -1,
        unchanged = 0;
      s.muted = true;
      s.playsInline = true;
      s.crossOrigin = 'anonymous';
      s.onerror = fallback;
      s.onended = () => {
        if (scanner === s) finish(candidates);
      };
      s.src = video.currentSrc || video.src;
      s.playbackRate = 4;
      interval = setInterval(() => {
        if (scanner !== s) return;
        if (s.readyState < 2 || s.currentTime - last < 0.015) {
          if (++unchanged > 500) fallback();
          return;
        }
        unchanged = 0;
        last = s.currentTime;
        try {
          ctx.drawImage(s, 0, 0, 40, 24);
          sample(ctx.getImageData(0, 0, 40, 24).data, last);
        } catch {
          fallback();
        }
      }, 16);
      s.play()?.catch(fallback);
    } catch {
      fallback();
    }
  }
  whole.addEventListener('click', () => choose(null));
  split.addEventListener('click', () => {
    const t = video.currentTime;
    const old = starts.slice();
    if (wanted && starts.length >= wanted && wanted > 1) {
      const nearest = starts.slice(1).reduce((a, b) => (Math.abs(a - t) < Math.abs(b - t) ? a : b));
      starts = starts.filter((s) => s !== nearest);
    }
    if (!insert(t, 0.08)) {
      starts = old;
      hint.textContent = '请移到镜头中间';
      return;
    }
    for (const estimate of estimates) if (!starts.includes(estimate)) estimates.delete(estimate);
    saved = advance = undefined;
    selected = null;
    video.loop = true;
    if (!scanner || !wanted) finish([], !complete);
    else render();
  });
  merge.addEventListener('click', () => {
    if (wanted || !(selected > 0)) return;
    starts = starts.filter((t) => t !== selected);
    saved = advance = undefined;
    selected = null;
    video.loop = true;
    finish();
  });
  video.addEventListener('play', schedule);
  video.addEventListener('timeupdate', guard);
  video.addEventListener('seeking', guard);
  video.addEventListener('seeked', schedule);
  video.addEventListener('ended', () => {
    if (active && selected !== null) {
      if (advance) return advanceOnce();
      video.currentTime = selected;
      play();
    }
  });
  function reset() {
    epoch++;
    saved = advance = undefined;
    release();
    if (animation != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(animation);
    animation = null;
    active = complete = false;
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
  function open(timeline, count) {
    if (active || !Number.isFinite(duration()) || duration() <= 0) return;
    prepare(count);
    active = true;
    starts = [0];
    root.hidden = false;
    const valid =
      Array.isArray(timeline) &&
      timeline.length > 1 &&
      timeline.length <= 120 &&
      (!wanted || timeline.length === wanted) &&
      timeline[0] === 0 &&
      timeline.every(
        (t, i) => Number.isFinite(t) && t < duration() && (i === 0 || t - timeline[i - 1] >= 0.08),
      );
    if (valid) starts = timeline.slice();
    if (valid || wanted === 1) {
      finish();
      return;
    }
    hint.textContent = '识别中';
    render();
    scan();
  }
  return {
    prepare,
    reset,
    open,
    range,
    cue,
    chooseWhole: () => choose(null),
    changed(fn) {
      onChange = fn;
    },
  };
}
