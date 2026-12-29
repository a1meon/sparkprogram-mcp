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
