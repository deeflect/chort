import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createMcp } from '../src/core/mcp.ts';
import { projectTool } from '../src/core/code/workflow.ts';
import { codeTools } from '../src/core/code/profile.ts';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import { examples, schemaOnlyExamples } from '../src/core/tools/contract.ts';
import { READ_BUDGET } from '../src/shared/config.ts';
import { getJsx } from '../src/shared/jsx.ts';
import type { NewNode, Operation } from '../src/shared/ops.ts';
import type { Normalized } from '../src/shared/worker.ts';

const roots: string[] = [];
const human = { kind: 'human' as const, id: 'local', name: 'You' };
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-contract-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async (html: string): Promise<Normalized> => { const text = { type: 'text' as const, name: 'Text', styles: [], text: html.replace(/<[^>]+>/g, '') }; return { nodes: [html.startsWith('<div') ? { type: 'frame', name: 'Page', styles: [], children: [text] } : text], ignoredStyles: {}, warnings: [] }; }),
    sanitizeMarkup: vi.fn(async (markup: { text?: string; svg?: string }) => markup),
    compileShaders: vi.fn(async () => []),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 200, height: 50 }]))),
    computed: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { styles: Object.fromEntries(Array.from({ length: 350 }, (_, i) => [`property-${i}`, 'some-value'])), box: { x: 0, y: 0, width: 200, height: 50 } }]))),
    fontFamilies: vi.fn(async () => ['Inter']), imageJpeg: vi.fn(async () => ({ data: 'AA==', width: 2, height: 1 })), combinedPdf: vi.fn(async () => Uint8Array.from([37, 80, 68, 70])),
    textValues: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, 'Title']))),
    check: vi.fn(async () => ({ issues: [] })), rect: vi.fn(async () => ({ x: 0, y: 0, width: 200, height: 50 })),
    measureContent: vi.fn(async () => ({ width: 200, height: 120 })),
    capture: vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png', box: { x: 0, y: 0, width: 200, height: 50 } })),
    captureSheet: vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png', width: 420, height: 140 })),
    record: vi.fn(async (_n: string, format: string) => ({ bytes: Uint8Array.from([0]), mime: `video/${format}` })),
    close: vi.fn(async () => {}),
  };
  const snapshot = vi.fn(async (url: string, width: number) => ({ html: `<div>${url}</div>`, title: 'Example', width, height: 700, warnings: [] }));
  const open = createOpenDocuments({ files, state, events, worker: async () => stage });
  const focus = createFocus();
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
  const assets = createAssets({ root, fetch: (async () => new Response(png, { headers: { 'content-type': 'image/png' } })) as typeof fetch, resolveHost: async () => ['93.184.215.14'] });
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers: { get: () => stage, snapshot } as any, assets, fonts: { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any, icons: { lookup: async () => ({ total: 1, icons: [{ id: 'lucide:arrow-right', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="24" height="24"><path d="M5 12h14"/></svg>' }] }) }, exporter: createExporter({ capture: async () => ({ bytes: Uint8Array.from([1, 2]), mime: 'image/png' }) }) });
  const call = (name: string, args: Record<string, unknown> = {}) => registry.call(name, args, 'Codex');
  const close = async () => { turns.close(); await open.close(); };
  return { files, open, focus, registry, call, close };
}
const body = (text: string) => JSON.parse(text.slice(text.indexOf('\n') + 1));

// The fixture the examples in contract.ts refer to.
async function fixture() {
  const h = await setup();
  await h.call('open_file', { name: 'Example' });
  h.focus.set('Example.chort', 'p1');
  const entry = await h.open.get('Example.chort');
  const commit = (op: Operation) => entry.store.commit(human, 'h', op);
  await commit({ name: 'insertNodes', args: { parent: 'p1', nodes: [{ type: 'frame', name: 'Card', styles: [['position', 'absolute'], ['width', '400px'], ['height', '300px']], children: [
    { type: 'text', name: 'Title', styles: [], text: 'Title' }, { type: 'frame', name: 'Row', styles: [] },
  ] }] } });
  await commit({ name: 'addComment', args: { nodeId: 'n3', offset: { x: 1, y: 1 }, author: human, text: 'Tighten this', at: new Date().toISOString() } } as Operation);
  await h.call('set_tokens', { tokens: [{ type: 'color', name: '--brand', value: '#111111' }] });
  await h.call('manage_resources', { action: 'create_folder', name: 'Marketing' });
  const doc = entry.store.snapshot();
  expect([doc.nodes.n2?.name, doc.nodes.n3?.name, doc.nodes.n4?.name, doc.comments.c5?.nodeId, doc.tokens['--brand']]).toEqual(['Card', 'Title', 'Row', 'n3', '#111111']);
  return { ...h, entry };
}

test('agents get read and status tools for comments, nothing else', async () => {
  const h = await setup();
  // Owner's rule: agents never create, reply to or delete comments.
  expect(h.registry.tools.filter(tool => tool.group === 'comments' || /comment/i.test(tool.name)).map(tool => tool.name).sort()).toEqual(['get_comment_thread', 'list_comment_threads', 'set_comment_thread_status']);
  await h.close();
});

test('every tool example runs against the fixture', async () => {
  const h = await setup();
  const names = h.registry.tools.map(tool => tool.name);
  expect(Object.keys(examples).sort()).toEqual([...names].sort());
  for (const name of schemaOnlyExamples) expect(h.registry.tools.find(tool => tool.name === name)!.strict.safeParse(examples[name]).success).toBe(true);
  await h.close();
  for (const name of names.filter(name => !schemaOnlyExamples.has(name))) {
    const f = await fixture();
    // The component and image examples need a main, an instance, and an image: n4 becomes a component, n6 an instance of it, and n7 an image.
    await f.entry.store.commit(human, 'h', { name: 'batch', args: { operations: [{ name: 'createComponent', args: { id: 'n4' } }, { name: 'insertInstance', args: { component: 'n4', parent: 'n2' } }, { name: 'insertNodes', args: { parent: 'n2', nodes: [{ type: 'image', name: 'Photo', styles: [['width', '100px'], ['height', '100px']], src: '' }] } }] } });
    if (['update_styles', 'set_text_content', 'set_image', 'set_shader', 'set_motion', 'move_nodes', 'delete_nodes'].includes(name)) await f.call('get_node_info', { nodeIds: ['n2', 'n3', 'n4', 'n7'] });
    await expect(f.call(name, examples[name]), name).resolves.toMatchObject({ text: expect.any(String) });
    await f.close();
  }
}, 60_000);

test('wrong calls name the bad path, the accepted keys and a working example, and change nothing', async () => {
  const f = await fixture();
  const rev = f.entry.store.rev;
  const replay: [string, Record<string, unknown>, string][] = [
    ['duplicate_nodes', { nodes: ['n3'] }, '- nodes[0]: got string "n3"; expected {id: string, parentId?: string}.'],
    ['duplicate_nodes', { nodeIds: ['n3'] }, '- nodeIds: unknown key; use "nodes"'],
    ['rename_nodes', { updates: [{ id: 'n3', name: 'Headline' }] }, '- updates[0].id: unknown key; use "nodeId" (string).'],
    ['rename_nodes', { nodeIds: ['n3'], name: 'Headline' }, '- nodeIds: unknown key; it belongs inside each item of "updates" as "nodeId"'],
    ['find_nodes', { query: 'Title', artboardId: 'n2' }, '- artboardId: unknown key; use "nodeId" (string).'],
    ['find_nodes', { text: 'Title', textValue: 'Other' }, '- text: unknown key; use "textValue"'],
    ['find_nodes', { filter: [] }, '- filter: unknown key; use "filters"'],
    ['find_nodes', { filters: { styleName: 'color' } }, '- filters: got object; expected'],
    ['set_text_content', { updates: [{ nodeId: 'n3', textContent: 'Hi' }] }, '- updates[0].textContent: unknown key; use "html" (string).'],
    ['set_text_content', { nodeId: 'n3', html: 'Hi' }, '- nodeId: unknown key; it belongs inside each item of "updates"'],
    ['write_html', { targetNodeId: 2, html: '<p>Hi</p>' }, '- targetNodeId: got number 2; expected string.'],
    ['write_html', { parentId: 'n2', html: '<p>Hi</p>' }, '- parentId: unknown key; use "targetNodeId" (string).'],
    ['write_html', { targetNodeId: 'n2', html: '<p>Hi</p>', mode: 'append' }, '- mode: '],
    ['update_styles', { nodeId: 'n3', styles: { color: 'red' } }, '- updates: missing; required'],
  ];
  for (const [name, args, line] of replay) {
    const message = await f.call(name, args).then(() => '', (error: Error) => error.message);
    expect(message, name).toContain(`${name} did not run`);
    expect(message, name).toContain(line);
    expect(message, name).toMatch(/Accepted keys( in \S+)? \(\? marks optional\):/);
    expect(message, name).toContain(`Example: ${name} ${JSON.stringify(examples[name])}`);
  }
  const nested = await f.call('update_styles', { updates: [{ nodeIds: ['n3'], style: { color: 'red' } }] }).then(() => '', (error: Error) => error.message);
  expect(nested).toContain('Accepted keys in updates[0] (? marks optional):\n- nodeIds:');
  expect(nested).not.toMatch(/^- updates:/m);
  expect(f.entry.store.rev).toBe(rev);
  expect(body((await f.call('find_nodes', { query: 'Title' })).text).map((node: { id: string }) => node.id)).toEqual(['n3']);
  expect(body((await f.call('find_nodes', { textValue: 'Tit*' })).text).map((node: { id: string }) => node.id)).toEqual(['n3']);
  expect(body((await f.call('find_nodes', { query: '#FF0000' })).text)).toMatchObject({ total: 0, nodes: [], hint: expect.stringContaining('filters: [{ styleValue: "#FF0000" }]') });
  expect(body((await f.call('find_nodes', { query: 'Nothing' })).text)).toEqual([]);
  await f.close();
});

test('many invalid items keep a short, actionable error at the MCP boundary', async () => {
  const f = await fixture();
  const args = { updates: Array.from({ length: 1_000 }, () => ({ nodeIds: ['n3'], styles: null })) };
  const server = createServer(createMcp({ registry: f.registry }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing test server address');
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_styles', arguments: args } }) });
    const raw = await response.text();
    const payload = JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw);
    const message = payload.result.content[0].text as string;
    expect(payload.result.isError).toBe(true);
    expect(message.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(message).toContain('992 more issues omitted (1000 total)');
    expect(message).toContain('Accepted keys');
    expect(message).toContain('Example: update_styles');
    const keys = Object.fromEntries(Array.from({ length: 1_000 }, (_, i) => [`wrong${i}`, i]));
    const rejected = await fetch(`http://127.0.0.1:${address.port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'update_styles', arguments: keys } }) });
    const rawKeys = await rejected.text();
    const keyPayload = JSON.parse(rawKeys.startsWith('event:') ? rawKeys.split('\n').find(line => line.startsWith('data:'))!.slice(5) : rawKeys);
    const keyMessage = keyPayload.result.content[0].text as string;
    expect(keyMessage.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(keyMessage).toContain('Accepted keys');
    expect(keyMessage).toContain('Example: update_styles');
    const spy = vi.spyOn(f.registry, 'call').mockRejectedValueOnce(Error('x'.repeat(76_000)));
    const oversized = await fetch(`http://127.0.0.1:${address.port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'update_styles', arguments: args } }) });
    const rawOversized = await oversized.text();
    const oversizedPayload = JSON.parse(rawOversized.startsWith('event:') ? rawOversized.split('\n').find(line => line.startsWith('data:'))!.slice(5) : rawOversized);
    expect(oversizedPayload.result.content[0].text.length).toBeLessThanOrEqual(READ_BUDGET);
    expect(oversizedPayload.result.content[0].text).toContain('[Result cut at 24,000 of 76,000 characters.');
    spy.mockRestore();
  } finally { await new Promise<void>(resolve => server.close(() => resolve())); await f.close(); }
});

test('export example uses an array of formats', async () => {
  const f = await setup();
  const tool = f.registry.tools.find(tool => tool.name === 'export')!;
  const skill = await readFile(join(process.cwd(), 'skills/chort/SKILL.md'), 'utf8');
  expect(skill).toContain('export({nodes: {[id]: [{format: "png", scale: "2x"}]}})');
  expect(tool.strict.safeParse(examples.export).success).toBe(true);
  await f.close();
});

async function big(nodes: NewNode[]) {
  const f = await fixture();
  await f.entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: 'n2', nodes } });
  const all = new Set(Object.keys(f.entry.store.snapshot().nodes).filter(nodeId => nodeId !== 'n2'));
  return { ...f, all };
}
const wide = () => Array.from({ length: 2_000 }, (_, i): NewNode => ({ type: 'text', name: `Item ${i}`, styles: [['font-size', '14px']], text: `Row number ${i}` }));
const deep = (level = 1): NewNode[] => level > 6 ? [] : Array.from({ length: 4 }, (_, i): NewNode => ({ type: 'frame', name: `L${level}.${i}`, styles: [['padding', '4px']], children: deep(level + 1) }));

// Follows every `next` call from the first result; returns ids seen (with repeats) and the number of calls.
async function enumerate(f: Awaited<ReturnType<typeof fixture>>, tool: string, first: Record<string, unknown>, ids: (text: string) => string[], next: (text: string) => Record<string, unknown>[]) {
  const seen: string[] = [], queue = [first]; let calls = 0, largest = 0;
  while (queue.length) {
    const { text } = await f.call(tool, queue.shift()!); calls++;
    largest = Math.max(largest, text.length);
    expect(text.length).toBeLessThanOrEqual(READ_BUDGET);
    seen.push(...ids(text)); queue.push(...next(text));
  }
  return { seen, calls, largest };
}
const treeLines = (text: string) => text.split('\n\n{')[0].split('\n').slice(2);
const treeIds = (text: string) => treeLines(text).filter(line => !line.includes(' not shown; ')).map(line => line.trim().split(' ')[0]);
const treeNext = (text: string) => { const at = text.lastIndexOf('\n\n{'); return at < 0 ? [] : (JSON.parse(text.slice(at + 2)).next ?? []).map((call: { args: Record<string, unknown> }) => call.args); };

test('the tree summary is one line per node with id, type, name, note marker and size', async () => {
  const f = await fixture();
  await f.call('set_notes', { notes: [{ id: 'n3', note: 'Clamp to one line' }] });
  const { text } = await f.call('get_tree_summary', { nodeId: 'n2', depth: 1 });
  expect(text).toBe('Example.chort\nroot n2\nn3 text "Title" [note] 200x50\nn4 frame "Row" 200x50');
  expect((await f.call('get_tree_summary', { pageId: 'p1', depth: 1 })).text).toBe('Example.chort\nroot p1\nn2 frame "Card" 200x50 +2 children');
  expect((await f.call('get_tree_summary', { nodeId: 'n2', offset: 1 })).text.split('\n').slice(2)).toEqual(['n4 frame "Row" 200x50']);
  await f.close();
});
const jsxIds = (text: string) => [...text.matchAll(/ id=\{"([^"]+)"\}/g)].map(match => match[1]);
const jsxNext = (text: string) => { const at = text.lastIndexOf('\n\n{'); return at < 0 ? [] : (JSON.parse(text.slice(at + 2)).next ?? []).map((call: { args: Record<string, unknown> }) => call.args); };

test('wide and deep trees stay under budget and continue to every node exactly once', async () => {
  for (const nodes of [wide(), deep()]) {
    const f = await big(nodes);
    const first = (await f.call('get_tree_summary', { nodeId: 'n2', depth: 10 })).text;
    expect(JSON.parse(first.slice(first.lastIndexOf('\n\n{') + 2)).truncated).toBe(true);
    expect(first).toMatch(/\n *\d+ more children \(\d+ nodes\) not shown; get_tree_summary \{/);
    const tree = await enumerate(f, 'get_tree_summary', { nodeId: 'n2', depth: 10 }, treeIds, treeNext);
    expect(tree.seen.length).toBe(f.all.size); expect(new Set(tree.seen)).toEqual(f.all);
    const jsx = await enumerate(f, 'get_jsx', { nodeId: 'n2' }, jsxIds, jsxNext);
    expect(jsx.seen.filter(nodeId => nodeId !== 'n2').length).toBe(f.all.size); expect(new Set(jsx.seen.filter(nodeId => nodeId !== 'n2'))).toEqual(f.all);
    await f.close();
  }
}, 120_000);

test('a large JSX subtree is replaced by placeholders that name the call for the rest', async () => {
  const copy = (count: number) => Array.from({ length: count }, (_, i): NewNode => ({ type: 'text', name: `Copy ${i}`, styles: [], text: 'x'.repeat(200) }));
  const f = await big([{ type: 'frame', name: 'Huge', styles: [], children: copy(80) }, { type: 'frame', name: 'Other', styles: [], children: copy(40) }, { type: 'text', name: 'Small', styles: [], text: 'Fine' }]);
  const { text } = await f.call('get_jsx', { nodeId: 'n2' });
  expect(text.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(text).toMatch(/\{\/\* n6 "Huge": 81 nodes not shown\. get_jsx \{"fileId":"Example\.chort","nodeId":"n6"/);
  expect(JSON.parse(text.slice(text.lastIndexOf('\n\n{') + 2)).truncated).toEqual(["n6"]);
  expect(text).toContain('{"Fine"}');
  await f.close();
});

test('oversized text, SVG and notes return exact, bounded JSX chunks', async () => {
  for (const node of [
    { type: 'text' as const, name: 'Long text', styles: [], text: '😀"\\\n'.repeat(16_000) },
    { type: 'svg' as const, name: 'Long SVG', styles: [], svg: `<svg>${'<path d="M0 0"/>'.repeat(5_000)}</svg>` },
    { type: 'text' as const, name: 'Long note', styles: [['font-family', 'x'.repeat(60_000)] as [string, string]], text: 'Hi', note: '🪄"\\'.repeat(900) },
  ]) {
    const f = await big([node]);
    const nodeId = Object.values(f.entry.store.snapshot().nodes).find(item => item.name === node.name)!.id;
    const options = { nodeId, format: 'tailwind' as const, includeNodeIds: false, includeRootPositioning: true, resetStyles: true };
    const firstResult = await f.call('get_jsx', options);
    expect(firstResult.text.length).toBeLessThanOrEqual(READ_BUDGET);
    const first = body(firstResult.text);
    expect(first.format).toBe('text-chunk');
    expect(first.next[0].args).toMatchObject(options);
    let args = first.next?.[0].args, assembled = first.text, offset = first.text.length;
    while (args) {
      const result = await f.call('get_jsx', args);
      expect(result.text.length).toBeLessThanOrEqual(READ_BUDGET);
      const page = body(result.text);
      expect(page.characterOffset).toBe(offset);
      assembled += page.text; offset += page.text.length; args = page.next?.[0].args;
    }
    expect(offset).toBe(first.total);
    const doc = f.entry.store.snapshot();
    const markup = { [nodeId]: node.type === 'svg' ? { svg: node.svg } : { text: node.text } };
    const expected = `Example.chort\n${getJsx(doc, nodeId, markup, { ...options, includeTokens: false })}${node.note ? `\n\n${JSON.stringify({ notes: [{ id: nodeId, name: node.name, note: node.note }] })}` : ''}`;
    expect(assembled).toBe(expected);
    expect(assembled).toContain(node.type === 'svg' ? 'dangerouslySetInnerHTML' : 'className');
    await f.close();
  }
}, 60_000);

test('JSX chunk continuation preserves child offset and export flags', async () => {
  const f = await big([{ type: 'text', name: 'Long child', styles: [], text: '😀"\\'.repeat(18_000) }]);
  const options = { nodeId: 'n2', offset: 2, format: 'tailwind' as const, includeNodeIds: false, includeRootPositioning: true, characterOffset: 0 };
  const first = body((await f.call('get_jsx', options)).text);
  expect(first.format).toBe('text-chunk');
  let assembled = first.text, args = first.next?.[0].args;
  while (args) { expect(args).toMatchObject({ nodeId: 'n2', offset: 2, format: 'tailwind', includeNodeIds: false, includeRootPositioning: true }); const result = await f.call('get_jsx', args); expect(result.text.length).toBeLessThanOrEqual(READ_BUDGET); const page = body(result.text); assembled += page.text; args = page.next?.[0].args; }
  const child = Object.values(f.entry.store.snapshot().nodes).find(node => node.name === 'Long child')!;
  expect(assembled).toBe(`Example.chort\n${getJsx(f.entry.store.snapshot(), 'n2', { [child.id]: { text: child.text } }, { ...options, includeTokens: false })}`);
  await f.close();
});

test('small page limits and size limits enumerate every match and resource', async () => {
  const f = await big(wide().slice(0, 51));
  for (let i = 0; i < 51; i++) await f.call('manage_resources', { action: 'create_folder', name: `Folder ${i}` });
  for (const [tool, first, field, total] of [
    ['find_nodes', { type: 'text', limit: 20 }, 'nodes', 52],
    ['list_resources', { limit: 20 }, 'items', 53],
  ] as const) {
    const ids: string[] = []; let args: Record<string, unknown> | undefined = first;
    while (args) { const result = await f.call(tool, args); expect(result.text.length).toBeLessThanOrEqual(READ_BUDGET); const page = body(result.text); ids.push(...(Array.isArray(page) ? page : page[field]).map((item: { id: string }) => item.id)); if (!Array.isArray(page)) expect(page.total).toBe(total); args = page.next?.[0].args; }
    expect(ids).toHaveLength(total); expect(new Set(ids).size).toBe(total);
  }
  await f.close();
});

test('find_nodes keeps huge names searchable without breaking JSON pages', async () => {
  const f = await fixture();
  const huge = `Unique ${'\\"'.repeat(35_000)}`;
  await f.entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: 'n2', nodes: [{ type: 'text', name: huge, styles: [], text: 'First' }, { type: 'text', name: 'Unique later', styles: [], text: 'Second' }] } });
  const matches = Object.values(f.entry.store.snapshot().nodes).filter(node => node.name.includes('Unique'));
  const ids: string[] = []; let args: Record<string, unknown> | undefined = { query: 'Unique', limit: 1 };
  while (args) {
    const result = await f.call('find_nodes', args);
    expect(result.text.length).toBeLessThanOrEqual(READ_BUDGET);
    const page = body(result.text);
    const nodes = Array.isArray(page) ? page : page.nodes;
    ids.push(...nodes.map((node: { id: string }) => node.id));
    if (nodes[0].id === matches[0].id) { expect(nodes[0].name.length).toBe(1_000); expect(nodes[0].nameCharacters).toBe(huge.length); }
    args = page.next?.[0].args;
  }
  expect(ids).toEqual(matches.map(node => node.id));
  expect(f.entry.store.snapshot().nodes[matches[0].id].name).toBe(huge);
  await f.close();
});

test('large requested comment previews stay bounded and keep continuation', async () => {
  const f = await fixture();
  for (const text of ['\\'.repeat(80_000), 'Later']) await f.entry.store.commit(human, 'h', { name: 'addComment', args: { nodeId: 'n3', offset: { x: 0, y: 0 }, author: human, text, at: new Date().toISOString() } } as Operation);
  const first = await f.call('list_comment_threads', { status: 'all', offset: 1, limit: 1, previewLength: 80_000 });
  expect(first.text.length).toBeLessThanOrEqual(READ_BUDGET);
  const page = body(first.text);
  expect(page.previewLengthCappedAt).toBe(2_000);
  expect(page.threads[0].preview).toHaveLength(2_000);
  const next = body((await f.call('list_comment_threads', page.next[0].args)).text);
  expect(next.threads[0].id).not.toBe(page.threads[0].id);
  await f.close();
});

test('other large reads are bounded and say how to continue', async () => {
  const f = await big(wide());
  const children = body((await f.call('get_children', { nodeId: 'n2' })).text);
  expect(children).toMatchObject({ total: 2_002, truncated: true, next: [{ tool: 'get_children', args: { nodeId: 'n2', offset: children.children.length } }] });
  const styles = await f.call('get_computed_styles', { nodeIds: ['n6', 'n7', 'n8', 'n9'], all: true });
  expect(styles.text.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(body(styles.text).next[0].args.nodeIds.length).toBeGreaterThan(0);
  expect(body(styles.text).next[0].args.all).toBe(true);
  const found = await f.call('find_nodes', { type: 'text', limit: 500 });
  expect(found.text.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(body(found.text).next[0].args).toMatchObject({ type: 'text', offset: body(found.text).nodes.length });
  await f.entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: 'n4', nodes: [{ type: 'text', name: 'Essay', styles: [], text: 'w'.repeat(40_000) }] } });
  const essay = Object.values(f.entry.store.snapshot().nodes).find(node => node.name === 'Essay')!.id;
  const info = await f.call('get_node_info', { nodeId: essay });
  expect(info.text.length).toBeLessThanOrEqual(READ_BUDGET);
  expect(body(info.text).node.text).toContain('[40000 characters; get_jsx returns all]');
  const written = body((await f.call('write_html', { targetNodeId: 'n4', html: '<p>Hi</p>' })).text);
  expect(written.created).toHaveLength(1);
  // Comments stay pageable by offset, and a page too big for the budget names the next offset.
  for (let i = 0; i < 300; i++) await f.entry.store.commit(human, 'h', { name: 'addComment', args: { nodeId: 'n3', offset: { x: 0, y: 0 }, author: human, text: `Comment ${i} ${'y'.repeat(300)}`, at: new Date().toISOString() } } as Operation);
  const ids: string[] = []; let args: Record<string, unknown> | undefined = { status: 'all', limit: 500 };
  while (args) { const { text } = await f.call('list_comment_threads', args); expect(text.length).toBeLessThanOrEqual(READ_BUDGET); const page = body(text); ids.push(...page.threads.map((thread: { id: string }) => thread.id)); args = page.next?.[0].args; }
  expect(new Set(ids).size).toBe(301); expect(ids).toHaveLength(301);
  const shortIds: string[] = []; args = { status: 'all', limit: 20 };
  while (args) { const page = body((await f.call('list_comment_threads', args)).text); shortIds.push(...page.threads.map((thread: { id: string }) => thread.id)); args = page.next?.[0].args; }
  expect(shortIds).toEqual(ids);
  for (let i = 0; i < 200; i++) await f.entry.store.commit(human, 'h', { name: 'replyComment', args: { id: 'c5', author: human, text: `Reply ${i} ${'z'.repeat(300)}`, at: new Date().toISOString() } } as Operation);
  let messages = 0; args = { commentThreadId: 'c5' };
  while (args) { const { text } = await f.call('get_comment_thread', args); expect(text.length).toBeLessThanOrEqual(READ_BUDGET); const thread = body(text); messages += thread.messages.length; args = thread.next?.[0].args; }
  expect(messages).toBe(201);
  const longText = `${'\\"é😀'.repeat(25_000)}tail`;
  await f.entry.store.commit(human, 'h', { name: 'addComment', args: { nodeId: 'n3', offset: { x: 0, y: 0 }, author: human, text: longText, at: new Date().toISOString() } } as Operation);
  const longId = Object.values(f.entry.store.snapshot().comments).find(comment => comment.messages[0]?.text === longText)!.id;
  await f.entry.store.commit(human, 'h', { name: 'replyComment', args: { id: longId, author: human, text: 'second 😀 message', at: new Date().toISOString() } } as Operation);
  const rebuilt = ['', '']; args = { commentThreadId: longId };
  while (args) {
    const { text } = await f.call('get_comment_thread', args);
    expect(text.length).toBeLessThanOrEqual(READ_BUDGET);
    const thread = body(text);
    if (thread.messageOffset !== undefined) rebuilt[thread.messageOffset] += thread.messages[0].text;
    else thread.messages.forEach((message: { text: string }, index: number) => { rebuilt[Number(args?.offset ?? 0) + index] += message.text; });
    args = thread.next?.[0].args;
  }
  expect(rebuilt).toEqual([longText, 'second 😀 message']);
  await f.close();
}, 60_000);

test('export_handoff lists fonts set on rich-text runs and mentions only files it wrote', async () => {
  const h = await setup();
  await h.call('open_file', { name: 'Runs' });
  const entry = await h.open.get('Runs.chort');
  const board = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: 'p1', nodes: [{ type: 'frame', name: 'Hero', styles: [['width', '400px'], ['height', '200px'], ['font-family', 'Inter']], children: [
    { type: 'text', name: 'Line', styles: [], text: 'Plain <span style="font-family: &quot;Playfair Display&quot;, serif; font-style: italic">fancy</span> words' },
  ] }] } })).created[0];
  const result = body((await h.call('export_handoff', { fileId: 'Runs.chort', nodeId: board })).text);
  const manifest = JSON.parse(await readFile(join(result.path, 'manifest.json'), 'utf8'));
  expect(manifest.fonts.map((font: { family: string }) => font.family)).toEqual(['Inter', 'Playfair Display']);
  expect(manifest.fonts[1].styles).toEqual(['italic']);
  const md = await readFile(join(result.path, 'HANDOFF.md'), 'utf8');
  expect(md).not.toContain('tokens.css'); expect(md).not.toContain('assets/');
  expect(md).toContain('Playfair Display');
  await h.close();
});

test('update_styles with an empty value removes the declaration instead of storing it empty', async () => {
  const f = await fixture();
  await f.call('update_styles', { updates: [{ nodeIds: ['n3'], styles: { color: 'red' } }] });
  await f.call('update_styles', { updates: [{ nodeIds: ['n3'], styles: { color: '', fontSize: '' } }] });
  expect(f.entry.store.snapshot().nodes.n3.styles).toEqual([]);
  await f.close();
});


test('every tool name referenced in get_guide topics exists in the registered MCP tool set', async () => {
  const h = await setup();
  try {
    const registered = new Set([...h.registry.tools.map(t => t.name), projectTool.name, ...codeTools.map(t => t.name)]);
    const nonTools = new Set(['reset_overrides']);
    const skillTopics = ['guide', 'taste', 'code', 'motion'] as const;
    for (const topic of skillTopics) {
      const summary = (await h.call('get_guide', { topic })).text;
      const full = (await h.call('get_guide', { topic, section: 'all' })).text;
      if (topic === 'guide') expect(summary).toContain('"section":"The loop"');
      else { expect(full.length, topic).toBeLessThan(6000); expect(full.endsWith(summary), topic).toBe(true); }
      const mentioned = [...full.matchAll(/`([a-z]+_[a-z_]+)(?:\s*\([^`]*)?`/g)].map(m => m[1]).filter(n => !nonTools.has(n));
      expect(mentioned.filter(n => !registered.has(n)), topic).toEqual([]);
    }
    const codeTaste = (await h.call('get_guide', { topic: 'code-taste', section: 'all' })).text;
    expect(codeTaste.length).toBeGreaterThan(200);
    const motionSection = (await h.call('get_guide', { topic: 'motion', section: '3. GPU only' })).text;
    expect(motionSection).toContain('GPU only');
    await expect(h.call('get_guide', { topic: 'code', section: 'Nonexistent' })).rejects.toThrow(/Choose section:/);
    for (const topic of ['media', 'mobile-status-bar', 'migrate-paper'] as const) {
      const content = (await h.call('get_guide', { topic })).text;
      const mentioned = [...content.matchAll(/`([a-z]+_[a-z_]+)(?:\s*\([^`]*)?`/g)].map(m => m[1]).filter(n => !nonTools.has(n));
      expect(mentioned.filter(n => !registered.has(n)), topic).toEqual([]);
      if (topic === 'migrate-paper') {
        expect(content).toContain('set_notes');
        expect(content).toContain('create_page');
        expect(content).toContain('import_paper');
        expect(content).not.toMatch(/set_brief|add_page|parsePaperExport/);
      }
    }
  } finally { await h.close(); }
});

test('workspace-global tools omit fileId from schemas while tolerating string fileId, and missing files never leak OS paths', async () => {
  const h = await setup();
  try {
    for (const name of ['list_resources', 'get_guide', 'search_icons', 'get_font_family_info']) {
      const tool = h.registry.tools.find(t => t.name === name)!;
      expect(tool.schema.shape).not.toHaveProperty('fileId');
    }
    await expect(h.call('list_resources', { fileId: 'Any.chort' })).resolves.toMatchObject({ text: expect.any(String) });
    await expect(h.call('get_guide', { fileId: 'Any.chort', topic: 'code' })).resolves.toMatchObject({ text: expect.stringContaining('code_project') });
    await expect(h.call('search_icons', { fileId: 'Any.chort', query: 'arrow' })).resolves.toMatchObject({ text: expect.any(String) });
    await expect(h.call('get_font_family_info', { fileId: 'Any.chort', familyNames: ['Inter'] })).resolves.toMatchObject({ text: expect.any(String) });
    const missing = await h.call('get_basic_info', { fileId: 'Missing.chort' }).then(() => '', (e: Error) => e.message);
    expect(missing).toBe('Unknown file "Missing.chort". Call list_resources to see available files.');
    expect(missing).not.toMatch(/lstat|ENOENT|\/Users\/|\/var\/|\/tmp\//);
  } finally { await h.close(); }
});

test('an agent opening its MCP session counts as connected before any tool call', async () => {
  const f = await fixture();
  const seen: string[] = [];
  const agents = { identify: (name?: string) => ({ kind: 'agent' as const, id: name ?? 'agent', name: name ?? 'Agent' }), seen: async (actor: { name: string }) => { seen.push(actor.name); } } as unknown as Parameters<typeof createMcp>[0]['agents'];
  const server = createServer(createMcp({ registry: f.registry, agents }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('Missing test server address');
    const init = (path: string) => fetch(`http://127.0.0.1:${address.port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } } }) }).then(r => r.text());
    await init('/mcp/claude-code');
    await init('/mcp/codex');
    await init('/mcp');
    expect(seen).toEqual(['Claude Code', 'Codex']);
  } finally {
    server.close();
    await f.close();
  }
});

test('set_image replaces video src in place, keeps video rules, and refuses mixing image and video', async () => {
  const f = await fixture();
  try {
    const tool = f.registry.tools.find(t => t.name === 'set_image')!;
    expect(tool.description.toLowerCase()).toContain('video');

    const root = f.files.path('Example.chort').replace(/\/Example\.chort$/, '');
    const mp4Bytes = Uint8Array.from([0, 0, 0, 20, ...Buffer.from('ftypisom'), 0, 0, 2, 0, ...Buffer.from('isommp41')]);
    const mp4Path = join(root, 'clip.mp4');
    const pngPath = join(root, 'pic.png');
    await writeFile(mp4Path, mp4Bytes);
    await writeFile(pngPath, Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]));

    const [imgId, vidId] = (await f.entry.store.commit(human, 'media', {
      name: 'insertNodes',
      args: {
        parent: 'n2',
        nodes: [
          { type: 'image', name: 'Photo', styles: [['width', '120px']], src: '' },
          { type: 'video', name: 'Clip', styles: [['width', '160px'], ['height', '90px']], src: '', video: { loop: true, muted: true, autoplay: false } },
        ],
      },
    })).created;
    await f.call('get_node_info', { nodeIds: [imgId, vidId] });

    // Refuses mixing image and video, and cleans up unreferenced mismatched assets.
    await expect(f.call('set_image', { updates: [{ nodeId: vidId, src: pngPath }] })).rejects.toThrow(/Video node .* requires a video source/);
    await expect(f.call('set_image', { updates: [{ nodeId: imgId, src: mp4Path }] })).rejects.toThrow(/Image node .* requires an image source/);
    await expect(f.call('set_image', { updates: [{ nodeId: vidId, src: mp4Path, alt: 'Nope' }] })).rejects.toThrow(/do not accept alt/);
    const assetsDir = join(f.files.path('Example.chort'), 'assets');
    expect(await readdir(assetsDir).catch(() => [])).toEqual([]);

    // Replaces video src in place while preserving layer id, styles and playback flags.
    await f.call('set_image', { updates: [{ nodeId: vidId, src: mp4Path }] });
    const afterVid = f.entry.store.snapshot().nodes[vidId];
    expect(afterVid).toMatchObject({ id: vidId, type: 'video', styles: [['width', '160px'], ['height', '90px']], video: { loop: true, muted: true, autoplay: false } });
    expect(afterVid.src).toMatch(/^assets\/[a-f0-9]{64}\.mp4$/);

    // Existing bundle assets are also kind-checked.
    await expect(f.call('set_image', { updates: [{ nodeId: imgId, src: afterVid.src! }] })).rejects.toThrow(/Image node .* requires an image source/);
    await f.call('set_image', { updates: [{ nodeId: imgId, src: pngPath, alt: 'Still' }] });
    const afterImg = f.entry.store.snapshot().nodes[imgId];
    expect(afterImg.src).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
    await expect(f.call('set_image', { updates: [{ nodeId: vidId, src: afterImg.src! }] })).rejects.toThrow(/Video node .* requires a video source/);
  } finally {
    await f.close();
  }
});
