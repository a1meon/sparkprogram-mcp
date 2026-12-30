// Hold stdio open for the lifetime of the host. The first server runs directly
// in this process. Only an upgrade needs an isolate with a fresh module cache.
import { Worker, parentPort, workerData } from 'node:worker_threads';
import { randomUUID } from 'node:crypto';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { verifiedBuild, version } from './platform.mjs';

export const connectionId = workerData?.sparkConnection ?? randomUUID();

export async function connect(server) {
  if (workerData?.sparkConnection) {
    return server.connect({
      async start() { parentPort.on('message', (packet) => this.onmessage(packet)); },
      async send(packet) { parentPort.postMessage(packet); },
      async close() { parentPort.close(); },
    });
  }

  const wire = new StdioServerTransport();
  const local = { async start() {}, async close() {}, send: outgoing };
  await server.connect(local);
  const pending = new Set(), updates = new Set(), queue = [];
  let active = { receive: (p) => local.onmessage(p), stop: () => server.close() };
  let init, protocol, initialized, switching = false, closed = false, deferred;
  let running = version, seen = verifiedBuild()?.commit;

  // The candidate receives only the handshake, never a prior business call.
  function prepare(build) {
    const thread = new Worker(new URL('./server.mjs', import.meta.url), {
      workerData: { sparkConnection: connectionId },
    });
    const next = { receive: (p) => thread.postMessage(p), stop: () => thread.terminate() };
    return new Promise((resolve, reject) => {
      const fail = () => {
        clearTimeout(timeout);
        reject(new Error('新版启动失败'));
        if (active === next) shutdown();
        else void next.stop();
      };
      const timeout = setTimeout(fail, 12000);
      thread.once('error', fail);
      thread.once('exit', () => {
        if (active === next && !closed) shutdown();
        clearTimeout(timeout);
        reject(new Error('新版已停止'));
      });
      thread.on('message', (packet) => {
        if (active === next) return void outgoing(packet);
        if (packet.id !== init.id || packet.method) return;
        const info = packet.result?.serverInfo;
        if (closed || info?.name !== 'sparkprogram' || info.version !== build.version ||
            packet.result.protocolVersion !== protocol || !packet.result.capabilities?.tools) return fail();
        clearTimeout(timeout);
        next.receive(initialized);
        resolve(next);
      });
      next.receive(init);
    });
  }

  async function activate(build) {
    switching = true;
    seen = build.commit;
    try {
      const next = await prepare(build);
      if (closed) { void next.stop(); return false; }
      const previous = active;
      active = next;
      running = build.version;
      void previous.stop();
      for (const kind of ['tools', 'resources'])
        await wire.send({ jsonrpc: '2.0', method: 'notifications/' + kind + '/list_changed' });
      return true;
    } catch {
      // Keep the old service on the same connection. Do not replay requests.
      return false;
    } finally {
      switching = false;
      for (const packet of queue.splice(0)) receive(packet);
    }
  }

  function receive(packet) {
    if (closed) return;
    if (switching) return queue.push(packet);
    if (packet.method === 'initialize') init = packet;
    if (packet.method === 'notifications/initialized') initialized = packet;
    if (packet.method && packet.id != null) {
      // Another client may have completed an update of the same checkout.
      if (initialized && !pending.size) {
        const build = verifiedBuild();
        if (build && build.commit !== seen) {
          queue.push(packet);
          void activate(build);
          return;
        }
      }
      pending.add(packet.id);
      if (packet.method === 'tools/call' && packet.params?.name === 'spark_update' && packet.params.arguments?.target !== 'client')
        updates.add(packet.id);
    }
    active.receive(packet);
  }

  async function outgoing(packet) {
    if (closed) return;
    if (!packet.method && pending.delete(packet.id)) {
      if (!protocol && packet.id === init?.id) protocol = packet.result?.protocolVersion;
      const value = packet.result?.structuredContent;
      if (updates.delete(packet.id) && value?.verified && !packet.result.isError) {
        const change = value.changed || value.version !== running || value.restartRequired;
        let reloaded = false;
        if (change && pending.size) deferred = value;
        else if (change) reloaded = await activate(value);
        const result = {
          ...value, reloaded, activeVersion: running,
          restartRequired: !!change && !reloaded && !deferred,
          ...(deferred ? { reloadPending: true, message: '已更新，当前调用结束后自动切换。用 spark_health 核对运行版本。' }
            : reloaded ? { message: '已更新并在当前连接加载新版，无需重启客户端。' }
            : change ? { message: '已安装新版，但切换失败，保留原连接。请仅重新连接 SparkProgram MCP。' } : {}),
        };
        packet.result = { ...packet.result, structuredContent: result, content: [{ type: 'text', text: JSON.stringify(result) }] };
      }
    }
    await wire.send(packet);
    if (deferred && !pending.size && !switching && !closed) {
      const build = deferred;
      deferred = undefined;
      void activate(build);
    }
  }

  function shutdown() {
    if (closed) return;
    closed = true;
    void active.stop();
    void wire.close();
  }
  wire.onmessage = receive;
  wire.onclose = shutdown;
  process.stdin.once('end', shutdown);
  await wire.start();
}
