// These self-contained functions are embedded in the sandboxed player.
// How different two small RGBA frames are, from 0 to 1.
export function frameDistance(a, b) {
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

// Sampling a film while it plays sees a cut one or two frames late. That is
// enough to flash the next shot. Seek an isolated decoder to find the frame.
export function cutFinder(film, doc) {
  const canvas = doc.createElement('canvas');
  canvas.width = 40;
  canvas.height = 24;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const grab = (time) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(reject, 5000);
      film.onseeked = () => {
        clearTimeout(timer);
        try {
          ctx.drawImage(film, 0, 0, 40, 24);
          resolve(ctx.getImageData(0, 0, 40, 24).data);
        } catch (error) {
          reject(error);
        }
      };
      film.currentTime = time;
    });
  // `from` still shows the old shot and `to` the new one.
  async function narrow(from, to, before, after) {
    before ??= await grab(from);
    after ??= await grab(to);
    while (to - from > 0.01) {
      const middle = (from + to) / 2;
      const frame = await grab(middle);
      if (frameDistance(before, frame) <= frameDistance(frame, after)) from = middle;
      else to = middle;
    }
    return to;
  }
  // The first frame after a clear cut that playback noticed by `to`. On a busy
  // computer the picture lags behind the clock, so `from` may be late as well.
  // Go back, not past `floor`, until the old shot is really seen.
  async function first(from, to, floor = 0) {
    const after = await grab(to);
    let [start, end, before] = [from, to, await grab(from)];
    for (let n = 0; n < 5 && frameDistance(before, after) < 0.115 && start > floor; n++) {
      end = start;
      start = Math.max(floor, start - 0.12);
      before = await grab(start);
    }
    return frameDistance(before, after) < 0.115 ? narrow(from, to) : narrow(start, end, before, after);
  }
  // The one clear cut between two times, or undefined.
  async function find(from, to) {
    const steps = Math.max(1, Math.ceil((to - from) / 0.08));
    const times = Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);
    const frames = [];
    for (const time of times) frames.push(await grab(time));
    const changes = times.slice(1).map((_, i) => frameDistance(frames[i], frames[i + 1]));
    const best = changes.indexOf(Math.max(...changes));
    const rest = changes.filter((_, i) => i !== best);
    if (changes[best] < 0.115 || changes[best] < 1.45 * Math.max(0, ...rest)) return;
    return narrow(times[best], times[best + 1], frames[best], frames[best + 1]);
  }
  return { narrow, first, find };
}
