import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { withSelections, askParameters } from '../src/parameters.mjs';
import { Deliveries, toolResponse, firstDelivery } from '../src/delivery.mjs';
import { mediaOrigin } from '../src/playback.mjs';

test('a card wakes on phase changes while the agent waits for completion of the same single probe', async () => {
  const q = new Deliveries((fn) => fn(), { interval: 2 });
  const states = ['queued', 'running', 'playable'];
  const { deliveryId } = q.start('A', async () => ({ state: states.shift() }));
  const wait = (watchState) => q.read('A', { deliveryId, waitSeconds: 1, watchState });
  const agent = wait();
  assert.equal((await wait('waiting')).state, 'queued');
  assert.equal((await wait('queued')).state, 'running');
  assert.equal((await wait('running')).state, 'playable');
  const done = await agent;
  assert.equal(done.done, true);
  assert.equal(done.cardActive, true);
  assert.equal(states.length, 0);
  await assert.rejects(q.read('B', { deliveryId, waitSeconds: 0, watchState: 'running' }), /凭据/);
});

test('real SDK form selections expose no default, preserve inputs, and re-query after model change', async (t) => {
  const mcp = new McpServer({ name: 'mock', version: '1' });
  const client = new Client(
    { name: 'fixture', version: '1' },
    { capabilities: { elicitation: { form: {} } } },
  );
  const [c, s] = InMemoryTransport.createLinkedPair();
  const rounds = [];
  client.setRequestHandler(ElicitRequestSchema, async ({ params }) => {
    const schema = params.requestedSchema;
    rounds.push(schema);
    return {
      action: 'accept',
      content: rounds.length === 1 ? { model: '模型乙' } : { duration: '6', ratio: '16:9' },
    };
  });
  mcp.registerTool('prepare', { inputSchema: {} }, async (_, extra) => {
    const invoke = async (args) => {
      const choices = args.model
        ? { duration: { min: 4, max: 8, step: 2 }, ratio: ['16:9', '9:16'], resolution: ['720p'] }
        : { model: ['模型甲', '模型乙'] };
      return askParameters(choices, args, '会话') || { args, submitted: false };
    };
    return toolResponse(
      await withSelections(mcp.server, 'spark_prepare', { resolution: '720p' }, invoke, extra),
    );
  });
  mcp.registerTool('finished', { inputSchema: {} }, async () =>
    toolResponse({
      state: 'saved',
      deliveryId: 'x',
      next: '![local](file:///a.mp4)',
      uri: 'file:///a.mp4',
      mimeType: 'video/mp4',
      bytes: 123,
      path: 'a.mp4',
    }),
  );
  await Promise.all([mcp.connect(s), client.connect(c)]);
  t.after(() => Promise.all([client.close(), mcp.close()]));
  const response = await client.callTool({ name: 'prepare', arguments: {} });
  assert.equal(response.structuredContent?.submitted, false, response.content[0].text);
  assert.deepEqual(response.structuredContent.args, {
    session: '会话',
    model: '模型乙',
    duration: 6,
    ratio: '16:9',
    resolution: '720p',
  });
  assert.deepEqual(rounds[0].properties.model.enum, ['模型甲', '模型乙']);
  assert.ok(!('default' in rounds[0].properties.model));
  assert.deepEqual(rounds[1].properties.duration.enum, ['4', '6', '8']);
  assert.deepEqual(rounds[1].required, ['duration', 'ratio']);
  const result = await client.callTool({ name: 'finished', arguments: {} });
  assert.equal(result.content.length, 1);
  assert.equal(result.structuredContent.state, 'no_preview');
  assert.doesNotMatch(JSON.stringify(result), /a\.mp4|file:\/\/|resource_link/);
});

test('decline, unsupported clients and missing options cannot trigger an upload or submission', async () => {
  const extra = { signal: new AbortController().signal };
  const tools = ['spark_prepare', 'spark_canvas_prepare', 'spark_review'];
  for (const tool of tools) {
    for (const supported of [true, false]) {
      let calls = 0;
      const server = {
        getClientCapabilities: () => (supported ? { elicitation: { form: {} } } : {}),
        elicitInput: async () => ({ action: 'decline' }),
      };
      const result = await withSelections(
        server,
        tool,
        {},
        async (args) => {
          calls++;
          return askParameters({ ratio: ['1:1', '16:9'] }, args);
        },
        extra,
        undefined,
        { fast: 0 },
      );
      assert.equal(result.status, supported ? 'cancelled' : 'needs_parameters');
      assert.equal(calls, 1);
      assert.equal(result.uploaded, false);
      assert.equal(result.submitted, false);
    }
  }
  assert.throws(() => askParameters({ ratio: [] }, {}), /未上传/);
  assert.throws(() => askParameters({ duration: { min: 0, max: 8 } }, {}), /未上传/);
});

test('terminal states, superseded canvas nodes and expired waits do not retry or resubmit', async () => {
  for (const [state, lifetime] of [
    ['failed', 1000],
    ['cancelled', 1000],
    ['timeout', 0],
    ['stopped', 1000],
  ]) {
    let attempts = 0;
    const q = new Deliveries((fn) => fn(), { interval: 2, lifetime });
    const id = q.start(
      'A',
      async () => {
        attempts++;
        return { state };
      },
      'canvas',
    );
    if (state === 'stopped') q.supersede('canvas');
    const done = await q.read('A', { deliveryId: id.deliveryId, waitSeconds: 1 });
    assert.equal(done.state, state);
    assert.equal(done.done, true);
    assert.equal(attempts, ['stopped', 'timeout'].includes(state) ? 0 : 1);
  }
  const submission = { submission: 'observed', deliveryId: 'x', id: '123' };
  assert.deepEqual(
    await firstDelivery(submission, async () => {
      throw Error('offline');
    }),
    submission,
  );
  const unknown = { submission: 'unknown' };
  assert.equal(await firstDelivery(unknown, () => assert.fail()), unknown);
});

test('the submission receipt is available while the first poll is still pending', async () => {
  const queue = new Deliveries((fn) => fn());
  const job = queue.start('A', async () => ({ state: 'running' }), 'target');
  const result = firstDelivery({ submission: 'observed', id: '123', ...job }, (args) =>
    queue.read('A', args),
  );
  try {
    const receipt = await Promise.race([result, new Promise((resolve) => setImmediate(() => resolve(null)))]);
    assert.equal(receipt?.id, '123');
    assert.equal(receipt.done, false);
    assert.equal(queue.pending, true);
  } finally {
    queue.supersede('target');
  }
});

test('a stale local delivery cannot replace the original task or leak a file path', async () => {
  const submission = { submission: 'observed', id: '17', deliveryId: 'test', paragraphId: 'SD-EXAMPLE' };
  const result = await firstDelivery(submission, async () => ({
    state: 'saved',
    deliveryId: 'test',
    path: '/old/file.mp4',
    next: 'show file',
  }));
  assert.equal(result.id, submission.id);
  assert.equal(result.paragraphId, submission.paragraphId);
  assert.equal(result.state, 'no_preview');
  assert.doesNotMatch(JSON.stringify(result), /file\.mp4|show file/);
});
test('an already completed video can still return in the submission response', async () => {
  const q = new Deliveries((fn) => fn(), { interval: 3 });
  const receipt = q.start('A', async () => ({
    state: 'playable',
    _playback: mediaOrigin + '/demo.mp4?Expires=4102444800&OSSAccessKeyId=fixture&Signature=test',
  }));
  await q.read('A', { deliveryId: receipt.deliveryId, waitSeconds: 1 });
  const ready = await firstDelivery({ submission: 'observed', id: '1', ...receipt }, (input) =>
    q.read('A', input),
  );
  assert.equal(ready.done, true);
  assert.equal(ready.state, 'playable');
  assert.equal(ready.id, '1');
  const result = toolResponse(ready, {
    tool: 'spark_submit',
    capabilities: {
      extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } },
    },
  });
  assert.equal(result.structuredContent.display, 'inline');
  assert.ok(result._meta['sparkprogram/video']);
  assert.doesNotMatch(JSON.stringify(result.content), /file:|resource_link|Signature/);
});

const question = { text: '是否确认同意？\n- 比例：16:9\n**衔接提醒：站位**\n请选择：\n1. 确认同意，生成', options: ['确认同意，生成', '修改参数', '取消'] };
function form(answer, { supported = true } = {}) {
  const seen = [];
  return {
    seen,
    getClientCapabilities: () => (supported ? { elicitation: { form: {} } } : {}),
    elicitInput: async (params, options) => {
      seen.push({ params, options });
      return answer(options, seen.length);
    },
  };
}
const waiting = (id = 'one') => ({ status: 'needs_confirmation', checkId: id, submitted: false, uploaded: false, question, next: '在对话里问' });
const accept = (choice) => ({ action: 'accept', content: { choice } });

test('the confirmation is a form that stays open, and only the user can turn it into consent', async () => {
  const extra = { signal: new AbortController().signal, requestId: 1 };
  const kept = [];
  const settle = async (item, keep) => (kept.push([item.checkId ?? item.ticket, keep]), { valid: keep, expiresAt: 'later' });
  const run = (server, result = waiting(), options = {}) =>
    withSelections(server, 'spark_check', {}, async () => result, extra, settle, { fast: 0, every: 5, ...options });

  // Long waits keep the check alive. The SDK's own limit of 60 seconds is lifted.
  const slow = form(async () => (await new Promise((r) => setTimeout(r, 60)), accept(question.options[0])));
  const yes = await run(slow);
  assert.ok(slow.seen[0].options.timeout > 24 * 3600 * 1000 && slow.seen[0].options.timeout < 2 ** 31);
  assert.ok(kept.length > 3 && kept.every(([id, keep]) => id === 'one' && keep));
  const { message, requestedSchema } = slow.seen[0].params;
  assert.equal(message, '是否确认同意？\n- 比例：16:9\n衔接提醒：站位');
  assert.deepEqual(requestedSchema.properties.choice.enum, question.options);
  assert.ok(!('default' in requestedSchema.properties.choice), 'nothing is chosen in advance');
  assert.deepEqual([yes.status, yes.confirmed, yes.checkId, yes.question], ['confirmed', true, 'one', undefined]);
  const count = kept.length;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(kept.length, count, 'nothing keeps running after the answer');

  // A canvas draft has a ticket instead.
  const node = await run(form(() => accept(question.options[0])), { ticket: 't', submitted: false, question });
  assert.deepEqual([node.confirmed, node.ticket, node.expiresAt, node.status], [true, 't', 'later', undefined]);

  // Everything else drops the check, so it can no longer be used.
  for (const [answer, status] of [
    [accept('修改参数'), 'changes_requested'],
    [accept('取消'), 'cancelled'],
    [accept('别的'), 'cancelled'],
    [{ action: 'decline' }, 'cancelled'],
    [{ action: 'cancel' }, 'cancelled'],
  ]) {
    kept.length = 0;
    const result = await run(form(() => answer));
    assert.deepEqual([result.status, result.checkId, result.confirmed], [status, undefined, undefined]);
    assert.deepEqual(kept.at(-1), ['one', false]);
  }
});

test('without a form the question goes into the conversation, and an outdated answer is asked again', async () => {
  const extra = { signal: new AbortController().signal };
  const settle = async (_, keep) => ({ valid: keep });
  const run = (server, invoke, keep = settle, options = {}) =>
    withSelections(server, 'spark_check', {}, invoke, extra, keep, options);
  // No form support, a client that refuses by itself, and a client that fails.
  for (const server of [
    form(() => assert.fail(), { supported: false }),
    form(() => ({ action: 'decline' })),
    form(() => Promise.reject(new Error('unsupported'))),
  ])
    assert.deepEqual(await run(server, async () => waiting()), waiting());

  // The service lost the check meanwhile. A yes to it does not count.
  let calls = 0;
  const server = form(() => accept(question.options[0]));
  const result = await run(
    server,
    async () => waiting('check' + ++calls),
    async (item, keep) => ({ valid: keep && item.checkId === 'check2' }),
  );
  assert.deepEqual([calls, server.seen.length, result.checkId, result.confirmed], [2, 2, 'check2', true]);
  assert.equal((await run(server, async () => waiting(), async () => null)).confirmed, undefined, 'it does not ask forever');
});

test('a new message closes the form and drops the check', async () => {
  const stop = new AbortController();
  const dropped = [];
  const server = form(({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason))));
  const call = withSelections(server, 'spark_check', {}, async () => waiting(), { signal: stop.signal }, async (item, keep) => dropped.push([item.checkId, keep]));
  setTimeout(() => stop.abort(), 10);
  await assert.rejects(call);
  assert.deepEqual(dropped, [['one', false]]);
});
