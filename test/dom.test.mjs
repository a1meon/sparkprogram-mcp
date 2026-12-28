import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readPrompt, readGraph, readTasks } from '../src/dom.mjs';

test('rich editor uses real mention labels and preserves line breaks', () => {
  const { document: d } = parseHTML(
    '<div id="prompt"><p>参考<span data-mention-label="图片1"><i></i>图片1</span><br>晴天</p><p><span class="prompt-mention-tag"><b class="prompt-mention-tag__label">音频1</b></span><br class="ProseMirror-trailingBreak"></p></div>',
  );
  assert.equal(readPrompt(d.querySelector('#prompt')), '参考@图片1\n晴天\n@音频1');
});
test('tasks retain 19-digit IDs, status, model, reference count and costs', () => {
  const { document: d } = parseHTML(
    '<article id="generation-task-9999999999999999999"><div class="generate-main-item-video-top__meta">Seedance2.5（样片）|30s|480P|16:9|tokens 1 万| 详细信息</div><div class="generate-main-item-reference-echo" aria-label="参考素材 2 个"></div><div class="readonly-prompt">一个镜头</div><video></video><button aria-label="下载视频"></button></article><article id="generation-task-123"><div class="generate-main-item-video-body">生成失败</div></article>',
  );
  const [ok, failed] = readTasks([...d.querySelectorAll('article')]);
  assert.equal(ok.id, '9999999999999999999');
  assert.equal(ok.referenceCount, 2);
  assert.deepEqual(
    [ok.model, ok.duration, ok.resolution, ok.ratio, ok.tokens, ok.state],
    ['Seedance2.5（样片）', '30s', '480P', '16:9', 'tokens 1 万', 'ready'],
  );
  assert.equal(failed.state, 'failed');
});
test('canvas graph reads project, sheet, nodes and edge endpoints', () => {
  const { document: d } = parseHTML(
    '<div class="canvas-header__project-name"><input value="测试项目"></div><button class="drawer-canvas__button" aria-label="画布1"></button><div class="vue-flow__node vue-flow__node-videoAI selected" data-id="n_b" style="transform:translate(1px, -5px)"><div class="node-card__name"><input value="视频节点"></div><video></video></div><g data-id="e1" class="vue-flow__edge" aria-label="Edge from n_a to n_b"></g>',
  );
  const graph = readGraph(d);
  assert.equal(graph.project, '测试项目');
  assert.equal(graph.board, '画布1');
  assert.equal(graph.nodes[0].type, 'videoAI');
  assert.deepEqual(graph.nodes[0].position, { x: 1, y: -5 });
  assert.deepEqual(graph.edges, [{ id: 'e1', source: 'n_a', target: 'n_b' }]);
});
