import { arrangeFilm } from '../src/film-order.mjs';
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
    fullFailure = false,
    messageFailure = false,
    opinions = new Map(),
    reused = new Map(),
    hostContext,
    waits = false,
    others,
    versions = takes,
    board,
    savedFilm,
    about,
  } = {},
) {
  const html = playerDocument(),
    nodes = {},
    events = {},
    requests = [];
  const videos = [],
    messages = [];
  function videoElement(el) {
    return Object.assign(el, {
      videoWidth: 1280,
      videoHeight: 720,
      replaceWith(next) {
        assert.equal(nodes.video, this);
        nodes.video = next;
      },
      after(next) {
        if (waits) next.mounted = true;
        else throw Error('no room');
      },
      remove() {
        this.mounted = false;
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
    addEventListener: (k, fn) => {
      events[k] = fn;
    },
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
    body: {
      offsetHeight: 200,
      style: {
        setProperty(name, value) {
          this[name] = value;
        },
      },
    },
  };
  for (const [, tag, id, rest] of html.matchAll(/<(\w+)\b[^>]*?\sid="(\w+)"([^>]*)>/g)) {
    assert.ok(!nodes[id]);
    nodes[id] = doc.createElement(tag);
    nodes[id].hidden = rest.includes('hidden');
  }
  const video = (nodes.video = doc.createElement('video'));
  let revision = 1,
    items = initial,
    film = savedFilm;
  const jobId = '00000000-0000-4000-8000-0000000000bb';
  // The order of the film is kept the way the server keeps it.
  const order = (act, from = film) => {
    const { cells, out } = arrangeFilm(from, items, linked ? versions : [], act);
    return (film = JSON.parse(JSON.stringify({ cells, out })));
  };
  const receive = (data) => events.message({ source: parent, data: { jsonrpc: '2.0', ...data } });
  const parent = {
    postMessage: (m) => {
      messages.push(m);
      if (m.method === 'ui/message')
        return queueMicrotask(() => receive({ id: m.id, result: { isError: messageFailure } }));
      if (m.method !== 'tools/call') return;
      const { name, arguments: args } = m.params;
      const a = tools[name].schema.parse(args);
      requests.push({ name, a });
      const token = () => String(revision).padStart(64, '0');
      let data;
      if (name === 'spark_cut_list')
        data = {
          items,
          film: order(),
          takes: linked ? versions : [],
          catalog,
          recent,
          others,
          board,
          revision: token(),
          timelineKey: a.taskId.padStart(64, '0'),
          timeline: timelines.get(a.taskId),
          opinions: opinions.get(a.taskId) ?? [],
          opinionRevision: 'a'.repeat(64),
          reuse: reused.get(a.taskId),
        };
      else if (name === 'spark_cut_opinions') {
        opinions.set(a.taskId, a.opinions);
        if (a.reuse) reused.set(a.taskId, a.reuse);
        data = { opinionRevision: 'b'.repeat(64) };
      } else if (name === 'spark_cut_timeline') {
        assert.equal(a.key, a.timeline.taskId.padStart(64, '0'));
        timelines.set(a.timeline.taskId, a.timeline);
        data = { saved: true };
      } else if (name === 'spark_cut_edit') {
        assert.equal(a.revision, token());
        assert.deepEqual(a.baseItems, items);
        revision++;
        const before = order();
        items = a.items;
        order(undefined, before);
        data = { items, revision: token(), film };
      } else if (name === 'spark_cut_film') {
        order(a.act);
        data = { items, revision: token(), film };
      } else if (name === 'spark_cut_shot') {
        data = about ?? { taskId: a.taskId, shot: a.shot, references: [], settings: { range: { min: 4, max: 15 }, seconds: 4, originalSeconds: 2 } };
      } else if (name === 'spark_cut_pick') {
        data = { jobId, done: true, message: '已选择素材', file: { path: '/fake/new.png', kind: '图片', name: 'new.png', type: 'png' } };
      } else if (name === 'spark_cut_save') {
        assert.equal(a.confirmSave, true);
        data = { jobId, done: false, message: '请选择保存位置' };
      } else if (name === 'spark_cut_status') {
        data = { jobId, done: true, message: '已保存', path: '/fake', file: '示例_V1.mp4' };
      } else if (name === 'spark_cut_play') {
        const v = (linked ? takes : recent).find((t) => t.taskId === a.taskId);
        assert.equal(v.paragraphId, a.paragraphId);
        return queueMicrotask(() => receive({ id: m.id, result: result(v) }));
      } else if (name === 'spark_cut_fullscreen') {
        if (fullFailure) return queueMicrotask(() => receive({ id: m.id, result: { isError: true } }));
        data = { opened: true };
      } else if (name === 'spark_cut_export') {
        assert.equal(a.revision, token());
        assert.equal(a.confirmExport, true);
        data = { jobId: '00000000-0000-4000-8000-0000000000aa', message: '已保存原片和索引', path: '/fake/SparkAI-test', done: true };
      } else if (name === 'spark_cut_reveal') {
        data = { opened: true };
      } else assert.fail(name);
      queueMicrotask(() => receive({ id: m.id, result: { structuredContent: data } }));
    },
  };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document: doc,
    window: { parent, addEventListener: (k, v) => (events[k] = v) },
    URL,
    ResizeObserver: class {
      constructor(fn) {
        events.resize = fn;
      }
      observe() {}
    },
    // The page's own time limits must not keep a finished test process open.
    setTimeout: (...args) => {
      const timer = setTimeout(...args);
      if (args[1] > 5000) timer.unref?.();
      return timer;
    },
    clearTimeout,
    setInterval,
    clearInterval,
  });
  receive({
    id: 1,
    result: {
      protocolVersion: '2026-01-26',
      hostContext,
      hostCapabilities: bridge ? { serverTools: {} } : {},
    },
  });
  receive({ method: 'ui/notifications/tool-result', params: result(start) });
  video.emit('loadeddata');
  video.emit('canplay');
  return {
    n: nodes,
    video,
    messages,
    events,
    newest: () => videos.filter((v) => !v.hidden).at(-1),
    videos,
    requests,
    items: () => items,
    film: () => film?.cells.map((c) => c.taskId + ':' + c.shot),
    receive,
  };
}
test('the opinion editor reserves space for drafts before typing and after clearing', async () => {
  const { n } = fixture();
  await flush();
  n.suggest.click();
  for (const value of ['', '调', '镜头稍慢'.repeat(150), '']) {
    n.changeText.value = value;
    n.changeText.oninput();
    assert.equal(n.changeText.value, value);
    assert.equal(n.ideaRows.children.length, value ? 1 : 0);
    assert.equal(n.sendIdeas.disabled, !value);
    assert.equal(n.ideas.hidden, false);
  }
  n.changeText.onblur();
  await flush();
  const css = playerDocument().split('</style>')[0];
  const editor = [...css.matchAll(/#deck #changeText\s*\{([^}]*)\}/g)].map((m) => m[1]);
  assert.match(editor[0] ?? '', /flex:\s*none;/);
  assert.match(editor[0], /height:\s*96px;/);
  assert.match(editor[1] ?? '', /height:\s*48px;/);
  assert.match(css, /#deck #ideaRows\s*\{[^}]*flex:\s*1;[^}]*overflow:\s*auto;/);
  assert.doesNotMatch(css, /#ideaRows:empty/);
});
test('whole and shot feedback are independent of ratings, saved by version and sent once in order', async () => {
  const opinions = new Map();
  const f = fixture(true, {
    opinions,
    initial: [
      {
        taskId: '10',
        source: 'session',
        shot: 'whole',
        start: 0,
        end: 6,
        note: '私人选片备注',
        decision: 'keep',
      },
    ],
  });
  const { n, messages, requests, items } = f;
  await flush();
  const posts = () => messages.filter((m) => m.method === 'ui/message');
  n.suggest.click();
  assert.equal(n.ideas.hidden, false);
  assert.equal(n.suggest.children[1].textContent, '修改');
  assert.notEqual(n.suggest.children[0].children[0].d, n.memo.children[0].children[0].d);
  assert.equal(n.sendIdeas.disabled, true);
  for (const [i, text] of [
    [2, '让人物先停顿'],
    [0, '色调更暖'],
    [1, '改成近景'],
  ]) {
    (i ? n.numbers.children[i - 1] : n.whole).click();
    n.changeText.value = text;
    n.changeText.oninput();
    n.changeText.onblur();
    await flush();
  }
  assert.equal(posts().length, 0);
  assert.equal(n.ideaRows.children.length, 3);
  assert.equal(n.ideaRows.children[1].children[0].textContent, '镜头 01');
  assert.equal(n.ideaRows.children[1].children[1].textContent, '改成近景');
  assert.equal(n.numbers.children[1].dataset.opinion, 'true');
  assert.equal(items().length, 1);
  assert.equal(items()[0].note, '私人选片备注');
  n.sendIdeas.click();
  n.sendIdeas.click();
  await flush();
  assert.equal(posts().length, 1);
  const { role, content } = posts()[0].params;
  assert.equal(role, 'user');
  const text = content[0].text;
  assert.match(text, /SD-A10000/);
  assert.match(text, /V1/);
  assert.match(text, /整段.*色调更暖[\s\S]*镜头 01.*改成近景[\s\S]*镜头 02.*让人物先停顿/);
  assert.doesNotMatch(text, /私人选片备注|https|Signature|任务/);
  assert.equal(n.sendIdeas.disabled, true);
  assert.ok(!requests.some((q) => q.name === 'spark_submit' || q.name === 'spark_cut_edit'));
  chooseVersion(n, '11');
  await flush();
  f.newest().emit('loadeddata');
  await flush();
  assert.equal(n.changeText.value, '');
  assert.equal(n.sendIdeas.disabled, true);
  const reload = fixture(true, { opinions });
  await flush();
  reload.n.suggest.click();
  assert.equal(reload.n.changeText.value, '色调更暖');
  reload.n.changeText.value = '';
  reload.n.changeText.oninput();
  reload.n.changeText.onblur();
  await flush();
  assert.equal(opinions.get('10').length, 2);
});
test('a rejected chat message stays available for copying and is never silently retried', async () => {
  const { n, messages } = fixture(true, { messageFailure: true });
  await flush();
  n.suggest.click();
  n.changeText.value = '整体节奏放慢';
  n.changeText.oninput();
  n.sendIdeas.click();
  await flush();
  assert.equal(n.copyIdeas.hidden, false);
  assert.match(n.copyText.value, /整体节奏放慢/);
  assert.doesNotMatch(n.feedback.textContent, /已发送/);
  assert.equal(messages.filter((m) => m.method === 'ui/message').length, 1);
});
test('fullscreen opens the selected range on the computer, never expands the host webview', async () => {
  const hostContext = { availableDisplayModes: ['inline', 'fullscreen'], displayMode: 'inline' };
  const { n, video, messages, requests, events, receive } = fixture(true, { hostContext });
  await flush();
  n.library.click();
  await flush();
  n.numbers.children[1].click();
  video.currentTime = 2.7;
  video.volume = 0.4;
  video.muted = false;
  video.playbackRate = 1.25;
  assert.equal(n.full.hidden, false);
  n.full.click();
  n.full.click();
  assert.equal(video.paused, true);
  assert.equal(n.full.disabled, true);
  await flush();
  const calls = requests.filter((q) => q.name === 'spark_cut_fullscreen');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].a, {
    taskId: '10',
    paragraphId: A,
    source: 'session',
    position: 2.7,
    start: 2,
    end: 4,
    rate: 1.25,
    volume: 0.4,
    muted: false,
    confirmFullscreen: true,
  });
  assert.equal(n.full.disabled, false);
  assert.equal(n.tray.hidden, false);
  assert.equal(n.numbers.children[1]['aria-pressed'], 'true');
  assert.equal(n.video, video);
  assert.ok(!messages.some((m) => m.method === 'ui/request-display-mode'));
  assert.doesNotMatch(playerDocument(), /documentElement.requestFullscreen|ui\/request-display-mode/);
  receive({ method: 'ui/notifications/host-context-changed', params: { displayMode: 'fullscreen' } });
  n.deck.ownerDocument.body.offsetHeight = 1080;
  events.resize();
  assert.ok(!messages.some((m) => m.method === 'ui/notifications/size-changed' && m.params.height === 1080));
  receive({ method: 'ui/notifications/host-context-changed', params: { displayMode: 'inline' } });
  assert.equal(n.deck.dataset.fullscreen, undefined);
});
test('desktop player failure restores inline playback and the control is hidden without app callbacks', async () => {
  const { n, video, requests } = fixture(true, { fullFailure: true });
  await flush();
  await video.play();
  n.full.click();
  await flush();
  assert.equal(video.paused, false);
  assert.equal(n.full.disabled, false);
  assert.match(n.feedback.textContent, /全屏/);
  assert.equal(requests.at(-1).a.end, undefined);
  assert.equal(fixture(false).n.full.hidden, true);
});
test('version switch shows the target immediately, keeps playback live and clears busy state on decoded frame or error', async () => {
  const { n, video, newest } = fixture();
  await flush();
  await video.play();
  chooseVersion(n, '11');
  assert.equal(n.version['aria-busy'], 'true');
  assert.match(n.switchLabel.textContent, /V2.*加载中/);
  assert.equal(video.paused, false);
  assert.equal(n.full.disabled, true);
  await flush();
  assert.equal(n.video, video);
  assert.equal(n.switchLabel.hidden, false);
  const firstAttempt = newest();
  firstAttempt.emit('error');
  await flush();
  assert.notEqual(newest(), firstAttempt);
  assert.equal(n.switchLabel.hidden, false);
  newest().emit('error');
  await flush();
  assert.equal(n.switchLabel.hidden, true);
  assert.equal(n.version['aria-busy'], 'false');
  assert.equal(n.full.disabled, false);
  assert.equal(n.video, video);
  chooseVersion(n, '11');
  await flush();
  newest().emit('loadeddata');
  await flush();
  assert.equal(n.switchLabel.hidden, true);
  assert.equal(n.vLabel.textContent, 'V2');
  assert.equal(n.full.disabled, false);
  assert.equal(video.paused, true);
});
test('time flanks the seek bar while the model and resolution live with playback controls', async () => {
  const start = {
    taskId: '42',
    model: 'Seedance 2.5 样片模式 全能参考',
    resolution: '1080p',
    source: 'session',
  };
  const { n, video } = fixture(true, { start, linked: false });
  await flush();
  video.currentTime = 1.5;
  video.emit('timeupdate');
  assert.equal(n.time.textContent, '0:01');
  assert.equal(n.duration.textContent, '0:06');
  assert.equal(n.modelName.textContent, start.model);
  assert.equal(n.resolution.textContent, '1080p');
  assert.match(n.spec.title, /Seedance.*1080p/);
  const html = playerDocument();
  assert.match(
    html,
    /id="time"[\s\S]*?id="seek"[\s\S]*?id="duration"[\s\S]*?id="toggle"[\s\S]*?id="modelName"[\s\S]*?id="resolution"[\s\S]*?id="speed"/,
  );
  assert.match(html, /#deck #resolution\s*\{[^}]+flex:\s*none/);
  assert.doesNotMatch(html, /#deck #spec\s*\{[^}]*?(?:max-width:\s*\d+%|display:\s*none)/);
});
test('unlabelled clips and model endpoints never expose internal IDs in the controls', async () => {
  const start = { taskId: '9573928743', model: 'ep-123-xyz', source: 'session', resolution: '480p' };
  const { n } = fixture(true, { linked: false, start });
  await flush();
  n.keep.click();
  await flush();
  n.library.click();
  await flush();
  n.version.click();
  const fields = [n.spec, n.version, n.idLabel, n.options.children[0], n.rows.children[0].children[1]];
  for (const el of fields)
    assert.doesNotMatch(
      [el.textContent, el.title, el['aria-label'], ...el.children.map((c) => c.textContent)].join(' '),
      /任务|928743|ep-123/,
    );
  assert.equal(n.modelName.textContent, '');
  assert.equal(n.resolution.textContent, '480p');
  assert.equal(n.spec.title, '480p');
});
test('the version menu never opens the tray, changes its state or resizes the film for a new aspect ratio', async () => {
  const { n, newest } = fixture();
  await flush();
  const body = n.deck.ownerDocument.body;
  n.version.click();
  assert.equal(n.deck.dataset.panel, undefined);
  assert.equal(n.tray.hidden, true);
  assert.equal(n.versions.hidden, false);
  assert.equal(n.library['aria-expanded'], 'false');
  n.closeVersions.click();
  assert.equal(n.tray.hidden, true);
  n.library.click();
  await flush();
  n.backup.click();
  n.version.click();
  assert.equal(n.tray.hidden, false);
  assert.equal(n.deck.dataset.panel, 'tray');
  assert.equal(n.version['aria-expanded'], 'true');
  chooseVersion(n, '11');
  await flush();
  newest().videoWidth = 720;
  newest().videoHeight = 1280;
  newest().emit('loadeddata');
  await flush();
  assert.equal(n.versions.hidden, true);
  assert.equal(n.tray.hidden, false);
  assert.equal(n.backup['aria-pressed'], 'true');
  n.library.click();
  assert.equal(n.deck.dataset.panel, undefined);
  assert.equal(Number(body.style['--film-scale']), 720 / 1280);
  const html = playerDocument();
  assert.match(html, /grid-template-rows:\s*var\(--stage-height\) auto/);
  assert.match(html, /#deck #feedback\s*\{[^}]*border-top:/);
  assert.match(html, /feedback:empty\s*\{[^}]*height:\s*[0-9]px/);
  assert.match(html, /prefers-reduced-motion: no-preference[^@]*#tray[^@]*transition:/);
  assert.doesNotMatch(html, /导出 MP4/);
});
test('the download button saves only the film on screen, and the tray keeps the export', async () => {
  const { n, requests, items } = fixture();
  await flush();
  assert.equal(n.saveFilm.title, '仅保存当前视频');
  assert.equal(n.saveFilm.disabled, false);
  // Neither a mark nor the shot that is repeating changes what is saved.
  n.numbers.children[1].click();
  n.saveFilm.click();
  await flush();
  assert.equal(n.saveFilm.disabled, true);
  assert.equal(n.saveFilm['aria-busy'], 'true');
  assert.deepEqual(requests.at(-1), {
    name: 'spark_cut_save',
    a: { taskId: '10', source: 'session', paragraphId: A, confirmSave: true },
  });
  await new Promise((resolve) => setTimeout(resolve, 950));
  await flush();
  assert.match(n.saveFilm.title, /已保存 示例_V1.mp4，打开所在文件夹/);
  assert.equal(n.tray.hidden, true);
  assert.equal(n.feedback.textContent, '');
  n.saveFilm.click();
  await flush();
  assert.equal(requests.at(-1).name, 'spark_cut_reveal');
  assert.equal(n.saveFilm.title, '仅保存当前视频');
  assert.ok(!requests.some((r) => r.name === 'spark_cut_export'));
  assert.equal(items().length, 0);

  n.library.click();
  await flush();
  n.render.click();
  assert.equal(n.alert.hidden, false);
  assert.equal(n.confirm.disabled, true);
  assert.match(n.summary.textContent, /先标记/);
  n.cancel.click();
  assert.equal(n.alert.hidden, true);
  assert.equal(n.tray.hidden, false);
});
test('a tray containing only rejected shots requires opting into all before export', async () => {
  const { n } = fixture(true, {
    initial: [{ taskId: '10', source: 'session', shot: 1, decision: 'drop', start: 0, end: 2, note: '' }],
  });
  await flush();
  n.library.click();
  await flush();
  n.render.click();
  assert.equal(n.scopeKeep['aria-pressed'], 'true');
  assert.equal(n.confirm.disabled, true);
  n.scopeAll.click();
  assert.equal(n.confirm.disabled, false);
});
test('export panel counts marks independently from playback and requires a deliberate choice', async () => {
  const initial = ['keep', 'keep', 'maybe', 'drop'].map((decision, i) => ({
    taskId: i < 2 ? '10' : '11',
    source: 'session',
    shot: i || 'whole',
    decision,
    start: 0,
    end: i ? 2 : 6,
    note: '',
  }));
  const { n, requests } = fixture(true, { initial });
  await flush();
  n.library.click();
  await flush();
  n.render.click();
  assert.equal(n.scopeKeep['aria-pressed'], 'true');
  assert.match(n.summary.textContent, /1 条原片.*2 条标记/);
  n.cancel.click();
  n.backup.click();
  assert.equal(n.actions.hidden, false);
  n.render.click();
  assert.equal(n.scopeUsable['aria-pressed'], 'true');
  assert.match(n.summary.textContent, /2 条原片.*3 条标记/);
  n.scopeAll.click();
  assert.equal(n.scopeAll['aria-pressed'], 'true');
  assert.match(n.summary.textContent, /2 条原片.*4 条标记/);
  assert.ok(!requests.some((q) => q.name === 'spark_cut_export'));
  n.confirm.click();
  await flush();
  assert.deepEqual(
    requests.filter((q) => q.name === 'spark_cut_export').map((q) => q.a.selection),
    ['all'],
  );
});
test('automatic detection saves once and a new card restores every number with no second video stream', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const config = { timelines: new Map(), start: { ...takes[0], scan: true } };
  const first = fixture(true, config);
  await flush();
  const decoder = first.newest();
  assert.notEqual(decoder === first.video, true);
  assert.ok(first.n.numbers.children.every((b) => b.disabled));
  decoder.readyState = 2;
  for (let i = 0; i < 60; i++) {
    decoder.currentTime = i / 10;
    t.mock.timers.tick(16);
  }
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
test('tray has just segment-local icon filters, with counts, titles and screen reader names', async () => {
  const { n, requests } = fixture();
  await flush();
  n.keep.click();
  await flush();
  n.library.click();
  await flush();
  assert.equal(n.mix, undefined);
  assert.ok(requests.every((q) => !q.a.includeTasks && !q.a.listGroups));
  for (const [id, label, count] of [
    ['all', '全部', 1],
    ['kept', '采用', 1],
    ['backup', '备选', 0],
    ['rejected', '不用', 0],
  ]) {
    const button = n[id];
    assert.equal(button.children[0].tag, 'svg');
    assert.equal(button.children[1].textContent, String(count));
    assert.equal(button.title, label);
    assert.equal(button['aria-label'], label + '，' + count + ' 条');
    if (id === 'rejected') {
      // No longer offered. The tab only appears for marks from older versions.
      assert.equal(button.hidden, true);
      assert.equal(n.drop, undefined);
      continue;
    }
    button.click();
    assert.equal(button['aria-pressed'], 'true');
  }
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
test('entire film ruler shows all boundaries, supports direct selection, and refuses out-of-order edits', async () => {
  const { n, video } = fixture();
  await flush();
  assert.equal(n.seekMarks.children.length, 2);
  n.numbers.children[0].click();
  assert.equal(n.seekMarks.hidden, false);
  n.split.click();
  assert.equal(Number(n.cutDrag.min), 0);
  assert.equal(Number(n.cutDrag.max), video.duration);
  assert.equal(n.cutMarkers.children.length, 2);
  n.cutMarkers.children[1].click();
  assert.equal(n.cutLabel.textContent, '02 → 03');
  assert.equal(n.cutTime.value, '4.000');
  assert.equal(n.cutMarkers.children[1]['aria-pressed'], 'true');
  n.cutDrag.value = '0.5';
  n.cutDrag.oninput();
  assert.equal(video.currentTime, 0.5);
  assert.equal(n.acceptCut.disabled, true);
  n.cutDrag.value = '4.65';
  n.cutDrag.oninput();
  n.acceptCut.click();
  await flush();
  assert.equal(n.seekMarks.hidden, false);
  assert.ok(Math.abs(parseFloat(n.seekMarks.children[1].style.left) - 77.5) < 1e-8);
  assert.equal(n.numbers.children.length, 3);
});
test('precision mode locks the chosen boundary, rejects crossings and restores on cancel', async () => {
  const timelines = new Map();
  const { n, video } = fixture(true, { timelines });
  await flush();
  n.numbers.children[1].click();
  video.currentTime = 2.48;
  n.split.click();
  assert.equal(n.trim.hidden, false);
  assert.equal(video.paused, true);
  assert.equal(n.cutLabel.textContent, '01 → 02');
  assert.equal(n.cutPrev.disabled, true);
  assert.equal(n.cutNew.hidden, true);
  assert.equal(n.previewCut, undefined);
  for (const control of [n.split, n.framePrev, n.frameNext]) {
    assert.equal(control.children[0].tag, 'svg');
    assert.equal(control.textContent, '');
  }
  assert.match(n.frameNext.title, /前进 10 毫秒/);
  assert.match(n.framePrev['aria-label'], /后退 10 毫秒/);
  n.frameNext.click();
  assert.equal(n.cutTime.value, '2.490');
  n.cutTime.value = '4.01';
  n.cutTime.oninput();
  assert.equal(n.acceptCut.disabled, true);
  n.cancelCut.click();
  assert.equal(n.trim.hidden, true);
  assert.equal(video.currentTime, 2.48);
  assert.equal(video.paused, false);
  assert.equal(n.numbers.children[1]['aria-pressed'], 'true');
  assert.deepEqual(timelines.get('10').shotStarts, [0, 2, 4]);
  assert.equal(timelines.get('10').manual, false);
  n.split.click();
  n.cutNext.click();
  assert.equal(n.cutNext.disabled, true);
  assert.equal(n.cutTime.value, '4.000');
  n.cutTime.value = '4.123';
  n.cutTime.oninput();
  video.onclick();
  video.emit('timeupdate');
  assert.equal(video.paused, true);
  assert.equal(video.currentTime, 4.123);
  n.acceptCut.click();
  await flush();
  assert.deepEqual(timelines.get('10').shotStarts, [0, 2, 4.123]);
});
test('frame stepping uses decoded presentation times and never assumes 30 fps', async () => {
  for (const frames of [
    [1.92, 1.96, 2, 2.04, 2.08],
    [1.9, 1.958291, 2, 2.041709, 2.085],
    [1.95, 1.98, 2, 2.017, 2.033, 2.075],
  ]) {
    const timelines = new Map();
    const { n, video } = fixture(true, { timelines });
    await flush();
    video.requestVideoFrameCallback = (fn) => {
      queueMicrotask(() =>
        fn(0, { mediaTime: frames.filter((f) => f <= video.currentTime + 0.000001).at(-1) ?? frames[0] }),
      );
      return 1;
    };
    video.currentTime = 2;
    n.split.click();
    assert.match(n.framePrev.title, /上一帧/);
    assert.match(n.frameNext['aria-label'], /下一帧/);
    n.frameNext.click();
    await flush();
    assert.equal(video.currentTime, frames[3]);
    n.framePrev.click();
    await flush();
    assert.equal(video.currentTime, 2);
    n.framePrev.click();
    await flush();
    assert.equal(video.currentTime, frames[1]);
    n.acceptCut.click();
    await flush();
    assert.deepEqual(timelines.get('10').shotStarts, [0, frames[1], 4]);
  }
});
test('an unavailable frame callback falls back to 10 ms, cancelled probes cannot alter playback', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { n, video } = fixture();
  await flush();
  const callbacks = [];
  video.requestVideoFrameCallback = (cb) => callbacks.push(cb);
  video.currentTime = 2;
  n.split.click();
  n.frameNext.click();
  assert.equal(n.acceptCut.disabled, true);
  t.mock.timers.tick(500);
  await flush();
  assert.match(n.frameNext.title, /前进 10 毫秒/);
  assert.equal(n.frameNext.children[0].tag, 'svg');
  assert.equal(video.currentTime, 2.01);
  n.cancelCut.click();
  assert.equal(video.currentTime, 2);
  n.split.click();
  n.framePrev.click();
  n.cancelCut.click();
  for (const callback of callbacks) callback(0, { mediaTime: 1.8 });
  await flush();
  assert.equal(n.trim.hidden, true);
  assert.equal(video.currentTime, 2);
});
test('manual timing survives a card reload, repeated notifications and switching away and back', async () => {
  const timelines = new Map();
  const f = fixture(true, { timelines });
  await flush();
  f.video.currentTime = 2.75;
  f.n.split.click();
  assert.deepEqual(timelines.get('10').shotStarts, [0, 2, 4]);
  assert.equal(timelines.get('10').manual, false);
  f.n.acceptCut.click();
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
  assert.doesNotMatch(n.feedback.textContent, /旧标记|重新标记/);
  assert.equal(n.numbers.children[0]['aria-pressed'], 'true');
  assert.equal(n.keep.title, '更新为当前镜头范围');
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
  for (const key of ['keep', 'maybe', 'memo']) assert.equal(n[key].disabled, false);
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
  n.search.value = '整段';
  n.search.oninput();
  assert.match(n.rows.children[0].children[1].title, /整段/);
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
  assert.match(n.options.children[0].title, /整段采用/);
  n.version.click();
  assert.match(n.total.textContent, /1 条整段.*6\.0 秒/);
  n.render.click();
  assert.match(n.summary.textContent, /1 条原片.*2 条标记/);
  n.sequence.click();
  assert.equal(video.loop, false);
  video.currentTime = 6;
  video.emit('ended');
  assert.equal(video.paused, true);
  assert.equal(n.sequence.textContent, '预览成片');
  n.maybe.click();
  await flush();
  assert.equal(items()[0].note, '整条节奏好');
  assert.match(n.total.textContent, /1 镜.*2\.0 秒/);
  n.maybe.click();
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
  assert.match(n.total.textContent, /1 条整段.*1 镜.*8\.0 秒/);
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

const clip = (taskId, shot) => ({
  taskId,
  paragraphId: takes.find((t) => t.taskId === taskId).paragraphId,
  source: takes.find((t) => t.taskId === taskId).source,
  shot,
  start: (shot - 1) * 2,
  end: shot * 2,
  decision: 'keep',
  note: '',
});
const decode = (film) => {
  film.emit('loadedmetadata');
  film.readyState = 4;
};
test('other segments open from their own panel and never appear among the versions', async () => {
  const other = { taskId: '77', source: 'canvas', paragraphId: B, segmentName: '海边8-5-2', versions: 3, resolution: '720p', session: '海边 第8集' };
  const { n, requests } = fixture(true, { others: [other, { ...other, taskId: '78', versions: 0, version: 3, shotCount: 2 }, { ...other, taskId: '10' }] });
  await flush();
  n.version.click();
  const versions = n.options.children.map((b) => b.value);
  assert.ok(!versions.includes('77'));
  assert.equal(versions.filter((id) => id === '10').length, 1, 'a listed take is not repeated');
  assert.equal(versions.at(-1), '78', 'an earlier take of this segment is a version');
  assert.match(n.options.children.at(-1).children[0].textContent, /V3.*SD-B20000/);
  assert.match(n.options.children.at(-1).children[1].textContent, /2 镜/);
  assert.doesNotMatch(n.options.children.at(-1).title, /较早版本|旧版/);
  assert.equal(n.segments.hidden, false);
  n.segments.click();
  assert.equal(n.versions.hidden, true, 'only one menu is open');
  assert.equal(n.segmentFind.hidden, true);
  const [row, ...rest] = n.segmentRows.children;
  assert.equal(rest.length, 0);
  assert.match(row.title, /海边8-5-2 · SD-[A-Z0-9]{6} · 3 版 · 720p · 海边 第8集/);
  row.click();
  await flush();
  assert.equal(n.segmentPanel.hidden, true);
  assert.equal(requests.findLast((r) => r.name === 'spark_cut_play').a.taskId, '77');

  const many = Array.from({ length: 9 }, (_, i) => ({ ...other, taskId: '8' + i, segmentName: '海边9-1-' + (i + 1) }));
  const long = fixture(true, { others: many });
  await flush();
  long.n.segments.click();
  assert.equal(long.n.segmentFind.hidden, false);
  long.n.segmentQuery.value = '9-1-4';
  long.n.segmentQuery.oninput();
  assert.deepEqual(long.n.segmentRows.children.map((b) => b.value), ['83']);

  const none = fixture(true);
  await flush();
  assert.equal(none.n.segments.hidden, true);
});

test('a sequence prepares the next films behind the current one and switches without a pause or a request', async () => {
  const initial = [clip('10', 1), clip('10', 2), clip('11', 2), clip('10', 3)];
  const { n, video, videos, requests } = fixture(true, { waits: true, initial });
  await flush();
  const lookups = () => requests.filter((r) => r.name === 'spark_cut_play').map((r) => r.a.taskId);
  const standby = () => videos.filter((v) => v.mounted && v.className === 'ahead standby');
  n.library.click();
  await flush();
  n.sequence.click();
  await flush();
  assert.deepEqual(lookups(), ['11']);
  assert.equal(standby().length, 2);
  const other = standby().find((v) => v.src.includes('/11.mp4'));
  const later = standby().find((v) => v.src.includes('/10.mp4'));
  standby().forEach(decode);
  assert.deepEqual([other.currentTime, later.currentTime], [2, 4]);
  // Shots 1 and 2 touch: the film simply plays on.
  let paused = 0;
  video.addEventListener('pause', () => paused++);
  video.currentTime = 1.99;
  video.emit('timeupdate');
  assert.equal(paused, 0);
  assert.equal(video.currentTime, 1.99);
  assert.equal(n.numbers.children[1]['aria-pressed'], 'true');
  // The switch happens within the same call. Nothing is loaded or awaited.
  video.currentTime = 3.99;
  video.emit('timeupdate');
  assert.equal(other.className, 'ahead');
  assert.equal(other.paused, false);
  assert.equal(other.currentTime, 2);
  assert.equal(video.mounted, false);
  assert.equal(n.switchLabel.hidden, true);
  assert.match(n.version.title, /V2/);
  assert.deepEqual(lookups(), ['11']);
  await flush();
  standby().forEach(decode);
  other.currentTime = 3.99;
  other.emit('timeupdate');
  await flush();
  assert.equal(later.className, 'ahead');
  assert.equal(later.currentTime, 4);
  assert.equal(standby().length, 0);
  later.currentTime = 6;
  later.emit('ended');
  await flush();
  assert.equal(n.sequence.textContent, '预览成片');
  assert.equal(later.loop, true);
});

test('a film that is not ready in time is awaited once, and stopping releases every waiting film', async () => {
  const initial = [clip('10', 1), clip('11', 2), clip('10', 3)];
  const { n, video, videos, requests } = fixture(true, { waits: true, initial });
  await flush();
  n.library.click();
  await flush();
  n.sequence.click();
  await flush();
  const slow = videos.find((v) => v.className === 'ahead standby' && v.src.includes('/11.mp4'));
  slow.readyState = 0;
  const count = videos.length;
  video.currentTime = 1.99;
  video.emit('timeupdate');
  await flush();
  assert.equal(video.paused, true);
  assert.equal(videos.length, count, 'the same film is used, not a second one');
  decode(slow);
  slow.emit('seeked');
  await flush();
  assert.equal(slow.className, 'ahead');
  assert.equal(slow.paused, false);
  assert.equal(requests.filter((r) => r.name === 'spark_cut_play' && r.a.taskId === '11').length, 1);
  assert.ok(videos.some((v) => v.mounted && v.className === 'ahead standby'));
  n.sequence.click();
  await flush();
  assert.equal(n.sequence.textContent, '预览成片');
  assert.ok(!videos.some((v) => v.mounted && v.className === 'ahead standby'));
  assert.equal(slow.paused, true);
  // A chosen version always asks for a current link.
  const asked = () => requests.filter((r) => r.name === 'spark_cut_play').length;
  const before = asked();
  chooseVersion(n, '10');
  await flush();
  assert.equal(asked(), before + 1);
});

test('stopping while the next film is still loading keeps the current film', async () => {
  const initial = [clip('10', 1), clip('11', 2)];
  const { n, video, videos } = fixture(true, { waits: true, initial });
  await flush();
  n.library.click();
  await flush();
  n.sequence.click();
  await flush();
  const slow = videos.find((v) => v.className === 'ahead standby');
  slow.readyState = 0;
  video.currentTime = 1.99;
  video.emit('timeupdate');
  await flush();
  n.sequence.click();
  await flush();
  decode(slow);
  slow.emit('seeked');
  slow.emit('canplay');
  await flush();
  assert.equal(slow.mounted, false);
  assert.equal(slow.hasAttribute('src'), false);
  assert.match(n.version.title, /V1/);
  assert.equal(n.switchLabel.hidden, true);
  assert.equal(n.sequence.textContent, '预览成片');
});

test('the actual embedded player compares a shot, saves three decisions, reorders, plays and exports from the card', async () => {
  let { n, video, newest, requests, items, film, receive } = fixture();
  await flush();
  assert.ok(!n.deck.hidden);
  assert.match(n.version.title, /V1/);
  n.version.click();
  assert.match(n.options.children[1].title, /SD-B20000/);
  n.version.click();
  assert.match(n.spec.title, /模型一.*720p/);
  n.numbers.children[1].click();
  assert.equal(video.currentTime, 2);
  n.seek.oninput({ target: { value: 0.5 } });
  assert.equal(video.currentTime, 3);
  // The rail keeps the whole film and marks the chosen shot on it.
  assert.equal(n.time.textContent, '0:03');
  assert.equal(n.duration.textContent, '0:06');
  assert.equal(n.seekFocus.hidden, false);
  assert.ok(Math.abs(parseFloat(n.seekSpan.style.left) - 100 / 3) < 0.01);
  assert.ok(Math.abs(parseFloat(n.seekSpan.style.width) - 100 / 3) < 0.01);
  n.seek.oninput({ target: { value: 0.9 } });
  assert.ok(Math.abs(video.currentTime - 5.4) < 1e-9);
  assert.equal(n.whole['aria-pressed'], 'true');
  assert.equal(n.seekFocus.hidden, true);
  n.numbers.children[1].click();
  assert.equal(video.currentTime, 2);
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
  assert.match(n.spec.title, /模型二.*480p/);
  assert.equal(n.modelName.textContent, '模型二');
  assert.equal(n.resolution.textContent, '480p');
  n.maybe.click();
  await flush();
  n.numbers.children[2].click();
  n.maybe.click();
  await flush();
  n.numbers.children[0].click();
  n.keep.click();
  await flush();
  assert.deepEqual(
    items().map((v) => v.decision),
    ['keep', 'maybe', 'maybe', 'keep'],
  );
  n.library.click();
  await flush();
  assert.equal(n.rows.children.length, 2);
  n.search.value = '表情自然';
  n.search.oninput();
  assert.equal(n.rows.children.length, 1);
  assert.equal(n.actions.hidden, false);
  assert.equal(n.total.hidden, true);
  assert.equal(n.sequence.hidden, true);
  assert.equal(n.render.disabled, false);
  n.render.click();
  assert.equal(n.alert.hidden, false);
  n.scopeAll.click();
  assert.equal(n.scopeAll['aria-pressed'], 'true');
  assert.match(n.exportContext.textContent, /不受搜索限制/);
  n.cancel.click();
  assert.equal(n.alert.hidden, true);
  n.search.value = '';
  n.search.oninput();
  n.rows.children[1].children[3].click();
  await flush();
  assert.deepEqual(film(), ['11:1', '10:2']);
  assert.equal(items()[0].taskId, '10');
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
  assert.match(n.summary.textContent, /2 条原片.*2 条标记/);
  assert.ok(!requests.some((q) => q.name === 'spark_cut_export'));
  n.confirm.click();
  await flush();
  assert.equal(n.openFolder.hidden, false);
  assert.match(n.openFolder.title, /\/fake\/SparkAI-test/);
  assert.equal(n.total.hidden, true);
  n.openFolder.click();
  await flush();
  assert.deepEqual(requests.at(-1).a, { jobId: '00000000-0000-4000-8000-0000000000aa', confirmOpen: true });
  assert.equal(requests.filter((q) => q.name === 'spark_cut_export').length, 1);
  assert.ok(requests.every((q) => q.name.startsWith('spark_cut_')));
  receive({ method: 'ui/resource-teardown', id: 100 });
  assert.equal(n.deck.hidden, true);
});
test('a missing or timed-out video refreshes once, never downloads and cannot reopen after teardown', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { n, receive, requests, video } = fixture();
  await flush();
  const playCalls = () => requests.filter((r) => r.name === 'spark_cut_play');
  const show = (structuredContent) =>
    receive({ method: 'ui/notifications/tool-result', params: { structuredContent } });
  show({ state: 'no_preview', id: '10', paragraphId: A, source: 'session' });
  await flush();
  assert.equal(playCalls().length, 1);
  assert.ok(video.src.includes('/10.mp4'));
  t.mock.timers.tick(15000);
  await flush();
  assert.equal(n.quick.hidden, false);
  assert.equal(playCalls().length, 1);
  receive({ method: 'ui/notifications/tool-result', params: result(takes[1]) });
  t.mock.timers.tick(15000);
  await flush();
  assert.equal(playCalls().length, 2);
  assert.equal(playCalls().at(-1).a.taskId, '11');
  video.emit('loadeddata');
  t.mock.timers.tick(20000);
  await flush();
  assert.equal(n.deck.hidden, false);
  show({ state: 'no_preview', id: '10', paragraphId: A, source: 'session' });
  receive({ method: 'ui/resource-teardown', id: 50 });
  await flush();
  assert.equal(n.deck.hidden, true);
  assert.equal(video.src, undefined);
  assert.ok(
    requests.every((r) => ['spark_cut_list', 'spark_cut_play', 'spark_cut_timeline'].includes(r.name)),
  );
});
test('a host without callback support retries the same valid inline stream once and never attaches a file', async () => {
  const { n, video, requests, receive } = fixture(false);
  const src = video.src;
  video.emit('error');
  await flush();
  assert.ok(src);
  assert.equal(video.src, src);
  video.emit('error');
  await flush();
  assert.equal(video.src, undefined);
  assert.match(n.status.textContent, /无法播放/);
  receive({
    method: 'ui/notifications/tool-result',
    params: { structuredContent: { id: '10', state: 'playable', display: 'unavailable' } },
  });
  assert.match(n.detail.textContent, /专属播放器/);
  assert.equal(requests.length, 0);
});
test('an expired link or a multiple-version receipt can be opened from the same card', async () => {
  const { n, video, receive, requests } = fixture();
  await flush();
  video.emit('error');
  await flush();
  const calls = () => requests.filter((r) => r.name === 'spark_cut_play');
  assert.equal(calls().length, 1);
  assert.equal(calls()[0].a.taskId, '10');
  assert.equal(n.quick.hidden, true);
  video.emit('error');
  await flush();
  assert.equal(calls().length, 1);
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

test('a segment is renamed in place of its title, without another row', async () => {
  const catalog = takes.map((t, i) => ({ ...t, version: i + 1, shotCount: 3, segmentName: '示例8-5-1' }));
  const { n, requests } = fixture(true, { linked: false, recent: catalog, catalog });
  await flush();
  n.version.click();
  assert.deepEqual([n.menuTitle.hidden, n.segmentName.hidden, n.saveName.hidden], [false, true, true]);
  n.editName.click();
  assert.deepEqual([n.menuTitle.hidden, n.editName.hidden, n.segmentName.hidden], [true, true, false]);
  assert.equal(n.segmentName.value, '示例8-5-1');
  n.segmentName.onkeydown({ key: 'Escape', preventDefault() {} });
  assert.deepEqual([n.menuTitle.hidden, n.segmentName.hidden], [false, true]);
  assert.ok(!requests.some((q) => q.name === 'spark_cut_name'));
  assert.equal(n.nameLine, undefined);
});

// V1 made shots 1 to 3 of a storyboard with four. V2 made only 2, 3 and 4.
const boarded = {
  board: [1, 2, 3, 4],
  versions: [
    { ...takes[0], version: 1, slots: [1, 2, 3] },
    { ...takes[1], version: 2, slots: [2, 3, 4], numbers: [2, 3, 4] },
  ],
};
const reuse = (n) => ({
  chips: () => n.reuseShots.children,
  texts: () => n.reuseShots.children.map((c) => c.textContent),
  on: () => n.reuseShots.children.filter((c) => c['aria-pressed'] === 'true').map((c) => c.textContent),
});
const sentText = (messages) => messages.filter((m) => m.method === 'ui/message').at(-1).params.content[0].text;

test('the first time kept shots are left out only on request, one version per shot, and an edited shot never', async () => {
  const none = fixture(true, boarded);
  await flush();
  none.n.suggest.click();
  assert.equal(none.n.reuse.hidden, true, 'nothing to choose without a kept shot');

  // Both takes hold the whole storyboard: nothing was left out so far.
  const versions = [
    { ...takes[0], version: 1, slots: [1, 2, 3] },
    { ...takes[1], version: 2, slots: [1, 2, 3] },
  ];
  const initial = [clip('10', 1), clip('10', 2), clip('11', 2)];
  const { n, messages } = fixture(true, { board: [1, 2, 3], versions, initial });
  await flush();
  n.suggest.click();
  const { chips, texts, on } = reuse(n);
  assert.deepEqual(texts(), ['01 重新生成', '02 重新生成', '02 · V1']);
  assert.equal(n.sendIdeas.disabled, true);
  for (const i of [0, 1, 2]) chips()[i].click();
  assert.deepEqual(texts(), ['01 沿用 V1', '02 · V2', '02 沿用 V1']);
  assert.equal(n.sendIdeas.disabled, false, 'no opinion is needed');
  n.numbers.children[1].click();
  n.changeText.value = '转身慢一点';
  n.changeText.oninput();
  assert.deepEqual(on(), ['01 沿用 V1']);
  assert.ok(chips()[1].disabled && chips()[2].disabled);
  assert.equal(chips()[1].textContent, '02 按意见重出');
  n.sendIdeas.click();
  await flush();
  const text = sentText(messages);
  assert.match(text, /镜头 02  转身慢一点/);
  assert.match(text, /不再生成，沿用已采用的：镜头 01 用 V1（该版第 1 镜）/);
  assert.match(text, /站位、动作、情绪.*强烈建议保留，由我决定/);
  assert.match(text, /从 1 连续编号/);
  // Without the opinion the earlier choice is back.
  n.changeText.value = '';
  n.changeText.oninput();
  assert.deepEqual(on(), ['01 沿用 V1', '02 沿用 V1']);
});

test('after a partial revision kept shots stay out by themselves, and any of them can be made again', async () => {
  // V2 left out shot 1. Its shots 2 to 4 are 1 to 3 in its own prompt.
  const initial = [clip('10', 1), clip('11', 1)];
  const reused = new Map();
  const { n, messages } = fixture(true, { ...boarded, initial, start: takes[1], reused });
  await flush();
  n.suggest.click();
  const { chips, on } = reuse(n);
  assert.deepEqual(on(), ['01 沿用 V1', '02 沿用 V2'], 'nothing has to be chosen again');
  assert.equal(n.reuseNote, undefined, 'the chips say it all');

  // An opinion names both numbers, so nobody corrects shot 2 of the prompt.
  n.numbers.children[1].click();
  n.changeText.value = '慢一点';
  n.changeText.oninput();
  n.sendIdeas.click();
  await flush();
  let text = sentText(messages);
  assert.match(text, /镜头号都是整段分镜的编号/);
  assert.match(text, /镜头 03（V2 提示词的镜头 2）  慢一点/);
  assert.match(text, /需要重新生成：镜头 03（V2 提示词的镜头 2）、04（V2 提示词的镜头 3）/);

  // The user changes their mind about shot 1. Its text is in the prompt of V1.
  chips()[0].click();
  assert.equal(chips()[0].textContent, '01 重新生成');
  assert.equal(n.sendIdeas.disabled, false);
  n.sendIdeas.click();
  await flush();
  text = sentText(messages);
  assert.match(text, /之前采用过、这次要重新生成：镜头 01。旧版和标记都保留/);
  assert.match(text, /需要重新生成：镜头 01（V1 提示词的镜头 1）、03/);
  assert.match(text, /沿用已采用的：镜头 02 用 V2（该版第 1 镜）/);
  await new Promise((r) => setTimeout(r, 600));
  assert.deepEqual(reused.get('11'), [{ slot: 1, version: 0 }]);
  // A card opened later shows the same choice.
  const later = fixture(true, { ...boarded, initial, start: takes[1], reused: new Map(reused) });
  await flush();
  later.n.suggest.click();
  assert.deepEqual(reuse(later.n).texts(), ['01 重新生成', '02 沿用 V2']);

  // Everything again, and back.
  assert.equal(n.reuseAll.textContent, '全部重出');
  n.reuseAll.click();
  assert.deepEqual(on(), []);
  n.sendIdeas.click();
  await flush();
  text = sentText(messages);
  assert.doesNotMatch(text, /沿用已采用的/);
  assert.match(text, /需要重新生成：镜头 01（V1 提示词的镜头 1）、02（V2 提示词的镜头 1）、03/);
  assert.equal(n.reuseAll.textContent, '全部沿用');
  n.reuseAll.click();
  assert.deepEqual(on(), ['01 沿用 V1', '02 沿用 V2']);
});

test('an opinion on an older version names one source per shot', async () => {
  const { n, messages } = fixture(true, { ...boarded, initial: [clip('10', 1)] });
  await flush();
  n.suggest.click();
  n.numbers.children[2].click();
  n.changeText.value = '慢一点';
  n.changeText.oninput();
  n.sendIdeas.click();
  await flush();
  const text = sentText(messages);
  assert.match(text, /镜头 03（V1 提示词的镜头 3）  慢一点/);
  // Shot 4 was only ever made in V2.
  assert.match(text, /需要重新生成：镜头 02（V1 提示词的镜头 2）、03（V1 提示词的镜头 3）、04（V2 提示词的镜头 3）/);
});

test('old feedback follows the original shot and cannot land on a new shot with its former number', async () => {
  const versions = [boarded.versions[0], { ...takes[1], version: 2, slots: [4, 1, 3] }];
  const { n, messages } = fixture(true, { versions, board: [4, 1, 3], initial: [clip('10', 2)] });
  await flush();
  n.suggest.click();
  assert.equal(n.reuse.hidden, true, 'the old shot was merged');
  n.numbers.children[0].click();
  n.changeText.value = '抬头';
  n.changeText.oninput();
  n.numbers.children[1].click();
  n.changeText.value = '回头';
  n.changeText.oninput();
  n.sendIdeas.click();
  await flush();
  const text = sentText(messages);
  assert.match(text, /镜头 02（V1 分镜 01，提示词镜头 1）  抬头/);
  assert.match(text, /V1 分镜 02（提示词镜头 2，已不在当前分镜[^）]*）  回头/);
  assert.doesNotMatch(text, /镜头 01（V1 提示词的镜头 1）  抬头/);
});

test('switching versions after a merge matches by identity or opens the whole take', async () => {
  const versions = [boarded.versions[0], { ...takes[1], version: 2, slots: [4, 1, 3] }];
  for (const [source, target] of [[0, 1], [1, -1]]) {
    const { n, newest } = fixture(true, { versions, board: [4, 1, 3] });
    await flush();
    n.numbers.children[source].click();
    chooseVersion(n, '11');
    await flush();
    newest().emit('loadeddata');
    await flush();
    assert.equal((target < 0 ? n.whole : n.numbers.children[target])['aria-pressed'], 'true');
  }
});

test('the version menu names the actual storyboard shots of partial takes', async () => {
  const { n } = fixture(true, boarded);
  await flush();
  n.version.click();
  assert.match(n.options.children[1].title, /V2.*SD-B20000.*镜头 02、03、04/);
  assert.match(n.options.children[1].children[1].textContent, /镜头 02、03、04/);
});

test('whole-take feedback on a one-shot revision overrides old keeps without dropping the old shot', async () => {
  const board = [1, 2, 3, 4, 5, 6, 7];
  const versions = [
    { ...takes[0], version: 17, slots: board },
    { ...takes[1], version: 19, slots: [5, 6], numbers: [5, 6] },
    { ...takes[1], taskId: '12', version: 20, slots: [6], numbers: [6], origin: { taskId: '11', shot: 2 } },
  ];
  const initial = board.map((i) => clip('10', i));
  initial[4] = clip('11', 1);
  const options = { versions, board, initial, start: versions[2], reused: new Map([['12', [{ slot: 6, version: 17 }]]]) };
  const { n, requests, messages } = fixture(true, options);
  await flush();
  n.suggest.click();
  assert.equal(n.sendIdeas.disabled, true);
  n.changeText.value = '动作轻一点';
  n.changeText.oninput();
  assert.equal(n.sendIdeas.disabled, false);
  assert.equal(n.ideaTitle.textContent, '镜头 06 · 修改意见');
  assert.ok(reuse(n).texts().includes('06 按意见重出'));
  n.sendIdeas.click();
  await flush();
  const text = sentText(messages);
  assert.match(text, /镜头 06（V20 提示词的镜头 1）  动作轻一点/);
  assert.match(text, /需要重新生成：镜头 06（V20 提示词的镜头 1）\n/);
  assert.doesNotMatch(text, /镜头 06 用 V17/);
  assert.match(text, /镜头 05 用 V19/);
  assert.ok(!requests.some((r) => ['spark_cut_edit', 'spark_cut_film', 'spark_submit'].includes(r.name)));
  n.changeText.value = '';
  n.changeText.oninput();
  assert.ok(reuse(n).on().includes('06 沿用 V17'));
  const later = fixture(true, { ...options, opinions: new Map([['12', [{ shot: 'whole', text: '已保存意见' }]]]) });
  await flush();
  later.n.suggest.click();
  assert.equal(later.n.sendIdeas.disabled, false);
  assert.equal(later.n.changeText.value, '已保存意见');
});

test('a whole-take opinion can be sent even when every shot is adopted', async () => {
  const initial = [clip('10', 1), clip('10', 2), clip('10', 3), clip('11', 3)];
  const { n, messages } = fixture(true, { ...boarded, initial });
  await flush();
  n.suggest.click();
  n.changeText.value = '整体亮一点';
  n.changeText.oninput();
  assert.equal(n.sendIdeas.disabled, false);
  n.sendIdeas.click();
  await flush();
  assert.match(sentText(messages), /整段  整体亮一点/);
  assert.doesNotMatch(sentText(messages), /需要重新生成：镜头 \n/);
});

test('nothing is sent when every shot is already kept', async () => {
  const initial = [clip('10', 1), clip('10', 2), clip('10', 3), clip('11', 3)];
  const { n } = fixture(true, { ...boarded, initial });
  await flush();
  n.suggest.click();
  assert.equal(n.sendLabel.textContent, '全部沿用，不需要生成');
  assert.equal(n.sendIdeas.disabled, true);
});
test('the preview follows the storyboard, and a partial take shows its original shot numbers', async () => {
  const whole = { ...clip('10', 1), shot: 'whole', start: 0, end: 6 };
  const versions = [{ ...boarded.versions[0], ends: [2, 4, 6] }, boarded.versions[1]];
  const { n, video, newest, items } = fixture(true, { ...boarded, versions, initial: [clip('11', 1), whole] });
  await flush();
  n.library.click();
  await flush();
  // Shot 2 comes from V2, the rest of V1 stays around it.
  assert.match(n.total.textContent, /3 镜.*6\.0 秒.*还缺 04/);
  n.sequence.click();
  await flush();
  assert.equal(n.sequence.textContent, '停止预览');
  assert.equal(video.currentTime, 0);
  video.currentTime = 1.99;
  video.emit('timeupdate');
  await flush();
  assert.ok(newest().src.includes('/11.mp4'));
  n.sequence.click();
  await flush();

  const partial = fixture(true, { ...boarded, start: takes[1], initial: [clip('11', 3), clip('10', 1)] });
  await flush();
  assert.deepEqual(partial.n.numbers.children.map((b) => b.textContent), ['02', '03', '04']);
  assert.match(partial.n.numbers.children[0].title, /镜头 02 · 本版第 1 镜/);
  partial.n.library.click();
  await flush();
  assert.equal(partial.n.sortShots.hidden, false);
  partial.n.sortShots.click();
  await flush();
  assert.deepEqual(partial.film(), ['10:1', '11:3']);
  assert.equal(partial.n.sortShots.hidden, true);
  // A newly kept shot joins at its place instead of at the end.
  partial.n.numbers.children[0].click();
  partial.n.keep.click();
  await flush();
  assert.deepEqual(partial.film(), ['10:1', '11:1', '11:3']);
  assert.equal(items().length, 2);
});

const aboutShot = {
  taskId: '10',
  shot: 2,
  references: [
    { label: '图片1', name: '林夏.png', used: true, kind: '图片' },
    { label: '图片2', name: '沙滩.png', used: true, kind: '图片' },
    { label: '音频1', name: '音色.mp3', used: true, kind: '音频' },
  ],
  settings: { range: { min: 4, max: 15 }, seconds: 4, originalSeconds: 2 },
  before: { version: 1, shot: 1 },
  after: { version: 2, shot: 2 },
};
test('retaking one shot again shows its original number and sends the local index separately', async () => {
  const start = { ...takes[1], taskId: '12', paragraphId: 'SD-C30000', version: 3, slots: [3], numbers: [3], origin: { taskId: '10', shot: 3 } };
  const { n, messages, requests } = fixture(true, { ...boarded, versions: [...boarded.versions, start], start, about: { ...aboutShot, shot: 1 } });
  await flush();
  n.remake.click();
  await flush();
  assert.equal(n.retakeTitle.textContent, '修改 V3 镜头 03');
  assert.deepEqual(requests.find((r) => r.name === 'spark_cut_shot').a, { taskId: '12', shot: 1 });
  n.retakeText.value = '慢一点';
  n.retakeText.oninput();
  n.sendRetake.click();
  await flush();
  assert.match(sentText(messages), /V3 镜头 03（该版提示词镜头 1）/);
});

test('one shot of an old version is handed over with its own source, pictures and length', async () => {
  const { n, messages, requests } = fixture(true, { ...boarded, about: aboutShot, initial: [clip('10', 1), clip('10', 2), clip('11', 2)] });
  await flush();
  assert.equal(n.remake.disabled, true, 'the whole film is on screen');
  assert.match(n.remake['aria-label'], /修改并单独生成/);
  n.numbers.children[1].click();
  assert.equal(n.remake.disabled, false);
  n.remake.click();
  await flush();
  assert.deepEqual([n.retake.hidden, n.ideas.hidden, n.sendRetake.disabled], [false, true, true]);
  assert.equal(messages.filter((m) => m.method === 'ui/message').length, 0, 'opening it sends nothing');
  assert.deepEqual([n.retakeTitle.textContent, n.retakeState.textContent], ['修改 V1 镜头 02', '成片 02']);
  assert.match(n.retakeLength.textContent, /原镜头 2\.0 秒，多出的留作剪辑余量/);

  // The agent judges the pictures. Only someone who wants to choose opens the list.
  assert.deepEqual([n.retakeAuto.textContent, n.retakeChoice.hidden], ['素材和衔接画面由智能体判断', true]);
  n.retakeText.value = '走得慢一点';
  n.retakeText.oninput();
  assert.equal(n.sendRetake.disabled, false, 'text alone is enough');
  n.retakeOwn.click();
  assert.equal(n.retakeChoice.hidden, false);
  const tiles = () => n.retakeMedia.children.map(({ children: [main, label, swap] }) => ({ main, label: label.textContent, swap }));
  assert.deepEqual(tiles().map((t) => t.label), ['图片1', '图片2', '音频1', '添加']);
  tiles()[0].swap.click(); // another picture for the same person
  await flush();
  tiles()[1].main.click(); // remove
  assert.equal(tiles()[0].swap.textContent, '撤销');
  tiles()[3].main.click(); // add
  await flush();
  assert.equal(tiles().length, 5);
  n.retakeFrames.children.find((c) => c.textContent === '上一镜尾帧').click();
  n.retakeSeconds.value = '40';
  n.retakeSeconds.onchange();
  assert.equal(n.retakeSeconds.value, '15', 'stays within the limits of the model');
  n.retakeText.value = '只换成正确的林夏';
  n.retakeText.oninput();
  n.sendRetake.click();
  await flush();
  const text = sentText(messages);
  for (const part of [
    '只生成这 1 个镜头',
    '最终提示词只写这一个镜头，编号镜头1。不要输出整段提示词',
    A + ' · V1 镜头 02（成片 02）',
    '任务 ID：10，这一镜在 2.00–4.00 秒',
    '修改要求：只换成正确的林夏',
    '图片1 换成 /fake/new.png，仍对应原来 @图片1 的对象',
    '去掉 图片2',
    '新增 /fake/new.png',
    '其余素材由你根据修改要求和实际画面判断',
    '时长：15 秒',
    '我指定的衔接参考图：成片上一镜的末帧（V1 镜头 1）',
    'spark_shot',
    'spark_watch',
  ])
    assert.ok(text.includes(part), part + '\n' + text);
  assert.doesNotMatch(text, /其他镜头不动|音频1/);
  assert.equal(n.retakeAuto.textContent, '已指定 换图片1、不用图片2、新增 1 个、上一镜尾帧，其余由智能体判断');
  assert.deepEqual([n.retakeLabel.textContent, n.sendRetake.disabled], ['已提交到对话', true]);
  assert.ok(requests.every((q) => q.name.startsWith('spark_cut_')));

  // Undo everything. The text of the shot stays when the panel opens again.
  tiles()[0].swap.click();
  tiles()[1].main.click();
  n.closeRetake.click();
  assert.equal(n.retake.hidden, true);
  n.remake.click();
  assert.equal(n.retakeText.value, '只换成正确的林夏');
  assert.equal(tiles()[0].swap.textContent, '替换');
});
test('a retake that cannot be sent is offered as text, and one that cannot be read says so', async () => {
  const { n } = fixture(true, { ...boarded, messageFailure: true, about: { ...aboutShot, canvas: true } });
  await flush();
  n.numbers.children[0].click();
  n.remake.click();
  await flush();
  assert.equal(n.retakeMedia.hidden, true, 'the canvas node keeps its own files');
  n.retakeText.value = '慢一点';
  n.retakeText.oninput();
  n.sendRetake.click();
  await flush();
  assert.equal(n.retakeCopy.hidden, false);
  assert.match(n.retakeCopy.value, /慢一点/);
  assert.match(n.feedback.textContent, /没有提交成功/);
  assert.equal(n.sendRetake.disabled, false);
});
test('a retake is a candidate until it is kept, then takes the place of the old shot, which can come back', async () => {
  const versions = [...boarded.versions, { ...takes[1], taskId: '12', paragraphId: 'SD-C30000', version: 3, slots: [2], numbers: [2], origin: { taskId: '10', shot: 2 } }];
  const { n, film } = fixture(true, { ...boarded, versions, start: { ...takes[1], taskId: '12', paragraphId: 'SD-C30000' }, initial: [clip('10', 1), clip('10', 2), clip('11', 3)] });
  await flush();
  assert.deepEqual(film(), ['10:1', '10:2', '11:3']);
  assert.match(n.versus.title, /对比 V1/);
  assert.match(n.keep.title, /替换成片 02 的 V1/);
  n.keep.click();
  await flush();
  assert.deepEqual(film(), ['10:1', '12:whole', '11:3']);
  n.library.click();
  await flush();
  const old = n.rows.children.find((r) => r.dataset.aside);
  const undo = old.children.at(-1);
  assert.match(undo.title, /恢复这一版/);
  undo.click();
  await flush();
  assert.deepEqual(film(), ['10:1', '10:2', '11:3']);
});
test('a version that was kept whole offers each of its shots, also when a single one is kept as well', async () => {
  const whole = { ...clip('11', 1), shot: 'whole', start: 0, end: 6 };
  const { n, messages } = fixture(true, { ...boarded, start: takes[1], initial: [clip('10', 1), whole] });
  await flush();
  n.suggest.click();
  const { chips, texts, on } = reuse(n);
  assert.deepEqual(on(), ['01 沿用 V1', '02 沿用 V2', '03 沿用 V2', '04 沿用 V2']);
  chips()[2].click();
  assert.deepEqual(texts(), ['01 沿用 V1', '02 沿用 V2', '03 重新生成', '04 沿用 V2']);
  n.sendIdeas.click();
  await flush();
  assert.match(sentText(messages), /镜头 02 用 V2（该版第 1 镜）、镜头 04 用 V2（该版第 3 镜）/);
  // The same shot kept on its own and in a whole film is offered once per version.
  const both = fixture(true, { ...boarded, start: takes[1], initial: [clip('10', 2), whole, clip('11', 1)] });
  await flush();
  both.n.suggest.click();
  assert.deepEqual(reuse(both.n).texts().filter((t) => t.startsWith('02')), ['02 沿用 V2', '02 · V1']);
});
test('looking at other versions always leaves one way back to the shot', async () => {
  const versions = [...boarded.versions, { ...takes[1], taskId: '12', paragraphId: 'SD-C30000', version: 3, slots: [2], numbers: [2], origin: { taskId: '10', shot: 2 } }];
  const { n, newest, requests } = fixture(true, { ...boarded, versions, start: { ...takes[1], taskId: '12', paragraphId: 'SD-C30000' }, initial: [clip('10', 1), clip('11', 3)] });
  await flush();
  assert.equal(n.homeward.hidden, true);
  n.context.click();
  await flush();
  assert.deepEqual([n.homeward.hidden, n.versus.hidden, n.context.hidden], [false, true, true]);
  assert.match(n.homeward.title, /回到 V3 · 02/);
  assert.ok(requests.some((q) => q.name === 'spark_cut_play' && q.a.taskId === '10'), 'the shot before it, from another version');
  n.homeward.click();
  await flush();
  assert.equal(n.vLabel.textContent, 'V3');
  assert.deepEqual([n.homeward.hidden, n.versus.hidden], [true, false]);
  // The same after comparing, but not once another version is picked by hand.
  n.versus.click();
  await flush();
  newest().emit('loadeddata');
  await flush();
  assert.deepEqual([n.vLabel.textContent, n.homeward.hidden, n.versus.hidden], ['V1', false, true]);
  n.version.click();
  n.options.children.find((b) => b.value === '11').click();
  await flush();
  assert.equal(n.homeward.hidden, true);
});
test('a film that was kept whole is split into its shots, and rows move by button', async () => {
  const versions = [{ ...boarded.versions[0], ends: [2, 4, 6] }, boarded.versions[1]];
  const { n, film } = fixture(true, { ...boarded, versions, initial: [{ ...clip('10', 1), shot: 'whole', start: 0, end: 6 }] });
  await flush();
  n.library.click();
  await flush();
  const split = n.rows.children[0].children.at(-1);
  assert.match(split.title, /拆成单个镜头/);
  split.click();
  await flush();
  assert.deepEqual(film(), ['10:1', '10:2', '10:3']);
  assert.equal(n.rows.children.length, 3);
});
