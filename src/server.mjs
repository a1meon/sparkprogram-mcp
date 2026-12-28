import { version } from './platform.mjs';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { instructions, tools } from './tools.mjs';
import { callWorker, safeError, browserStatus } from './ipc.mjs';
import { plan, publicPlan, validateFiles } from './domain.mjs';
import { health } from './doctor.mjs';
import { withSelections } from './parameters.mjs';
import { toolResponse, firstDelivery } from './delivery.mjs';
import { registerPlayer, playerMeta, playerTools, supportsPlayer } from './player.mjs';
import { updateInstallation } from './update.mjs';

const client = randomUUID();
const server = new McpServer({ name: 'sparkprogram', version }, { instructions });
registerPlayer(server);
for (const [tool, { description, schema, mode }] of Object.entries(tools)) {
  server.registerTool(
    tool,
    {
      description,
      _meta: playerTools.includes(tool) ? playerMeta : undefined,
      inputSchema: schema,
      annotations: {
        readOnlyHint: ['local', 'read'].includes(mode),
        destructiveHint: mode === 'sensitive' || tool.endsWith('prepare'),
        idempotentHint: ['local', 'read'].includes(mode),
        openWorldHint: mode !== 'local',
      },
    },
    async (input, extra) => {
      try {
        let result;
        const capabilities = server.server.getClientCapabilities();
        if (tool === 'spark_health')
          result = {
            ...health(),
            mcpConnected: true,
            videoDisplay: supportsPlayer(capabilities) ? 'inline' : 'page',
            ...(await browserStatus(client)),
          };
        else if (tool === 'spark_update') result = await updateInstallation(input);
        else if (tool === 'spark_plan') {
          const model = plan(input.prompt, input.references);
          await validateFiles(model.files);
          result = { ...publicPlan(model), uploaded: false, submitted: false };
        } else
          result = await withSelections(
            server.server,
            tool,
            input,
            (args) => callWorker({ client, tool, input: args }),
            extra,
          );
        if (tool === 'spark_submit')
          result = await firstDelivery(result, (args) =>
            callWorker({ client, tool: 'spark_delivery', input: args }),
          );
        return toolResponse(result, {
          capabilities,
          page: input.preview === 'page',
        });
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: safeError(e) }] };
      }
    },
  );
}
await server.connect(new StdioServerTransport());
