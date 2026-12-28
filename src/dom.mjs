// These pure DOM readers also run against small, synthetic fixtures in the test suite.
// Only text belonging to the requested component is returned to the MCP client.
export function readPrompt(el) {
  if (!el) return '';
  const walk = (node) => {
    if (node.nodeType === 3) return node.textContent;
    if (node.nodeType !== 1) return '';
    if (node.matches('br')) return node.matches('.ProseMirror-trailingBreak') ? '' : '\n';
    if (node.matches('[data-mention-label], .prompt-mention-tag, .generate-prompt-mention-chip')) {
      const name =
        node.getAttribute('data-mention-label') ||
        node.querySelector('[class$="__label"]')?.textContent ||
        node.textContent;
      return '@' + name.trim().replace(/^@/, '');
    }
    return [...node.childNodes].map(walk).join('');
  };
  const blocks = [...el.children].filter((n) => n.tagName === 'P');
  return (blocks.length ? blocks.map(walk).join('\n') : walk(el))
    .replace(/\u200b/g, '')
    .replace(/\r\n?/g, '\n');
}

export function readTasks(elements) {
  return elements.flatMap((card) => {
    const id = card.id?.match(/^generation-task-(\d+)$/)?.[1];
    if (!id) return [];
    const meta = card.querySelector('.generate-main-item-video-top__meta')?.textContent || '';
    const fields = meta
      .split('|')
      .map((x) => x.trim())
      .filter((x) => x && x !== '详细信息');
    const msg = card.querySelector('.generate-main-item-video-body')?.textContent?.trim().slice(0, 180) || '';
    const hasVideo = !!card.querySelector('video'),
      hasDownload = !!card.querySelector('[aria-label="下载视频"]:not([disabled]):not([aria-disabled=true])');
    const state = /生成失败|审核不通过|已失败|生成出错/.test(msg)
      ? 'failed'
      : /已取消/.test(msg)
        ? 'cancelled'
        : /已过期/.test(msg)
          ? 'expired'
          : /排队|等待中/.test(msg)
            ? 'queued'
            : /生成中|处理中|渲染中|正在生成/.test(msg)
              ? 'running'
              : hasVideo || hasDownload
                ? 'ready'
                : 'unknown';
    const ref = card
      .querySelector('.generate-main-item-reference-echo')
      ?.getAttribute('aria-label')
      ?.match(/\d+/)?.[0];
    const prompt =
      (
        card.querySelector('.readonly-prompt') ||
        card.querySelector('.generate-main-item-video-top__prompt-col')
      )?.textContent || '';
    return [
      {
        id,
        state,
        canDownload: hasDownload,
        model: fields[0],
        duration: fields.find((x) => /^\d+s$/i.test(x)),
        resolution: fields.find((x) => /^\d+[pPkK]$/.test(x)),
        ratio: fields.find((x) => /^\d+\s*:\s*\d+$/.test(x)),
        tokens: fields.find((x) => /tokens/i.test(x)),
        referenceCount: ref ? Number(ref) : undefined,
        statusText: state === 'ready' ? undefined : msg,
        prompt,
      },
    ];
  });
}

export function readGraph(doc) {
  const nodes = [...doc.querySelectorAll('.vue-flow__node[data-id]')].map((el) => {
    const type = [...el.classList]
      .find((c) => c.startsWith('vue-flow__node-'))
      ?.slice('vue-flow__node-'.length);
    const name = el.querySelector('.node-card__name input')?.value || '';
    const message = el.querySelector('.node-card__body')?.textContent?.trim() || '';
    const pos = el.style.transform?.match(/translate\(\s*([-\d.]+)px,\s*([-\d.]+)px/);
    const state = /生成失败|审核失败/.test(message)
      ? 'failed'
      : /已过期/.test(message)
        ? 'expired'
        : /已取消/.test(message)
          ? 'cancelled'
          : /生成中|处理中|排队中/.test(message)
            ? 'running'
            : el.querySelector('video,.node-image__stage img,.node-card__body audio')
              ? 'media'
              : 'unknown';
    return {
      id: el.getAttribute('data-id'),
      name,
      type,
      state,
      selected: el.classList.contains('selected'),
      position: pos ? { x: Number(pos[1]), y: Number(pos[2]) } : undefined,
    };
  });
  const edges = [...doc.querySelectorAll('.vue-flow__edge')].map((el) => {
    const match = el.getAttribute('aria-label')?.match(/Edge from (\S+) to (\S+)/i);
    return { id: el.getAttribute('data-id'), source: match?.[1], target: match?.[2] };
  });
  return {
    project: doc.querySelector(
      '.canvas-header__project-name input,input.canvas-header__project-name,.canvas-header__name-row input',
    )?.value,
    board: doc.querySelector('.drawer-canvas__button')?.getAttribute('aria-label'),
    nodes,
    edges,
  };
}
