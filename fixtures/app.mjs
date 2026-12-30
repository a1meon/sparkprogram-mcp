// Start the real server the way a client does, on a private home folder.
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { openSite } from './site.mjs';

export const player = { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } };
const repository = new URL('../', import.meta.url);

export async function startApp(t) {
  const site = await openSite();
  // macOS limits the length of a local socket path.
  const home = await realpath(await mkdtemp(join(process.platform === 'win32' ? tmpdir() : '/tmp', 'sp-app-')));
  const folder = async (name) => {
    const path = join(home, name);
    await mkdir(path, { recursive: true });
    return path;
  };
  const media = await folder('素材'),
    saved = await folder('下载');
  site.folder = await folder('导出');
  const env = {
    ...getDefaultEnvironment(),
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'Roaming'),
    LOCALAPPDATA: join(home, 'Local'),
    TMPDIR: await folder('临时'),
    SPARK_UPLOAD_ROOTS: media,
    SPARK_DOWNLOAD_DIR: saved,
    ...(process.env.NODE_V8_COVERAGE ? { NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE } : {}),
  };
  const clients = [];
  const used = new Set();
  // Programs that use the home folder. Windows cannot delete files in use.
  const closing = [];
  t.after(async () => {
    for (const close of closing) await close();
    await Promise.all(clients.map((c) => c.close()));
    await site.close();
    await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  // Each connection is one conversation in the client.
  async function connect({ name = 'codex-test', capabilities = player, root = repository, answer } = {}) {
    const client = new Client(
      { name, version: '1' },
      { capabilities: answer ? { ...capabilities, elicitation: { form: {} } } : capabilities },
    );
    // Answer each form the way a user would, or leave it open.
    if (answer) client.setRequestHandler(ElicitRequestSchema, ({ params }, extra) => answer(params, extra));
    clients.push(client);
    const bridge = new URL('./bridge.mjs?site=' + encodeURIComponent(site.address), import.meta.url).href;
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: ['--import', bridge, fileURLToPath(new URL('src/server.mjs', root))],
        env,
        stderr: 'inherit',
      }),
    );
    const raw = (tool, input = {}) => client.callTool({ name: tool, arguments: input }, undefined, { timeout: 90000 });
    const call = async (tool, input) => {
      const reply = await raw(tool, input);
      if (reply.isError) throw new Error(tool + ': ' + reply.content[0].text);
      used.add(tool);
      return reply.structuredContent ?? JSON.parse(reply.content[0].text);
    };
    return { client, raw, call };
  }
  return { site, home, media, saved, env, used, connect, onClose: (close) => closing.push(close) };
}
