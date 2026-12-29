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
      shotStarts: [0, 2, 4],
      shotCount: 3,
      _playback: mediaOrigin + '/' + v.taskId + '.mp4?Expires=4102444800&Signature=mock&OSSAccessKeyId=test',
    },
    { capabilities },
  );
const flush = () => new Promise((resolve) => setImmediate(resolve));

function fixture(bridge = true) {
  const html = playerDocument(),
    nodes = {},
    events = {},
    requests = [];
  const doc = {
    createElement(tag) {
      const handlers = {};
      return {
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
  const video = (nodes.video = Object.assign(doc.createElement('video'), {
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
  }));
  let revision = 1,
    items = [];
  const receive = (data) => events.message({ source: parent, data: { jsonrpc: '2.0', ...data } });
  const parent = {
    postMessage: (m) => {
      if (m.method !== 'tools/call') return;
      const { name, arguments: args } = m.params;
      const a = tools[name].schema.parse(args);
      requests.push({ name, a });
      const token = () => String(revision).padStart(64, '0');
      let data;
      if (name === 'spark_cut_list') data = { items, takes, revision: token() };
      else if (name === 'spark_cut_edit') {
        assert.equal(a.revision, token());
        revision++;
        items = a.items;
        data = { items, revision: token() };
      } else if (name === 'spark_cut_play') {
        const v = takes.find((t) => t.taskId === a.taskId);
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
  });
  receive({
    id: 1,
    result: { protocolVersion: '2026-01-26', hostCapabilities: bridge ? { serverTools: {} } : {} },
  });
  receive({ method: 'ui/notifications/tool-result', params: result(takes[0]) });
  video.emit('loadeddata');
  video.emit('canplay');
  return { n: nodes, video, requests, items: () => items, receive };
}
test('the actual embedded player compares a shot, saves three decisions, reorders, plays and exports from the card', async () => {
  const { n, video, requests, items, receive } = fixture();
  await flush();
  assert.ok(!n.deck.hidden);
  assert.equal(n.version.value, '10');
  assert.match(n.version.children[1].textContent, /SD-B20000/);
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
  n.version.onchange({ target: { value: '11' } });
  await flush();
  assert.ok(video.src.includes('/11.mp4'));
  video.currentTime = 0;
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
  assert.ok(video.src.includes('/10.mp4'));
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
