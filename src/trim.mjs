// The edit is provisional. Only Apply changes starts or persists the timeline.
export function mountTrim(doc, commit, onCancel) {
  const el = (id) => doc?.querySelector?.('#' + id);
  const bar = el('trim');
  if (!bar) return;
  const edge = el('cutEdge'),
    clock = el('cutTime'),
    rail = el('cutDrag'),
    markers = el('cutMarkers'),
    accept = el('acceptCut');
  const before = el('framePrev'),
    after = el('frameNext'),
    preview = el('previewCut');
  const pad = (n) => String(n).padStart(2, '0');
  let edit;
  function controls() {
    const e = edit;
    if (!e) return;
    before.textContent = e.frames ? '−1 帧' : '−10 ms';
    after.textContent = e.frames ? '+1 帧' : '+10 ms';
    for (const b of [before, after, preview, accept]) b.disabled = e.busy || !e.valid;
    for (const b of [clock, edge, rail, ...markers.children]) b.disabled = e.busy;
    bar.setAttribute('aria-busy', String(e.busy));
    clock.setAttribute('aria-invalid', String(!e.valid));
  }
  function progress(t) {
    rail.value = String(t);
    rail.style.setProperty('--fill', (100 * t) / edit.video.duration + '%');
    rail.setAttribute('aria-valuetext', t.toFixed(3) + ' 秒');
  }
  function position(t, typing = false) {
    const e = edit;
    if (!e) return;
    e.preview = false;
    e.video.pause();
    e.valid =
      Number.isFinite(t) &&
      t >= e.lo &&
      t <= e.hi &&
      (e.index !== 0 || e.starts.every((start) => Math.abs(t - start) >= 0.079999));
    clock.title = e.valid ? '切点秒数，精确到毫秒' : '请与相邻切点至少相隔 80 毫秒';
    if (!typing) clock.value = t.toFixed(3);
    // Scrub the whole film, but only let Apply move the selected boundary
    // within its neighbours. An invalid numeric entry leaves the picture alone.
    if (e.valid || (!typing && Number.isFinite(t) && t >= 0 && t <= e.video.duration)) {
      e.time = t;
      progress(t);
      e.video.currentTime = t;
    }
    controls();
  }
  function pick(initial = false) {
    const e = edit;
    const i = Number(edge.value);
    e.index = i;
    e.lo = i ? e.starts[i - 1] + 0.08 : 0.08;
    e.hi = (i ? (e.starts[i + 1] ?? e.video.duration) : e.video.duration) - 0.08;
    for (const [j, marker] of Array.from(markers.children).entries())
      marker.setAttribute('aria-pressed', String(i === j + 1));
    const near = initial && (!i || Math.abs(e.original - e.starts[i]) <= 0.8);
    position(near ? Math.min(e.hi, Math.max(e.lo, e.original)) : (e.starts[i] ?? e.original));
  }
  function open(video, starts, wanted) {
    if (edit) return;
    edit = {
      video,
      starts: starts.slice(),
      original: video.currentTime,
      playing: !video.paused,
      loop: video.loop,
      busy: false,
      frames: typeof video.requestVideoFrameCallback === 'function',
    };
    video.pause();
    video.loop = false;
    rail.min = '0';
    rail.max = String(video.duration);
    el('cutDuration').textContent = '/ ' + video.duration.toFixed(3) + ' 秒';
    const options = [],
      ticks = [];
    let nearest = 0;
    for (let i = 1; i < starts.length; i++) {
      if (!nearest || Math.abs(starts[i] - edit.original) < Math.abs(starts[nearest] - edit.original))
        nearest = i;
      const option = doc.createElement('option');
      option.textContent = pad(i) + ' → ' + pad(i + 1);
      option.value = String(i);
      options.push(option);
      const tick = doc.createElement('button');
      tick.type = 'button';
      tick.style.left = (100 * starts[i]) / video.duration + '%';
      tick.title = option.textContent + ' · ' + starts[i].toFixed(3) + ' 秒';
      tick.setAttribute('aria-label', tick.title);
      tick.addEventListener('click', () => {
        if (!edit || edit.busy) return;
        edge.value = String(i);
        pick();
      });
      ticks.push(tick);
    }
    markers.replaceChildren(...ticks);
    if (starts.length < (wanted || 120)) {
      const option = doc.createElement('option');
      option.textContent = '新切点';
      option.value = '0';
      options.push(option);
      if (wanted || !nearest || Math.abs(starts[nearest] - edit.original) > 0.3) nearest = 0;
    }
    edge.replaceChildren(...options);
    edge.value = String(nearest);
    bar.hidden = false;
    el('tray').inert = true;
    pick(true);
    bar.focus({ preventScroll: true });
  }
  function dismiss(cancel = false) {
    const e = edit;
    if (!e) return;
    edit = null;
    e.stop?.();
    bar.hidden = true;
    el('tray').inert = false;
    e.video.pause();
    e.video.loop = e.loop;
    if (cancel) {
      e.video.currentTime = e.original;
      if (e.playing) e.video.play()?.catch(() => {});
      onCancel?.();
    }
  }
  // Ask the decoder for the actual presentation timestamp at a seek position.
  // A paused/hidden client may not deliver frames. In that case expose milliseconds.
  function probe(e, time) {
    return new Promise((resolve, reject) => {
      if (edit !== e) return reject();
      const v = e.video;
      const timer = setTimeout(() => e.stop?.(), 450);
      const token = v.requestVideoFrameCallback((_, frame) => {
        clearTimeout(timer);
        e.stop = null;
        if (edit !== e || !Number.isFinite(frame.mediaTime)) reject();
        else resolve(frame.mediaTime);
      });
      e.stop = () => {
        clearTimeout(timer);
        v.cancelVideoFrameCallback?.(token);
        reject();
      };
      v.currentTime = Math.min(v.duration - 0.001, Math.max(0, time));
    });
  }
  async function step(direction, fine = false) {
    const e = edit;
    if (!e || !e.valid || e.busy) return;
    e.preview = false;
    e.video.pause();
    const clamp = (t) => Math.max(e.lo, Math.min(e.hi, t));
    const millis = () => position(clamp(Math.round(e.time * 1000 + direction * 10) / 1000));
    if (fine || !e.frames) return millis();
    e.busy = true;
    controls();
    try {
      const origin = e.frame === e.time ? e.frame : await probe(e, e.time);
      let next = origin;
      // Probe across the edge, then walk back by actual frame starts in
      // case a variable-rate clip advanced more than one frame.
      if (direction < 0) next = await probe(e, origin - 0.001);
      else {
        for (const dt of [0.045, 0.09, 0.18, 0.36, 0.72]) {
          next = await probe(e, origin + dt);
          if (next > origin + 0.0001) break;
        }
        for (let i = 0; i < 12 && next > origin; i++) {
          const prior = await probe(e, next - 0.001);
          if (prior <= origin + 0.0001 || prior >= next) break;
          next = prior;
        }
      }
      if ((next - origin) * direction <= 0) throw Error();
      if (edit === e) {
        e.frame = next;
        position(clamp(next));
      }
    } catch {
      if (edit === e) {
        e.frames = false;
        millis();
      }
    } finally {
      if (edit === e) {
        e.busy = false;
        controls();
      }
    }
  }
  before.onclick = () => step(-1);
  after.onclick = () => step(1);
  rail.oninput = () => position(Number(rail.value));
  clock.oninput = () => position(clock.value === '' ? NaN : Number(clock.value), true);
  edge.onchange = () => pick();
  el('cancelCut').onclick = () => dismiss(true);
  accept.onclick = () => {
    if (!edit || edit.busy || !edit.valid) return;
    const { time, index } = edit;
    if (commit(time, index)) {
      const movie = edit.video;
      dismiss();
      movie.loop = true;
      movie.currentTime = time;
      el('whole').focus({ preventScroll: true });
    }
  };
  preview.onclick = () => {
    if (!edit || edit.busy) return;
    const e = edit;
    e.preview = true;
    e.video.currentTime = Math.max(0, e.time - 0.45);
    e.video.play()?.catch(() => {
      if (edit === e) position(e.time);
    });
  };
  bar.onkeydown = (event) => {
    if (event.isComposing || !edit) return;
    if (event.key === 'Escape') dismiss(true);
    else if (event.key === 'Enter' && (event.target === clock || event.target === bar)) accept.click();
    else if (
      event.target !== clock &&
      event.target !== edge &&
      (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
    )
      step(event.key === 'ArrowLeft' ? -1 : 1, event.shiftKey);
    else return;
    event.preventDefault();
  };
  return {
    open,
    reset: () => dismiss(),
    watch() {
      if (!edit) return false;
      if (edit.preview && (edit.video.ended || edit.video.currentTime >= edit.time + 0.45))
        position(edit.time);
      else if (edit.preview) progress(edit.video.currentTime);
      return true;
    },
  };
}
