import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { Runtime } from '../src/runtime.mjs';

// Minimal in-memory page contract. Nothing here can make a network request.
function fixture() {
  const { document } = parseHTML(
    '<html><body><button class="generate-header__switch">片段一</button><button aria-label="会话更多操作"></button><button aria-label="选择模型">Seedance2.0</button><button aria-label="选择时长">时长 · 4s</button><button aria-label="选择分辨率">分辨率 · 720p</button><button aria-label="选择宽高比">16 : 9</button><button aria-label="选择模型能力">全能参考</button><button aria-label="发送生成任务"></button><div class="composer-prompt-rich-input" contenteditable="true"><p>测试场景</p></div><div class="n-dropdown-option-body__label">编辑会话</div></body></html>',
  );
  let primary = '项目甲',
    clicks = 0;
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
    click: async () => {
      const e = query()[0];
      assert.ok(e);
      switch (button(e)) {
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
  };
  return {
    runtime: new Runtime({ pages: new Map([['generate', page]]), page: async () => page }),
    count: () => clicks,
    change: () => {
      primary = '项目乙';
    },
    edit: () => {
      document.querySelector('.composer-prompt-rich-input p').textContent = '内容被修改';
    },
  };
}
const tag = { primary: '项目甲' };
const getTicket = async (f) => (await f.runtime.call('A', 'spark_review', { tag, session: '片段一' })).ticket;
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
