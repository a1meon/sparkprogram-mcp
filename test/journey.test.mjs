// The whole program at once: a real client, server, background service, local
// files and storage library. Only the website and system windows are stand-ins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { ToolListChangedNotificationSchema, ResourceListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { startApp } from '../fixtures/app.mjs';
import { shots } from '../fixtures/film.mjs';
import { tools } from '../src/tools.mjs';

const tag = { primary: '海边' };
const session = '海边 第8集';
const png = (size) => Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), Buffer.alloc(size, 7)]);
const until = async (ready) => {
  for (let n = 0; n < 100 && !ready(); n++) await new Promise((r) => setTimeout(r, 100));
};
const segment = (n, more) => ({
  tag,
  session,
  segmentName: '海边8-5-' + n,
  prompt: '镜头1 红色\n镜头2 花纹\n镜头3 蓝色 ' + n,
  model: 'Seedance2.6',
  resolution: '720p',
  suggestedDuration: 5,
  ...more,
});

test('every tool works from the client to the website and back', { timeout: 150000 }, async (t) => {
  const app = await startApp(t);
  const { site } = app;
  let { call, raw, client } = await app.connect();
  const step = async (name, run) => {
    let failed = true;
    await t.test(name, async () => {
      await run();
      failed = false;
    });
    // Later steps build on this one. Their errors would only hide the cause.
    if (failed) throw new Error('stopped after: ' + name);
  };
  const fails = async (tool, input, reason) => {
    const reply = await raw(tool, input);
    assert.ok(reply.isError, tool + ' should have been refused');
    assert.match(reply.content[0].text, reason);
  };
  const order = async (input, references) => {
    const { checkId, status } = await call('spark_check', { ...input, references });
    assert.equal(status, 'needs_confirmation');
    const draft = await call('spark_prepare', { checkId, references });
    return call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true });
  };
  // The card asks until a window or a download is done.
  const finished = async (tool, input) => {
    let job = await call(tool, input);
    for (let n = 0; n < 50 && !job.done; n++) {
      await new Promise((r) => setTimeout(r, 100));
      job = await call('spark_cut_status', { jobId: job.jobId });
    }
    return job;
  };
  const receive = async (deliveryId) => {
    for (let n = 0; n < 5; n++) {
      const r = await call('spark_delivery', { deliveryId });
      if (r.done) return r;
    }
    assert.fail('no film arrived');
  };
  let first;

  await step('the first call signs in through the window and then continues', async () => {
    assert.deepEqual((await call('spark_health')).workerConnected, false);
    assert.deepEqual(await call('spark_sessions'), { current: session, names: [session] });
    assert.deepEqual(site.windows.map((w) => w.kind), ['login']);
    const open = await call('spark_open');
    assert.equal(open.ready, true);
    assert.match(open.clientNote, /26\.1\.0 不是最新版 26\.2\.0/);
    assert.equal((await call('spark_health')).workerConnected, true);
  });

  await step('models, labels and sessions', async () => {
    assert.deepEqual((await call('spark_controls')).byModel.map((m) => m.model), ['Seedance2.6']);
    assert.deepEqual((await call('spark_tags')).primaryOptions, ['海边', '山里']);
    assert.deepEqual((await call('spark_tags', { primary: '山里' })).secondaryOptions, ['第一季']);
    assert.equal((await call('spark_binding')).primary, '海边');
    await call('spark_new_session', { title: '海边 第9集', tag });
    assert.equal((await call('spark_sessions')).current, '海边 第9集');
    await call('spark_bind', { tag: { primary: '山里', secondary: '第一季' }, confirmChange: true });
    assert.deepEqual(site.sessions[1].tags, [{ id: '31' }]);
    await call('spark_switch_session', { name: session });
    assert.equal((await call('spark_sessions')).current, session);
  });

  await step('files are uploaded only after consent, small ones whole and large ones in parts', async () => {
    const [small, large] = [join(app.media, '角色.png'), join(app.media, '场景 图.png')];
    await writeFile(small, png(64));
    await writeFile(large, png(6 * 1024 * 1024));
    const references = [{ path: small, alias: '角色' }, { path: large }];
    const input = segment(1, { prompt: '镜头1 @{角色}在@图片2\n镜头2 花纹\n镜头3 蓝色', paragraphId: 'SD-AAAAA1' });
    assert.equal((await call('spark_plan', { prompt: input.prompt, references })).uploaded, false);
    const asked = await call('spark_check', { ...input, references });
    assert.doesNotMatch(asked.question.text, /角色\.png|场景 图\.png/);
    assert.deepEqual([site.uploads, site.paid], [[], []]);
    const draft = await call('spark_prepare', { checkId: asked.checkId, references });
    assert.deepEqual(site.uploads.map((u) => u.parts).sort(), [1, 4]);
    for (const [path, u] of [[small, site.uploads.find((u) => u.parts === 1)], [large, site.uploads.find((u) => u.parts > 1)]])
      assert.ok(site.objects.get(u.key).equals(await readFile(path)), 'the stored file is complete');
    const again = await call('spark_review', { session, tag, paragraphId: 'SD-AAAAA1', segmentName: '海边8-5-1', model: 'Seedance2.6', resolution: '720p', ratio: '16:9', duration: 5 });
    await fails('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true }, /失效|无效/);
    assert.deepEqual(site.paid, []);
    first = await call('spark_submit', { ticket: again.ticket, tag, confirmSpend: true });
    await fails('spark_submit', { ticket: again.ticket, tag, confirmSpend: true }, /失效|无效|已使用/);
    assert.equal(site.paid.length, 1);
    assert.deepEqual(site.paid[0].content.map((c) => c.type), ['text', 'image_url', 'image_url']);
  });

  await step('the film comes back with its cost, and every frame and the sound can be read', async () => {
    const done = await receive(first.deliveryId);
    assert.deepEqual([done.state, done.id, done.shotCount], ['playable', first.id, 3]);
    assert.match(done.spend.text, /1,000,000 token，约 ¥70\.00/);
    const reply = await raw('spark_watch', { taskId: first.id });
    assert.ok(!reply.isError, reply.content[0].text);
    assert.deepEqual([...new Set(reply.content.map((c) => c.type))], ['text', 'image', 'audio']);
    await call('spark_watch', { taskId: first.id, start: 1, end: 2, frames: 3 });
    assert.equal(site.windows.at(-1).input.count, 3);
    const spend = await call('spark_spend', { remindEvery: 500 });
    assert.match(JSON.stringify(spend), /70/);
    const shown = await raw('spark_replay', { deliveryId: first.deliveryId });
    app.used.add('spark_replay');
    assert.equal(shown.structuredContent.state, 'playable');
    // The link is for the card alone, never for the model.
    assert.match(shown._meta['sparkprogram/video'], /Signature=/);
    assert.doesNotMatch(JSON.stringify([shown.content, shown.structuredContent]), /Signature=/);
  });

  await step('several segments share one session and all come back', async () => {
    const sent = [];
    for (const n of [2, 3, 4]) sent.push(await order(segment(n)));
    for (const { deliveryId } of sent) assert.equal((await receive(deliveryId)).state, 'playable');
    assert.equal(site.paid.length, 4);
    assert.deepEqual([...new Set(site.paid.map((p) => p.conversationId))], ['1']);
  });

  await step('the confirmation opens as a form and waits. Only a yes there uploads and pays', async () => {
    const paid = site.paid.length;
    const shown = [];
    let reply;
    const talk = await app.connect({ answer: (params, extra) => (shown.push(params), reply(params, extra)) });
    const ask = (n) => talk.call('spark_check', { ...segment(n), resolution: undefined });
    // First the missing setting, then the settings to agree to.
    const choose = (choice) => async ({ requestedSchema: { properties } }) => {
      if (properties.resolution) return { action: 'accept', content: { resolution: '720p' } };
      await new Promise((r) => setTimeout(r, 900));
      return choice ? { action: 'accept', content: { choice } } : { action: 'cancel' };
    };
    reply = choose('修改参数');
    assert.equal((await ask(5)).status, 'changes_requested');
    reply = choose(null);
    assert.equal((await ask(5)).status, 'cancelled');
    reply = choose('确认同意，生成');
    const agreed = await ask(5);
    assert.equal(agreed.status, 'confirmed');
    assert.match(shown.at(-1).message, /海边8-5-5[\s\S]*分辨率：720p/);
    assert.doesNotMatch(shown.at(-1).message, /提示词|素材/);
    assert.equal(site.paid.length, paid);
    const draft = await talk.call('spark_prepare', { checkId: agreed.checkId });
    const sent = await talk.call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true });
    assert.equal(site.paid.length, paid + 1);
    assert.equal((await receive(sent.deliveryId)).state, 'playable');
    // The user writes something else instead. The form goes, nothing is sent.
    const stop = new AbortController();
    const closed = new Promise((done) => {
      reply = ({ requestedSchema: { properties } }, { signal }) =>
        properties.resolution
          ? { action: 'accept', content: { resolution: '720p' } }
          : new Promise((_, no) => {
              signal.addEventListener('abort', () => (done(true), no(new Error('closed'))));
              setTimeout(() => stop.abort(), 50);
            });
    });
    await assert.rejects(talk.client.callTool({ name: 'spark_check', arguments: { ...segment(6), resolution: undefined } }, undefined, { signal: stop.signal }));
    assert.equal(await closed, true);
    assert.equal(site.paid.length, paid + 1);
  });

  await step('finished work is found again by task, name and segment', async () => {
    assert.equal((await call('spark_tasks')).tasks.length, 5);
    assert.equal((await call('spark_task', { id: first.id, preview: 'online' })).state, 'playable');
    assert.equal((await call('spark_paragraph', { segmentName: '8-5-3', preview: 'online' })).state, 'playable');
    assert.equal((await call('spark_segments', { keyword: '海边' })).segments.length, 5);
    assert.ok(JSON.stringify(await call('spark_resume', { taskId: first.id })).includes(first.deliveryId));
    const file = await call('spark_download', { id: first.id, confirmDownload: true });
    assert.ok(file.path.startsWith(app.saved), file.path);
    assert.ok((await readFile(file.path)).equals(site.movie));
  });

  await step('the player marks, names, corrects, exports and opens the folder', async () => {
    const take = { taskId: first.id, source: 'session', paragraphId: 'SD-AAAAA1' };
    assert.equal((await call('spark_cut_play', take)).state, 'playable');
    let list = await call('spark_cut_list', { taskId: first.id, paragraphId: 'SD-AAAAA1' });
    await call('spark_cut_timeline', { key: list.timelineKey, timeline: { taskId: first.id, duration: 4.5, shotStarts: shots, estimates: [], manual: true } });
    await call('spark_cut_name', { taskId: first.id, key: list.timelineKey, segmentName: '海边8-6-1' });
    await call('spark_cut_opinions', { taskId: first.id, opinionRevision: list.opinionRevision, opinions: [{ shot: 2, text: '再慢一点' }] });
    const items = [{ ...take, shot: 1, start: 0, end: 1.5, decision: 'keep', note: '好' }];
    await call('spark_cut_edit', { taskId: first.id, revision: list.revision, items });
    list = await call('spark_cut_list', { taskId: first.id, paragraphId: 'SD-AAAAA1' });
    assert.deepEqual([list.items[0].note, list.opinions[0].text], ['好', '再慢一点']);
    await call('spark_cut_fullscreen', { ...take, start: 0, end: 1.5, position: 0.5, rate: 1, volume: 1, muted: false, confirmFullscreen: true });
    assert.equal(site.windows.at(-1).kind, 'fullscreen');
    let job = await call('spark_cut_export', { taskId: first.id, revision: list.revision, confirmExport: true });
    const { jobId } = job;
    for (let n = 0; n < 50 && !job.done; n++) {
      await new Promise((r) => setTimeout(r, 100));
      job = await call('spark_cut_status', { jobId });
    }
    assert.ok(job.path?.startsWith(site.folder), JSON.stringify(job));
    const files = await readdir(job.path);
    assert.deepEqual(files.map((f) => f.split('.').at(-1)).sort(), ['csv', 'json', 'mp4']);
    assert.ok((await readFile(join(job.path, files.find((f) => f.endsWith('.mp4'))))).equals(site.movie));
    await call('spark_cut_reveal', { jobId, confirmOpen: true });
    await until(() => site.windows.at(-1).kind === 'open');
    assert.deepEqual(site.windows.at(-1), { kind: 'open', args: [job.path] });

    // The film on screen alone: one file, no folder and no index.
    const alone = join(app.home, '单独保存');
    await mkdir(alone);
    site.target = join(alone, '海边8-6-1_V1.mp4');
    for (let round = 0; round < 2; round++) {
      job = await finished('spark_cut_save', { ...take, confirmSave: true });
      assert.equal(job.path, alone, JSON.stringify(job));
    }
    assert.deepEqual((await readdir(alone)).sort(), ['海边8-6-1_V1 (2).mp4', '海边8-6-1_V1.mp4']);
    assert.ok((await readFile(site.target)).equals(site.movie));
    site.target = '';
    assert.equal((await finished('spark_cut_save', { ...take, confirmSave: true })).cancelled, true);
  });

  await step('one old shot is made again with another picture, and takes its place', async () => {
    const about = await call('spark_shot', { taskId: first.id, shot: 1 });
    assert.deepEqual([about.prompt.shot, about.references.length], ['镜头1 @图片1在@图片2', 2]);
    assert.doesNotMatch(JSON.stringify(about), /users\/|Signature|https?:/);
    const card = await raw('spark_cut_shot', { taskId: first.id, shot: 1 });
    app.used.add('spark_cut_shot');
    assert.match(card._meta['sparkprogram/pictures'][0], /^data:image\/png;base64,/);
    assert.doesNotMatch(JSON.stringify([card.content, card.structuredContent]), /base64/);
    site.picked = join(app.media, '新角色.png');
    await writeFile(site.picked, png(80));
    const { file } = await finished('spark_cut_pick', { confirmPick: true });
    assert.equal(file.name, '新角色.png');
    const uploads = site.uploads.length;
    const retake = { taskId: first.id, shot: 1 };
    const references = [{ path: file.path }, { from: '图片2' }];
    const { checkId, question } = await call('spark_check', { retake, prompt: '镜头1 @图片1在@图片2，回头', references });
    assert.match(question.text, /单独重拍：V1 镜头 01（成片 01），其他镜头不参与生成/);
    const draft = await call('spark_prepare', { checkId, references });
    assert.equal(site.uploads.length, uploads + 1);
    const made = await call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true });
    await receive(made.deliveryId);
    const urls = (n) => site.paid.at(n).content.slice(1).map((c) => c.image_url.url);
    assert.equal(urls(-1)[1], urls(0)[1]);
    assert.notEqual(urls(-1)[0], urls(0)[0]);
    let list = await call('spark_cut_list', { taskId: made.id });
    const { paragraphId } = list.takes.at(-1);
    const mark = { taskId: made.id, source: 'session', paragraphId, shot: 'whole', start: 0, end: 4.5, decision: 'keep', note: '' };
    list = await call('spark_cut_edit', { taskId: made.id, revision: list.revision, items: [...list.items, mark] });
    assert.deepEqual(list.film.cells.map((c) => c.taskId), [made.id]);
    list = await call('spark_cut_film', { taskId: made.id, act: { do: 'restore', ...retake } });
    assert.deepEqual(list.film.cells.map((c) => c.taskId), [first.id]);
  });

  await step('a canvas film is made, returned, written to the board and downloaded', async () => {
    const place = { project: '海边画布', board: '分镜' };
    assert.equal((await call('spark_canvas_projects')).projects[0].name, '海边画布');
    assert.deepEqual((await call('spark_canvas_open', place)).nodes, []);
    const add = async (type) => (await call('spark_canvas_add_node', { ...place, tag, type })).created.id;
    const [picture, video] = [await add('图片'), await add('视频')];
    const make = async (nodeId, settings) => {
      const draft = await call('spark_canvas_prepare', { ...place, nodeId, tag, ...settings });
      return call('spark_submit', { ticket: draft.ticket, tag, confirmSpend: true });
    };
    const node = (nodeId) => site.board.data.nodes.find((n) => n.id === nodeId).data;
    // A picture has no card. It goes straight to its node.
    await make(picture, { prompt: '沙滩', model: 'image2', ratio: '16:9', quality: 'auto', count: 1 });
    await until(() => node(picture).status === 'done');
    assert.equal(node(picture).status, 'done');
    await call('spark_canvas_connect', { ...place, tag, source: picture, target: video });
    const sent = await make(video, { prompt: '@图片1 海浪', model: 'Seedance2.6', ratio: '16:9', resolution: '720p', duration: 5 });
    const done = await receive(sent.deliveryId);
    assert.deepEqual([done.state, done.source], ['playable', 'canvas']);
    assert.equal(done.spend.cost, 70);
    await until(() => node(video).status === 'done');
    assert.equal(node(video).status, 'done');
    const before = (await call('spark_spend')).all;
    const again = await make(video, { prompt: '@图片1 远景', replace: true, model: 'Seedance2.6', ratio: '16:9', resolution: '720p', duration: 5 });
    assert.notEqual(again.id, sent.id);
    assert.equal((await receive(again.deliveryId)).spend.cost, 70);
    assert.equal(node(video).taskId, again.id);
    const after = (await call('spark_spend')).all;
    assert.equal(after.videos, before.videos + 1);
    assert.equal(after.cost, before.cost + 70);
    assert.equal((await call('spark_spend', { taskId: sent.id })).task.cost, 70);
    assert.deepEqual((await call('spark_spend')).all, after);
    assert.equal((await call('spark_canvas_graph', place)).edges.length, 1);
    assert.equal((await call('spark_canvas_node', { ...place, nodeId: video, preview: 'online' })).state, 'playable');
    const file = await call('spark_canvas_download', { ...place, nodeId: video, confirmDownload: true });
    assert.ok(file.path.startsWith(app.saved), file.path);
    assert.ok((await readFile(file.path)).equals(site.movie));
  });

  await step('works from the library play and download', async () => {
    const [{ assetKey }] = (await call('spark_assets')).assets;
    assert.equal((await call('spark_asset', { assetKey, preview: 'online' })).state, 'playable');
    const file = await call('spark_asset_download', { assetKey, confirmDownload: true });
    assert.ok(file.path.startsWith(app.saved), file.path);
    assert.equal((await stat(file.path)).size, site.movie.length);
  });

  await step('after a restart a new conversation gets the same film, without paying again', async () => {
    const paid = site.paid.length;
    site.polls = 1000;
    const { deliveryId, id } = await order(segment(5));
    assert.equal((await call('spark_delivery', { deliveryId, waitSeconds: 0 })).done, false);
    await client.close();
    await site.stopWorker();
    site.polls = 1;
    ({ call, raw, client } = await app.connect());
    const done = await receive(deliveryId);
    assert.deepEqual([done.state, done.id], ['playable', id]);
    assert.equal((await call('spark_task', { id: first.id, preview: 'online' })).state, 'playable');
    assert.equal(site.paid.length, paid + 1);
    assert.equal(site.windows.filter((w) => w.kind === 'login').length, 1, 'the login is kept');
  });

  await step('a closed sign-in window is reported and nothing is sent', async () => {
    const dir = join(app.home, process.platform === 'win32' ? 'Local' : 'Library/Application Support', 'SparkProgram MCP');
    const saved = join(dir, 'api-session.json');
    const login = await readFile(saved);
    await rm(saved);
    site.user.cancel = true;
    const writes = site.writes.length;
    const other = await app.connect();
    const reply = await other.raw('spark_sessions');
    assert.match(reply.content[0].text, /用户关闭了登录窗口/);
    assert.equal(site.writes.length, writes);
    delete site.user.cancel;
    await writeFile(saved, login, { mode: 0o600 });
  });

  await step('the client and this program are updated only on request', async () => {
    const result = await call('spark_update', { confirmUpdate: true, target: 'client' });
    assert.equal(result.client.latest, '26.2.0');
    assert.equal(!!result.opened, process.platform === 'win32');
  });

  assert.deepEqual(site.unexpected, [], 'no request to an unknown address');
  const missing = Object.keys(tools).filter((name) => !app.used.has(name));
  assert.deepEqual(missing, [], 'these tools have never succeeded in this test');
});

// A real installation in its own folder. Git reads a local copy instead of GitHub.
test('expense lookup opens one login window without a saved session and opens it again on expiry', async (t) => {
  const app = await startApp(t);
  const { call } = await app.connect();
  const windows = () => app.site.windows.filter((w) => w.kind === 'login').length;
  assert.equal(windows(), 0);
  assert.equal((await call('spark_spend')).all.videos, 0);
  assert.equal(windows(), 1);
  const dir = join(app.home, process.platform === 'win32' ? 'Local' : 'Library/Application Support', 'SparkProgram MCP');
  const session = join(dir, 'api-session.json');
  await writeFile(session, JSON.stringify({ uid: '123', spaceId: '42', token: 'expired-test' }));
  assert.equal((await call('spark_spend')).all.videos, 0);
  assert.equal(windows(), 2);
  assert.equal((await call('spark_spend')).all.videos, 0);
  assert.equal(windows(), 2);
  assert.equal(app.site.paid.length, 0);
});

test('a verified update switches the existing connection and other live sessions without restarting the client', { timeout: 60000 }, async (t) => {
  const app = await startApp(t);
  const root = fileURLToPath(new URL('../', import.meta.url));
  const [mirror, install] = ['mirror', '安装 目录'].map((name) => join(app.home, name));
  const git = (cwd, ...args) =>
    promisify(execFile)('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.org', ...args], { cwd, env: { ...process.env, ...app.env }, windowsHide: true });
  await writeFile(
    join(app.home, '.gitconfig'),
    '[core]\n\tautocrlf = false\n[url "' + pathToFileURL(mirror).href + '"]\n\tinsteadOf = https://github.com/a1meon/sparkprogram-mcp.git\n',
  );
  await mkdir(mirror);
  for (const name of ['src', 'scripts', 'docs', 'package.json', 'package-lock.json'])
    await cp(join(root, name), join(mirror, name), { recursive: true });
  await git(mirror, 'init', '-q', '-b', 'main');
  await git(mirror, 'add', '.');
  await git(mirror, 'commit', '-q', '-m', 'old');
  await git(app.home, 'clone', '-q', mirror, install);
  await git(install, 'remote', 'set-url', 'origin', 'git@github.com:a1meon/sparkprogram-mcp.git');
  await writeFile(join(install, '.git', 'info', 'exclude'), 'node_modules\n');
  await symlink(join(root, 'node_modules'), join(install, 'node_modules'), 'junction');
  const manifest = JSON.parse(await readFile(join(mirror, 'package.json'), 'utf8'));
  const source = pathToFileURL(install + '/');
  const form = Promise.withResolvers(), finish = Promise.withResolvers();
  let asked = 0;
  const { call, client } = await app.connect({ root: source, answer: async () => {
    asked++;
    form.resolve();
    await finish.promise;
    return { action: 'decline' };
  } });
  const peer = await app.connect({ root: source });
  assert.equal((await call('spark_health')).version, manifest.version);
  const changes = [];
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => changes.push('tools'));
  client.setNotificationHandler(ResourceListChangedNotificationSchema, () => changes.push('resources'));
  const current = (await client.listTools()).tools.find((t) => t.name === 'spark_replay')._meta.ui.resourceUri;
  const resource = async () => (await client.readResource({ uri: current })).contents[0].text;
  assert.doesNotMatch(await resource(), /new-player-fixture/);
  const html = join(mirror, 'src', 'player.html');
  await writeFile(html, (await readFile(html, 'utf8')) + '\n<!-- new-player-fixture -->');
  const file = join(mirror, 'src', 'tools.mjs');
  await writeFile(file, (await readFile(file, 'utf8')).replace('本机诊断，不联网。', '本机诊断，不联网。new-tool-fixture'));
  // Hold an actual bidirectional MCP request across the next upgrade.
  const entry = join(mirror, 'src', 'server.mjs');
  const server = (await readFile(entry, 'utf8')).replace('const input = parseInput(schema, raw);',
    "const input = parseInput(schema, raw); if (tool === 'spark_plan' && input.prompt === 'wait') await server.server.elicitInput({mode: 'form', message:'wait', requestedSchema:{type:'object', properties:{}}});");
  await writeFile(entry, server);
  await writeFile(join(mirror, 'package.json'), JSON.stringify({ ...manifest, version: '99.0.0' }));
  await git(mirror, 'commit', '-q', '-am', 'new');
  const done = await call('spark_update', { confirmUpdate: true });
  assert.deepEqual([done.changed, done.verified], [true, true]);
  assert.equal(JSON.parse(await readFile(join(install, 'package.json'), 'utf8')).version, '99.0.0');
  assert.deepEqual([done.reloaded, done.restartRequired, done.activeVersion], [true, false, '99.0.0']);
  const after = await call('spark_health');
  assert.equal(after.version, '99.0.0');
  assert.equal(after.videoDisplay, 'inline');
  assert.equal(after.autoReload, true);
  assert.deepEqual(changes.sort(), ['resources', 'tools']);
  assert.match(await resource(), /new-player-fixture/);
  assert.match((await client.listTools()).tools.find((t) => t.name === 'spark_health').description, /new-tool-fixture/);
  assert.equal((await peer.call('spark_health')).version, '99.0.0');
  assert.equal((await call('spark_plan', { prompt: '海边远景' })).submitted, false);
  const unchanged = await call('spark_update', { confirmUpdate: true });
  assert.deepEqual([unchanged.changed, unchanged.restartRequired], [false, false]);
  assert.equal(changes.length, 2);
  await writeFile(join(mirror, 'package.json'), JSON.stringify({ ...manifest, version: '99.0.1' }));
  await git(mirror, 'commit', '-q', '-am', 'another release');
  const ongoing = call('spark_plan', { prompt: 'wait' });
  await form.promise;
  const again = await call('spark_update', { confirmUpdate: true });
  assert.equal(again.reloadPending, true);
  assert.equal(again.restartRequired, false);
  finish.resolve();
  assert.equal((await ongoing).submitted, false);
  assert.equal((await call('spark_health')).version, '99.0.1');
  assert.equal(asked, 1);
  assert.equal((await peer.call('spark_health')).version, '99.0.1');
  assert.equal(changes.length, 4);

  // Self-check can pass but a new isolate can still fail. Keep the old
  // connection operational and allow the next verified release to recover.
  await writeFile(entry, "import { isMainThread } from 'node:worker_threads'; if (!isMainThread) throw Error('fixture');\n" + server);
  await writeFile(join(mirror, 'package.json'), JSON.stringify({ ...manifest, version: '99.0.2' }));
  await git(mirror, 'commit', '-q', '-am', 'fails only in the new isolate');
  const failed = await call('spark_update', { confirmUpdate: true });
  assert.deepEqual([failed.reloaded, failed.restartRequired, failed.activeVersion], [false, true, '99.0.1']);
  assert.equal((await call('spark_health')).version, '99.0.1');
  assert.equal(changes.length, 4);
  await writeFile(entry, server);
  await writeFile(join(mirror, 'package.json'), JSON.stringify({ ...manifest, version: '99.0.3' }));
  await git(mirror, 'commit', '-q', '-am', 'fixed');
  assert.equal((await call('spark_update', { confirmUpdate: true })).activeVersion, '99.0.3');
  assert.equal((await call('spark_health')).version, '99.0.3');
  assert.equal(changes.length, 6);
});
