import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { playerDocument } from '../src/player.mjs';
import { toolResponse } from '../src/delivery.mjs';
import { mediaOrigin } from '../src/playback.mjs';
import { tools } from '../src/tools.mjs';

const capabilities = {
  extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
};
const A = 'SD-A10000',
  B = 'SD-B20000';
const takes = [
  { paragraphId: A, taskId: '10', source: 'session', model: '模型一', resolution: '720p' },
  { paragraphId: B, taskId: '11', source: 'canvas', model: '模型二', resolution: '480p' },
];
const result = (v) =>
  toolResponse(
    {
      ...v,
      id: v.taskId,
      state: 'playable',
      shotStarts: v.scan ? undefined : [0, 2, 4],
      shotCount: 3,
      _playback: mediaOrigin + '/' + v.taskId + '.mp4?Expires=4102444800&Signature=mock&OSSAccessKeyId=test',
    },
    { capabilities },
  );
const flush = () => new Promise((resolve) => setImmediate(resolve));

function chooseVersion(n, value) {
  if (n.versions.hidden) n.version.click();
  n.options.children.find((b) => b.value === value).click();
}
function fixture(
  bridge = true,
  {
    timelines = new Map(),
    linked = true,
    initial = [],
    recent = [],
    start = takes[0],
    catalog = [],
    outside = [],
  } = {},
) {
  const html = playerDocument(),
    nodes = {},
    events = {},
    requests = [];
  const videos = [];
  function videoElement(el) {
    return Object.assign(el, {
      videoWidth: 1280,
      videoHeight: 720,
      replaceWith(next) {
        assert.equal(nodes.video, this);
        nodes.video = next;
      },
      currentTime: 0,
      duration: 6,
      muted: true,
      volume: 1,
      playbackRate: 1,
      play() {
        this.paused = false;
        this.emit('play');
        return Promise.resolve();
      },
      pause() {
        this.paused = true;
        this.emit('pause');
      },
      load() {},
    });
  }
  const doc = {
    createElement(tag) {
      const handlers = {};
      const el = {
        tag,
        ownerDocument: doc,
        dataset: {},
        style: { setProperty() {} },
        children: [],
        textContent: '',
        addEventListener(k, fn) {
          (handlers[k] ??= []).push(fn);
        },
        emit(k) {
          for (const fn of handlers[k] || []) fn({ target: this });
        },
        click() {
          if (!this.disabled) {
            this.onclick?.();
            this.emit('click');
          }
        },
        setAttribute(k, v) {
          this[k] = v;
        },
        hasAttribute(k) {
          return !!this[k];
        },
        removeAttribute(k) {
          delete this[k];
        },
        replaceChildren(...els) {
          this.children = els;
        },
        append(...els) {
          this.children.push(...els);
        },
        focus() {},
        querySelector: (s) => doc.querySelector(s),
      };
      if (tag === 'video') videos.push(videoElement(el));
      if (tag === 'canvas')
        el.getContext = () => ({
          drawImage() {},
          getImageData: () => ({ data: new Uint8ClampedArray(40 * 24 * 4) }),
        });
      return el;
    },
    createElementNS(_, tag) {
      return this.createElement(tag);
    },
    querySelector: (s) => nodes[s.replace(/^#/, '')],
    body: { offsetHeight: 200 },
  };
  for (const [, tag, id, rest] of html.matchAll(/<(\w+)\b[^>]*?\sid="(\w+)"([^>]*)>/g)) {
    assert.ok(!nodes[id]);
    nodes[id] = doc.createElement(tag);
    nodes[id].hidden = rest.includes('hidden');
  }
  const video = (nodes.video = doc.createElement('video'));
  let revision = 1,
    items = initial;
  const receive = (data) => events.message({ source: parent, data: { jsonrpc: '2.0', ...data } });
  const parent = {
    postMessage: (m) => {
      if (m.method !== 'tools/call') return;
      const { name, arguments: args } = m.params;
      const a = tools[name].schema.parse(args);
      requests.push({ name, a });
      const token = () => String(revision).padStart(64, '0');
      let data;
      if (name === 'spark_cut_list')
        data = {
          items: a.includeTasks?.includes('80') ? [...items, ...outside] : items,
          ...(a.includeTasks?.includes('80') ? { includeTasks: ['10', '80'] } : {}),
          ...(a.listGroups
            ? {
                groups: [
                  {
                    taskId: '80',
                    count: outside.length,
                    paragraphId: 'SD-D40000',
                    selected: !!a.includeTasks?.includes('80'),
                  },
                ],
              }
            : {}),
          takes: linked ? takes : [],
          catalog,
          recent,
          revision: token(),
          timelineKey: a.taskId.padStart(64, '0'),
          timeline: timelines.get(a.taskId),
        };
      else if (name === 'spark_cut_timeline') {
        assert.equal(a.key, a.timeline.taskId.padStart(64, '0'));
        timelines.set(a.timeline.taskId, a.timeline);
        data = { saved: true };
      } else if (name === 'spark_cut_edit') {
        assert.equal(a.revision, token());
        assert.deepEqual(a.baseItems, items);
        revision++;
        items = a.items;
        data = { items, revision: token() };
      } else if (name === 'spark_cut_play') {
        const v = (linked ? takes : recent).find((t) => t.taskId === a.taskId);
        assert.equal(v.paragraphId, a.paragraphId);
        return queueMicrotask(() => receive({ id: m.id, result: result(v) }));
      } else if (name === 'spark_cut_export') {
        assert.equal(a.revision, token());
        assert.equal(a.confirmExport, true);
        data = { message: '已保存', path: '/fake/movie.mp4', done: true };
      } else assert.fail(name);
      queueMicrotask(() => receive({ id: m.id, result: { structuredContent: data } }));
    },
  };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: doc,
    window: { parent, addEventListener: (k, v) => (events[k] = v) },
    URL,
    ResizeObserver: class {
      observe() {}
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
  });
  receive({
    id: 1,
    result: { protocolVersion: '2026-01-26', hostCapabilities: bridge ? { serverTools: {} } : {} },
  });
  receive({ method: 'ui/notifications/tool-result', params: result(start) });
  video.emit('loadeddata');
  video.emit('canplay');
  return { n: nodes, video, newest: () => videos.at(-1), requests, items: () => items, receive };
}
test('automatic detection saves once and a new card restores every number with no second video stream', async () => {
  const config = { timelines: new Map(), start: { ...takes[0], scan: true } };
  const first = fixture(true, config);
  await flush();
  const decoder = first.newest();
  assert.notEqual(decoder === first.video, true);
  assert.ok(first.n.numbers.children.every((b) => b.disabled));
  decoder.onended();
  await flush();
  assert.equal(config.timelines.get('10').shotStarts.length, 3);
  const reloaded = fixture(true, config);
  await flush();
  assert.equal(reloaded.newest() === reloaded.video, true);
  assert.equal(reloaded.n.numbers.children.length, 3);
  assert.ok(reloaded.n.numbers.children.every((b) => !b.disabled));
  assert.deepEqual(
    reloaded.requests.map((r) => r.name),
    ['spark_cut_list'],
  );
});
test('tray switches only the video after the next frame loads and preserves rows on errors', async () => {
  const initial = takes.map(({ taskId, paragraphId, source }) => ({
    taskId,
    paragraphId,
    source,
    shot: 2,
    start: 2,
    end: 4,
    decision: 'maybe',
    note: '片段',
  }));
  const { n, video, newest } = fixture(true, { initial });
  await flush();
  n.library.click();
  await flush();
  n.backup.click();
  n.search.value = '片段';
  n.search.oninput();
  n.rows.scrollTop = 58;
  const row = n.rows.children[1],
    link = row.children[1];
  n.sound.click();
  n.speed.click();
  const intact = () => {
    assert.equal(n.tray.hidden, false);
    assert.equal(n.card.hidden, true);
    assert.equal(n.deck.hidden, false);
    assert.equal(n.deck.dataset.loading, undefined);
    assert.equal(n.search.value, '片段');
    assert.equal(n.all['aria-pressed'], 'true');
    assert.equal(n.rows.children[1] === row, true);
    assert.equal(n.rows.scrollTop, 58);
  };
  link.click();
  await flush();
  assert.equal(n.video === video, true);
  assert.ok(n.video.src.includes('/10.mp4'));
  assert.ok(newest().src.includes('/11.mp4'));
  intact();
  const failed = newest();
  failed.emit('error');
  await flush();
  assert.equal(n.video === video, true);
  intact();
  link.click();
  await flush();
  const target = newest();
  target.videoWidth = 720;
  target.videoHeight = 1280;
  target.emit('loadedmetadata');
  assert.equal(target.currentTime, 2);
  target.seeking = true;
  target.emit('loadeddata');
  assert.equal(n.video === video, true);
  intact();
  failed.emit('loadeddata');
  assert.equal(n.video === video, true);
  intact();
  target.seeking = false;
  target.emit('loadeddata');
  await flush();
  assert.equal(n.video === target, true);
  assert.equal(target.style.aspectRatio, '1280 / 720');
  assert.equal(target.muted, false);
  assert.equal(target.playbackRate, 1.25);
  assert.equal(target.currentTime, 2);
  assert.equal(link['aria-pressed'], 'true');
  video.emit('error');
  intact();
  n.toggle.click();
  assert.equal(target.paused, true);
});
test('only an explicit mix adds another selection to the player and export scope, then local restores the original', async () => {
  const outside = [
    {
      taskId: '80',
      source: 'session',
      paragraphId: 'SD-D40000',
      shot: 'whole',
      start: 0,
      end: 6,
      decision: 'keep',
      note: '',
    },
  ];
  const { n, requests } = fixture(true, { outside });
  await flush();
  n.library.click();
  await flush();
  assert.equal(n.trayCount.textContent, '');
  assert.equal(n.actions.hidden, true);
  assert.ok(requests.every((q) => !q.a.includeTasks && !q.a.listGroups));
  n.mix.click();
  await flush();
  assert.equal(n.deck.dataset.panel, 'mix');
  assert.equal(n.options.children.length, 2);
  n.options.children[1].click();
  await flush();
  assert.equal(n.deck.dataset.panel, 'tray');
  assert.equal(n.trayCount.textContent, '1');
  assert.equal(n.mix.textContent, '跨段 2');
  n.render.click();
  n.confirm.click();
  await flush();
  const exp = requests.find((r) => r.name === 'spark_cut_export');
  assert.deepEqual(exp.a.includeTasks, ['10', '80']);
  n.mix.click();
  await flush();
  n.options.children[0].click();
  await flush();
  assert.equal(n.actions.hidden, true);
  assert.equal(n.trayCount.textContent, '');
  assert.equal(requests.at(-1).a.includeTasks, undefined);
});
test('compact controls search all decisions by recovered ID or version without changing the active video', async () => {
  const initial = takes.map(({ taskId, source }, i) => ({
    taskId,
    source,
    shot: i + 1,
    start: i * 2,
    end: i * 2 + 2,
    decision: i ? 'maybe' : 'drop',
    note: '',
  }));
  const catalog = takes.map((t, i) => ({ ...t, version: i + 1, shotCount: 3, segmentName: '示例8-5-1' }));
  const { n, video } = fixture(true, {
    initial,
    catalog,
    linked: false,
    start: { taskId: '10', source: 'session' },
  });
  await flush();
  assert.ok(n.tray.hidden && n.versions.hidden);
  assert.equal(n.version.tag, 'button');
  assert.match(n.version.title, /V1.*SD-A10000/);
  n.version.click();
  assert.equal(n.versions.hidden, false);
  assert.match(n.options.children[1].title, /V2.*SD-B20000/);
  n.library.click();
  await flush();
  assert.equal(n.versions.hidden, true);
  assert.equal(n.deck.dataset.panel, 'tray');
  for (const term of [
    'sd b20000',
    'SD－B20000',
    'B20000',
    '第2版',
    'v2 02',
    '段落 ID：SD-B20000',
    'V2 镜头02',
    '示例8-5-1-2-02',
  ]) {
    n.search.value = term;
    n.search.oninput();
    assert.equal(n.rows.children.length, 1);
    assert.match(n.rows.children[0].children[1].title, /V2.*SD-B20000.*02/);
    assert.equal(n.rows.children[0].children[1].children[0].textContent, '示例8-5-1-2-02');
  }
  n.search.value = 'SD-A10000';
  n.search.oninput();
  assert.match(n.rows.children[0].children[1].title, /V1.*SD-A10000/);
  assert.equal(n.rows.children[0].children[1].children[0].textContent, '示例8-5-1-1-01');
  assert.equal(n.video === video, true);
  const row = n.rows.children[0];
  row.children[2].click();
  assert.equal(row.children[5].hidden, false);
  row.children[5].children[0].click();
  await flush();
  assert.equal(n.rows.children[0].dataset.mark, 'keep');
  assert.equal(n.rows.children[0].children[5].hidden, true);
  assert.match(n.rows.children[0].children[1].title, /V1.*SD-A10000/);
  n.library.click();
  assert.equal(n.tray.hidden, true);
  assert.equal(n.deck.dataset.panel, undefined);
});
test('manual timing survives a card reload, repeated notifications and switching away and back', async () => {
  const timelines = new Map();
  const f = fixture(true, { timelines });
  await flush();
  f.video.currentTime = 2.75;
  f.n.split.click();
  await flush();
  assert.deepEqual(timelines.get('10').shotStarts, [0, 2.75, 4]);
  let { n, video, newest, requests, receive } = fixture(true, { timelines });
  await flush();
  n.numbers.children[1].click();
  assert.equal(video.currentTime, 2.75);
  receive({ method: 'ui/notifications/tool-result', params: result(takes[0]) });
  assert.equal(n.numbers.children[1]['aria-pressed'], 'true');
  for (const id of ['11', '10']) {
    chooseVersion(n, id);
    await flush();
    video = newest();
    video.emit('loadeddata');
    await flush();
    assert.equal(video.currentTime, id === '11' ? 2 : 2.75);
  }
  assert.equal(requests.filter((r) => r.name === 'spark_cut_list').length, 3);
  assert.deepEqual(
    requests.filter((r) => r.name === 'spark_cut_timeline').map((r) => r.a.timeline.taskId),
    ['11'],
  );
});
test('previous unlinked tasks can be chosen and marked, and an old whole-range shot is only corrected on request', async () => {
  const recent = [
    { taskId: '11', source: 'session', shotCount: 3 },
    { taskId: '10', source: 'session', shotCount: 3 },
  ];
  const initial = [
    { taskId: '10', source: 'session', shot: 1, start: 0, end: 6, decision: 'keep', note: '原备注' },
  ];
  let { n, video, newest, items } = fixture(true, { linked: false, initial, recent, start: recent[0] });
  await flush();
  assert.equal(n.version.hidden, false);
  assert.doesNotMatch(n.version.title, /V2/);
  n.library.click();
  await flush();
  n.rows.children[0].children[1].click();
  await flush();
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.match(n.feedback.textContent, /覆盖整片/);
  assert.equal(n.numbers.children.length, 3);
  assert.equal(items()[0].end, 6);
  n.numbers.children[0].click();
  n.keep.click();
  await flush();
  assert.equal(items()[0].end, 2);
  assert.equal(items()[0].note, '原备注');
  n.whole.click();
  n.maybe.click();
  await flush();
  assert.equal(items()[1].taskId, '10');
  assert.equal(items()[1].shot, 'whole');
  chooseVersion(n, '11');
  await flush();
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(n.whole['aria-pressed'], 'true');
  assert.equal(n.numbers.children.length, 3);
});
test('the default whole take has its own decision, note, search result and playback range', async () => {
  const { n, video, items, requests } = fixture();
  await flush();
  assert.equal(n.whole['aria-pressed'], 'true');
  for (const key of ['keep', 'maybe', 'drop', 'memo']) assert.equal(n[key].disabled, false);
  video.currentTime = 3.7;
  n.maybe.click();
  await flush();
  assert.equal(n.whole.dataset.mark, 'maybe');
  n.memo.click();
  n.note.value = '整条节奏好';
  n.saveNote.click();
  await flush();
  assert.deepEqual(items()[0], {
    taskId: '10',
    source: 'session',
    paragraphId: A,
    shot: 'whole',
    start: 0,
    end: 6,
    decision: 'maybe',
    note: '整条节奏好',
  });
  n.numbers.children[1].click();
  assert.equal(n.maybe['aria-pressed'], 'false');
  n.keep.click();
  await flush();
  n.library.click();
  await flush();
  n.backup.click();
  n.search.value = '整片';
  n.search.oninput();
  assert.match(n.rows.children[0].children[1].title, /整片/);
  n.rows.children[0].children[1].click();
  assert.equal(video.currentTime, 0);
  assert.equal(video.loop, true);
  assert.equal(n.whole['aria-pressed'], 'true');
  assert.equal(n.maybe['aria-pressed'], 'true');
  n.search.value = '';
  n.search.oninput();
  n.keep.click();
  await flush();
  n.kept.click();
  n.version.click();
  assert.match(n.options.children[0].title, /整片采用/);
  n.version.click();
  assert.match(n.total.textContent, /1 条整片.*6\.0 秒/);
  n.render.click();
  assert.match(n.summary.textContent, /1 条整片.*6\.0 秒/);
  n.sequence.click();
  assert.equal(video.loop, false);
  video.currentTime = 6;
  video.emit('ended');
  assert.equal(video.paused, true);
  assert.equal(n.sequence.textContent, '连播');
  n.drop.click();
  await flush();
  assert.equal(items()[0].note, '整条节奏好');
  assert.match(n.total.textContent, /1 镜.*2\.0 秒/);
  n.drop.click();
  await flush();
  assert.equal(items().length, 1);
  assert.equal(n.whole.dataset.mark, undefined);
  assert.equal(n.numbers.children[1].dataset.mark, 'keep');
  assert.ok(!requests.some((r) => r.name === 'spark_cut_export'));
});

test('switching versions and sequencing a whole take with a shot from another version', async () => {
  let { n, video, newest } = fixture();
  await flush();
  n.keep.click();
  await flush();
  chooseVersion(n, '11');
  await flush();
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(n.keep['aria-pressed'], 'false');
  n.numbers.children[1].click();
  n.keep.click();
  await flush();
  n.library.click();
  await flush();
  assert.match(n.total.textContent, /1 条整片.*1 镜.*8\.0 秒/);
  n.sequence.click();
  await flush();
  assert.ok(newest().src.includes('/10.mp4'));
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(video.currentTime, 0);
  assert.equal(n.whole['aria-pressed'], 'true');
  assert.equal(video.loop, false);
  video.currentTime = 6;
  video.emit('ended');
  await flush();
  assert.ok(newest().src.includes('/11.mp4'));
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(video.currentTime, 2);
  assert.equal(n.numbers.children[1]['aria-pressed'], 'true');
});

test('the actual embedded player compares a shot, saves three decisions, reorders, plays and exports from the card', async () => {
  let { n, video, newest, requests, items, receive } = fixture();
  await flush();
  assert.ok(!n.deck.hidden);
  assert.match(n.version.title, /V1/);
  n.version.click();
  assert.match(n.options.children[1].title, /SD-B20000/);
  n.version.click();
  assert.match(n.spec.textContent, /模型一.*720p/);
  n.numbers.children[1].click();
  assert.equal(video.currentTime, 2);
  n.seek.oninput({ target: { value: 0.5 } });
  assert.equal(video.currentTime, 3);
  n.sound.click();
  assert.equal(video.muted, false);
  n.keep.click();
  await flush();
  n.memo.click();
  n.note.value = '表情自然';
  n.saveNote.click();
  await flush();
  assert.equal(items()[0].note, '表情自然');
  assert.equal(n.numbers.children[1].dataset.mark, 'keep');
  chooseVersion(n, '11');
  await flush();
  assert.ok(newest().src.includes('/11.mp4'));
  video.currentTime = 0;
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(video.currentTime, 2);
  assert.match(n.spec.textContent, /模型二.*480p/);
  n.maybe.click();
  await flush();
  n.numbers.children[2].click();
  n.drop.click();
  await flush();
  n.numbers.children[0].click();
  n.keep.click();
  await flush();
  assert.deepEqual(
    items().map((v) => v.decision),
    ['keep', 'maybe', 'drop', 'keep'],
  );
  n.library.click();
  await flush();
  assert.equal(n.rows.children.length, 2);
  n.search.value = '表情自然';
  n.search.oninput();
  assert.equal(n.rows.children.length, 1);
  assert.equal(n.actions.hidden, true);
  n.search.value = '';
  n.search.oninput();
  n.rows.children[1].children[3].click();
  await flush();
  assert.equal(items()[0].taskId, '11');
  n.sequence.click();
  assert.equal(video.currentTime, 0);
  video.currentTime = 2;
  video.emit('timeupdate');
  await flush();
  assert.ok(newest().src.includes('/10.mp4'));
  video = newest();
  video.emit('loadeddata');
  await flush();
  assert.equal(video.currentTime, 2);
  video.currentTime = 4;
  video.emit('timeupdate');
  await flush();
  assert.equal(video.paused, true);
  assert.ok(!requests.some((q) => q.name === 'spark_cut_export'));
  n.render.click();
  assert.match(n.summary.textContent, /2 镜/);
  assert.ok(!requests.some((q) => q.name === 'spark_cut_export'));
  n.confirm.click();
  await flush();
  assert.equal(n.output.textContent, '/fake/movie.mp4');
  assert.equal(requests.filter((q) => q.name === 'spark_cut_export').length, 1);
  assert.ok(requests.every((q) => q.name.startsWith('spark_cut_')));
  receive({ method: 'ui/resource-teardown', id: 100 });
  assert.equal(n.deck.hidden, true);
});
test('an expired link or a multiple-version receipt can be opened from the same card', async () => {
  const { n, video, receive, requests } = fixture();
  await flush();
  video.emit('error');
  assert.equal(n.quick.hidden, false);
  n.openTake.click();
  await flush();
  assert.ok(video.src.includes('/10.mp4'));
  receive({
    method: 'ui/notifications/tool-result',
    params: {
      structuredContent: {
        state: 'multiple',
        paragraphId: A,
        match: 'paragraphId',
        versions: [takes[0], { ...takes[0], taskId: '9' }],
      },
    },
  });
  assert.equal(n.chooseTake.children.length, 2);
  n.chooseTake.value = '10';
  n.openTake.click();
  await flush();
  assert.ok(video.src.includes('/10.mp4'));
  assert.ok(!requests.some((r) => r.name === 'spark_submit'));
});
test('the transport and temporary ratings work without a tools bridge and cannot export', async () => {
  const { n, requests } = fixture(false);
  n.numbers.children[0].click();
  n.keep.click();
  await flush();
  n.library.click();
  assert.equal(n.rows.children.length, 1);
  assert.ok(n.render.disabled);
  assert.equal(requests.length, 0);
});
