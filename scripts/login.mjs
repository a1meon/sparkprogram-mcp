// Interactive only. Credentials do not transit MCP, command arguments or logs.
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { authenticate, saveSession, clearSession, verifyLogin } from '../src/http.mjs';
import { showLogin } from './login-window.mjs';
import { requirePlatform } from '../src/platform.mjs';

async function login() {
  requirePlatform();
  if (process.argv.length === 3 && process.argv[2] === '--logout') {
    await clearSession();
    console.log('已移除本机 API 会话。不会更改 Chrome 的登录状态。');
    return;
  }
  if (process.argv.length === 2) {
    console.log(await showLogin());
    return;
  }
  if (
    !process.stdin.isTTY ||
    !process.stdout.isTTY ||
    process.argv.length !== 3 ||
    process.argv[2] !== '--terminal'
  )
    throw new Error(
      '运行 node scripts/login.mjs 打开窗口。命令行登录请在自己的交互终端加 --terminal，禁止通过命令参数或聊天发送密码。',
    );
  console.log(
    'SparkAI 登录 · 仅发送至 https://apis.sparkprogram.cn 。本机用户目录将保存会话令牌，不保存密码。',
  );
  let hidden = false;
  const out = new Writable({
    write(chunk, enc, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output: out, terminal: true, historySize: 0 });
  rl.on('SIGINT', () => {
    rl.close();
    process.exitCode = 1;
  });
  let user, pass;
  try {
    user = await rl.question('账号  ');
    process.stdout.write('密码（不显示）  ');
    hidden = true;
    pass = await rl.question('');
  } finally {
    rl.close();
    process.stdout.write('\n');
  }
  if (!user || !pass) return;
  const session = await authenticate(user, pass);
  pass = '';
  await verifyLogin(session);
  await saveSession(session);
  console.log('已登录并验证账号。现在可在智能体中直接使用 SparkAI 接口。');
}
login().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
