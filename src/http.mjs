import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { lstat, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { check, hash, sleep } from './domain.mjs';
import { dir, privateDir } from './ipc.mjs';
import { system } from './platform.mjs';

const base = 'https://apis.sparkprogram.cn';
const file = join(dir, 'api-session.json');
const loginPath = '/sys/v1/user/login';
const transient = '/sys/v1/oss/sts';
export const signIn =
  '请调用 spark_open，MCP 会在桌面打开登录窗口，由用户亲自填写。不要在对话里发送账号密码或令牌。';
export const needsLogin = (text) => typeof text === 'string' && text.includes(signIn);

export function parseJSON(text) {
  return JSON.parse(text, (k, v, c) =>
    typeof v === 'number' && Number.isInteger(v) && !Number.isSafeInteger(v) ? c.source : v,
  );
}
export function id(value) {
  check(
    (typeof value === 'string' || Number.isSafeInteger(value)) && /^[\w-]{1,120}$/.test(String(value)),
    '站点未返回可识别的业务 ID。',
  );
  return String(value);
}
export function unwrap(payload, status = 200, raw = false) {
  const code = Number(payload?.status ?? payload?.code ?? status);
  if (
    [401, 403].includes(status) ||
    [401, 403].includes(code) ||
    [payload?.code, payload?.status].some((v) => String(v).toLowerCase() === 'x20003')
  )
    throw new Error('登录已失效或账号无权限。' + signIn);
  if (status === 409 || code === 409) throw new Error('画布版本冲突，请重新读取节点。未强制覆盖。');
  if (!(status >= 200 && status < 300 && code === 200)) {
    const actual = status === 200 ? code : status;
    throw Object.assign(
      new Error('SparkAI 请求未完成（状态 ' + actual + '），请核对权限与参数，写入操作不可盲目重试。'),
      { code: 'SPARK_STATUS', status: actual },
    );
  }
  if (payload?.status != null && Object.hasOwn(payload, 'result')) return payload.result;
  if (payload?.code != null && Object.hasOwn(payload, 'data')) return payload.data;
  if (raw && payload?.AccessKeyId) return payload;
  throw new Error('SparkAI 响应结构有变化，请核对原操作，不要重复提交。');
}
async function send(method, path, { query, body, session, transport = fetch, signal } = {}) {
  check(/^\/sys\/v1\/[\w/-]+$/.test(path), '非法业务请求。');
  const url = new URL(path, base);
  for (const [k, v] of Object.entries(query ?? {})) if (v != null) url.searchParams.set(k, String(v));
  const headers = { p: '5', Accept: 'application/json' };
  if (body != null) headers['Content-Type'] = 'application/json';
  if (session) {
    headers.t = session.token;
    if (session.spaceId) headers['X-Space-Id'] = session.spaceId;
  }
  let res, data;
  try {
    const timeout = AbortSignal.timeout(30000);
    res = await transport(url, {
      method,
      headers,
      body: body == null ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const text = await res.text();
    data = parseJSON(text);
  } catch {
    if (res && !res.ok) return unwrap({}, res.status);
    throw Object.assign(
      new Error(
        'SparkAI 网络或响应异常。' +
          (method === 'GET' ? '请检查网络。' : '写入结果不明确，请先核对原操作，不要重复提交。'),
      ),
      { code: 'SPARK_TRANSPORT' },
    );
  }
  return unwrap(data, res.status, path === transient);
}

function valid(session) {
  check(
    typeof session?.token === 'string' && /^[\x21-\x7e]{1,16384}$/.test(session.token),
    '登录信息无效。' + signIn,
  );
  return {
    token: session.token,
    uid: id(session.uid),
    spaceId: session.spaceId == null || session.spaceId === '' ? '' : id(session.spaceId),
  };
}
export async function authenticate(userName, passWord, transport = fetch, signal) {
  check(userName.trim() && passWord, '请输入账号和密码。');
  return valid(
    await send('POST', loginPath, { body: { userName: userName.trim(), passWord }, transport, signal }),
  );
}
export async function verifyLogin(session, transport = fetch, signal) {
  const result = await send('GET', '/sys/v1/module/user/list', {
    session: valid(session),
    transport,
    signal,
  });
  check(Array.isArray(result) || Array.isArray(result?.records), '无法确认当前账号模块。');
}
export async function saveSession(session) {
  await privateDir();
  const tmp = file + '.' + randomUUID();
  try {
    await writeFile(tmp, JSON.stringify(valid(session)), { flag: 'wx', mode: 0o600 });
    await rename(tmp, file);
  } finally {
    await unlink(tmp).catch(() => {});
  }
}
export async function clearSession() {
  await unlink(file).catch((err) => {
    if (err.code !== 'ENOENT') throw err;
  });
}
export async function loadSession() {
  try {
    const s = await lstat(file);
    check(
      s.isFile() && s.size < 32000 && (system.windows || (s.uid === process.getuid() && !(s.mode & 0o077))),
      '本机 API 会话文件权限异常。',
    );
    let session;
    try {
      session = parseJSON(await readFile(file, 'utf8'));
    } catch {
      throw new Error('会话文件不可读。' + signIn);
    }
    try {
      return valid(session);
    } catch {
      throw new Error('本机登录记录不完整。' + signIn);
    }
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}
// Only status reads may be repeated. A failed write always needs a manual check.
export const transientRead = (error) =>
  error?.method === 'GET' &&
  (error.code === 'SPARK_TRANSPORT' ||
    (error.code === 'SPARK_STATUS' && (error.status === 429 || error.status >= 500)));
export class SparkHTTP {
  constructor(session, transport = fetch, read = loadSession) {
    this.session = valid(session);
    this.identity = hash(this.session);
    this.transport = transport;
    this.read = read;
  }
  async verify() {
    check(hash(await this.read()) === this.identity, '登录已经切换，请重新调用 spark_open。');
  }
  async request(method, path, body, query) {
    const attempt = async () => {
      await this.verify();
      return send(method, path, { body, query, session: this.session, transport: this.transport });
    };
    const started = Date.now();
    try {
      return await attempt();
    } catch (error) {
      // Repeat one dropped read, for example on a stale keep-alive socket.
      // Never repeat a write, an HTTP status or a request that timed out.
      if (method !== 'GET') throw error;
      if (error.code === 'SPARK_TRANSPORT' && Date.now() - started < 3000) {
        await sleep(150);
        return attempt().catch((e) => {
          throw e.code ? Object.assign(e, { method }) : e;
        });
      }
      throw error.code ? Object.assign(error, { method }) : error;
    }
  }
  get(path, query) {
    return this.request('GET', path, undefined, query);
  }
  post(path, body) {
    return this.request('POST', path, body);
  }
  put(path, body) {
    return this.request('PUT', path, body);
  }
}
