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
  sync_screens: { page: 'iOS', screens: [{ key: 'HomeView.swift#0', name: 'Home', src: 'https://example.com/photo.png', width: 393, height: 852, note: 'Source: App/HomeView.swift:24' }] },
  set_motion: { nodeIds: ['n3'], motion: [{ effect: 'rise', start: 0.2, duration: 1.2, ease: 'out' }] },
  set_shader: { nodeIds: ['n4'], shader: { kind: 'aurora', colors: ['#070B16', '#2CE6B8', '#5B8CFF'], speed: 0.5, scale: 1 } },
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
  search_icons: { query: 'arrow', style: 'outline', prefix: 'lucide', limit: 2 },
  report_issue: { title: 'Export stalls on large artboard', description: 'PNG export timed out at 2x scale on a 4000px tall board.', kind: 'bug' },
};
// Examples whose arguments depend on runtime state (random turn ids); the test checks these against their schema only.
export const schemaOnlyExamples = new Set(['restore_checkpoint', 'compare_url']);

// Keys agents often send instead of ours. These only word the rejection; the few names a call accepts as they are get mapped in the registry's run().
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

export function argumentError(name: string, schema: z.ZodType, error: z.ZodError, input: unknown, example: Json = examples[name] ?? {}) {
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
  return [`${name} did not run: its arguments do not match.`, ...problems.map(line => `- ${line}`), ...(omitted ? [`- ${omitted} more issues omitted (${omitted + problems.length} total).`] : []), `Accepted keys${nested ? ` in ${pathText(parents[0])}` : ''} (? marks optional):`, ...keys, `Example: ${name} ${JSON.stringify(example)}`].join('\n');
}

// A Zod error's own message is a JSON dump of every union branch; name each path and problem on one line instead.
export function errorText(error: unknown): string {
  const issues = error && typeof error === 'object' && 'issues' in error && Array.isArray(error.issues) ? error.issues as { path?: PropertyKey[]; message?: string }[] : [];
  return issues.length
    ? 'Invalid request: ' + issues.map(issue => `${issue.path?.length ? issue.path.join('.') + ': ' : ''}${issue.message ?? 'Invalid value'}`).join('; ')
    : (error as Error).message;
}

// Largest count n such that render(n) fits the read budget; at least 1 when there is anything, so a continuation always moves forward.
export function fitCount(total: number, render: (count: number) => string, budget = READ_BUDGET) {
  if (render(total).length <= budget) return total;
  let low = Math.min(1, total), high = total - 1;
  while (low < high) { const mid = (low + high + 1) >> 1; if (render(mid).length <= budget) low = mid; else high = mid - 1; }
  return low;
}

// Keep rows intact where possible. A single huge thread/board can itself contain
// lists or long strings, so each part names its location in the original JSON.
function jsonPages(result: unknown, budget: number) {
  const pages: object[][] = [];
  let parts: object[] = [], used = 0;
  function emit(part: object) {
    const json = JSON.stringify(part);
    if (json.length > budget) throw Error('Result path exceeds the read budget');
    if (used + json.length > budget && parts.length) { pages.push(parts); parts = []; used = 0; }
    parts.push(part);
    used += json.length + 1;
  }
  function split(value: unknown, path: (string | number)[]) {
    if (Array.isArray(value)) {
      if (!value.length) { emit({ path, offset: 0, total: 0, items: [] }); return; }
      for (let offset = 0; offset < value.length;) {
        const page = { path, offset, total: value.length, items: [] as unknown[] };
        let size = JSON.stringify(page).length, available = budget - used;
        while (offset < value.length) {
          size += JSON.stringify(value[offset]).length + Number(page.items.length > 0);
          if (!page.items.length && size > available) available = budget;
          if (size > available) break;
          page.items.push(value[offset++]);
        }
        if (page.items.length) emit(page);
        else { split(value[offset], [...path, offset]); offset++; }
      }
      return;
    }
    if (typeof value === 'string') {
      if (!value.length) { emit({ path, offset: 0, total: 0, text: '' }); return; }
      for (let offset = 0; offset < value.length;) {
        const slice = (n: number) => ({ path, offset, total: value.length, text: value.slice(offset, offset + n) });
        let length = fitCount(Math.min(value.length - offset, budget), n => JSON.stringify(slice(n)), budget);
        if (length > 1 && offset + length < value.length) {
          const last = value.charCodeAt(offset + length - 1), nextChar = value.charCodeAt(offset + length);
          if (last >= 0xd800 && last <= 0xdbff && nextChar >= 0xdc00 && nextChar <= 0xdfff) length--;
        }
        emit(slice(length));
        offset += length;
      }
      return;
    }
    if (!value || typeof value !== 'object') throw Error('Result path exceeds the read budget');
    const fields = Object.entries(value);
    if (!fields.length) { emit({ path, fields: {} }); return; }
    let small: [string, unknown][] = [];
    const large: [string, unknown][] = [];
    for (const field of fields) {
      if (JSON.stringify({ path, fields: Object.fromEntries([field]) }).length > budget) large.push(field);
      else {
        if (JSON.stringify({ path, fields: Object.fromEntries([...small, field]) }).length > budget) {
          emit({ path, fields: Object.fromEntries(small) });
          small = [];
        }
        small.push(field);
      }
    }
    if (small.length) emit({ path, fields: Object.fromEntries(small) });
    for (const [key, child] of large) split(child, [...path, key]);
  }
  split(result, []);
  if (parts.length) pages.push(parts);
  return pages;
}

// Keep the original result across requests, especially for expensive render checks.
export function createJsonPager() {
  const snapshots = new Map<string, { owner: string; pages: object[][]; expires: number; delivered: number }>();
  return (tool: string, args: Json, session: unknown, cursor?: string, result?: unknown, limit = READ_BUDGET) => {
    const owner = JSON.stringify([session, tool, args]);
    const now = Date.now();
    for (const [key, snapshot] of snapshots) if (snapshot.expires <= now) snapshots.delete(key);
    const [key, index] = cursor === undefined ? ['page-' + crypto.randomUUID(), '0'] : cursor.split(':');
    const current = Number(index);
    const next = (page: number) => [{ tool, args: { ...args, cursor: `${key}:${page}` } }];
    if (cursor === undefined) {
      const budget = limit - JSON.stringify({ parts: [], next: next(Number.MAX_SAFE_INTEGER) }).length;
      const pages = jsonPages(result, budget);
      snapshots.set(key, { owner, pages, expires: now + 300_000, delivered: -1 });
      if (snapshots.size > 8) snapshots.delete(snapshots.keys().next().value!);
    }
    const snapshot = snapshots.get(key);
    if (!snapshot || snapshot.owner !== owner || !snapshot.pages[current] || current > snapshot.delivered + 1 || (cursor !== undefined && cursor !== `${key}:${current}`)) {
      throw Error('Invalid or expired cursor. Repeat the original call.');
    }
    snapshot.delivered = Math.max(snapshot.delivered, current);
    return { parts: snapshot.pages[current], ...(current + 1 < snapshot.pages.length ? { next: next(current + 1) } : {}) };
  };
}

// Last line of defence for any tool: text above the cap is cut and says so.
export function capText(text: string, cap = RESULT_CAP) {
  if (text.length <= cap) return text;
  const marker = `\n\n[Result cut at ${cap.toLocaleString('en-US')} of ${text.length.toLocaleString('en-US')} characters. Narrow the call: a smaller nodeId subtree, fewer nodeIds, a filter, or a lower limit.]`;
  return `${text.slice(0, cap - marker.length)}${marker}`;
}
