import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after } from 'node:test';
const temp = await mkdtemp(join(tmpdir(), 'spark-flow-'));
process.env.SPARK_DOWNLOAD_DIR = temp;
after(() => rm(temp, { force: true, recursive: true }));
const { Runtime } = await import('../src/runtime.mjs');
const { toolResponse } = await import('../src/delivery.mjs');

// Minimal in-memory page contract. Nothing here can make a network request.
function fixture() {
  const { document } = parseHTML(
    '<html><body><button class="generate-header__switch">片段一</button><button aria-label="会话更多操作"></button><button aria-label="选择模型">Seedance2.0</button><button aria-label="选择时长">时长 · 4s</button><button aria-label="选择分辨率">分辨率 · 720p</button><button aria-label="选择宽高比">16 : 9</button><button aria-label="选择模型能力">全能参考</button><button aria-label="发送生成任务"></button><div class="composer-prompt-rich-input" contenteditable="true"><p>测试场景</p></div><div class="n-dropdown-option-body__label">编辑会话</div></body></html>',
  );
  let primary = '项目甲',
    clicks = 0,
    downloads = 0;
  const button = (el) => el.getAttribute('aria-label') || el.textContent.trim();
  const wrap = (query) => ({
    locator: (s) => wrap(() => query().flatMap((e) => [...e.querySelectorAll(s)])),
    filter: ({ hasText }) =>
      wrap(() =>
        query().filter(
          (e) =>
            !hasText ||
            (hasText instanceof RegExp ? hasText.test(e.textContent) : e.textContent.includes(hasText)),
        ),
      ),
    getByRole: (role, { name }) =>
      wrap(() => query().flatMap((e) => [...e.querySelectorAll(role)].filter((b) => button(b) === name))),
    nth: (i) => wrap(() => query().slice(i, i + 1)),
    first: () => wrap(() => query().slice(0, 1)),
    waitFor: async ({ state } = {}) => assert.equal(!!query().length, state !== 'hidden'),
    count: async () => query().length,
    isVisible: async () => !!query().length,
    isEnabled: async () => true,
    evaluateAll: async (fn) => fn(query()),
    evaluate: async (fn) => fn(query()[0]),
    textContent: async () => query()[0]?.textContent || '',
    scrollIntoViewIfNeeded: async () => {},
    hover: async () => {},
    click: async () => {
      const e = query()[0];
      assert.ok(e);
      switch (button(e)) {
        case '选择模型': {
          const menu = document.querySelector('.testmodels');
          if (menu) menu.remove();
          else
            document.body.insertAdjacentHTML(
              'beforeend',
              '<div class="testmodels"><div class="n-base-select-option">模型 A</div><div class="n-base-select-option" aria-disabled="true">不可用</div><div class="n-base-select-option">模型 B</div></div>',
            );
          break;
        }
        case '下载视频':
          downloads++;
          break;
        case '编辑会话': {
          const m = document.createElement('section');
          m.className = 'n-modal';
          m.innerHTML =
            '<label>一级项目</label><div class="n-select"><span class="n-base-selection-input__content">' +
            primary +
            '</span></div><div class="n-select">该一级无二级项目</div><button>取消</button>';
          document.body.append(m);
          break;
        }
        case '取消':
          document.querySelector('.n-modal').remove();
          break;
        case '发送生成任务': {
          clicks++;
          const art = document.createElement('article');
          art.id = 'generation-task-1234567890123456789';
          art.innerHTML = '<div class="readonly-prompt">测试场景</div>';
          document.body.append(art);
          break;
        }
      }
    },
  });
  const page = {
    ...wrap(() => [document]),
    url: () => 'https://ai.sparkprogram.cn/generate',
    isClosed: () => false,
    waitForEvent: async (event) => {
      assert.equal(event, 'download');
      return { suggestedFilename: () => 'test.mp4', saveAs: (path) => writeFile(path, 'testftyp mock') };
    },
  };
  return {
    runtime: new Runtime({ pages: new Map([['generate', page]]), page: async () => page }),
    count: () => clicks,
    document,
    downloads: () => downloads,
    change: () => {
      primary = '项目乙';
    },
    edit: () => {
      document.querySelector('.composer-prompt-rich-input p').textContent = '内容被修改';
    },
  };
}
const tag = { primary: '项目甲' };
const getTicket = async (f) =>
  (
    await f.runtime.call('A', 'spark_review', {
      tag,
      session: '片段一',
      model: 'Seedance2.0',
      capability: '全能参考',
      ratio: '16:9',
      resolution: '720p',
      duration: 4,
    })
  ).ticket;
const submit = (f, ticket) => f.runtime.call('A', 'spark_submit', { ticket, confirmSpend: true, tag });

test('offline mock only: a matching reviewed draft emits one click and identifies the new 19-digit task', async () => {
  const f = fixture(),
    ticket = await getTicket(f);
  assert.equal(f.count(), 0);
  const result = await submit(f, ticket);
  assert.equal(result.id, '1234567890123456789');
  await assert.rejects(submit(f, ticket), /无效/);
  assert.equal(f.count(), 1);
});
test('offline mock only: changing the bound project after review blocks submission', async () => {
  const f = fixture(),
    ticket = await getTicket(f);
  f.change();
  await assert.rejects(submit(f, ticket), /标签/);
  assert.equal(f.count(), 0);
});
test('offline mock only: changing prompt text after review blocks submission', async () => {
  const f = fixture(),
    ticket = await getTicket(f);
  f.edit();
  await assert.rejects(submit(f, ticket), /变化/);
  assert.equal(f.count(), 0);
});

test('missing model offers only selectable options before upload or ticket issuance', async () => {
  const f = fixture();
  f.document.querySelector('.composer-prompt-rich-input p').textContent = '';
  const options = await f.runtime.call('A', 'spark_prepare', { tag, prompt: '新草稿' });
  assert.equal(options.status, 'needs_parameters');
  assert.deepEqual(options.questions, [{ key: 'model', title: '模型', options: ['模型 A', '模型 B'] }]);
  assert.equal(options.uploaded, false);
  assert.equal(options.ticket, undefined);
  assert.equal(f.count(), 0);
});

test('observed submission downloads once in the background and returns a local resource only to the initiating client', async () => {
  const f = fixture();
  f.runtime.deliveries.interval = 10;
  const { deliveryId } = await f.runtime.call('A', 'spark_submit', {
    ticket: await getTicket(f),
    confirmSpend: true,
    tag,
    deliveryMode: 'download',
  });
  const read = (client = 'A', waitSeconds = 0) =>
    f.runtime.call(client, 'spark_delivery', { deliveryId, waitSeconds });
  assert.equal((await read()).done, false);
  await assert.rejects(read('B'), /凭据/);
  const art = f.document.querySelector('article');
  art.insertAdjacentHTML('beforeend', '<div class="generate-main-item-video-body">生成中</div>');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.equal(f.downloads(), 0);
  art.querySelector('.generate-main-item-video-body').innerHTML =
    '<video></video><button aria-label="下载视频"></button>';
  const file = await read('A', 2);
  assert.equal(file.state, 'saved', file.message);
  assert.match(file.uri, /^file:.*1234567890123456789.*\.mp4$/);
  assert.equal(await readFile(file.path, 'utf8'), 'testftyp mock');
  assert.equal(toolResponse(file).content[1].mimeType, 'video/mp4');
  assert.deepEqual(await read(), file);
  await assert.rejects(read('B'), /凭据/);
  assert.deepEqual([f.count(), f.downloads()], [1, 1]);
});

test('browser mode only plays the selected result, without clicking download', async () => {
  const f = fixture();
  f.runtime.deliveries.interval = 10;
  const { deliveryId, id } = await submit(f, await getTicket(f));
  const src =
    'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/mock.mp4?Expires=4102444800&Signature=demo&OSSAccessKeyId=demo';
  f.document
    .querySelector('article')
    .insertAdjacentHTML(
      'beforeend',
      '<video src="' + src + '"></video><button aria-label="下载视频"></button>',
    );
  const response = await f.runtime.call('A', 'spark_delivery', { deliveryId, waitSeconds: 2 });
  assert.equal(response._playback, src);
  assert.equal((await f.runtime.call('A', 'spark_task', { id, preview: 'online' }))._playback, src);
  assert.equal(f.downloads(), 0);
});

test('browser preview still waits for a running card when waitSeconds is supplied', async () => {
  const f = fixture();
  const id = '12345';
  f.document.body.insertAdjacentHTML(
    'beforeend',
    '<article id="generation-task-12345"><div class="generate-main-item-video-body">生成中</div></article>',
  );
  const read = f.runtime.call('A', 'spark_task', { id, preview: 'online', waitSeconds: 1 });
  setTimeout(() => {
    f.document.querySelector('.generate-main-item-video-body').innerHTML =
      '<video src="https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/mock.mp4?Expires=4102444800&Signature=demo&OSSAccessKeyId=demo"></video>';
  }, 50);
  assert.equal((await read).state, 'playable');
  assert.equal(f.downloads(), 0);
});

test('session switch stops automatic delivery before any download', async () => {
  const f = fixture();
  f.runtime.deliveries.interval = 5;
  const { deliveryId } = await submit(f, await getTicket(f));
  f.document.querySelector('.generate-header__switch').textContent = '另一会话';
  const r = await f.runtime.call('A', 'spark_delivery', { deliveryId, waitSeconds: 2 });
  assert.equal(r.state, 'stopped');
  assert.equal(f.downloads(), 0);
});
