import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mountShots, detectCuts } from '../src/shot-controls.mjs';
import { cutFinder } from '../src/exact.mjs';
import { shotTimeline, shotCount, previewTask } from '../src/playback.mjs';
import { tools } from '../src/tools.mjs';

test('explicit time ranges use seconds, with no guesses from shot numbers, dialogue or partial timing', () => {
  assert.deepEqual(shotTimeline('镜头1｜0–2.5秒，远景\n镜头2｜2.5-6秒，近景'), [0, 2.5]);
  assert.deepEqual(shotTimeline('0-2s 镜头1｜海\n2-5秒 镜头2｜岸'), [0, 2]);
  for (const p of [
    '镜头1｜第2秒转身\n镜头2｜停顿3秒',
    '镜头1｜0-2秒\n镜头2｜空镜',
    '镜头1｜0-2秒\n镜头2｜3-5秒',
    '镜头1｜0-4秒\n镜头2｜2-5秒',
  ])
    assert.equal(shotTimeline(p), undefined);
  for (const name of ['spark_task', 'spark_canvas_node', 'spark_paragraph']) {
    const schema = tools[name].schema.shape.shotStarts;
    assert.ok(schema.safeParse([0, 1.25, 3]).success);
    for (const bad of [[0, -1], [0, 3, 2], [0, 3, 3], ['1']])
      assert.equal(schema.safeParse(bad).success, false);
  }
});

test('director count is based on distinct heading lines, not the largest number or prose', () => {
  assert.equal(shotCount('【生成目标】镜头4出现\n镜头45｜图\n承接镜头45\n镜头46｜特写'), 2);
  assert.equal(shotCount('**镜头 01**：一\n镜头02｜二\n镜头03｜三'), 3);
  assert.equal(shotCount('镜头一｜远景\n镜头二｜近景'), 2);
  assert.equal(shotCount('镜头缓缓移动，重复镜头3中的动作。'), undefined);
  assert.equal(shotCount('0-2秒 镜头1｜海\n2-5秒 镜头2｜岸'), 2);
});
test('preview gets only the timing list, never the original script', async () => {
  const result = await previewTask(
    {},
    {
      taskId: '17',
      promptText: '镜头1｜0-2秒 A\n镜头2｜2-4秒 B',
      videoPlayUrl:
        'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/test.mp4?Expires=4102444800&Signature=mock&OSSAccessKeyId=mock',
    },
  );
  assert.deepEqual(result.shotStarts, [0, 2]);
  assert.equal(result.shotCount, 2);
  assert.doesNotMatch(JSON.stringify(result), /镜头|promptText/);
});

function frame(value) {
  const out = new Uint8ClampedArray(40 * 24 * 4);
  for (let i = 0; i < out.length; i += 4) out.set([value, value, value, 255], i);
  return out;
}
test('hard cuts are distinguished from flashes, fades, seeks and the end-to-start wrap', () => {
  const found = [];
  const sample = detectCuts((t) => found.push(t));
  for (let i = 0; i < 90; i++)
    sample(frame(i === 9 ? 255 : i < 24 ? 35 : i < 48 ? 186 : 186 - (i - 48) * 3), i / 24);
  sample(frame(254), 7);
  sample(frame(254), 7.04);
  sample(frame(10), 0);
  sample(frame(10), 0.04);
  assert.deepEqual(found, [1]);
});

function fixture(starts, count, scanner) {
  const handlers = {},
    nodes = {};
  const button = () => ({
    dataset: {},
    focus() {},
    style: { setProperty() {} },
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute(key, v) {
      this[key] = v;
    },
    addEventListener(name, listener) {
      this[name] = listener;
    },
  });
  for (const name of ['#whole', '#numbers', '#split', '#merge', '#hint']) nodes[name] = button();
  for (const id of [
    'trim',
    'cutLabel',
    'cutPrev',
    'cutNext',
    'cutNew',
    'cutDrag',
    'cutMarkers',
    'cutDuration',
    'seekMarks',
    'cutTime',
    'acceptCut',
    'cancelCut',
    'framePrev',
    'frameNext',
    'tray',
  ])
    nodes['#' + id] = button();
  const list = nodes['#numbers'];
  list.children = [];
  list.replaceChildren = (...children) => {
    list.children = children;
  };
  const root = {
    hidden: true,
    querySelector: (sel) => nodes[sel],
    ownerDocument: {
      querySelector: (sel) => nodes[sel],
      createElement: (kind) => {
        if (kind === 'video') return scanner;
        if (kind === 'canvas')
          return {
            getContext: () => ({ drawImage() {}, getImageData: () => ({ data: frame(scanner.brightness) }) }),
          };
        return button();
      },
    },
  };
  const video = {
    duration: 8,
    paused: false,
    pause() {
      this.paused = true;
    },
    loop: true,
    currentTime: 0,
    addEventListener(key, fn) {
      handlers[key] = fn;
    },
    play() {
      this.paused = false;
      return Promise.resolve();
    },
  };
  if (scanner) video.src = 'https://example.invalid/mock.mp4';
  const controller = mountShots(video, root);
  controller.prepare(count);
  controller.open(starts, count);
  return { nodes, list, root, controller, video, handlers };
}

test('all numbers appear upfront and unlock sequentially, even while playing an earlier take', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const scanner = {
    currentTime: 0,
    readyState: 2,
    brightness: 20,
    play: () => Promise.resolve(),
    pause() {},
    load() {},
    removeAttribute() {},
  };
  const { list, video, nodes, controller } = fixture(undefined, 3, scanner);
  const locked = () => list.children.map((b) => b.disabled);
  const sample = (time, value) => {
    scanner.currentTime = time;
    scanner.brightness = value;
    t.mock.timers.tick(25);
  };
  assert.deepEqual(locked(), [true, true, true]);
  list.children[1].click();
  assert.equal(video.loop, true);
  for (let n = 0; n < 15; n++) sample(n * 0.1, n < 12 ? 20 : 210);
  assert.deepEqual(locked(), [false, true, true]);
  list.children[0].click();
  assert.equal(video.loop, false);
  for (let n = 15; n < 40; n++) sample(n * 0.1, n < 28 ? 210 : 57);
  assert.deepEqual(locked(), [false, false, true]);
  for (let n = 40; n < 79; n++) sample(n * 0.1, n < 59 ? 57 : 240);
  assert.equal(list.children.length, 3);
  scanner.onended();
  await settle(scanner, () => !locked().includes(true));
  assert.deepEqual(locked(), [false, false, false]);
  assert.equal(video.currentTime, 0);
  nodes['#whole'].click();
  assert.equal(video.loop, true);
  controller.reset();
});

test('too few transitions preserve the planned count with an estimate and manual correction', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const scanner = {
    currentTime: 0,
    readyState: 2,
    brightness: 20,
    play: () => Promise.resolve(),
    pause() {},
    load() {},
    removeAttribute() {},
  };
  const { list, nodes, video } = fixture(undefined, 4, scanner);
  for (let i = 0; i < 80; i++) {
    scanner.currentTime = i / 10;
    t.mock.timers.tick(25);
  }
  scanner.onended();
  await settle(scanner, () => list.children.every((b) => !b.disabled));
  assert.equal(list.children.length, 4);
  assert.equal(nodes['#hint'].textContent, '');
  assert.ok(list.children.every((b) => !b.disabled && !b.title.includes('估算')));
  video.currentTime = 2.25;
  nodes['#split'].click();
  nodes['#acceptCut'].onclick();
  assert.equal(list.children.length, 4);
  list.children[1].click();
  assert.equal(video.currentTime, 2.25);
});
// The scan ends by seeking to the exact frame of every cut.
async function settle(decoder, done) {
  for (let i = 0; i < 400 && !done(); i++) {
    decoder.onseeked?.();
    for (let k = 0; k < 6; k++) await Promise.resolve();
  }
  assert.ok(done());
}
function idleDecoder() {
  return {
    currentTime: 0,
    readyState: 2,
    get brightness() {
      return this.currentTime < 2 ? 21 : this.currentTime < 5 ? 213 : 38;
    },
    play: () => Promise.resolve(),
    pause() {},
    load() {},
    removeAttribute() {},
  };
}
test('blocked or stalled muted playback switches to sampling by seeking without seeking the main film', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  for (const blocked of [true, false]) {
    const decoder = idleDecoder();
    if (blocked) decoder.play = () => Promise.reject(Error('autoplay'));
    const { video, list, nodes, controller } = fixture(undefined, 3, decoder);
    const saved = [];
    controller.persist((v) => saved.push(v));
    video.currentTime = 0.73;
    await Promise.resolve();
    for (let i = 0; i < 200 && !saved.length; i++) {
      t.mock.timers.tick(16);
      decoder.onseeked?.();
      for (let k = 0; k < 6; k++) await Promise.resolve();
    }
    assert.equal(saved.length, 1);
    assert.equal(saved[0].exact, true);
    assert.equal(saved[0].shotStarts.length, 3);
    assert.ok(Math.abs(saved[0].shotStarts[1] - 2) < 0.011);
    assert.ok(Math.abs(saved[0].shotStarts[2] - 5) < 0.011);
    assert.deepEqual(saved[0].estimates, []);
    assert.ok(list.children.every((b) => !b.disabled));
    assert.equal(nodes['#seekMarks'].children.length, 2);
    assert.equal(video.currentTime, 0.73);
    assert.equal(decoder.onseeked, null);
    controller.reset();
  }
});
test('throttled decoding fills skipped frames without losing the first transition', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const decoder = idleDecoder();
  const { controller, video } = fixture(undefined, 3, decoder);
  const saved = [];
  controller.persist((v) => saved.push(v));
  t.mock.timers.tick(16);
  decoder.currentTime = 3.25;
  t.mock.timers.tick(16);
  assert.ok(decoder.currentTime < 0.32);
  await settle(decoder, () => saved.length);
  assert.equal(saved.length, 1);
  assert.ok(Math.abs(saved[0].shotStarts[1] - 2) < 0.011);
  assert.equal(video.currentTime, 0);
  controller.reset();
});
test('an ended notification without decoded frames recovers from the beginning before caching', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const decoder = idleDecoder();
  const { controller, list } = fixture(undefined, 3, decoder);
  const saved = [];
  controller.persist((v) => saved.push(v));
  decoder.currentTime = 8;
  decoder.onended();
  assert.equal(saved.length, 0);
  assert.ok(decoder.currentTime < 0.32);
  await settle(decoder, () => saved.length);
  assert.equal(saved.length, 1);
  assert.ok(list.children.every((b) => !b.disabled));
  assert.deepEqual(saved[0].estimates, []);
  controller.reset();
});
test('manual editing interrupts scanning, cancellation resumes it and old callbacks cannot change edits', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const decoder = idleDecoder();
  const { nodes, video, controller } = fixture(undefined, 2, decoder);
  const saved = [];
  controller.persist((v) => saved.push(v));
  assert.equal(nodes['#split'].disabled, false);
  video.currentTime = 2.123;
  let releases = 0;
  decoder.load = () => releases++;
  const old = decoder.onended;
  nodes['#split'].click();
  assert.equal(nodes['#trim'].hidden, false);
  old();
  assert.equal(saved.length, 0);
  nodes['#cancelCut'].onclick();
  assert.equal(typeof decoder.onended, 'function');
  assert.equal(releases, 0);
  nodes['#split'].click();
  nodes['#acceptCut'].onclick();
  t.mock.timers.tick(9000);
  assert.deepEqual(
    saved.map((v) => v.shotStarts),
    [[0, 2.123]],
  );
  assert.equal(saved[0].manual, true);
  controller.reset();
});
test('unreadable frames never cache invented times or permanently lock the split tool', (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const decoder = idleDecoder();
  decoder.readyState = 0;
  const { nodes, controller, video, list } = fixture(undefined, 3, decoder);
  const saved = [];
  controller.persist((v) => saved.push(v));
  t.mock.timers.tick(3500);
  assert.equal(nodes['#split'].disabled, false);
  assert.match(nodes['#hint'].textContent, /手动/);
  assert.equal(saved.length, 0);
  for (const time of [1.7, 5.3]) {
    video.currentTime = time;
    nodes['#split'].click();
    nodes['#acceptCut'].onclick();
  }
  assert.deepEqual(
    saved.map((v) => v.shotStarts),
    [[0, 1.7, 5.3]],
  );
  assert.ok(list.children.every((b) => !b.disabled));
  controller.reset();
});
test('a selected shot loops alone, including native seeks and the final shot, then whole restores the full clip', () => {
  const { nodes, list, root, controller, video, handlers } = fixture([0, 1.25, 5]);
  assert.equal(root.hidden, false);
  assert.deepEqual(
    list.children.map((b) => b.textContent),
    ['01', '02', '03'],
  );
  assert.equal(nodes['#whole']['aria-pressed'], 'true');
  list.children[1].click();
  assert.equal(video.currentTime, 1.25);
  assert.equal(video.loop, false);
  video.currentTime = 5;
  handlers.timeupdate();
  assert.equal(video.currentTime, 1.25);
  video.currentTime = 0.8;
  handlers.seeking();
  assert.equal(video.currentTime, 1.25);
  list.children[2].click();
  video.currentTime = 8;
  handlers.ended();
  assert.equal(video.currentTime, 5);
  nodes['#whole'].click();
  assert.equal(video.currentTime, 0);
  assert.equal(video.loop, true);
  video.currentTime = 6;
  handlers.timeupdate();
  assert.equal(video.currentTime, 6);
  controller.reset();
  assert.ok(root.hidden);
  controller.open([0, 3]);
  assert.equal(list.children.length, 2);
});

test('reopening uses valid cached cuts before starting a decoder and keeps manual timing', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let scans = 0;
  const scanner = {
    pause() {},
    load() {},
    removeAttribute() {},
    play() {
      scans++;
      return Promise.resolve();
    },
  };
  const f = fixture([0, 2], 2, scanner);
  const edits = [];
  f.controller.persist((v) => edits.push(v));
  const timeline = { duration: 8, shotStarts: [0, 1.25, 5], estimates: [5], manual: false };
  f.controller.reset();
  f.controller.open(undefined, 3, Promise.resolve({ timeline }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scans, 0);
  assert.equal(f.list.children.length, 3);
  assert.ok(f.list.children.every((b) => !b.disabled));
  f.list.children[1].click();
  assert.equal(f.video.currentTime, 1.25);
  f.video.currentTime = 1.45;
  f.nodes['#split'].click();
  f.nodes['#acceptCut'].onclick();
  assert.equal(edits.length, 1);
  assert.equal(edits[0].manual, true);
  assert.deepEqual(edits[0].shotStarts, [0, 1.45, 5]);
  f.controller.reset();
  f.controller.open(undefined, 9, Promise.resolve({ timeline }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scans, 1);
  assert.equal(f.list.children.length, 9);
  scanner.readyState = 2;
  for (let i = 0; i < 80; i++) {
    scanner.currentTime = i / 10;
    t.mock.timers.tick(16);
  }
  scanner.onended();
  assert.equal(edits.length, 2);
  assert.equal(edits[1].manual, false);
  assert.equal(edits[1].shotStarts.length, 9);
  f.controller.reset();
  f.controller.open(undefined, 9, Promise.resolve({ timeline: edits[1] }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scans, 1);
  assert.equal(edits.length, 2);
  assert.ok(f.list.children.every((b) => !b.disabled));
  f.controller.reset();
  f.controller.open(undefined, 3, Promise.resolve({ timeline: { ...timeline, duration: 9 } }));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(scans, 2);
  f.controller.reset();
  f.controller.open(undefined, 3, Promise.resolve({ timeline }));
  f.controller.reset();
  f.controller.open([0, 4], 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.list.children.length, 2);
  f.controller.reset();
});
test('exact saved ranges can loop or advance once, independent of fresh shot detection', () => {
  const { controller, video, handlers, nodes } = fixture([0, 1, 4], 3);
  let next = 0;
  controller.cue({ shot: 2, start: 1.3, end: 3.85 }, () => next++);
  assert.equal(video.currentTime, 1.3);
  assert.equal(controller.range().end, 3.85);
  video.currentTime = 3.86;
  handlers.timeupdate();
  assert.equal(next, 1);
  handlers.ended();
  assert.equal(next, 1);
  nodes['#whole'].click();
  assert.equal(controller.range(), null);
  nodes['#numbers'].children[2].click();
  assert.deepEqual(controller.range(), { shot: 3, start: 4, end: 8 });
});

test('manual cuts are usable with no frame access, duplicate cuts are ignored and can be merged', () => {
  const { nodes, list, video } = fixture();
  assert.equal(list.children.length, 1);
  video.currentTime = 3.1;
  nodes['#split'].click();
  nodes['#acceptCut'].onclick();
  nodes['#split'].click();
  nodes['#acceptCut'].onclick();
  assert.equal(list.children.length, 2);
  list.children[1].click();
  assert.equal(video.currentTime, 3.1);
  nodes['#merge'].click();
  assert.equal(list.children.length, 1);
  assert.equal(video.loop, true);
});

test('a cut noticed late on a busy computer still ends up on its first frame', async () => {
  // Three plain shots at 24 frames a second, cut at 1.5 and 3 seconds.
  const film = {
    set currentTime(time) {
      this.at = Math.floor(time * 24 + 1e-6) / 24;
      queueMicrotask(() => this.onseeked());
    },
  };
  const context = {
    drawImage() {},
    getImageData() {
      const shade = film.at < 1.5 ? 20 : film.at < 3 ? 140 : 240;
      return { data: new Uint8ClampedArray(40 * 24 * 4).fill(shade) };
    },
  };
  const finder = cutFinder(film, { createElement: () => ({ getContext: () => context }) });
  const near = (value, wanted) => assert.ok(Math.abs(value - wanted) < 0.011, value + ' is not ' + wanted);
  near(await finder.first(1.45, 1.55), 1.5);
  // The clock had already passed the cut while the old picture was on screen.
  near(await finder.first(1.56, 1.66), 1.5);
  near(await finder.first(3.2, 3.3, 1.58), 3);
  // Without an older shot in reach the noticed place stays.
  const kept = await finder.first(2, 2.1, 1.9);
  assert.ok(kept > 1.99 && kept < 2.11);
});
