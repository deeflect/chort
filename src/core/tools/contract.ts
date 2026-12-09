import { z } from 'zod';
import { READ_BUDGET, RESULT_CAP } from '../../shared/config.ts';

type Json = Record<string, any>;

// Rebuilds nested object schemas as strict so unknown keys are reported at any depth. Objects with a catchall keep it.
export function strictDeep<T extends z.ZodType>(schema: T): T {
  const s = schema as any, def = s._zod.def;
  switch (def.type) {
    case 'object': return s.clone({ ...def, shape: Object.fromEntries(Object.entries(def.shape).map(([key, value]) => [key, strictDeep(value as z.ZodType)])), catchall: def.catchall ?? z.never() });
    case 'array': return s.clone({ ...def, element: strictDeep(def.element) });
    case 'optional': case 'nullable': case 'default': return s.clone({ ...def, innerType: strictDeep(def.innerType) });
    case 'union': return s.clone({ ...def, options: def.options.map(strictDeep) });
    case 'record': return s.clone({ ...def, valueType: strictDeep(def.valueType) });
    default: return schema;
  }
}

// One executable call per tool, run against the fixture in tests/contract.test.ts (where n4 is made a component, n6 its instance, and n7 an image). Ids refer to that fixture:
// page p1 > board n2 "Card" > text n3 "Title", frame n4 "Row"; comment c5 on n3; token --brand.
export const examples: Record<string, Json> = {
  list_resources: { limit: 20 },
  manage_resources: { action: 'create_file', name: 'Landing' },
  get_children: { nodeId: 'n2' },
  get_guide: { topic: 'guide' },
  finish_working_on_nodes: { nodeIds: ['n2'] },
  get_basic_info: {},
  get_selection: {},
  get_tree_summary: { nodeId: 'n2', depth: 2 },
  get_node_info: { nodeId: 'n3' },
  get_computed_styles: { nodeIds: ['n3'] },
  find_nodes: { query: 'Title', limit: 20 },
  get_fill_image: { nodeId: 'n4' },
  get_screenshot: { nodeId: 'n2', scale: 1 },
  get_jsx: { nodeId: 'n2' },
  create_artboard: { name: 'Pricing', styles: { width: '1440px', height: '900px' } },
  write_html: { targetNodeId: 'n2', mode: 'insert-children', html: '<p style="font-size:16px">Hello</p>' },
  snapshot_url: { url: 'https://example.com', width: 1440 },
  update_styles: { updates: [{ nodeIds: ['n3'], styles: { color: '#111111', fontSize: '24px' } }, { nodeIds: ['n4'], styles: { opacity: '0.8' }, state: 'hover' }] },
  set_text_content: { updates: [{ nodeId: 'n3', html: 'Start your <b>free</b> trial' }] },
  set_image: { updates: [{ nodeId: 'n7', src: 'https://example.com/photo.png', alt: 'Photo' }] },
  duplicate_nodes: { nodes: [{ id: 'n4' }] },
  create_component: { nodeId: 'n2' },
  create_instance: { componentId: 'n4', parentId: 'n2' },
  detach_instance: { nodeIds: ['n6'] },
  manage_states: { action: 'edit', nodeId: 'n4', add: ['hover'] },
  move_nodes: { moves: [{ nodeId: 'n4', before: 'n3' }] },
  delete_nodes: { nodeIds: ['n4'] },
  rename_nodes: { updates: [{ nodeId: 'n3', name: 'Headline' }] },
  archive_nodes: { nodeIds: ['n2'] },
  set_notes: { notes: [{ id: 'n2', note: 'Cards lift 2px on hover.' }] },
  get_font_family_info: { familyNames: ['Inter'] },
  check_design: { nodeId: 'n2' },
  list_checkpoints: {},
  restore_checkpoint: { turnId: 'turn-id-from-list_checkpoints' },
  list_comment_threads: { status: 'open', limit: 20 },
  get_comment_thread: { commentThreadId: 'c5' },
  set_comment_thread_status: { commentThreadId: 'c5', status: 'resolved' },
  get_tokens: { format: 'css' },
  set_tokens: { tokens: [{ type: 'color', name: '--accent', value: '#5B8CFF' }, { name: '--brand', value: '#0F62FE' }], bind: true },
  open_file: { fileId: 'Example.chort' },
  create_page: { name: 'Mobile' },
  update_pages: { updates: [{ pageId: 'p1', name: 'Desktop' }] },
  arrange_pages: { order: ['p1'] },
  export: { nodes: { n2: [{ format: 'png', scale: '2x' }] } },
  export_handoff: { nodeId: 'n2' },
  import_tokens: { css: ':root { --color-surface: #ffffff; --radius-sm: 6px; }' },
  compare_url: { nodeId: 'n2', url: 'https://example.com' },
  import_paper: { content: '<div layer-name="Card" style={{ width: "320px", padding: "16px" }}><p>Hello</p></div>' },
  search_icons: { query: 'arrow', prefix: 'lucide', limit: 2 },
  report_issue: { title: 'Export stalls on large artboard', description: 'PNG export timed out at 2x scale on a 4000px tall board.', kind: 'bug' },
};
// Examples whose arguments depend on runtime state (random turn ids); the test checks these against their schema only.
export const schemaOnlyExamples = new Set(['restore_checkpoint', 'compare_url']);

// Keys agents often send instead of ours. A hint only: an aliased key is still rejected, never mapped and run.
const aliases: Record<string, string[]> = {
  id: ['nodeId', 'nodeIds', 'targetNodeId', 'commentThreadId', 'resourceId', 'pageId'],
  ids: ['nodeIds', 'resourceIds', 'nodes'],
  nodeId: ['nodeIds', 'targetNodeId', 'id'],
  nodeIds: ['nodeId', 'nodes', 'ids'],
  node: ['nodeId', 'nodes'],
  nodes: ['nodeIds', 'updates'],
  artboardId: ['nodeId', 'targetNodeId'],
  frameId: ['nodeId', 'targetNodeId'],
  parentId: ['targetNodeId', 'nodeId'],
  parent: ['parentId', 'targetNodeId', 'nodeId'],
  target: ['targetNodeId', 'nodeId'],
  targetId: ['targetNodeId', 'nodeId'],
  text: ['html', 'textValue', 'query'],
  textContent: ['html', 'textValue'],
  content: ['html'],
  value: ['html', 'textValue'],
  textValue: ['html'],
  name: ['query'],
  search: ['query'],
  filter: ['filters'],
  style: ['styles'],
  css: ['styles'],
  newName: ['name'],
  file: ['fileId'],
  fileName: ['fileId'],
  page: ['pageId'],
  items: ['updates', 'nodes'],
  changes: ['updates'],
  comment: ['commentThreadId'],
  commentId: ['commentThreadId'],
  threadId: ['commentThreadId'],
  maxDepth: ['depth'],
  maxDimension: ['maxLongEdge'],
  max: ['limit'],
  count: ['limit'],
  skip: ['offset'],
  start: ['offset'],
};

const kind = (value: unknown) => value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
const plain = (key: string) => key.replace(/[_-]/g, '').toLowerCase();
const members = (js: Json): Json[] => js.anyOf ?? js.oneOf ? (js.anyOf ?? js.oneOf).flatMap(members) : [js];
function at(js: Json | undefined, path: PropertyKey[]): Json | undefined {
  for (const segment of path) {
    if (!js) return undefined;
    const options = members(js);
    js = typeof segment === 'number' ? options.find(item => item.items)?.items
      : options.map(item => item.properties?.[segment as string] ?? (typeof item.additionalProperties === 'object' ? item.additionalProperties : undefined)).find(Boolean);
  }
  return js;
}
export function describe(js: Json | undefined): string {
  if (!js) return 'any';
  if (js.enum) return js.enum.map((value: unknown) => JSON.stringify(value)).join(' | ');
  if ('const' in js) return JSON.stringify(js.const);
  if (js.anyOf ?? js.oneOf) return (js.anyOf ?? js.oneOf).map(describe).join(' | ');
  if (js.type === 'array') {
    const item = js.prefixItems ? `[${js.prefixItems.map(describe).join(', ')}]` : describe(js.items);
    return `${/[ |]/.test(item) && !/^[{[]/.test(item) ? `(${item})` : item}[]`;
  }
  if (js.type === 'object') {
    const required = new Set<string>(js.required ?? []);
    const fields = Object.entries(js.properties ?? {}).map(([key, value]) => `${key}${required.has(key) ? '' : '?'}: ${describe(value as Json)}`);
    if (typeof js.additionalProperties === 'object') fields.push(`[key: string]: ${describe(js.additionalProperties)}`);
    return `{${fields.join(', ')}}`;
  }
  const range = js.minimum !== undefined || js.maximum !== undefined ? ` ${js.minimum ?? ''}..${js.maximum ?? ''}` : '';
  return `${Array.isArray(js.type) ? js.type.join(' | ') : js.type ?? 'any'}${range}`;
}
const pathText = (path: PropertyKey[]) => path.reduce<string>((out, part) => typeof part === 'number' ? `${out}[${part}]` : out ? `${out}.${String(part)}` : String(part), '') || '(arguments)';

function unknownKey(js: Json, path: PropertyKey[], key: string) {
  const level = members(at(js, path) ?? {}).find(item => item.properties) ?? {};
  const here = Object.keys(level.properties ?? {});
  const candidates = [key, ...aliases[key] ?? []];
  const direct = here.find(name => name !== key && plain(name) === plain(key)) ?? (aliases[key] ?? []).find(name => here.includes(name));
  if (direct) return `${pathText([...path, key])}: unknown key; use "${direct}" (${describe(level.properties[direct])}).`;
  for (const outer of here) {
    const item = members(level.properties[outer]).map(option => option.items).find(Boolean);
    const inner = item && members(item).map(option => Object.keys(option.properties ?? {}).find(name => candidates.some(candidate => plain(candidate) === plain(name)))).find(Boolean);
    if (inner) return `${pathText([...path, key])}: unknown key; it belongs inside each item of "${outer}"${inner === key ? '' : ` as "${inner}"`}: ${outer}: ${describe(level.properties[outer])}.`;
  }
  return `${pathText([...path, key])}: unknown key; not accepted here.`;
}

export function argumentError(name: string, schema: z.ZodType, error: z.ZodError, input: unknown) {
  const js = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Json;
  const valueAt = (path: PropertyKey[]) => path.reduce<any>((value, part) => value?.[part as any], input);
  const problems = error.issues.slice(0, 8).flatMap(issue => {
    if (issue.code === 'unrecognized_keys') return issue.keys.slice(0, 8).map(key => unknownKey(js, issue.path, key));
    const value = valueAt(issue.path), expected = describe(at(js, issue.path));
    if (value === undefined) return [`${pathText(issue.path)}: missing; required ${expected}.`];
    if (issue.code === 'invalid_type' || issue.code === 'invalid_union') return [`${pathText(issue.path)}: got ${kind(value)}${kind(value) === 'string' || kind(value) === 'number' ? ` ${JSON.stringify(value).slice(0, 60)}` : ''}; expected ${expected}.`];
    return [`${pathText(issue.path)}: ${issue.message}; expected ${expected}.`];
  }).slice(0, 8);
  const omitted = error.issues.reduce((count, issue) => count + (issue.code === 'unrecognized_keys' ? issue.keys.length : 1), 0) - problems.length;
  // When every issue sits inside the same nested object (array indexes aside), list only that object's keys.
  const parents = error.issues.map(issue => issue.code === 'unrecognized_keys' ? issue.path : issue.path.slice(0, -1));
  const shape = (path: PropertyKey[]) => path.map(part => typeof part === 'number' ? '#' : String(part)).join('.');
  const nested = parents[0]?.length && parents.every(path => shape(path) === shape(parents[0])) ? members(at(js, parents[0]) ?? {}).find(item => item.properties) : undefined;
  const level = nested ?? js, required = new Set<string>(level.required ?? []);
  const keys = Object.entries(level.properties ?? {}).map(([key, value]) => `- ${key}${required.has(key) ? '' : '?'}: ${describe(value as Json)}${(value as Json).default !== undefined ? ` (default ${JSON.stringify((value as Json).default)})` : ''}`);
  return [`${name} did not run: its arguments do not match.`, ...problems.map(line => `- ${line}`), ...(omitted ? [`- ${omitted} more issues omitted (${omitted + problems.length} total).`] : []), `Accepted keys${nested ? ` in ${pathText(parents[0])}` : ''} (? marks optional):`, ...keys, `Example: ${name} ${JSON.stringify(examples[name] ?? {})}`].join('\n');
}

// Largest count n such that render(n) fits the read budget; at least 1 when there is anything, so a continuation always moves forward.
export function fitCount(total: number, render: (count: number) => string, budget = READ_BUDGET) {
  if (render(total).length <= budget) return total;
  let low = Math.min(1, total), high = total - 1;
  while (low < high) { const mid = (low + high + 1) >> 1; if (render(mid).length <= budget) low = mid; else high = mid - 1; }
  return low;
}

// Last line of defence for any tool: text above the cap is cut and says so.
export function capText(text: string, cap = RESULT_CAP) {
  if (text.length <= cap) return text;
  const marker = `\n\n[Result cut at ${cap.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters. Narrow the call: a smaller nodeId subtree, fewer nodeIds, a filter, or a lower limit.]`;
  return `${text.slice(0, cap - marker.length)}${marker}`;
}
