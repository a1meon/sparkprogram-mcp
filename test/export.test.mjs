import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm, readdir, readFile, writeFile, realpath } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { exportOriginals, chooseDirectory } from '../src/export.mjs';
import { chooseFile, chooseTarget } from '../src/dialogs.mjs';
import { arrangeFilm, filmMarks } from '../src/film-order.mjs';
import { selectedClips } from '../src/shot-controls.mjs';
import { mediaOrigin } from '../src/playback.mjs';

const base = {
  taskId: '1',
  source: 'session',
  start: 0,
  end: 6,
  decision: 'keep',
  shot: 'whole',
  note: '整片',
};
const marks = [
  { ...base, shot: 1, start: 0.185, end: 2.548, note: '=SUM(2,3)' },
  { ...base, taskId: '2', source: 'canvas', shot: 3, start: 3.004, note: '保留"表情", 注意动作' },
  base,
  { ...base, taskId: '2', source: 'canvas', shot: 2, decision: 'maybe', note: '备选' },
  { ...base, taskId: '3', decision: 'drop' },
];
const catalog = ['1', '2'].map((taskId, i) => ({
  taskId,
  paragraphId: 'SD-A0000' + i,
  version: i + 1,
  segmentName: '示例8-5-1',
  private: 'never include',
}));
const url = (id) => mediaOrigin + '/' + id + '.mp4?Expires=4102444800&Signature=fake&OSSAccessKeyId=test';
const bytes = Buffer.from('0000ftypisom0000whole-original-unchanged');
async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'spark-index-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return realpath(dir);
}
test('sequence deduplication does not remove any marked shot from the index', () => {
  assert.deepEqual(selectedClips(marks), [marks[1], base]);
  assert.deepEqual(filmMarks(arrangeFilm(undefined, marks), marks, 'keep'), [marks[1], marks[2], marks[0]]);
  assert.deepEqual(filmMarks(arrangeFilm(undefined, marks), marks, 'usable'), [marks[1], marks[2], marks[0], marks[3]]);
  assert.deepEqual(filmMarks(arrangeFilm(undefined, marks), marks, 'all'), [marks[1], marks[2], marks[0], ...marks.slice(3)]);
});
test('one complete source per version, relative index entries for each mark, no credentials', async (t) => {
  const dir = await folder(t);
  const calls = [],
    reads = [];
  const run = () =>
    exportOriginals(marks.slice(0, 4), {
      catalog,
      pick: async () => dir,
      source: async (v) => {
        calls.push([v.taskId, v.paragraphId, v.source]);
        return url(v.taskId);
      },
      read: async (link, options) => {
        assert.equal(options.redirect, 'error');
        assert.equal(options.credentials, 'omit');
        assert.equal(options.headers, undefined);
        reads.push(link);
        return new Response(bytes);
      },
    });
  const { path, files, entries } = await run();
  assert.equal(path, join(dir, '示例8-5-1'));
  assert.equal(files, 2);
  assert.equal(entries, 4);
  assert.deepEqual(calls, [
    ['1', 'SD-A00000', 'session'],
    ['2', 'SD-A00001', 'canvas'],
  ]);
  assert.deepEqual(reads, [url('1'), url('2')]);
  const names = ['示例8-5-1-1-整片.mp4', '示例8-5-1-2-整片.mp4'];
  assert.deepEqual((await readdir(path)).sort(), [...names, '选片索引.json', '选片索引.csv'].sort());
  for (const file of names) assert.deepEqual(await readFile(join(path, file)), bytes);
  const json = await readFile(join(path, '选片索引.json'), 'utf8');
  const csv = await readFile(join(path, '选片索引.csv'), 'utf8');
  assert.doesNotMatch(json + csv, /http|Signature|OSSAccessKeyId|never include|spark-index-/);
  const rows = JSON.parse(json).clips;
  assert.deepEqual(
    rows.map((v) => v.name),
    ['示例8-5-1-1-01', '示例8-5-1-2-03', '示例8-5-1-1-整片', '示例8-5-1-2-02'],
  );
  assert.deepEqual(
    rows.map((v) => v.file),
    [names[0], names[1], names[0], names[1]],
  );
  assert.equal(rows[0].startSeconds, 0.185);
  assert.equal(rows[0].endSeconds, 2.548);
  assert.equal(rows[1].paragraphId, 'SD-A00001');
  assert.equal(rows[1].version, 2);
  assert.equal(rows[1].source, 'canvas');
  assert.equal(rows[3].decision, 'maybe');
  assert.equal(rows[0].note, marks[0].note);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.match(csv, /00:00:02\.548/);
  assert.match(csv, /"'=SUM\(2,3\)"/);
  assert.match(csv, /保留""表情""/);
  assert.match(csv, /备选/);
  assert.equal((await run()).path, join(dir, '示例8-5-1 (2)'));
  assert.equal(await readFile(join(path, '选片索引.json'), 'utf8'), json);
});
test('concurrent exports use separate numbered directories and leave existing files untouched', async (t) => {
  const dir = await folder(t);
  const name = '示例8-5-1';
  await writeFile(join(dir, name), 'existing');
  const run = () =>
    exportOriginals([marks[1]], {
      catalog: [{ taskId: 'other', segmentName: '其他2-3-4' }, ...catalog],
      pick: async () => dir,
      source: (take) => url(take.taskId),
      read: async () => new Response(bytes),
    });
  const results = await Promise.all([run(), run()]);
  assert.deepEqual(
    results.map((r) => r.path).sort(),
    [join(dir, name + ' (2)'), join(dir, name + ' (3)')],
  );
  assert.equal(await readFile(join(dir, name), 'utf8'), 'existing');
});
test('unnamed clips fall back to a paragraph ID or a safe default inside the chosen folder', async (t) => {
  const dir = await folder(t);
  const run = (catalog) =>
    exportOriginals([base], {
      catalog,
      pick: async () => dir,
      source: (take) => url(take.taskId),
      read: async () => new Response(bytes),
    });
  const byId = await run([{ taskId: '1', paragraphId: 'SD-A00000' }]);
  assert.equal(byId.path, join(dir, 'SD-A00000'));
  const unnamed = await run([]);
  assert.equal(unnamed.path, join(dir, '未命名片段'));
  await assert.rejects(run([{ taskId: '1', segmentName: '../outside' }]));
  await assert.rejects(run([{ taskId: '1', paragraphId: '..' }]));
  assert.deepEqual((await readdir(dir)).sort(), ['SD-A00000', '未命名片段']);
});
test('cancel, invalid path or no selection never read a source', async () => {
  const source = () => assert.fail('unexpected source request');
  assert.equal((await exportOriginals([base], { source, pick: async () => null })).cancelled, true);
  await assert.rejects(exportOriginals([base], { source, pick: async () => './relative' }), /文件夹/);
  await assert.rejects(exportOriginals([], { source, pick: () => assert.fail('unexpected picker') }), /采用/);
});
test('failed or incomplete sources leave no partial export or change to existing files', async (t) => {
  const dir = await folder(t);
  await writeFile(join(dir, '保留.txt'), 'existing');
  for (const bad of [
    () => new Response(bytes, { status: 206 }),
    () => new Response('wrong'),
    () => new Response(bytes, { headers: { 'Content-Length': '9999' } }),
  ]) {
    await assert.rejects(
      exportOriginals(marks, {
        pick: async () => dir,
        source: (v) => url(v.taskId),
        read: async (link) => (link === url('1') ? new Response(bytes) : bad()),
      }),
    );
    assert.deepEqual(await readdir(dir), ['保留.txt']);
  }
  await assert.rejects(
    exportOriginals([base], {
      pick: async () => dir,
      source: () => 'https://example.com/video.mp4',
      read: () => assert.fail('foreign link'),
    }),
    /链接/,
  );
  assert.deepEqual(await readdir(dir), ['保留.txt']);
});
test('native pickers use static commands and cancellation does not fall back to Downloads', async () => {
  for (const platform of ['darwin', 'win32']) {
    const expected = platform === 'win32' ? 'C:\\样片 目录' : '/tmp/样片 目录/';
    const execute = async (exe, args, opts) => {
      assert.equal(opts.windowsHide, true);
      if (platform === 'win32') {
        assert.match(exe, /powershell\.exe$/i);
        assert.ok(args.includes('-STA'));
        assert.match(args.at(-1), /FolderBrowserDialog/);
      } else {
        assert.equal(exe, '/usr/bin/osascript');
        assert.match(args.at(-1), /choose folder/);
      }
      assert.ok(!args.join(' ').includes(expected));
      return { stdout: expected + '\r\n' };
    };
    assert.equal(await chooseDirectory({ platform, execute, systemRoot: 'C:\\Windows' }), expected);
    assert.equal(
      await chooseDirectory({ platform, execute: async () => ({ stdout: '\n' }), systemRoot: 'C:\\Windows' }),
      null,
    );
  }
});
test('the save and file dialogs pass the name as data and check the chosen file', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'spark-dialogs-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const name = '海边8-5-1_V8 "$(x)`\'.mp4';
  const calls = [];
  const system = (platform, answer) => ({
    platform,
    systemRoot: 'C:\\Windows',
    execute: async (exe, args, opts) => (calls.push({ exe, args, opts }), { stdout: answer + '\n' }),
  });
  assert.equal(await chooseTarget(name, system('darwin', '/样片/a.mp4')), '/样片/a.mp4');
  assert.equal(await chooseTarget(name, system('win32', 'D:\\样片\\a.mp4')), 'D:\\样片\\a.mp4');
  const [mac, windows] = calls;
  assert.equal(mac.args.at(-1), name);
  assert.ok(!mac.args[1].includes('海边8'), 'never part of the script');
  assert.equal(windows.opts.env.SPARK_FILE_NAME, name);
  assert.ok(!windows.args.join(' ').includes('海边8'));
  assert.match(windows.args.at(-1), /SaveFileDialog[\s\S]*OverwritePrompt = \$false/);
  assert.equal(await chooseTarget(name, system('darwin', '')), null);

  const picture = join(dir, '林夏.png');
  await writeFile(picture, Buffer.from('89504e470d0a1a0a', 'hex'));
  const picked = await chooseFile(system('win32', picture), [dir]);
  assert.deepEqual([picked.file.kind, picked.file.name, picked.file.type], ['图片', '林夏.png', 'png']);
  assert.match(calls.at(-1).args.at(-1), /OpenFileDialog/);
  assert.equal(await chooseFile(system('darwin', ''), [dir]), null);
  const text = join(dir, 'a.txt');
  await writeFile(text, 'x');
  await assert.rejects(chooseFile(system('darwin', text), [dir]));
});
