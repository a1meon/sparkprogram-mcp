import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Runtime } from '../src/runtime.mjs';
import { hash } from '../src/domain.mjs';
import { ReceiptStore } from '../src/receipts.mjs';
import { toolResponse } from '../src/delivery.mjs';
import { findPrice, hasVideoInput, parsePrices, priceURL, Spend, tokensOf } from '../src/spend.mjs';

const account = { token: 'test-only', uid: '123', spaceId: '42' };
const spendFile = (dir) => join(dir, 'spend-' + hash(['spend', account.uid, account.spaceId]) + '.json');
const cell = (s) => '<br>' + s + '<br> ';
const head =
  '|模型 |输出视频分辨率 |<br>在线推理单价<br><br>输入不含视频<br><br>元/M token<br> |<br>在线推理单价<br><br>输入包含视频<br><br>元/M token<br> |\n|---|---|---|---|\n';
const page = (rows) => '# 价格\n\n|模型 |其他 |\n|---|---|\n|x |1 |\n\n' + head + rows.map((r) => '|' + r.join('|') + '|').join('\n') + '\n\n说明\n';
const official = page([
  ['Doubao\\-Seedance\\-2.6 ', '720p ', cell('70.00'), cell('42.00')],
  ['', '1080p ', cell('77.00'), cell('46.00')],
  ['Doubao\\-Seedance\\-2.6\\-flash ', '720p ', cell('原价 28.00`限时8折`'), cell('原价 17.00`限时8折`')],
  ['Doubao\\-Seedance\\-2.0\\-fast ', '480p、720p ', cell('37.00'), cell('不支持')],
]);

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-spend-'));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 }));
  return dir;
}
async function setup(t) {
  const dir = await folder(t);
  const receipts = new ReceiptStore(dir);
  const site = { tasks: {}, page: official, priceReads: 0, taskReads: 0, auth: 200, checks: 0, pages: [[]], details: {}, canvasReads: 0 };
  t.mock.method(globalThis, 'fetch', async (address, { method, headers }) => {
    assert.equal(method, 'GET', 'counting never writes or generates');
    if (address.href === priceURL) {
      site.priceReads++;
      assert.equal(headers, undefined, 'the price page learns nothing about the user');
      if (!site.page) throw Error('offline');
      return new Response(site.page);
    }
    if (address.pathname === '/sys/v1/module/user/list') {
      site.checks++;
      if (site.auth === 'offline') throw Error('offline');
      return Response.json({ status: site.auth, result: [] });
    }
    if (address.pathname === '/sys/v1/ai/video-asset/page') {
      const records = site.pages[Number(address.searchParams.get('cursor')) - 1];
      return Response.json({ status: site.indexStatus ?? 200, result: { pages: site.pages.length, records } });
    }
    const asset = /video-asset\/(\d+)\/detail$/.exec(address.pathname)?.[1];
    if (asset) return Response.json({ status: site.detailStatus ?? 200, result: site.details[asset] });
    const canvasId = /^\/sys\/v1\/ai\/task\/(\d+)$/.exec(address.pathname)?.[1];
    if (canvasId) {
      site.canvasReads++;
      return Response.json({ status: 200, result: { taskId: canvasId, canvasNodeId: 'n', status: 'succeeded', result: { url: 'works/' + canvasId + '.mp4' } } });
    }
    if (address.pathname === '/sys/v1/ai/conversation/1')
      return Response.json({ status: 200, result: { id: '1', title: '网页', generationTaskPage: { pages: 1, records: site.history ?? [{ taskId: '950', conversationId: '1', materialsJson: '[{"type":"image_url"}]' }] } } });
    const id = /video-generation\/task\/(\d+)$/.exec(address.pathname)?.[1];
    assert.ok(id, address.pathname);
    site.taskReads++;
    return Response.json({ status: 200, result: { taskId: id, conversationId: '1', status: 'succeeded', videoPlayUrl: 'https://xh-sparkprogram.oss-cn-hangzhou.aliyuncs.com/users/1/' + id + '.mp4?Expires=4102444800&OSSAccessKeyId=test&Signature=test', ...site.tasks[id] } });
  });
  const add = async (taskId, tokens, more = {}) => {
    site.tasks[taskId] = { usageCompletionTokens: tokens, resolution: '720p', ...more.task };
    const at = new Date().toISOString(),
      deliveryId = randomUUID();
    await receipts.save({ deliveryId, account: receipts.account(account), state: 'running', submittedAt: at, updatedAt: at, scope: { conversationId: '1' }, tag: { primary: '海边' }, isVideo: true, taskId, model: 'Seedance2.6', resolution: '720p', references: [], ...more.receipt });
    return deliveryId;
  };
  const spend = new Spend(dir);
  const chat = (session = account, book = spend) => {
    const runtime = new Runtime({ read: async () => session && ({ ...session }), receipts, spend: book });
    const client = randomUUID();
    return (tool, input = {}) => runtime.call(client, tool, input);
  };
  return { dir, site, add, chat, spend };
}

test('the official table gives the unit price by model, resolution and input video', () => {
  const rows = parsePrices(official);
  const of = (model, resolution, withVideo) => findPrice(rows, { model, resolution, withVideo })?.unit;
  assert.equal(of('Seedance2.6', '720p', false), 70);
  assert.equal(of('Seedance2.6', '1080P', true), 46);
  // SparkAI calls the flash model fast. A listed fast model stays itself.
  assert.equal(of('Seedance2.6 Fast', '720p', false), 22.4);
  assert.equal(of('seedance_26_fast', ' 720P ', true), 13.6);
  assert.equal(of('Seedance2.0 Fast', '480p', false), 37);
  // Never fall back to a neighbouring price.
  for (const args of [['Seedance2.6', '480p', false], ['Seedance2.0 Fast', '480p', true], ['Seedance2.0', '720p', false], ['Seedance2.6', '720p', undefined], ['image2', '720p', false]])
    assert.equal(of(...args), undefined, args.join());
  assert.equal(parsePrices(page([['Doubao-Seedance-2.6', '720p', '70 60', '42'], ['Doubao-Seedance-2.5', '720p', '70', '42']]))[0].plain, null);
  for (const text of ['', '<html>', official.replaceAll('元/M token', '美元/M token').replaceAll('M token', 'K token')])
    assert.throws(() => parsePrices(text), /格式有变化/);
});

test('tokens are read from every known place, and input video from the task or the receipt', () => {
  assert.equal(tokensOf({ usageTotalTokens: 5, usageCompletionTokens: 4 }), 4);
  assert.equal(tokensOf({ usageTotalTokens: '7' }), 7);
  assert.equal(tokensOf({ usageJson: '{"completion_tokens":8}' }), 8);
  assert.equal(tokensOf({ resultJson: '{"data":{"usage":{"total_tokens":9}}}' }), 9);
  assert.equal(tokensOf({ resultJson: 'broken', usageTotalTokens: 0 }), undefined);
  assert.equal(hasVideoInput({ materialsJson: '[{"type":"text"},{"type":"video_url"}]' }, {}), true);
  assert.equal(hasVideoInput({}, { references: ['图片1 视频.png'] }), false);
  assert.equal(hasVideoInput({}, { references: ['视频1 a.mp4'] }), true);
  assert.equal(hasVideoInput({}, { scope: { canvasNodeId: 'n' } }), undefined);
});

test('a delivered video reports its cost, and every full 200 yuan is announced once', async (t) => {
  const { add, chat, site } = await setup(t);
  const read = async (id, call = chat(), more) => call('spark_delivery', { deliveryId: id, waitSeconds: 20, ...more });
  const first = await read(await add('901', 1_000_000));
  assert.equal(first.state, 'playable');
  assert.deepEqual([first.spend.tokens, first.spend.cost, first.spend.unitPrice, first.spend.total], [1_000_000, 70, 70, 70]);
  assert.match(first.spend.text, /1,000,000 token，约 ¥70\.00.*累计约 ¥70\.00/);
  assert.doesNotMatch(first.spend.text, /费用提醒/);
  const call = chat();
  const id = await add('902', 5_000_000);
  // The card must not use up the reminder.
  assert.equal((await read(id, call, { watchState: 'waiting' })).spend, undefined);
  let second = await read(id, call);
  assert.equal(second.spend.total, 420);
  assert.match(second.spend.text, /费用提醒.*已超过 ¥400/);
  const shown = toolResponse(second, { tool: 'spark_delivery' }).structuredContent;
  assert.match(shown.next, /原样附上 spend\.text.*不能省略/);
  assert.doesNotMatch((await read(id, call)).spend.text, /费用提醒/);
  const third = await read(await add('903', 1_000_000));
  assert.equal(third.spend.total, 490);
  assert.doesNotMatch(third.spend.text, /费用提醒/);
  assert.match((await read(await add('904', 2_000_000))).spend.text, /已超过 ¥600/);
  assert.equal(site.priceReads, 1, 'the price list is shared for ten minutes');
});

test('spark_spend counts videos nobody waited for, groups them and changes the reminder', async (t) => {
  const { add, chat, site } = await setup(t);
  await add('901', 1_000_000);
  await add('902', 1_000_000, { receipt: { model: 'Seedance2.6 Fast', references: ['视频1 a.mp4'], tag: { primary: '山谷' } } });
  await add('903', 1_000_000, { receipt: { state: 'failed' } });
  await add('904', 1_000_000, { task: { status: 'running' } });
  const call = chat();
  const r = await call('spark_spend');
  assert.deepEqual(r.all, { videos: 2, tokens: 2_000_000, cost: 83.6 });
  assert.deepEqual(r.today, r.all);
  assert.deepEqual(r.byProject.map((g) => [g.name, g.cost]), [['海边', 70], ['山谷', 13.6]]);
  assert.equal(r.remindEvery, 200);
  assert.match(r.next, /实际扣费可能不同/);
  const reads = site.taskReads;
  assert.match((await call('spark_spend', { remindEvery: 50 })).next, /刊例价/);
  assert.equal(site.taskReads - reads, 1, 'only the running video is asked again');
  // A new step starts from here. The next one is due at 100.
  assert.equal((await call('spark_spend')).reminder, undefined);
  await add('905', 1_000_000);
  assert.match((await call('spark_spend')).reminder, /已超过 ¥150/);
  await call('spark_spend', { remindEvery: 0 });
  await add('906', 9_000_000);
  assert.equal((await call('spark_spend')).reminder, undefined);
  // A video from the website can be looked up on its own.
  site.tasks['950'] = { usageTotalTokens: 500_000, resolution: '1080p', model: 'Seedance2.6' };
  assert.equal((await call('spark_spend', { taskId: '950' })).task.cost, 38.5);
  await assert.rejects(call('spark_spend', { taskId: '904' }), /没有生成成功/);
  // Another account sees nothing of this.
  assert.equal((await chat({ ...account, uid: '9' })('spark_spend')).all.videos, 0);
});

test('a missing input type or model is retried for a saved task without asking for the rate', async (t) => {
  const { add, chat, spend, site } = await setup(t);
  const call = chat();
  await add('981', 250000);
  await spend.record(account, { taskId: '981', tokens: 250000, at: new Date().toISOString() });
  const restored = await call('spark_spend', { taskId: '981' });
  assert.deepEqual([restored.task.unitPrice, restored.task.cost, restored.all.videos], [70, 17.5, 1]);
  assert.match(restored.next, /不要向用户询问.*单价/);
  site.tasks['983'] = { model: 'Seedance2.6', resolution: '720p', usageCompletionTokens: 500000 };
  const unknown = await call('spark_spend', { taskId: '983' });
  assert.equal(unknown.task.cost, undefined);
  assert.equal(unknown.unpriced, 1);
  assert.match(unknown.next, /待补算/);
  site.tasks['983'].materialsJson = '[{"type":"video_url"}]';
  // A general spending query should repair previously imported web tasks too.
  const total = await call('spark_spend');
  assert.equal(total.all.cost, 38.5);
  assert.equal(total.unpriced, undefined);
  assert.equal((await call('spark_spend', { taskId: '983' })).task.cost, 21);
});

test('first use offline estimates from the official snapshot without locking in an old price', async (t) => {
  const { add, chat, site, dir } = await setup(t);
  site.page = null;
  const r = await chat()('spark_delivery', { deliveryId: await add('901', 2_000_000), waitSeconds: 20 });
  assert.equal(r.state, 'playable');
  assert.equal(r.spend.cost, 140);
  assert.match(r.spend.text, /2,000,000 token，约 ¥140\.00.*离线/);
  assert.match((await chat()('spark_spend')).prices.warning, /离线/);
  assert.equal(site.priceReads, 1);
  site.page = page([['Doubao-Seedance-2.6', '720p', '68', '42']]);
  assert.equal((await chat(account, new Spend(dir))('spark_spend')).all.cost, 136);
  // Later the saved list bridges an outage, and says so.
  site.page = null;
  const late = await chat(account, new Spend(dir))('spark_spend');
  assert.match(late.prices.warning, /上次保存/);
  assert.equal(late.all.cost, 136);
  for (const f of await readdir(dir)) assert.doesNotMatch(await readFile(join(dir, f), 'utf8'), /Signature|test-only/);
});

test('offline prices distinguish draft, fast and video reference, with no guesses for unsupported resolutions', async (t) => {
  const { add, chat, site } = await setup(t);
  site.page = null;
  const call = chat();
  await add('901', 1_000_000, { receipt: { model: 'Seedance2.5（样片模式）', withVideo: true }, task: { resolution: '480p' } });
  await add('902', 1_000_000, { receipt: { model: 'Seedance2.0 Fast', withVideo: false } });
  await add('903', 1_000_000, { task: { resolution: '480p' } });
  const r = await call('spark_spend');
  assert.deepEqual(r.all, { videos: 3, tokens: 3000000, cost: 79 });
  assert.equal(site.priceReads, 1);
  assert.equal(r.unpriced, 1);
  assert.match(r.next, /不要向用户询问.*单价/);
});

test('a cached bill requires fresh authentication, even without new receipts', async (t) => {
  const { add, chat, site } = await setup(t);
  const call = chat();
  await add('701', 1000000);
  assert.equal((await call('spark_spend')).all.cost, 70);
  for (const status of [401, 403, 'X20003', 'offline']) {
    site.auth = status;
    await assert.rejects(call('spark_spend', { remindEvery: 0 }), status === 'offline' ? /网络|核验/ : /登录.*spark_open/);
  }
  site.auth = 200;
  assert.equal((await call('spark_spend')).remindEvery, 200);
  assert.equal(site.checks, 6);
  site.indexStatus = 401;
  await assert.rejects(call('spark_spend'), /登录.*spark_open/);
  await assert.rejects(chat(null)('spark_spend'), /尚未登录/);
});

test('even a cached delivery never attaches spend to an expired login', async (t) => {
  const { add, chat, site } = await setup(t);
  const call = chat();
  const deliveryId = await add('711', 1000000);
  assert.equal((await call('spark_delivery', { deliveryId })).spend.cost, 70);
  site.auth = 401;
  await assert.rejects(call('spark_delivery', { deliveryId }), /登录.*spark_open/);
  site.auth = 'offline';
  assert.equal((await call('spark_delivery', { deliveryId })).spend, undefined);
});

test('successive canvas receipts recover each original video by ID even after a restart', async (t) => {
  const { add, chat, site, dir } = await setup(t);
  const scope = { projectId: '2', canvasId: '3', canvasNodeId: 'n' };
  for (const id of ['721', '722']) await add(id, 1000000, {
    receipt: { scope, withVideo: id === '722' }, task: { conversationId: null, canvasNodeId: 'n' },
  });
  await add('723', 1000000, { receipt: { scope, state: 'failed' } });
  await add('724', 1000000, { receipt: { scope, isVideo: false } });
  const first = await chat()('spark_spend');
  assert.deepEqual(first.all, { videos: 2, tokens: 2000000, cost: 112 });
  assert.equal(first.unread, undefined);
  assert.deepEqual((await chat(account, new Spend(dir))('spark_spend')).all, first.all);
  assert.equal(site.taskReads, 2);
});

test('the personal works library recovers older canvas versions without reading the latest node inputs', async (t) => {
  const { chat, site, add } = await setup(t);
  const asset = (n) => ({ id: String(n), generationTaskId: String(730 + n), userId: '123', spaceId: '42', conversationId: null });
  const scope = { projectId: '2', canvasId: '3', canvasNodeId: 'n' };
  await add('731', 1000000, { receipt: { scope, withVideo: false } });
  site.pages = [
    [asset(1), asset(1), { ...asset(3), userId: '9' }, { ...asset(4), spaceId: '9' }],
    [{ items: [asset(2), asset(2), { ...asset(5), conversationId: '6' }, asset(6)] }],
  ];
  for (const n of [1, 2, 6]) {
    const { id, generationTaskId: taskId } = asset(n);
    site.tasks[taskId] = { conversationId: null, canvasNodeId: n === 6 ? null : 'n', videoAssetId: id,
      usageCompletionTokens: 1000000, model: 'Seedance2.6', resolution: '720p' };
    site.details[id] = { asset: asset(n), generationTask: { taskId, materialsJson: '[{"type":"video_url"}]' } };
  }
  const call = chat();
  const r = await call('spark_spend');
  assert.deepEqual(r.all, { videos: 2, tokens: 2000000, cost: 112 });
  assert.equal(site.taskReads, 3);
  assert.equal((await call('spark_spend', { taskId: '732' })).task.cost, 42);
  assert.deepEqual((await call('spark_spend')).all, r.all);
});

test('films that finish together are all counted, and a damaged file is kept aside', async (t) => {
  const dir = await folder(t);
  const spend = new Spend(dir, async () => new Response(official));
  const entry = (n) => ({ taskId: String(n), at: new Date().toISOString(), tokens: 1000, model: 'Seedance2.6', resolution: '720p', withVideo: false });
  await Promise.all(Array.from({ length: 25 }, (_, n) => spend.record(account, entry(n + 1))));
  await spend.record(account, entry(1));
  assert.deepEqual((await spend.summary(account)).all, { videos: 25, tokens: 25000, cost: 1.75 });
  const file = (await readdir(dir)).find((f) => f.startsWith('spend-'));
  await writeFile(join(dir, file), '{broken');
  assert.equal((await spend.summary(account)).all.videos, 0);
  assert.ok((await readdir(dir)).some((f) => f.includes('.broken-')));
});

test('unreadable canvas versions at the front cannot starve a later batch', async (t) => {
  const { site, chat } = await setup(t);
  const call = chat();
  site.pages = [Array.from({ length: 42 }, (_, i) => {
    const id = String(800 + i);
    site.tasks[id] = {
      conversationId: null, canvasNodeId: 'same', videoAssetId: id, model: 'Seedance2.6',
      resolution: '720p', materialsJson: '[]', usageCompletionTokens: i < 40 ? undefined : 1000000,
    };
    return { userId: '123', spaceId: '42', id, generationTaskId: id };
  })];
  const initial = await call('spark_spend');
  assert.equal(initial.waiting, 2);
  const later = await call('spark_spend');
  assert.equal(later.waiting, undefined);
  assert.equal(later.unread, 40);
  assert.deepEqual(later.all, { videos: 2, tokens: 2000000, cost: 140 });
  site.tasks['800'].usageCompletionTokens = 1000000;
  assert.equal((await call('spark_spend')).all.cost, 210);
});

test('incomplete library coverage is disclosed, and a failed login on an asset is never swallowed', async (t) => {
  const { site, chat, add } = await setup(t);
  const call = chat();
  await add('321', 1000000);
  site.indexStatus = 503;
  const partial = await call('spark_spend');
  assert.equal(partial.canvasHistoryIncomplete, true);
  assert.equal(partial.all.cost, 70);
  site.indexStatus = 200;
  site.pages = [[{ id: '222', generationTaskId: '222', userId: '123', spaceId: '42' }]];
  site.tasks['222'] = { conversationId: null, canvasNodeId: 'same', videoAssetId: '222', usageCompletionTokens: 90 };
  site.detailStatus = 401;
  await assert.rejects(call('spark_spend'), /登录.*spark_open/);
});

test('charge only verified material types, including nested content and mixed inputs', () => {
  const of = (content, receipt = {}) => hasVideoInput({ materialsJson: JSON.stringify({content}) }, receipt);
  assert.equal(of([{type:'image_url'}, {type:'audio_url'}, {type:'video_url'}], {withVideo:false}), true);
  assert.equal(of([{type:'image_url'}, {type:'audio_url'}, {type:'text', text:'@视频1'}]), false);
  assert.equal(of([{type:'audio_url'}, {type:'unknown'}]), undefined);
  assert.equal(of([{type:'draft_task', draft_task:{id:'42'}}]), undefined);
  assert.equal(hasVideoInput({}, {scope:{conversationId:'1'}}), undefined);
  assert.equal(hasVideoInput({}, {references:['素材1']}), undefined);
  assert.equal(hasVideoInput({materialsJson:'[]'}, {references:['视频1 a.mp4']}), true);
});

test('a previous installation’s mispriced final is corrected, its original draft counted once, and checked after login only', async (t) => {
  const { dir, site, chat, spend } = await setup(t);
  site.page = page([['Doubao-Seedance-2.5','480p、720p','70','42'],['','1080p','77','46']]);
  const old = {taskId:'990', at:'2026-01-01T00:00:00.000Z', tokens:2000000, model:'Seedance2.5', resolution:'1080p', withVideo:false, unit:77, list:77, cost:154};
  await writeFile(spendFile(dir), JSON.stringify({items:[old]}));
  site.tasks['990'] = {usageCompletionTokens:2000000, draftSourceTaskId:'991', resolution:'1080p', model:'Seedance2.5'};
  site.tasks['991'] = {usageCompletionTokens:500000, isDraft:true, resolution:'480p', model:'Seedance2.5'};
  site.history = [{taskId:'991', conversationId:'1', materialsJson:JSON.stringify({content:[{type:'video_url'}]})}];
  site.auth=401;
  const call=chat();
  await assert.rejects(call('spark_spend'), /登录/);
  assert.equal(site.taskReads, 0);
  site.auth=200;
  const result=await call('spark_spend');
  assert.deepEqual(result.all,{videos:2,tokens:2500000,cost:113});
  assert.equal(result.unpriced,undefined);
  assert.deepEqual(result.recent.map(i=>[i.taskId,i.withVideo,i.unitPrice,i.cost]),[['991',true,42,21],['990',true,46,92]]);
  assert.equal(result.byInput[0].name,'含视频参考');
  const calls=site.taskReads;
  const again=await chat(account,new Spend(dir))('spark_spend');
  assert.deepEqual(again.all,result.all);
  assert.equal(site.taskReads,calls);
  const raw=await readFile(spendFile(dir),'utf8');
  assert.ok(raw.includes(old.at));
  assert.ok(!raw.includes('video_url'));
});

test('final with image-only draft, missing source, conflicting ID or different conversation', async (t) => {
  const {site,chat}=await setup(t);
  site.page=page([['Doubao-Seedance-2.5','480p','70','42'],['','1080p','77','46']]);
  const call=chat();
  const ask=async id=>(await call('spark_spend',{taskId:id})).task;
  for(const id of ['992','993','994','995','996']) site.tasks[id]={usageCompletionTokens:1000000,resolution:'1080p',model:'Seedance2.5',materialsJson:JSON.stringify([{type:'draft_task',draft_task:{id:'997'}}])};
  site.tasks['997']={conversationId:'8',isDraft:true,model:'Seedance2.5',usageCompletionTokens:500000,materialsJson:'[{"type":"image_url"}]'};
  assert.equal((await ask('992')).cost,undefined);
  site.tasks['997'].conversationId='1';
  site.tasks['993'].draftSourceTaskId='998';
  assert.equal((await ask('993')).cost,undefined);
  site.tasks['994'].draftSourceTaskId='994';
  assert.equal((await ask('994')).cost,undefined);
  site.tasks['995'].materialsJson='[{"type":"draft_task"}]';
  assert.equal((await ask('995')).cost,undefined);
  assert.equal((await ask('996')).cost,77);
  assert.equal((await ask('997')).cost,35);
  site.tasks['992'].materialsJson='[{"type":"video_url"}]';
  assert.equal((await ask('992')).cost,46);
});

test('mixed batches of video, audio, image and unknown inputs do not share a price', async (t) => {
  const {site,chat,add,dir}=await setup(t);
  for(let k=0;k<85;k++) {
    const refs=['video_url','image_url','audio_url','new_kind','video_url'];
    const content=[{type:'image_url'},{type:refs[k%5]}];
    await add(String(4000+k),1000000,{receipt:{references:undefined},task:{materialsJson:JSON.stringify(k%2?content:{content})}});
  }
  const call=chat();
  assert.equal((await call('spark_spend')).waiting,45);
  assert.equal((await call('spark_spend')).waiting,5);
  const r=await call('spark_spend');
  assert.equal(r.unpriced,17);
  assert.deepEqual(r.all,{videos:85,tokens:85000000,cost:34*(70+42)});
  assert.deepEqual(r.byInput.map(g=>[g.name,g.videos]),[['不含视频参考',34],['含视频参考',34],['待核实',17]]);
  assert.deepEqual((await chat(account,new Spend(dir))('spark_spend')).all,r.all);
});

test('a canvas final may use a different node, never the wrong asset or final as its input', async (t) => {
  const {site,chat}=await setup(t);
  site.page=page([['Doubao-Seedance-2.5','480p','70','42'],['','4K','31','19']]);
  const asset=n=>({userId:'123',spaceId:'42',id:n,generationTaskId:n});
  const inputs=[null,'[{"type":"draft_task","draft_task":{"id":"621"}}]','[{"type":"video_url"}]'];
  for(const [n,k] of [['620',1],['621',2]]){
    site.tasks[n]={canvasNodeId:'n'+k,videoAssetId:n,conversationId:null,isDraft:k===2,usageCompletionTokens:1000000,model:'Seedance2.5',resolution:k===2?'480p':'4k'};
    site.details[n]={asset:asset(n),generationTask:{taskId:n,materialsJson:inputs[k]}};
  }
  site.pages=[[asset('620'),asset('621')]];
  const call=chat();
  assert.deepEqual((await call('spark_spend')).all,{videos:2,tokens:2000000,cost:61});
  assert.equal((await call('spark_spend',{taskId:'620'})).task.unitPrice,19);
});

test('two finals can share one draft without paying for the draft twice', async (t) => {
  const { site, chat, dir } = await setup(t);
  site.page = page([['Doubao-Seedance-2.5','480p','70','42'],['','1080p','77','46'],['','4K','31','19']]);
  const base = { model: 'Seedance2.5', usageCompletionTokens: 1000000 };
  site.tasks['600'] = { ...base, isDraft: true, materialsJson: '[{"type":"video_url"}]' };
  site.tasks['601'] = { ...base, draftSourceTaskId: '600', resolution: '1080p' };
  site.tasks['602'] = { ...base, draftSourceTaskId: '600', resolution: '4k' };
  const call = chat();
  assert.equal((await call('spark_spend', { taskId: '601' })).all.cost, 42 + 46);
  const second = await call('spark_spend', { taskId: '602' });
  assert.deepEqual(second.all, { videos: 3, tokens: 3000000, cost: 42 + 46 + 19 });
  assert.deepEqual((await chat(account, new Spend(dir))('spark_spend')).all, second.all);
});

test('carry fractional charges across jobs and never re-import an archived ID', async (t) => {
  const dir = await folder(t);
  const book = new Spend(dir, async () => new Response(official));
  const entry = { at: new Date().toISOString(), tokens: 1, model:'Seedance2.6', resolution:'720p', withVideo:true };
  const items = Array.from({ length: 5000 }, (_, n) => ({ ...entry, taskId: String(n) }));
  await writeFile(spendFile(dir), JSON.stringify({ items, earlier: { count: 7, tokens: 1234, cost: 20 } }));
  await book.record(account, { ...entry, taskId: '5000' });
  const idx = await book.taskIndex(account);
  assert.ok(idx.incomplete.has('0'));
  const summary = await book.summary(account);
  assert.equal(summary.legacyUnverified, 7);
  assert.equal(summary.all.videos, 5001);
  assert.equal(summary.all.cost, 0);
  const tiny = { ...account, spaceId: 'small' };
  for (let n = 0; n < 120; n++) await book.record(tiny, { ...entry, taskId: String(n) });
  assert.equal((await book.summary(tiny)).all.cost, 0.01);
});

test('a late verified input replaces a mistaken price without repricing unrelated jobs', async (t) => {
  const { spend, dir } = await setup(t);
  const entry = { at: new Date().toISOString(), tokens: 1000000, model:'Seedance2.6', resolution:'720p', withVideo:false };
  await spend.record(account, { ...entry, taskId: '1' });
  await spend.record(account, { ...entry, taskId: '2' });
  const newer = new Spend(dir, async () => new Response(page([['Doubao-Seedance-2.6','720p','66','41']])));
  await newer.record(account, { ...entry, taskId: '1', withVideo:true });
  await newer.record(account, { ...entry, taskId: '2' });
  const s = await newer.summary(account);
  assert.equal(s.all.cost, 41 + 70);
});
