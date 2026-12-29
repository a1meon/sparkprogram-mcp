import { z } from 'zod';

// Publish what the model needs to fill in a call. The full schema stays on the
// server and still validates every call, so removing a pattern here never
// weakens a check. Names, types, enums, defaults and required fields remain.
const omit = new Set(['$schema', 'additionalProperties', 'pattern', 'format', 'minLength', 'maxLength']);
const huge = Number.MAX_SAFE_INTEGER;
function compact(node) {
  if (Array.isArray(node)) return node.map(compact);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (omit.has(key) || Math.abs(value) === huge) continue;
    if ((key === 'minimum' && value <= 1) || key === 'exclusiveMinimum') continue;
    if (key === 'properties') {
      out[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, compact(child)]));
      continue;
    }
    if ((key === 'maxItems' && value > 20) || (key === 'default' && (value === false || value?.length === 0)))
      continue;
    out[key] = ['enum', 'required', 'default', 'const'].includes(key) ? value : compact(value);
  }
  return out;
}
export function inputSchema(schema, appOnly = false) {
  // Only the embedded player calls these. Hosts hide them from the model.
  if (appOnly) return { type: 'object' };
  return compact(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }));
}

// Two short facts instead of the raw issue list: which field, and why.
export function parseInput(schema, input) {
  const parsed = schema.safeParse(input ?? {});
  if (parsed.success) return parsed.data;
  const lines = parsed.error.issues.slice(0, 3).map(({ path, message, code, keys }) =>
    code === 'unrecognized_keys' ? '不支持的参数 ' + keys.join('、') : (path.join('.') || '参数') + '：' + message,
  );
  throw new Error('参数有误。' + [...new Set(lines)].join('；'));
}
