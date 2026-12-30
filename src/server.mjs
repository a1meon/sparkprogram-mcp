import { version } from './platform.mjs';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { instructions, tools } from './tools.mjs';
import { inputSchema, parseInput } from './listing.mjs';
import { present } from './present.mjs';
import { callWorker, safeError, workerStatus } from './ipc.mjs';
import { plan, publicPlan, validateFiles } from './domain.mjs';
import { health } from './doctor.mjs';
import { stepFor, withSelections } from './parameters.mjs';
import { toolResponse, firstDelivery, attachReview } from './delivery.mjs';
import { SignIn } from './signin.mjs';
import { ClientVersion, outdatedNote, updateClient } from './client.mjs';
import { registerPlayer, playerMeta, playerTools, supportsPlayer } from './player.mjs';

const client = randomUUID();
const signIn = new SignIn();
const clientVersion = new ClientVersion();
const server = new McpServer({ name: 'sparkprogram', version }, { instructions });
registerPlayer(server);
server.registerResource(
  'SparkProgram 使用细则',
  'sparkprogram://guide',
  { mimeType: 'text/markdown', description: '低频场景：登录、段落账本、画布、播放失败、恢复。' },
  async (uri) => ({
    contents: [
      {
        uri: uri.href,
        mimeType: 'text/markdown',
        text: await readFile(new URL('../docs/agent-guide.md', import.meta.url), 'utf8'),
      },
    ],
  }),
);
const listing = [];
for (const [tool, { description, schema, listed, mode }] of Object.entries(tools)) {
  const appOnly = tool.startsWith('spark_cut_');
  const reads = ['local', 'read'].includes(mode);
  const annotations = {
    readOnlyHint: reads,
    destructiveHint: mode === 'sensitive' || tool.endsWith('prepare'),
    idempotentHint: reads,
    openWorldHint: mode !== 'local',
  };
  const _meta = playerTools.includes(tool)
    ? playerMeta
    : appOnly
      ? { ui: { visibility: ['app'] } }
      : undefined;
  listing.push({
    name: tool,
    description,
    inputSchema: inputSchema(listed ?? schema, appOnly),
    annotations,
    ...(_meta ? { _meta } : {}),
  });
  server.registerTool(
    tool,
    { description, _meta, inputSchema: z.looseObject({}), annotations },
    async (raw, extra) => {
      try {
        const started = Date.now();
        const input = parseInput(schema, raw);
        // Nothing is uploaded before the user has agreed to the listed files.
        const step = stepFor(tool, input);
        let result;
        const capabilities = server.server.getClientCapabilities();
        const host = server.server.getClientVersion()?.name;
        // Ready by the time a film arrives. Plain diagnosis stays offline.
        if (tool !== 'spark_health') void clientVersion.check(host);
        if (tool === 'spark_health')
          result = {
            ...health(),
            mcpConnected: true,
            videoDisplay: supportsPlayer(capabilities) ? 'inline' : 'unavailable',
            ...(await workerStatus(client)),
          };
        else if (tool === 'spark_update')
          result =
            input.target === 'client'
              ? await updateClient(await clientVersion.within(host, 15000))
              : await (await import('./update.mjs')).updateInstallation(input);
        else if (tool === 'spark_replay') {
          result = await callWorker({
            client,
            tool: 'spark_delivery',
            // A task found again after a restart needs one status read first.
            input: { deliveryId: input.deliveryId, waitSeconds: 5 },
          });
          if (!result.done || result.state !== 'playable')
            throw new Error('此回执尚无可在线播放的视频，请核对原任务，勿重复提交。');
        } else if (tool === 'spark_plan') {
          const model = plan(input.prompt, input.references);
          await validateFiles(model.files);
          result = { ...publicPlan(model), uploaded: false, submitted: false };
        } else
          result = await signIn.around(
            () =>
              withSelections(
                server.server,
                step,
                input,
                (args) => callWorker({ client, tool: step, input: args }),
                extra,
                ({ checkId, ticket }, keep) =>
                  callWorker({ client, tool: 'settle', input: { checkId, ticket, keep } }),
              ),
            { tool, mode, force: tool === 'spark_open' && input.login },
          );
        if (tool === 'spark_submit')
          result = await firstDelivery(result, (args) =>
            callWorker({ client, tool: 'spark_delivery', input: args }),
          );
        if (tool === 'spark_delivery' && !input.watchState && supportsPlayer(capabilities)) {
          result = await attachReview(
            result,
            (args) => callWorker({ client, tool: 'spark_watch', input: args }),
            Math.min(10000, 52000 - (Date.now() - started)),
          );
        }
        const shown = present(step, input, result);
        if (tool === 'spark_open' || (shown?.state === 'playable' && !supportsPlayer(capabilities))) {
          const state = await clientVersion.within(host, 2500);
          if (state?.outdated) Object.assign(shown, { client: state, clientNote: outdatedNote(state) });
          else if (state && tool !== 'spark_open') shown.client = state;
        }
        return toolResponse(shown, {
          capabilities,
          tool,
          watchState: input.watchState,
        });
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: safeError(e) }] };
      }
    },
  );
}
// Publish the compact schemas. Validation above still uses the full ones.
server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: listing }));
await server.connect(new StdioServerTransport());
