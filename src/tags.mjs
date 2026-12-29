import { check, compact } from './domain.mjs';

export const askTag =
  '必须落实项目标签 tag。用户指定优先，同一项目或同段修改沿用已确定标签，不重复询问。首次按剧本与 spark_tags 的可用标签识别，只有不确定时才问用户“这次选哪个项目标签？”。不能套用无关历史或默认创作。';

// Only explicit project names and distinctive suffixes can resolve a label
// locally. The agent can also compare script context with the returned options.
export function scriptTag(tags, script) {
  const text = compact(script);
  const generic = /^(?:默认创作|默认|其他|未分类|测试|样片)$/;
  const episode = /^(?:第|ep)?[零一二三四五六七八九十百\d]+[集季部章话期]?$/i;
  const matches = (name, allowEpisode = false) => {
    const full = compact(name);
    if (generic.test(full)) return false;
    const suffix = full.split(/[-—_｜|/]/u).at(-1);
    return (
      (full.length >= 2 && (allowEpisode || !episode.test(full)) && text.includes(full)) ||
      (suffix !== full &&
        suffix.length >= 2 &&
        !generic.test(suffix) &&
        !episode.test(suffix) &&
        text.includes(suffix))
    );
  };
  const active = (items) => (items ?? []).filter((t) => t.enabled !== false);
  const childrenOf = (parent) => active(parent.children?.records ?? parent.children);
  const projects = active(tags).filter((t) => !generic.test(compact(t.name)));
  const parents = projects.filter((t) => matches(t.name));
  if (!parents.length) {
    // Some organizations put the show title under a department. An episode
    // number alone cannot identify the show, even if it happens to be unique.
    const candidates = projects.flatMap((parent) =>
      childrenOf(parent)
        .filter((t) => matches(t.name))
        .map((t) => ({ primary: parent.name, secondary: t.name })),
    );
    if (candidates.length === 1) return candidates[0];
    return;
  }
  if (parents.length !== 1) return;
  const parent = parents[0];
  const children = childrenOf(parent);
  if (!children.length) return { primary: parent.name };
  const subs = children.filter((t) => matches(t.name, true));
  if (subs.length === 1) return { primary: parent.name, secondary: subs[0].name };
}

// Owned by one API connection. Never use the last unrelated selection.
export class TagMemory {
  entries = new Map();
  scope({ project, session }) {
    return project ? 'canvas:' + project : session ? 'session:' + session : null;
  }
  recall(a) {
    for (const paragraph of [a.paragraphId, a.supersedes]) {
      const entry = paragraph && this.entries.get('paragraph:' + paragraph);
      if (entry) return { tag: entry.tag, source: 'paragraph' };
    }
    const entry = this.entries.get(this.scope(a));
    if (entry) return { tag: entry.tag, source: 'project' };
  }
  remember(a, tag) {
    const scope = this.scope(a);
    if (scope) this.entries.set(scope, { scope, tag });
    if (a.paragraphId) this.entries.set('paragraph:' + a.paragraphId, { scope, tag });
  }
  rebind(a, tag) {
    const scope = this.scope(a);
    for (const [key, item] of this.entries) if (item.scope === scope) this.entries.delete(key);
    this.remember(a, tag);
  }
}
export function requireTag(tag) {
  check(
    typeof tag?.primary === 'string' &&
      tag.primary.trim() &&
      tag.primary === tag.primary.trim() &&
      !/^(未知|不确定|待定|请选择.*|随便|自动选择|上次|默认|当前)$/.test(tag.primary),
    askTag,
  );
  check(!(tag.primaryOnly && tag.secondary), '一级和二级选择冲突。' + askTag);
}
export function matchTag(actual, expected) {
  requireTag(expected);
  check(
    actual?.primary === expected.primary && (actual.secondary || null) === (expected.secondary || null),
    '当前绑定与已确定的项目标签不一致。当前绑定 ' + JSON.stringify(actual) + '。请核对原项目，不要自动改绑。',
  );
  check(
    !actual.needsSecondary || expected.secondary || expected.primaryOnly,
    '当前项目有二级标签。根据剧本与已确定的项目选择，不能确定时再询问用户。',
  );
  return { primary: actual.primary, secondary: actual.secondary || null };
}
