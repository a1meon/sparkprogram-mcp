import { version } from './platform.mjs';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { instructions, tools } from './tools.mjs';
import { callWorker, safeError } from './ipc.mjs';
import { plan, publicPlan, validateFiles } from './domain.mjs';
import { health } from './doctor.mjs';

const client = randomUUID();
const server = new McpServer({ name: 'sparkprogram', version }, { instructions });
for (const [tool, { description, schema, mode }] of Object.entries(tools)) {
  server.registerTool(
    tool,
    {
      description,
      inputSchema: schema,
      annotations: {
        readOnlyHint: ['local', 'read'].includes(mode),
        destructiveHint: mode === 'sensitive' || tool.endsWith('prepare'),
        idempotentHint: ['local', 'read'].includes(mode),
        openWorldHint: mode !== 'local',
      },
    },
    async (input) => {
      try {
        let result;
        if (tool === 'spark_health') result = health();
        else if (tool === 'spark_plan') {
          const model = plan(input.prompt, input.references);
          await validateFiles(model.files);
          result = { ...publicPlan(model), uploaded: false, submitted: false };
        } else result = await callWorker({ client, tool, input });
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch (e) {
        return { isError: true, content: [{ type: 'text', text: safeError(e) }] };
      }
    },
  );
}
await server.connect(new StdioServerTransport());
