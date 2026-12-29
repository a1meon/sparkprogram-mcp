import { check } from './domain.mjs';

export const askTag =
  '请先问用户“这次选哪个项目标签？”并列出可用选项。不能猜测，不能沿用上次选择或自动选默认创作。';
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
    '项目标签与用户指定不一致。当前绑定 ' + JSON.stringify(actual) + '。' + askTag,
  );
  check(
    !actual.needsSecondary || expected.secondary || expected.primaryOnly,
    '当前项目有二级标签。请询问用户选择哪个二级标签，或是否只打一级标签。',
  );
  return { primary: actual.primary, secondary: actual.secondary || null };
}
