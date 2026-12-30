// The player card in a real browser, connected to the real server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { startApp } from '../fixtures/app.mjs';
import { noBrowser, openBrowser } from '../fixtures/browser.mjs';
import { shots } from '../fixtures/film.mjs';

const tag = { primary: '海边' };

test('the card plays, marks, comments and exports in a real browser', { skip: noBrowser, timeout: 150000 }, async (t) => {
  const app = await startApp(t);
  const { site } = app;
  let chat = await app.connect();
  const card = await openBrowser(app);
  const { click, inside, wait } = card;
  const text = (selector) => inside((d, s) => d.querySelector(s).textContent.trim(), selector);
  const time = () => inside((d) => d.querySelector('video').currentTime);
  const list = () => chat.call('spark_cut_list', { taskId: '900', paragraphId: 'SD-AAAAA1' });

  const { checkId } = await chat.call('spark_check', {
    tag,
    session: '海边 第8集',
    paragraphId: 'SD-AAAAA1',
    segmentName: '海边8-5-1',
    prompt: '镜头1 红色\n镜头2 花纹\n镜头3 蓝色',
    model: 'Seedance2.6',
    resolution: '720p',
    suggestedDuration: 5,
  });
  const { ticket } = await chat.call('spark_prepare', { checkId });
  const receipt = await chat.raw('spark_submit', { ticket, tag, confirmSpend: true });
  let messages = await card.show(chat, receipt);

  // The submission card turns into the player by itself.
  await wait('the film in the card', () => inside((d) => d.querySelector('video')?.videoWidth === 320));
  await wait('all shot numbers', () => inside((d, n) => d.querySelectorAll('#numbers button:not([disabled])').length === n, shots.length), 40000);
  // Rough cuts are saved first and corrected to the frame right after.
  await wait('the measured cuts', async () => (await list()).timeline?.exact, 40000);
  const { shotStarts } = (await list()).timeline;
  shotStarts.forEach((at, i) => assert.ok(Math.abs(at - shots[i]) < 0.05, 'cut ' + i + ' at ' + at));

  await t.test('playing moves on, and a shot number jumps to its place', async () => {
    if (await inside((d) => d.querySelector('video').paused)) await click('#toggle');
    const before = await time();
    await wait('playback', async () => (await time()) !== before);
    await click('#numbers button:nth-of-type(3)');
    await wait('shot 3', async () => (await time()) >= shots[2] - 0.05);
    await click('#numbers button:nth-of-type(2)');
    await wait('shot 2', async () => (await time()) < shots[2] && (await time()) >= shots[1] - 0.05);
  });
  await t.test('a mark and its note are saved', async () => {
    await click('#keep');
    await wait('the mark', async () => (await list()).items[0]?.decision === 'keep');
    await click('#memo');
    await click('#note');
    await card.type('动作最好');
    await click('#saveNote');
    await wait('the note', async () => (await list()).items[0].note === '动作最好');
    assert.equal((await list()).items[0].shot, 2);
  });
  await t.test('feedback for one shot reaches the conversation once', async () => {
    await click('#numbers button:nth-of-type(3)');
    await click('#suggest');
    await click('#changeText');
    await card.type('海浪再大一点');
    await click('#sendIdeas');
    await wait('the message', () => messages.length);
    assert.equal(messages.length, 1);
    assert.match(messages[0], /镜头\s*0?3[\s\S]*海浪再大一点/);
    await click('#closeIdeas');
  });
  await t.test('the kept shots are previewed and exported, and the folder opens', async () => {
    if (await inside((d) => d.querySelector('#tray').hidden)) await click('#library');
    await click('#sequence');
    await wait('the preview', () => inside((d) => [...d.querySelectorAll('video')].some((v) => !v.paused)));
    await click('#sequence');
    await click('#render');
    await click('#confirm');
    await click('#openFolder');
    await wait('the folder window', () => site.windows.some((w) => w.kind === 'open'));
    const { args } = site.windows.find((w) => w.kind === 'open');
    assert.equal((await readdir(args[0])).length, 3);
    assert.ok(args[0].startsWith(join(site.folder, '海边')));
  });
  await t.test('nothing scrolls sideways or is cut off in narrow and wide conversations', async () => {
    for (const width of [340, 480, 760, 1100]) {
      await card.width(width);
      await new Promise((r) => setTimeout(r, 400));
      const [inner, page] = await inside((d) => [d.documentElement.scrollWidth, d.documentElement.clientWidth]);
      assert.ok(inner <= page, width + ' px: ' + inner + ' > ' + page);
      const outside = await inside((d) =>
        [...d.querySelectorAll('.transport button, #ratings button')]
          .filter((b) => b.checkVisibility() && (b.getBoundingClientRect().right > d.documentElement.clientWidth + 1 || b.getBoundingClientRect().left < -1))
          .map((b) => b.id),
      );
      assert.deepEqual(outside, [], width + ' px');
      // The page clips what does not fit, so a wide block is cut off instead of scrolling.
      const wide = await inside((d) =>
        [...d.body.querySelectorAll('*')]
          .filter((e) => e.checkVisibility() && !e.closest('svg') && e.getBoundingClientRect().width > d.documentElement.clientWidth + 1)
          .map((e) => e.id || e.className || e.tagName),
      );
      assert.deepEqual(wide, [], width + ' px');
    }
  });
  await t.test('the old card finds its film again after a restart', async () => {
    await chat.client.close();
    await site.stopWorker();
    chat = await app.connect();
    messages = await card.show(chat, receipt);
    await wait('the film in the old card', () => inside((d) => d.querySelector('video')?.videoWidth === 320), 40000);
    assert.equal(site.paid.length, 1);
    assert.doesNotMatch(await text('#card'), /无法播放|未连接/);
  });
  assert.deepEqual(card.problems, [], 'no error in the page');
  assert.deepEqual(site.unexpected, []);
});
