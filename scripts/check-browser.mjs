// CI only. No website sign-in or live generation. Never use the user's browser profile.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('仅用于 GitHub Actions 的临时浏览器检查。');
const tmp = await mkdtemp(join(tmpdir(), 'Spark 测试 '));
process.env.SPARK_PROFILE_DIR = join(tmp, '独立 Chrome');
// The player imports platform settings. Load it only after isolating the profile.
const { checkPlayer } = await import('./check-player.mjs');
const { Session } = await import('../src/ui.mjs');
const { userDir } = await import('../src/domain.mjs');
assert.equal(userDir, process.env.SPARK_PROFILE_DIR);
const session = new Session();
try {
  const ctx = await session.launch({ headless: true });
  await ctx.setOffline(true);
  const page = await ctx.newPage();
  await page.setContent('<title>本地测试</title><button aria-label="选择模型">中文控件</button>');
  assert.equal(await page.getByRole('button', { name: '选择模型' }).textContent(), '中文控件');
  console.log(process.platform, 'Chrome', ctx.browser()?.version(), 'offline smoke OK');
  await checkPlayer(page);
} finally {
  await session.context?.close();
  await rm(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 300 });
}
