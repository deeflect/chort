import type { DesignIssue } from '../src/shared/worker.ts';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createJsonPager } from '../src/core/tools/contract.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { createMcp, published } from '../src/core/mcp.ts';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import { defaultLayer } from '../src/shared/shader.ts';
import { readFile, readdir } from 'node:fs/promises';
import type { Normalized } from '../src/shared/worker.ts';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-tools-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async (html: string): Promise<Normalized> => ({ nodes: [{ type: 'text', name: 'Text', styles: [], text: html.replace(/<[^>]+>/g, '') }], ignoredStyles: {}, warnings: [] })),
    sanitizeMarkup: vi.fn(async (markup: { text?: string; svg?: string }) => markup),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 200, height: 50 }]))),
    computed: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { styles: { color: 'red' } as Record<string, string>, box: { x: 0, y: 0, width: 200, height: 50 } }]))),
    fontFamilies: vi.fn(async () => ['Inter']), imageJpeg: vi.fn(async () => ({ data: 'AA==', width: 2, height: 1 })), combinedPdf: vi.fn(async () => Uint8Array.from([37,80,68,70])),
    standaloneHtml: vi.fn(async () => ({ html: '<!doctype html>🍏', fonts:['Inter'] })),
    textValues: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, 'Red & Blue']))),
    check: vi.fn(async (_id: string, _nodes?: string[], _widths?: number[]) => ({ issues: [] as DesignIssue[] })), rect: vi.fn(async () => ({ x: 0, y: 0, width: 200, height: 50 })),
    measureContent: vi.fn(async () => ({ width: 200, height: 50 })),
    capture: vi.fn(async (_nodeId: string, _format: string, _scale: number, _options?: unknown): Promise<{ bytes: Uint8Array; mime: string; box?: { x: number; y: number; width: number; height: number } }> => ({ bytes: Uint8Array.from([1, 2, 3]), mime: 'image/webp', box: { x: 0, y: 0, width: 200, height: 50 } })), record: vi.fn(async (_nodeId: string, format: string, _scale: number, _seconds: number) => ({ bytes: Uint8Array.from([0, 0, 0, 0]), mime: `video/${format}` })),
    close: vi.fn(async () => {}),
  };
  const snapshot = vi.fn(async (url: string, width: number) => ({ html: `<div>${url}</div>`, title: 'Example', width, height: 700, warnings: ['capped'] }));
  const digest = vi.fn(async (url: string, width: number) => ({ title: 'Example', url, viewport: width, height: 700, background: '#ffffff', colorScheme: 'light', fontsLoaded: [], fontFaces: [], type: [], ink: [], fill: [], borders: [], radii: [], shadows: [], gradients: [], filters: [], spacing: [], maxWidths: [], transitions: [], animations: [], keyframes: [], unusedKeyframes: [], rootVars: ['--brand: #111'], hovers: [], drawnPercent: 0, media: { img: 0, svg: 0, video: 0, canvas: 0 }, warnings: [] }));
  const open = createOpenDocuments({ files, state, events, worker: async () => stage });
  const focus = createFocus();
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const assets = createAssets({ root });
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers: { get: () => stage, snapshot, digest } as any, assets, fonts: { info: async (family: string) => { if (family === 'Space Grotesk') throw Error(`Unknown font family: ${family}`); return { family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }; } } as any, exporter: createExporter({ capture: async () => ({ bytes: Uint8Array.from([1, 2]), mime: 'image/png' }) }) });
  return { root, files, open, focus, turns, agents, assets, registry, stage, snapshot, digest };
}

test('basic info stays valid JSON with large workspaces and file summaries', async () => {
  const h = await setup();
  const one = await h.files.create('Example');
  const template = await readFile(join(h.root, one.file, 'doc.json'));
  for (let i = 0; i < 120; i++) {
    const dir = join(h.root, `${String(i).padStart(3, '0')}-${'x'.repeat(140)}.chort`);
    await mkdir(dir);
    await writeFile(join(dir, 'doc.json'), template);
  }
  const workspace = (await h.registry.call('get_basic_info', {}, 'Codex')).text;
  expect(workspace.length).toBeLessThanOrEqual(24_000);
  const overview = JSON.parse(workspace.slice(workspace.indexOf('\n') + 1));
  expect(overview.truncated).toBe(true);
  expect(overview.next).toEqual([{ tool: 'list_resources', args: { limit: 50, offset: 0, includeArchived: true } }]);
  const doc = JSON.parse(template.toString());
  for (let i = 0; i < 300; i++) {
    const id = `n${(i + 2).toString(36)}`;
    doc.nodes[id] = { id, type: 'frame', name: `Board ${i}`, parent: 'p1', order: `a${String(i).padStart(3, '0')}`, styles: [] };
    doc.tokens[`--token-${i}`] = '#123456';
  }
  doc.tokens['--token-0'] = 'x'.repeat(1500);
  doc.tokens['--token-1'] = 'y'.repeat(30_000);
  doc.nextId = 400;
  await writeFile(join(h.root, one.file, 'doc.json'), JSON.stringify(doc));
  const info = (await h.registry.call('get_basic_info', { fileId: one.file }, 'Codex')).text;
  expect(info.length).toBeLessThanOrEqual(24_000);
  const summary = JSON.parse(info.slice(info.indexOf('\n') + 1));
  expect(summary.artboardCount).toBe(300);
  const page = JSON.parse((await h.registry.call('get_basic_info', summary.next.find((item: { args: { cursor: string } }) => item.args.cursor === 'artboards:0').args, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(page.items[0]).toMatchObject({ id: 'n2', width: 200, height: 50 });
  expect(page.next[0].args.cursor).toMatch(/^artboards:[1-9]\d*$/);
  const tokens = JSON.parse((await h.registry.call('get_basic_info', { fileId: one.file, cursor: 'tokens:0' }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(tokens.items[0][1]).toHaveLength(1500);
  const oversized = JSON.parse((await h.registry.call('get_basic_info', { fileId: one.file, cursor: 'tokens:1' }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(oversized.itemCapped).toBe(true);
  expect(oversized.next[0].args.cursor).toBe('tokens:2');
  await h.open.close();
});

test('basic info lists board guides and grids compactly, only when set', async () => {
  const h = await setup();
  const one = await h.files.create('Example');
  const doc = JSON.parse((await readFile(join(h.root, one.file, 'doc.json'))).toString());
  doc.nodes.n2 = { id: 'n2', type: 'frame', name: 'Plain', parent: 'p1', order: 'a0', styles: [] };
  doc.nodes.n3 = { id: 'n3', type: 'frame', name: 'Grid', parent: 'p1', order: 'a1', styles: [], guides: [{ axis: 'x', at: 80 }, { axis: 'x', at: 1360 }], grids: [{ kind: 'columns', count: 12, gutter: 24, margin: 80 }] };
  doc.nextId = 10;
  await writeFile(join(h.root, one.file, 'doc.json'), JSON.stringify(doc));
  const text = (await h.registry.call('get_basic_info', { fileId: one.file }, 'Codex')).text;
  const info = JSON.parse(text.slice(text.indexOf('\n') + 1));
  const [plain, grid] = ['n2', 'n3'].map(id => info.artboards.find((board: { id: string }) => board.id === id));
  expect(plain).not.toHaveProperty('guides'); expect(plain).not.toHaveProperty('grids');
  expect(grid.guides).toEqual({ x: [80, 1360] });
  expect(grid.grids).toEqual([{ kind: 'columns', count: 12, gutter: 24, margin: 80 }]);
  await h.open.close();
});

test('Paper-shaped tools execute against one workspace and writes publish through store', async () => {
  const h = await setup();
  const seen = new Set<string>();
  const call = async (name: string, args: Record<string, unknown> = {}) => { seen.add(name); return h.registry.call(name, args, 'Codex'); };
  expect((await call('get_basic_info')).text).toContain('"files"');
  expect((await call('get_font_family_info', { familyNames: ['Inter'] })).text).toContain('Inter');
  const mixedFonts = JSON.parse((await call('get_font_family_info', { familyNames: ['Inter', 'Space Grotesk'] })).text.split('\n').slice(1).join('\n'));
  expect(mixedFonts).toEqual([
    expect.objectContaining({ family: 'Inter', source: 'catalogue' }),
    { family: 'Space Grotesk', found: false, error: 'Unknown font family: Space Grotesk' },
  ]);
  const opened = await call('open_file', { name: 'Fixture' });
  expect(opened.text).toContain('Fixture.chort');
  expect((await call('open_file', { name: 'Fixture' })).text).toContain('Fixture.chort');
  expect((await h.files.list()).filter(item => item.name === 'Fixture')).toHaveLength(1);
  const file = 'Fixture.chort'; h.focus.set(file, 'p1');
  expect((await call('get_basic_info')).text).not.toContain('"files"');
  expect((await call('get_basic_info')).text).toContain('topic: \\"taste\\"');
  expect((await call('get_basic_info')).text).toContain('"naming"');
  const created = await call('create_artboard', { name: 'Board', styles: { width: '400px', height: '300px' } });
  const board = (JSON.parse(created.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  const written = await call('write_html', { targetNodeId: board, html: '<span>Hello</span>' });
  const textId = (JSON.parse(written.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  expect((await call('get_basic_info')).text).not.toContain('"hint"');
  await call('update_pages', { updates: [{ pageId: 'p1', name: 'Home' }] });
  expect((await call('get_basic_info')).text).not.toContain('"naming"');
  await call('get_tree_summary', { nodeId: board });
  await call('get_node_info', { nodeId: textId });
  await call('get_computed_styles', { nodeIds: [textId] });
  await call('find_nodes', { query: 'Text' });
  await call('get_screenshot', { nodeId: board });
  await call('get_jsx', { nodeId: board });
  await call('update_styles', { updates: [{ nodeIds: [textId], styles: { fontSize: '20px' } }] });
  await call('set_text_content', { updates: [{ nodeId: textId, html: 'New text' }] });
  await call('duplicate_nodes', { nodes: [{ id: textId }] });
  await call('move_nodes', { moves: [{ nodeId: textId, parentId: board }] });
  await call('rename_nodes', { updates: [{ nodeId: textId, name: 'Renamed' }] });
  await call('delete_nodes', { nodeIds: [textId] });
  await call('set_notes', { notes: [{ id: board, note: 'Hover lifts' }] });
  await call('get_font_family_info', { familyNames: ['Inter'] });
  expect((await call('check_design', { nodeId: board })).text).toContain('get_screenshot, then look');
  expect((await call('get_guide', { topic: 'taste' })).text).toContain('set_tokens');
  await call('list_checkpoints');
  const entry = await h.open.get(file);
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  await entry.store.commit(human, 'human', { name: 'addComment', args: { nodeId: board, offset: { x: 1, y: 2 }, author: human, text: 'Check', at: new Date().toISOString() } });
  const commentId = Object.keys(entry.store.snapshot().comments)[0];
  await call('list_comment_threads');
  for (const arg of [{threadId:commentId}, {id:commentId}]) expect((await call('get_comment_thread',arg)).text).toContain('Check');
  await expect(call('get_comment_thread',{threadId:commentId,commentThreadId:'other'})).rejects.toThrow(/unknown key/);
  await expect(call('check_design',{nodeId:'p1'})).rejects.toThrow(new RegExp('board.*'+board));
  await call('set_comment_thread_status', { commentThreadId: commentId, status: 'resolved' });
  await call('get_tokens');
  await call('set_tokens', { tokens: [{ type: 'color', name: '--color-primary', value: 'red' }] });
  await call('create_page', { name: 'Second' });
  await call('export', { nodes: { [board]: [{ format: 'png', scale: '1x' }] } });
  const turnId = entry.history.list().at(-1)!.id;
  await call('restore_checkpoint', { turnId });
  await call('archive_nodes', { nodeIds: [board] });
  expect(seen.size).toBeGreaterThan(20);
  expect(h.registry.tools).toHaveLength(53);
  expect(h.stage.apply).toHaveBeenCalled();
  h.turns.close(); await h.open.close();
});

test('MCP serves 2025 and 2026 tool lists with text-only result content', async () => {
  const h = await setup();
  const mcp = createMcp({ registry: h.registry });
  const server = createServer((req, res) => { void mcp(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No server address');
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const send = async (body: unknown, version?: string, path = '') => {
    const response = await fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(version ? { 'MCP-Protocol-Version': version } : {}), ...(version === '2026-07-28' ? { 'Mcp-Method': (body as { method: string }).method, ...((body as { params?: { name?: string } }).params?.name ? { 'Mcp-Name': (body as { params: { name: string } }).params.name } : {}) } : {}) }, body: JSON.stringify(body) });
    const raw = await response.text();
    const payload = raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))?.slice(5).trim() ?? '{}' : raw;
    return { status: response.status, result: JSON.parse(payload) as Record<string, any> };
  };
  try {
    const initialized = await send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'Codex', version: '1' } } }, '2025-11-25');
    expect(initialized.result.result.serverInfo.version).toBe('0.2.6');
    const legacy = await send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }, '2025-11-25');
    expect(legacy.status).toBe(200);
    expect(legacy.result.result.tools).toHaveLength(53);
    const coreList = await send({ jsonrpc: '2.0', id: 10, method: 'tools/list', params: {} }, '2025-11-25', '?profile=core');
    expect(coreList.status).toBe(200);
    const coreNames = coreList.result.result.tools.map((t: { name: string }) => t.name);
    expect(coreNames).toHaveLength(44); // Draft-only registry, without code_project
    expect(coreNames).toContain('export');
    // Tools named by truncation `next`, the skill or HANDOFF.md stay in the core profile.
    expect(coreNames).toEqual(expect.arrayContaining(['get_selection', 'get_children', 'archive_nodes', 'compare_url']));
    expect(coreNames).toEqual(expect.arrayContaining(['write_html', 'export_handoff', 'set_notes', 'import_tokens', 'list_comment_threads', 'get_comment_thread', 'set_comment_thread_status', 'create_component', 'create_instance', 'manage_states', 'get_tokens', 'create_page', 'update_pages', 'list_resources', 'manage_resources', 'search_icons']));
    expect(coreNames).not.toContain('snapshot_url');
    const modernMeta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'Claude Code', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
    const modern = await send({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: { _meta: modernMeta } }, '2026-07-28');
    expect(modern.status, JSON.stringify(modern.result)).toBe(200);
    expect(modern.result.result.tools).toHaveLength(53);
    const tools = modern.result.result.tools as { name: string; annotations: Record<string, boolean> }[];
    // Only hints that differ from the MCP defaults (readOnly false, destructive true, idempotent false, openWorld true) go on the wire.
    const hints = Object.fromEntries(tools.map(t => [t.name, t.annotations]));
    expect(hints.get_screenshot).toEqual({ readOnlyHint: true, openWorldHint: false });
    expect(hints.write_html).toEqual({});
    expect(hints.export).toEqual({ destructiveHint: false, openWorldHint: false });
    expect(hints.export_handoff).toEqual({ destructiveHint: false });
    expect(hints.open_file).toEqual({ destructiveHint: false, openWorldHint: false });
    expect(hints.finish_working_on_nodes).toEqual({ destructiveHint: false, idempotentHint: true, openWorldHint: false });
    expect(hints.update_styles).toEqual({ destructiveHint: false, idempotentHint: true });
    expect(hints.delete_nodes).toEqual({ openWorldHint: false });
    expect(hints.compare_url).toEqual({ readOnlyHint: true });
    for (const name of ['import_paper', 'get_font_family_info', 'export_handoff']) expect(hints[name].openWorldHint).toBeUndefined();
    // Published schemas drop validation-only noise; the registry still enforces it on call.
    const wire = JSON.stringify(tools);
    for (const noise of ['"$schema"', '"additionalProperties":false', '"maxLength"', '"minLength"', '"maxItems"', '9007199254740991']) expect(wire).not.toContain(noise);
    await expect(h.registry.call('get_children', { nodeId: 'x'.repeat(101) }, 'Codex')).rejects.toThrow();
    expect(Buffer.byteLength(JSON.stringify(tools.map(({ annotations, ...schema }) => schema)))).toBeLessThan(29_500);
    await h.registry.call('open_file', { name: 'Transport' }, 'Codex');
    const modernCall = await send({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'get_basic_info', arguments: { fileId: 'Transport.chort' }, _meta: modernMeta } }, '2026-07-28');
    expect(modernCall.result.result?.content?.[0]?.type, JSON.stringify(modernCall)).toBe('text');
    expect(modernCall.result.result.structuredContent).toBeUndefined();
    expect(h.agents.list().some(agent => agent.id === 'claude-code')).toBe(true);
    const boardResult = await h.registry.call('create_artboard', { fileId: 'Transport.chort', styles: { width: '200px', height: '100px' } }, 'Codex');
    const board = (JSON.parse(boardResult.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    const screenshot = await send({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_screenshot', arguments: { fileId: 'Transport.chort', nodeId: board }, _meta: modernMeta } }, '2026-07-28');
    expect(screenshot.result.result.content.map((block: { type: string }) => block.type)).toEqual(['text', 'image']);
    expect(screenshot.result.result.structuredContent).toBeUndefined();
    const called = await send({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'get_basic_info', arguments: { fileId: 'Transport.chort' } } }, '2025-11-25');
    expect(called.result.result.content[0].type).toBe('text');
    expect(called.result.result.structuredContent).toBeUndefined();
  } finally {
    h.turns.close(); await h.open.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('Code MCP traverses 150 boards, long comments and nested check findings without repeating the work', async () => {
  const h = await setup(), file = 'App.chort-code';
  const boards = Array.from({ length: 150 }, (_, i) => ({ id: `board-${i}`, name: 'Board '.repeat(40), row: i }));
  const long = '"\n\\😀'.repeat(8000);
  const findings = boards.map(({ id, name }) => ({ rule: id, detail: name }));
  const results: Record<string, unknown> = {
    boards: { file, trusted: true, boards },
    comments: [{ id: 'c1', messages: [{ text: long }, { text: 'End' }] }, { id: 'c2' }],
    check: { ok: false, rev: 'abc', boards: [{ boardId: 'main', findings }], diagnostics: long },
    selection: { boardId: 'main' },
  };
  const call = vi.fn(async (action: string, _args: unknown) => results[action]);
  const server = createServer(createMcp({ registry: h.registry, code: { call } as any }));
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('No server address');
  const rpc = async (name: string, args: object, session = 'a') => {
    const response = await fetch(`http://127.0.0.1:${address.port}/mcp?profile=code`, {
      method: 'POST', headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Session-Id': session },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    });
    const raw = await response.text();
    const { result } = JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw);
    expect(result.content[0].text.length).toBeLessThanOrEqual(24_000);
    return result;
  };
  try {
    expect(JSON.parse((await rpc('get_selection', { file })).content[0].text)).toEqual(results.selection);
    for (const [tool, action] of [['list_boards', 'boards'], ['list_comments', 'comments'], ['check_board', 'check']]) {
      const reconstructed: any = action === 'comments' ? [] : {};
      let args = { file, ...(action === 'check' && { final: true }) }, count = 0;
      for (;;) {
        const response = await rpc(tool, args);
        const page = JSON.parse(response.content[0].text);
        for (const { path, fields, items, offset, text } of page.parts) {
          let target = reconstructed;
          for (const [index, key] of path.entries()) {
            if (text !== undefined && index === path.length - 1) {
              expect((target[key] ?? '').length).toBe(offset);
              target[key] = (target[key] ?? '') + text;
            } else target = target[key] ??= typeof path[index + 1] === 'number' || (items && index === path.length - 1) ? [] : {};
          }
          if (fields) Object.assign(target, fields);
          if (items) { expect(target.length).toBe(offset); target.push(...items); }
        }
        if (!page.next) break;
        expect(++count).toBeLessThan(20);
        expect(page.next[0].tool).toBe(tool);
        args = page.next[0].args;
        if (count === 1) expect((await rpc(tool, args, 'b')).isError).toBe(true);
      }
      expect(count).toBeGreaterThan(0);
      expect(reconstructed).toEqual(results[action]);
    }
    expect(call).toHaveBeenCalledTimes(4);
    expect(call).toHaveBeenCalledWith('check', expect.objectContaining({ final: true }));
  } finally {
    h.turns.close(); await h.open.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('cancellation after browser stage rolls back without publishing a document', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Cancelled' }, 'Codex');
  const before = (await h.open.get('Cancelled.chort')).store.snapshot();
  const controller = new AbortController();
  h.stage.apply.mockImplementationOnce(async () => { controller.abort(new Error('cancelled')); });
  await expect(h.registry.call('create_artboard', { fileId: 'Cancelled.chort', styles: { width: '200px', height: '100px' } }, 'Codex', controller.signal)).rejects.toThrow('cancelled');
  expect((await h.open.get('Cancelled.chort')).store.snapshot()).toEqual(before);
  expect(h.stage.rollback).toHaveBeenCalled();
  h.turns.close(); await h.open.close();
});

test('write_html rejects foreign identity before publish', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Identity' }, 'Codex');
  const boardResult = await h.registry.call('create_artboard', { fileId: 'Identity.chort', styles: { width: '200px', height: '100px' } }, 'Codex');
  const board = (JSON.parse(boardResult.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  const otherResult = await h.registry.call('create_artboard', { fileId: 'Identity.chort', styles: { width: '200px', height: '100px' } }, 'Codex');
  const foreign = (JSON.parse(otherResult.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  const before = (await h.open.get('Identity.chort')).store.snapshot();
  expect(before.nodes[foreign].styles).toContainEqual(['left', '300px']); // placed beside the first board, not on it
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ id: foreign, type: 'text' as const, name: 'Hijack', styles: [], text: 'x' }], ignoredStyles: {}, warnings: [] }));
  await expect(h.registry.call('write_html', { fileId: 'Identity.chort', targetNodeId: board, mode: 'replace', html: `<div id="${foreign}">x</div>` }, 'Codex')).rejects.toThrow(`Id ${foreign} is outside the replaced node: a replace may reuse only the ids of its target`);
  expect((await h.open.get('Identity.chort')).store.snapshot()).toEqual(before);
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ id: 'fresh-html-id', type: 'text' as const, name: 'New', styles: [], text: 'x' }], ignoredStyles: {}, warnings: [] }));
  const added = await h.registry.call('write_html', { fileId: 'Identity.chort', targetNodeId: board, mode: 'replace', html: '<div id="fresh-html-id">x</div>' }, 'Codex');
  expect(added.text).toContain('created');
  expect(added.text).toContain('"replaced":"children"');
  expect((await h.open.get('Identity.chort')).store.snapshot().nodes['fresh-html-id']).toBeUndefined();
  h.turns.close(); await h.open.close();
});

test('snapshot_url commits one artboard beside the others, with the snapshot warnings', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Snap' }, 'Codex');
  await h.registry.call('create_artboard', { fileId: 'Snap.chort', styles: { width: '200px', height: '100px' } }, 'Codex');
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ type: 'frame' as const, name: 'Example', styles: [['width', '834px'], ['height', '700px']], children: [{ type: 'text' as const, name: 'Text', styles: [], text: 'hi' }] }], ignoredStyles: {}, warnings: ['dropped x'] }));
  const result = await h.registry.call('snapshot_url', { fileId: 'Snap.chort', url: 'http://localhost:9/page', width: 834 }, 'Codex');
  expect(h.snapshot).toHaveBeenCalledWith('http://localhost:9/page', 834);
  const body = JSON.parse(result.text.split('\n').slice(1).join('\n')) as { created: { id: string; w: number; h: number }[]; warnings: string[] };
  expect(body.created).toMatchObject([{ name: 'Example', type: 'frame', w: 834, h: 700 }]);
  expect(body.warnings).toEqual(['capped', 'dropped x']);
  const doc = (await h.open.get('Snap.chort')).store.snapshot(), board = doc.nodes[body.created[0].id];
  expect(Object.hasOwn(doc.pages, board.parent)).toBe(true);
  expect(board.styles).toContainEqual(['left', '300px']);
  const revBeforeDigest = (await h.open.get('Snap.chort')).store.rev;
  const digested = await h.registry.call('snapshot_url', { fileId: 'Snap.chort', url: 'http://localhost:9/page', width: 1280, mode: 'digest' }, 'Codex');
  expect(h.digest).toHaveBeenCalledWith('http://localhost:9/page', 1280);
  expect(JSON.parse(digested.text.split('\n').slice(1).join('\n'))).toMatchObject({ viewport: 1280, rootVars: ['--brand: #111'] });
  expect((await h.open.get('Snap.chort')).store.rev).toBe(revBeforeDigest);
  await expect(h.registry.call('snapshot_url', { fileId: 'Snap.chort', url: 'ftp://x' }, 'Codex')).rejects.toThrow();
  h.turns.close(); await h.open.close();
});

test('snapshot_url digest needs no open file and never starts a write turn', async () => {
  const h = await setup();
  const begin = vi.spyOn(h.turns, 'begin');
  try {
    const digested = await h.registry.call('snapshot_url', { url: 'http://localhost:9/page', mode: 'digest' }, 'Codex');
    expect(digested.text.split('\n')[0]).toBe('workspace');
    expect(JSON.parse(digested.text.split('\n').slice(1).join('\n'))).toMatchObject({ viewport: 1440 });
    expect(h.open.list()).toEqual([]);
    expect(begin).not.toHaveBeenCalled();
  } finally { h.turns.close(); await h.open.close(); }
});

test('open_file records what the agent saw, so the next read reports only later human changes', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Seen' }, 'Codex');
    const entry = await h.open.get('Seen.chort'), human = { kind: 'human' as const, id: 'local', name: 'You' };
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const rev = entry.store.rev;
    await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Human Board', styles: [] }] } });
    const info = JSON.parse((await h.registry.call('get_basic_info', { fileId: 'Seen.chort' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(info.humanChanges).toMatchObject({ sinceRev: rev });
    expect(info.humanChanges.summary).toContain('Human Board');
  } finally { h.turns.close(); await h.open.close(); }
});

test('each session receives the selected target, feedback, brief and theme changes on its next successful summary', async () => {
  const h = await setup();
  try {
    const fileId = 'Resume.chort';
    const call = async (session: string, tool: string, args: Record<string, unknown> = {}) => {
      const { text } = await h.registry.call(tool, args, 'Codex', undefined, session);
      return JSON.parse(text.slice(text.indexOf('\n') + 1));
    };
    await call('a', 'open_file', { name: 'Resume' });
    const board = (await call('a', 'create_artboard', { name: 'Card', styles: { width: '100px', height: '200px' } })).created[0].id;
    await call('a', 'create_component', { nodeId: board });
    const neighbor = (await call('a', 'create_artboard', { name: 'Pricing', styles: { width: '400px', height: '200px' } })).created[0].id;
    await call('a', 'set_notes', { notes: [{ id: board, note: 'Use compact spacing' }, { id: 'brief', note: 'Original' }] });
    const review = await call('a', 'check_design', { nodeId: board });
    expect(review).toMatchObject({ notes: [{ id: board, note: 'Use compact spacing' }], neighboringBoards: [{ id: neighbor, name: 'Pricing' }] });
    await call('a', 'get_basic_info');
    expect((await call('b', 'open_file', { fileId })).brief).toBe('Original');
    const { store } = await h.open.get(fileId), sinceRev = store.rev;
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    await store.commit(human, 'edit', { name: 'batch', args: { operations: [
      { name: 'setBrief', args: { brief: 'Updated' } },
      { name: 'setTokens', args: { set: { '--bg': '#fff' }, themes: { dark: { '--bg': '#000' } } } },
      { name: 'setTheme', args: { ids: [board], theme: 'dark' } },
      { name: 'addComment', args: { nodeId: board, offset: { x: 0, y: 0 }, author: human, text: 'Check spacing', at: new Date().toISOString() } },
    ] } });
    h.focus.select({}, fileId, [board]);
    expect(await call('a', 'get_selection')).toMatchObject([{ id: board }]);
    await call('a', 'open_file', { name: 'Other' });
    expect((await call('a', 'get_basic_info')).selection).toBeUndefined();
    expect((await call('b', 'get_basic_info', { cursor: 'pages:0' })).humanChanges).toBeUndefined();
    h.stage.fontFamilies.mockRejectedValueOnce(Error('read failed'));
    await expect(call('b', 'get_basic_info')).rejects.toThrow('read failed');
    for (const session of ['a', 'b']) {
      expect(await call(session, 'get_basic_info', { fileId })).toMatchObject({
        rev: store.rev, brief: 'Updated', selection: [{ id: board, artboard: board, theme: 'dark' }],
        notes: [{ id: board, note: 'Use compact spacing' }], components: [{ id: board, name: 'Card' }],
        openComments: [{ nodeId: board, preview: 'Check spacing' }],
        humanChanges: { sinceRev, briefChanged: true, themes: { added: ['dark'] }, changed: [{ id: board, fields: ['theme'] }] },
      });
      const repeat = await call(session, 'get_basic_info', { fileId });
      expect(repeat.brief).toBeUndefined();
      expect(repeat.humanChanges).toBeUndefined();
    }
  } finally { h.turns.close(); await h.open.close(); }
});

test('an escaped brief stays pending until the last summary page is delivered', async () => {
  const h = await setup();
  try {
    const fileId = 'Escaped.chort', brief = '"'.repeat(16_000);
    await h.registry.call('open_file', { name: 'Escaped' }, 'Codex');
    await h.registry.call('set_notes', { fileId, notes: [{ id: 'brief', note: brief }] }, 'Claude Code');
    const read = async (args = { fileId }) => {
      const { text } = await h.registry.call('get_basic_info', args, 'Codex');
      expect(text.length).toBeLessThanOrEqual(24_000);
      return JSON.parse(text.slice(fileId.length + 1));
    };
    expect((await read()).next[0].args.cursor).toMatch(/^page-/);
    let page = await read(), received = '';
    for (;;) {
      for (const part of page.parts) if (part.path[0] === 'brief') received += part.text;
      if (!page.next) break;
      page = await read(page.next[0].args);
    }
    expect(received).toBe(brief);
    expect((await read()).humanChanges).toBeUndefined();
  } finally { h.turns.close(); await h.open.close(); }
});

test('spacing writes identify distributed layouts where CSS deltas differ from visible gaps', async () => {
  const h = await setup();
  try {
    const call = async (tool: string, args: object) => {
      const { text } = await h.registry.call(tool, { fileId: 'Spacing.chort', ...args }, 'Codex');
      return JSON.parse(text.slice(text.indexOf('\n') + 1));
    };
    await h.files.create('Spacing');
    const parent = (await call('create_artboard', { name: 'Card', styles: { width: '320px', height: '240px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' } })).created[0].id;
    const child = (await call('write_html', { targetNodeId: parent, html: '<p>Fares</p>' })).created[0].id;
    const update = (id: string, styles: object) => call('update_styles', { updates: [{ nodeIds: [id], styles }] });
    expect((await update(child, { paddingTop: '12px' })).notes).toEqual([expect.stringContaining(parent + ' uses space-between')]);
    expect((await update(parent, { rowGap: '12px' })).notes).toEqual([expect.stringContaining('get_computed_styles')]);
    expect((await update(child, { color: '#fff' })).notes).toBeUndefined();
    await update(parent, { justifyContent: 'start' });
    expect((await update(child, { paddingTop: '16px' })).notes).toBeUndefined();
  } finally { h.turns.close(); await h.open.close(); }
});

test('multi-commit fitToContent writes advance lastSeen without reporting self edits as humanChanges', async () => {
  const h = await setup();
  try {
    const fileId = 'FitSeen.chort';
    const call = async (tool: string, args: Record<string, unknown> = {}) => {
      const { text } = await h.registry.call(tool, args, 'Codex', undefined, 's1');
      return JSON.parse(text.slice(text.indexOf('\n') + 1));
    };
    await call('open_file', { name: 'FitSeen' });
    const board = (await call('create_artboard', { fileId, name: 'Card', styles: { width: '320px', height: '100px' } })).created[0].id;
    h.stage.measureContent.mockResolvedValueOnce({ width: 320, height: 240 });
    await call('write_html', { fileId, targetNodeId: board, mode: 'insert-children', html: '<p>Hi</p>', fitToContent: 'height' });
    expect((await call('get_basic_info', { fileId })).humanChanges).toBeUndefined();
    const { store } = await h.open.get(fileId);
    await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'edit', { name: 'setNote', args: { id: board, note: 'Tweak' } });
    // open_file shows humanChanges without consuming it before a follow-up get_basic_info.
    expect((await call('open_file', { fileId })).humanChanges?.changed).toContainEqual(expect.objectContaining({ id: board, fields: ['note'] }));
    expect((await call('get_basic_info', { fileId })).humanChanges?.changed).toContainEqual(expect.objectContaining({ id: board, fields: ['note'] }));
    expect((await call('get_basic_info', { fileId })).humanChanges).toBeUndefined();

    // fitToContent preserves fluid height: fit-content instead of locking to fixed pixels.
    const fluid = (await call('create_artboard', { fileId, name: 'Fluid', styles: { width: '1280px', height: 'fit-content' } })).created[0].id;
    h.stage.measureContent.mockResolvedValueOnce({ width: 1280, height: 900 });
    await call('write_html', { fileId, targetNodeId: fluid, mode: 'insert-children', html: '<p>Fluid</p>', fitToContent: 'height' });
    expect(store.snapshot().nodes[fluid].styles).toContainEqual(['height', 'fit-content']);

    // export defaults scale to 1x so PDF exports need not pass scale.
    const pdfTool = h.registry.tools.find(t => t.name === 'export')!;
    expect(pdfTool.schema.parse({ fileId, nodes: { [fluid]: [{ format: 'pdf' }] } }).nodes).toEqual({ [fluid]: [{ format: 'pdf', scale: '1x' }] });

    // set_tokens rejects non-zero unitless CSS length tokens (string or numeric) while allowing 0, px, and unitless non-length numbers.
    await expect(call('set_tokens', { fileId, tokens: [{ name: '--spacing-1', type: 'spacing', value: '4' }] })).rejects.toThrow(/needs a CSS unit/i);
    await expect(call('set_tokens', { fileId, tokens: [{ name: '--spacing-num', type: 'spacing', value: 16 }] })).rejects.toThrow(/needs a CSS unit/i);
    await expect(call('set_tokens', { fileId, tokens: [
      { name: '--spacing-0', type: 'spacing', value: '0' }, { name: '--spacing-1', type: 'spacing', value: '4px' }, { name: '--leading-body', type: 'lineHeight', value: '1.5' },
      { name: '--weight-bold', type: 'fontWeight', value: 700 }, { name: '--opacity-half', type: 'opacity', value: 0.5 }, { name: '--spacing-zero-num', type: 'spacing', value: 0 },
    ] })).resolves.toMatchObject({ created: ['--spacing-0', '--spacing-1', '--leading-body', '--weight-bold', '--opacity-half', '--spacing-zero-num'] });

    // get_guide matches section names case-insensitively.
    const guideRes = await h.registry.call('get_guide', { topic: 'guide', section: 'components' }, 'Codex', undefined, 's1');
    expect(guideRes.text).toContain('## Components');

    // set_text_content sends plain text in a <div> wrapper (no spurious <span> in stored text).
    const txt = (await call('write_html', { fileId, targetNodeId: fluid, mode: 'insert-children', html: '<p>Old</p>' })).created[0].id;
    h.stage.normalize.mockClear();
    await call('set_text_content', { fileId, updates: [{ nodeId: txt, text: 'Youth' }] });
    expect(h.stage.normalize).toHaveBeenCalledWith('<div>Youth</div>', expect.anything());
  } finally { h.turns.close(); await h.open.close(); }
});

test('createJsonPager keeps UTF-16 surrogate pairs intact and rejects oversized primitives cleanly', () => {
  const pager = createJsonPager();
  const emoji = 'a' + '😀'.repeat(60);
  let page = pager('t', {}, 's', undefined, { text: emoji }, 220);
  let joined = '';
  for (;;) {
    for (const part of page.parts as { text?: string }[]) {
      if (part.text !== undefined) {
        expect(part.text).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
        joined += part.text;
      }
    }
    if (!page.next) break;
    page = pager('t', {}, 's', page.next[0].args.cursor, undefined, 220);
  }
  expect(joined).toBe(emoji);
  expect(() => pager('t', {}, 's', undefined, { ['k'.repeat(120)]: null }, 220)).toThrow(/read budget/i);
  expect(() => pager('t', {}, 's', undefined, { ['k'.repeat(120)]: 42 }, 220)).toThrow(/read budget/i);
});

test('an area comment hands agents its board region and a reproducible crop, never in lists', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Area' }, 'Codex');
    const created = await h.registry.call('create_artboard', { fileId: 'Area.chort', styles: { width: '200px', height: '100px' } }, 'Codex');
    const board = (JSON.parse(created.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    const entry = await h.open.get('Area.chort');
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const region = { x: 20, y: 10, width: 60, height: 30 };
    await entry.store.commit(human, crypto.randomUUID(), parseOperation('addComment', { nodeId: board, offset: { x: 80, y: 10 }, region, text: 'More room here' }, human, '2026-12-15T00:00:00.000Z'));
    const body = (text: string) => JSON.parse(text.split('\n').slice(1).join('\n'));
    const list = body((await h.registry.call('list_comment_threads', { fileId: 'Area.chort' }, 'Codex')).text) as { threads: { id: string }[] };
    expect(JSON.stringify(list)).not.toContain('screenshot');
    const thread = body((await h.registry.call('get_comment_thread', { fileId: 'Area.chort', commentThreadId: list.threads[0].id }, 'Codex')).text);
    expect(thread).toMatchObject({ nodeId: board, region, screenshot: { tool: 'get_screenshot', args: { fileId: 'Area.chort', nodeId: board, region } } });
    expect((await h.registry.call(thread.screenshot.tool, thread.screenshot.args, 'Codex')).text).toBe(`Area.chort: ${board} 60×30px`);
    expect(() => parseOperation('addComment', { nodeId: board, offset: { x: 0, y: 0 }, region: { x: 0, y: 0, width: 0, height: 5 }, text: 'x' }, human)).toThrow();
  } finally { h.turns.close(); await h.open.close(); }
});

test('screenshot reports the clipped region dimensions', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Crop' }, 'Codex');
    const created = await h.registry.call('create_artboard', { fileId: 'Crop.chort', styles: { width: '200px', height: '50px' } }, 'Codex');
    const board = (JSON.parse(created.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    const image = await h.registry.call('get_screenshot', { fileId: 'Crop.chort', nodeId: board, region: { x: 190, y: 40, width: 50, height: 50 } }, 'Codex');
    expect(image.text).toBe(`Crop.chort: ${board} 10×10px`);
    h.stage.capture.mockResolvedValueOnce({ bytes: Uint8Array.from([1]), mime: 'image/png', box: { x: 0, y: 0, width: 200, height: 50 }, fallback: ['mesh'] } as any);
    expect((await h.registry.call('get_screenshot', { fileId: 'Crop.chort', nodeId: board }, 'Codex')).text).toContain('flat gradient in this screenshot (WebGL unavailable or shader failed): mesh. The editor may look different.');
  } finally { h.turns.close(); await h.open.close(); }
});

test('canceling an active browser read releases the document queue', async () => {
  const h = await setup();
  let release = () => {};
  try {
    await h.registry.call('open_file', { name: 'ReadCancel' }, 'Codex');
    const created = await h.registry.call('create_artboard', { fileId: 'ReadCancel.chort', styles: { width: '100px', height: '100px' } }, 'Codex');
    const board = (JSON.parse(created.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    h.stage.computed.mockImplementationOnce(async () => { entered(); return new Promise(resolve => { release = () => resolve({}); }); });
    const controller = new AbortController();
    const pending = h.registry.call('get_computed_styles', { fileId: 'ReadCancel.chort', nodeIds: [board] }, 'Codex', controller.signal);
    await started;
    controller.abort(Error('cancelled'));
    await expect(pending).rejects.toThrow('cancelled');
    const next = h.registry.call('rename_nodes', { fileId: 'ReadCancel.chort', updates: [{ nodeId: board, name: 'After' }] }, 'Codex');
    await new Promise(resolve => setTimeout(resolve, 20));
    expect((await h.open.get('ReadCancel.chort')).store.snapshot().nodes[board].name).not.toBe('After');
    release();
    await expect(next).resolves.toBeDefined();
  } finally { release(); h.turns.close(); await h.open.close(); }
});

test('rendered JSX converted to HTML replaces a subtree without losing IDs or comments', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Roundtrip' }, 'Codex');
  const file = 'Roundtrip.chort';
  const entry = await h.open.get(file);
  const boardResult = await h.registry.call('create_artboard', { fileId: file, styles: { width: '200px', height: '100px' } }, 'Codex');
  const board = (JSON.parse(boardResult.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const childCommit = await entry.store.commit(human, 'human', { name: 'insertNodes', args: { parent: board, nodes: [{ type: 'text', name: 'Label', styles: [], text: 'Old' }] } });
  const child = childCommit.created[0];
  await entry.store.commit(human, 'human', { name: 'addComment', args: { nodeId: child, offset: { x: 0, y: 0 }, author: human, text: 'Keep', at: new Date().toISOString() } });
  const comment = Object.keys(entry.store.snapshot().comments)[0];
  const jsx = (await h.registry.call('get_jsx', { fileId: file, nodeId: board }, 'Codex')).text.split('\n').slice(1).join('\n');
  const tailwind = (await h.registry.call('get_jsx', { fileId: file, nodeId: board, format: 'tailwind' }, 'Codex')).text;
  expect(tailwind).toContain('className=');
  expect(tailwind).not.toContain('[all:unset]');
  expect((await h.registry.call('get_jsx', { fileId: file, nodeId: board, format: 'tailwind', resetStyles: true }, 'Codex')).text).toContain('[all:unset]');
  const js = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} as unknown };
  new Function('require', 'module', 'exports', js)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0]).replace('Old', 'New');
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ id: board, type: 'frame' as const, name: 'Board', styles: [['width', '200px'], ['height', '100px']] as [string, string][], children: [{ id: child, type: 'text' as const, name: 'Label', styles: [], text: 'New' }] }], ignoredStyles: {}, warnings: [] }));
  const replaced = await h.registry.call('write_html', { fileId: file, targetNodeId: board, mode: 'replace', html }, 'Codex');
  expect(replaced.text).toContain('"replaced":"node"');
  const after = entry.store.snapshot();
  expect(after.nodes[board].id).toBe(board);
  expect(after.nodes[child].text).toBe('New');
  expect(after.comments[comment].nodeId).toBe(child);
  h.turns.close(); await h.open.close();
});

test('closing an HTTP MCP request cancels a staged write', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'HttpCancel' }, 'Codex');
  const before = (await h.open.get('HttpCancel.chort')).store.snapshot();
  let entered!: () => void;
  let release!: () => void;
  const staged = new Promise<void>(resolve => { entered = resolve; });
  const gate = new Promise<void>(resolve => { release = resolve; });
  h.stage.apply.mockImplementationOnce(async () => { entered(); await gate; });
  const mcp = createMcp({ registry: h.registry });
  const server = createServer((req, res) => { void mcp(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address(); if (!address || typeof address === 'string') throw Error('No server address');
  const controller = new AbortController();
  try {
    const request = fetch(`http://127.0.0.1:${address.port}/mcp/codex`, { method: 'POST', signal: controller.signal,
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'create_artboard' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_artboard', arguments: { fileId: 'HttpCancel.chort', styles: { width: '100px', height: '100px' } }, _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} } } }),
    });
    await staged;
    controller.abort();
    release();
    await request.catch(() => {});
    await vi.waitFor(() => expect(h.stage.rollback).toHaveBeenCalled());
    expect((await h.open.get('HttpCancel.chort')).store.snapshot()).toEqual(before);
  } finally {
    release(); h.turns.close(); await h.open.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('restore_checkpoint selects the saved result of a turn', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'History' }, 'Codex');
  const file = 'History.chort';
  const entry = await h.open.get(file);
  const created = await h.registry.call('create_artboard', { fileId: file, styles: { width: '100px', height: '100px' } }, 'Codex');
  const board = (JSON.parse(created.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
  const firstTurn = entry.history.list()[0].id;
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  await entry.store.commit(human, 'human-later', { name: 'addPage', args: { name: 'Later' } });
  expect(Object.values(entry.store.snapshot().pages).some(page => page.name === 'Later')).toBe(true);
  const restored = JSON.parse((await h.registry.call('restore_checkpoint', { fileId: file, turnId: firstTurn }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(restored).toMatchObject({ restored: firstTurn, rolledBackTurns: 1, note: 'Edits from the 1 later turn are no longer in the document.' });
  const doc = entry.store.snapshot();
  expect(doc.nodes[board]).toBeDefined();
  expect(Object.values(doc.pages).some(page => page.name === 'Later')).toBe(false);
  h.turns.close(); await h.open.close();
});

test('Paper page, style, token and comment batches are atomic and filter correctly', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Parity' }, 'Codex');
    const fileId = 'Parity.chort';
    const entry = await h.open.get(fileId);
    const boardResult = await h.registry.call('create_artboard', { fileId, styles: { width: '200px', height: '50px', backgroundColor: 'red', padding: '4px' } }, 'Codex');
    const board = (JSON.parse(boardResult.text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    expect(entry.store.snapshot().nodes[board].styles).toContainEqual(['background-color', 'red']);
    await h.registry.call('update_styles', { fileId, updates: [{ nodeIds: [board], styles: { color: 'red' } }, { nodeIds: [board], styles: { backgroundColor: 'blue' } }] }, 'Codex');
    expect(entry.store.snapshot().nodes[board].styles).toContainEqual(['background-color', 'blue']);
    const rev = entry.store.rev;
    await expect(h.registry.call('update_pages', { fileId, updates: [{ pageId: 'p1', icon: 'paper' }, { pageId: 'missing', name: 'No' }] }, 'Codex')).rejects.toThrow();
    expect(entry.store.rev).toBe(rev);
    await h.registry.call('create_page', { fileId }, 'Codex');
    const pages = Object.keys(entry.store.snapshot().pages);
    expect(entry.store.snapshot().pages[pages[1]].name).toBe('Page 2');
    await h.registry.call('arrange_pages', { fileId, order: [pages[1], { type: 'divider' }, pages[0]] }, 'Codex');
    expect(Object.keys(entry.store.snapshot().dividers)).toHaveLength(1);

    const createdTokens = JSON.parse((await h.registry.call('set_tokens', { fileId, tokens: [{ type: 'color', name: '--a', value: 'red', description: 'Primary' }, { type: 'color', name: '--ab', value: 'blue' }, { type: 'color', name: '--nested', value: 'var( --a, purple)' }] }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(createdTokens).toMatchObject({ created: ['--a', '--ab', '--nested'], updated: [], deleted: [] });
    const upserted = JSON.parse((await h.registry.call('set_tokens', { fileId, tokens: [{ name: '--a', value: 'red' }] }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(upserted).toMatchObject({ created: [], updated: ['--a'], deleted: [] });
    await h.registry.call('update_styles', { fileId, updates: [{ nodeIds: [board], styles: { color: 'var( --a, black)', borderColor: 'var(--ab)' } }] }, 'Codex');
    await h.registry.call('set_tokens', { fileId, tokens: [{ name: '--a', newName: '--renamed' }] }, 'Codex');
    expect(entry.store.snapshot().nodes[board].styles).toContainEqual(['color', 'var( --renamed, black)']);
    expect(entry.store.snapshot().nodes[board].styles).toContainEqual(['border-color', 'var(--ab)']);
    expect(entry.store.snapshot().tokens['--nested']).toBe('var( --renamed, purple)');
    expect(entry.store.snapshot().tokenMeta['--renamed'].description).toBe('Primary');
    const css = (await h.registry.call('get_tokens', { fileId, format: 'css', namePattern: '--*' }, 'Codex')).text;
    expect(css).toContain(':root {'); expect(css).toContain('--renamed: red;');
    expect((await h.registry.call('get_tokens', { fileId, format: 'tailwind' }, 'Codex')).text).toContain('--color-renamed: red;');

    const human = { kind: 'human' as const, id: 'one', name: 'One' };
    const other = { kind: 'human' as const, id: 'two', name: 'Two' };
    for (let i = 0; i < 30; i++) {
      await entry.store.commit(human, `c${i}`, { name: 'addComment', args: { nodeId: board, offset: { x: i, y: 0 }, author: i % 2 ? other : human, text: `Thread ${i}`, at: new Date(2026, 0, i + 1).toISOString() } });
    }
    const list = async (args: Record<string, unknown>) => JSON.parse((await h.registry.call('list_comment_threads', { fileId, ...args }, 'Codex')).text.split('\n').slice(1).join('\n')) as { total: number; threads: { id: string; preview: string }[] };
    expect((await list({ search: 'Thread 2', limit: 4, offset: 1 })).threads).toHaveLength(4);
    expect((await list({ threadAuthorUserId: 'one' })).total).toBe(15);
    expect((await list({ participantUserId: 'two', sortField: 'updatedAt', sortDirection: 'desc' })).total).toBe(15);
    expect((await list({ sortField: 'page', previewLength: 3 })).threads[0].preview).toHaveLength(3);
    expect((await list({ sortField: 'createdAt', sortDirection: 'desc' })).threads[0].preview).toBe('Thread 29');
    const commentThreadIds = Object.keys(entry.store.snapshot().comments);
    const commentThreadId = commentThreadIds[0];
    await entry.store.commit(human, 'reply', { name: 'replyComment', args: { id: commentThreadId, author: other, text: 'Follow-up needle', at: '2027-01-01T00:00:00Z' } });
    expect((await list({ search: 'needle', searchScope: 'first-message' })).total).toBe(0);
    expect((await list({ search: 'needle', searchScope: 'all-messages' })).total).toBe(1);
    expect((await list({ participantUserId: 'two' })).total).toBe(16);
    expect((await list({ sortField: 'updatedAt', sortDirection: 'desc' })).threads[0].id).toBe(commentThreadId);
    await h.registry.call('set_comment_thread_status', { fileId, commentThreadId, status: 'resolved' }, 'Codex');
    expect(entry.store.snapshot().comments[commentThreadId].resolvedBy?.id).toBe('codex');
    await h.registry.call('set_comment_thread_status', { fileId, commentThreadIds: [commentThreadIds[1], commentThreadIds[2]], status: 'resolved' }, 'Codex');
    expect(entry.store.snapshot().comments[commentThreadIds[1]].status).toBe('resolved');
    expect(entry.store.snapshot().comments[commentThreadIds[2]].status).toBe('resolved');
    expect((await h.registry.call('get_comment_thread', { fileId, commentThreadId }, 'Codex')).text).toContain('Thread 0');
  } finally { h.turns.close(); await h.open.close(); }
});

test('export scale units and combined PDF order use node geometry', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Export' }, 'Codex');
    const fileId = 'Export.chort';
    const board = (JSON.parse((await h.registry.call('create_artboard', { fileId, styles: { width: '200px', height: '50px' } }, 'Codex')).text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    for (const scale of ['2x', '400w', '100h', '100p']) await h.registry.call('export', { fileId, nodes: { [board]: [{ format: 'png', scale }] } }, 'Codex');
    expect(h.stage.capture.mock.calls.slice(-4).map(call => call[2])).toEqual([2, 2, 2, 2]);
    const video = await h.registry.call('export', { fileId, nodes: { [board]: [{ format: 'mp4', scale: '1x' }, { format: 'webm', scale: '2x', durationSeconds: 12 }] } }, 'Codex');
    expect(video.text).toContain('"mime":"video/webm"');
    expect(h.stage.record.mock.calls.slice(-2).map(call => call.slice(1))).toEqual([['mp4', 1, 5], ['webm', 2, 12]]);
    await expect(h.registry.call('export', { fileId, nodes: { [board]: [{ format: 'mp4', scale: '1x', durationSeconds: 61 }] } }, 'Codex')).rejects.toThrow();
    const single = await h.registry.call('export', { fileId, htmlBoard: board }, 'Codex');
    const output = JSON.parse(single.text.split('\n').slice(1).join('\n'));
    expect(output).toMatchObject({ nodeId: board, mime: 'text/html', fonts: ['Inter'], bytes: Buffer.byteLength('<!doctype html>🍏') });
    expect(await readFile(output.path, 'utf8')).toBe('<!doctype html>🍏');
    for (const args of [{ combinedPdf: [board] }, { nodes: { [board]: [] } }, { type: 'video' }])
      await expect(h.registry.call('export', { fileId, htmlBoard: board, ...args }, 'Codex')).rejects.toThrow();
    expect(h.stage.standaloneHtml).toHaveBeenCalledTimes(1);
    const pdf = await h.registry.call('export', { fileId, combinedPdf: [board] }, 'Codex');
    expect(pdf.text).toContain('"pages":1');
    await (await h.open.get(fileId)).store.commit({ kind: 'human', id: 'local', name: 'You' }, 'exports', { name: 'setExports', args: { id: board, exports: [{ format: 'webp', scale: '2x' }, { format: 'handoff', scale: '1x' }] } });
    const saved = await h.registry.call('export', { fileId, pageId: 'p1', nodes: 'nodes-with-exports-only' }, 'Codex');
    expect(saved.text).toContain('"mime":"image/webp"');
    expect(saved.text).not.toContain('handoff');
    expect(h.stage.capture.mock.calls.at(-1)?.[2]).toBe(2);
  } finally { h.turns.close(); await h.open.close(); }
});

test('old file field is rejected before choosing another focused document', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Focused' }, 'Codex');
    await h.registry.call('manage_resources', { action: 'create_file', name: 'Other' }, 'Codex');
    h.focus.set('Focused.chort', 'p1');
    await expect(h.registry.call('create_artboard', { file: 'Other.chort', styles: { width: '100px', height: '100px' } }, 'Codex')).rejects.toThrow();
    expect((await h.open.get('Focused.chort')).store.snapshot().nodes).toEqual({});
    expect((await h.open.get('Other.chort')).store.snapshot().nodes).toEqual({});
  } finally { h.turns.close(); await h.open.close(); }
});

test('selection and fill-image message cases', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Reads' }, 'Codex');
    const fileId = 'Reads.chort';
    const board = (JSON.parse((await h.registry.call('create_artboard', { fileId, styles: { width: '200px', height: '50px' } }, 'Codex')).text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    const owner = {};
    h.focus.select(owner, fileId, [board]);
    expect((await h.registry.call('get_selection', { fileId }, 'Codex')).text).toContain(board);
    h.focus.clearSelection(owner);
    expect((await h.registry.call('get_selection', { fileId }, 'Codex')).text).toContain('[]');
    const missing = 'Unknown node missing. Ids change after a delete or a replace; find the node with find_nodes or get_tree_summary.\nSearched in "Reads.chort"';
    await expect(h.registry.call('get_fill_image', { fileId, nodeId: 'missing' }, 'Codex')).rejects.toThrow(new Error(missing + '.'));
    const hint = ' (no fileId passed; pass fileId if targeting another file).';
    await expect(h.registry.call('get_fill_image', { nodeId: 'missing' }, 'Codex')).rejects.toThrow(new Error(missing + hint));
    const missingComment = 'Unknown comment thread: c999. A thread stays when its node is deleted or replaced, and goes only with its page or when it is deleted; call list_comment_threads to see open threads.\nSearched in "Reads.chort"';
    await expect(h.registry.call('set_comment_thread_status', { commentThreadId: 'c999', status: 'open' }, 'Codex')).rejects.toThrow(new Error(missingComment + hint));
    await expect(h.registry.call('set_text_content', { updates: [{ nodeId: board, html: 'Title' }] }, 'Codex')).rejects.toThrow(/Not a text node: .*Find a child text ID with get_children or get_tree_summary, or use write_html with mode: "replace"/);
    expect((await h.registry.call('get_fill_image', { fileId, nodeId: board }, 'Codex')).text).toContain('No image fill');
    const svg = (await (await h.open.get(fileId)).store.commit({ kind: 'human', id: 'local', name: 'You' }, 's', { name: 'insertNodes', args: { parent: board, nodes: [{ type: 'svg', name: 'Icon', styles: [], svg: '<svg></svg>' }] } })).created[0];
    expect((await h.registry.call('get_fill_image', { fileId, nodeId: svg }, 'Codex')).text).toContain('get_jsx');
  } finally { h.turns.close(); await h.open.close(); }
});

test('explicit file reads and writes do not borrow another file’s focused page', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'A' }, 'Codex');
    await h.registry.call('create_page', { fileId: 'A.chort', name: 'Second' }, 'Codex');
    await h.registry.call('manage_resources', { action: 'create_file', name: 'B' }, 'Codex');
    h.focus.set('A.chort', 'p2');
    const board = (JSON.parse((await h.registry.call('create_artboard', { fileId: 'B.chort', styles: { width: '100px', height: '100px' } }, 'Codex')).text.split('\n').slice(1).join('\n')) as { created: { id: string }[] }).created[0].id;
    const b = await h.open.get('B.chort');
    expect(b.store.snapshot().nodes[board].parent).toBe('p1');
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    await b.store.commit(human, crypto.randomUUID(), { name: 'addComment', args: { nodeId: board, offset: { x: 0, y: 0 }, author: human, text: 'B thread', at: new Date().toISOString() } });
    const result = await h.registry.call('list_comment_threads', { fileId: 'B.chort', currentPageOnly: true }, 'Codex');
    expect(result.text).toContain('"total":0');
  } finally { h.turns.close(); await h.open.close(); }
});

test('create_artboard uses zero for the omitted axis when a coordinate is explicit', async () => {
  const h = await setup();
  try {
    const { file } = await h.files.create('Coordinates');
    const call = async (position: { x?: number; y?: number }) => {
      const { text } = await h.registry.call('create_artboard', { fileId: file, styles: { width: '100px', height: '100px' }, ...position }, 'Codex');
      return JSON.parse(text.slice(text.indexOf('\n') + 1)).created[0].id as string;
    };
    await call({ x: 600, y: 400 });
    const withX = await call({ x: 600 });
    const withY = await call({ y: 600 });
    const automatic = await call({});
    const doc = (await h.open.get(file)).store.snapshot();
    const coords = (id: string) => ['left', 'top'].map(prop => doc.nodes[id].styles.find(([name]) => name === prop)?.[1]);
    expect(coords(withX)).toEqual(['600px', '0px']);
    expect(coords(withY)).toEqual(['0px', '600px']);
    expect(coords(automatic)).toEqual(['200px', '600px']);
  } finally { h.turns.close(); await h.open.close(); }
});

test.each([
  { names: ['board', 'child', 'unrelated'] },
  { names: ['child', 'board', 'unrelated'] },
  { names: ['board', 'board', 'unrelated'] },
  { names: ['child', 'unrelated'] },
] as const)('duplicate_nodes reports actual roots and maps for $names', async ({ names }) => {
  const h = await setup();
  try {
    const { file } = await h.files.create('Copies');
    const { store } = await h.open.get(file);
    const [board, child, unrelated] = (await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', {
      name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: [
        { type: 'frame', name: 'Board', styles: [], children: [{ type: 'frame', name: 'Child', styles: [] }] },
        { type: 'frame', name: 'Unrelated', styles: [] },
      ] },
    })).created;
    const sources = { board, child, unrelated };
    const ids = names.map(name => sources[name]);
    const before = new Set(Object.keys(store.snapshot().nodes));
    const { text } = await h.registry.call('duplicate_nodes', { fileId: file, nodes: ids.map(id => ({ id })) }, 'Codex');
    const dup = JSON.parse(text.slice(text.indexOf('\n') + 1)) as {
      roots: { from: string; to: string; name: string; map?: Record<string, string> }[]; map?: Record<string, string>;
    };
    const doc = store.snapshot();
    const created = Object.keys(doc.nodes).filter(id => !before.has(id));
    const requestedRoots = created.filter(id => !created.includes(doc.nodes[id].parent));
    expect(dup).not.toHaveProperty('created');
    expect(dup.roots.map(root => root.from)).toEqual(ids);
    expect(dup.roots.map(root => root.to)).toEqual(requestedRoots);
    expect(dup.roots.map(root => root.name)).toEqual(ids.map(id => doc.nodes[id].name));
    if (ids.includes(board)) {
      expect(dup.map).toBeUndefined();
      for (const root of dup.roots) {
        const map = root.map!;
        expect(map[root.from]).toBe(root.to);
        expect(Object.values(map)).toEqual([root.to, ...created.filter(id => doc.nodes[id].parent === root.to)]);
        if (root.from === board) expect(doc.nodes[map[child]].parent).toBe(root.to);
      }
    } else {
      expect(dup.map).toEqual({ [child]: requestedRoots[0], [unrelated]: requestedRoots[1] });
      expect(dup.roots.every(root => !root.map)).toBe(true);
    }
  } finally { h.turns.close(); await h.open.close(); }
});

test('duplicate_nodes keeps roots and truncates maps over 200 pairs', async () => {
  const h = await setup();
  try {
    const { file } = await h.files.create('Large copy');
    const { store } = await h.open.get(file);
    const [board] = (await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', {
      name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: [{
        type: 'frame', name: 'Board', styles: [], children: Array.from({ length: 100 }, (_, i) => ({ type: 'frame', name: `Child ${i}`, styles: [] })),
      }] },
    })).created;
    const { text } = await h.registry.call('duplicate_nodes', { fileId: file, nodes: [{ id: board }, { id: board }] }, 'Codex');
    const dup = JSON.parse(text.slice(text.indexOf('\n') + 1));
    expect(Object.keys(store.snapshot().nodes)).toHaveLength(303);
    expect(dup.roots).toEqual([0, 1].map(() => ({ from: board, to: expect.any(String), name: 'Board' })));
    expect(new Set(dup.roots.map((root: { to: string }) => root.to)).size).toBe(2);
    expect(dup.mapTruncated).toBe(true);
    expect(dup.map).toBeUndefined();
  } finally { h.turns.close(); await h.open.close(); }
});

test('archive_nodes, set_notes, notes in reads and the default page skipping an archive that sorts first', async () => {
  const h = await setup();
  const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await h.registry.call(name, { fileId: 'Arch.chort', ...args }, 'Codex')).text.split('\n').slice(1).join('\n'));
  await h.registry.call('open_file', { name: 'Arch' }, 'Codex');
  const [a, b] = await Promise.all([0, 1].map(async () => (await call('create_artboard', { x: 0, y: 0, styles: { width: '200px', height: '100px' } })).created[0].id as string));
  await h.registry.call('write_html', { fileId: 'Arch.chort', targetNodeId: a, html: '<span>Hi</span>' }, 'Codex');
  const entry = await h.open.get('Arch.chort');
  const textId = Object.values(entry.store.snapshot().nodes).find(node => node.parent === a)!.id;
  const archived = await call('archive_nodes', { nodeIds: [b] });
  const archive = entry.store.snapshot().pages[archived.pageId];
  expect(archive.archive).toBe(true);
  expect(archived).toMatchObject({ moved: [b], alreadyThere: [], rev: entry.store.rev });
  expect((await call('archive_nodes', { nodeIds: [b] })).alreadyThere).toEqual([b]);
  await expect(call('archive_nodes', { nodeIds: [textId] })).rejects.toThrow('Not a board');
  await expect(call('create_artboard', { pageId: archive.id, styles: { width: '1px', height: '1px' } })).rejects.toThrow('move_nodes');
  const rev = entry.store.rev;
  await expect(call('set_notes', { notes: [{ id: textId, note: 'x' }, { id: 'n999', note: 'y' }] })).rejects.toThrow('Unknown node n999');
  expect(entry.store.rev).toBe(rev);
  await call('set_notes', { notes: [{ id: a, note: 'Board intent' }, { id: textId, note: 'Fades in' }, { id: archive.id, note: 'Old work' }] });
  expect(entry.store.rev).toBe(rev + 1);
  const jsx = (await h.registry.call('get_jsx', { fileId: 'Arch.chort', nodeId: a }, 'Codex')).text;
  expect(JSON.parse(jsx.slice(jsx.indexOf('\n\n{') + 2)).notes).toEqual([{ id: a, name: 'Artboard', note: 'Board intent' }, { id: textId, name: expect.any(String), note: 'Fades in' }]);
  expect((await h.registry.call('get_jsx', { fileId: 'Arch.chort', nodeId: b }, 'Codex')).text).not.toContain('"notes"');
  expect((await call('get_node_info', { nodeId: textId })).node.note).toBe('Fades in');
  const info = await call('get_basic_info');
  expect(info.pages.find((page: { id: string }) => page.id === archive.id)).toMatchObject({ archive: true, note: 'Old work' });
  expect(info.artboards.find((board: { id: string }) => board.id === a).note).toBe('Board intent');
  const tree = async (args: Record<string, unknown> = {}) => (await h.registry.call('get_tree_summary', { fileId: 'Arch.chort', ...args }, 'Codex')).text;
  expect(await tree({ nodeId: a })).toContain('[note]');
  const main = Object.values(entry.store.snapshot().pages).find(page => !page.archive)!;
  await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 't', { name: 'arrangePages', args: { order: [archive.id, main.id] } });
  h.focus.set(null, null);
  expect((await tree()).split('\n')[1]).toBe(`root ${main.id}`);
  const fresh = (await call('create_artboard', { styles: { width: '10px', height: '10px' } })).created[0].id;
  expect(entry.store.snapshot().nodes[fresh].parent).toBe(main.id);
  await h.open.flush('Arch.chort');
  expect((await h.files.list()).find(item => item.file === 'Arch.chort')).toMatchObject({ pages: 1, artboards: 2 });
  h.turns.close(); await h.open.close();
});

test('export_handoff freezes a board into a folder a porting agent can build from', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Handoff' }, 'Codex');
  const fileId = 'Handoff.chort', entry = await h.open.get(fileId), human = { kind: 'human' as const, id: 'local', name: 'You' };
  const page = Object.keys(entry.store.snapshot().pages)[0];
  const assets = createAssets({ root: h.root }), fileDir = h.files.path(fileId);
  const png = (seed: number) => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, seed]);
  const photo = await assets.ingestBytes(png(1), fileDir), texture = await assets.ingestBytes(png(2), fileDir);
  const missing = `assets/${'0'.repeat(64)}.png`;
  await h.registry.call('set_tokens', { fileId, tokens: [{ type: 'color', name: '--ink', value: '#111111' }] }, 'Codex');
  const board = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Pricing Card', styles: [['width', '360px'], ['height', '480px'], ['font-family', '"Inter", sans-serif'], ['background', `url(${texture.url})`]], children: [
    { type: 'text', name: 'Title', styles: [['font', '700 32px/1.2 "Space Grotesk", sans-serif'], ['color', 'var(--ink)']], text: 'Pro' },
    { type: 'text', name: 'Body', styles: [['font-weight', '500']], text: 'For teams' },
    { type: 'image', name: 'Photo', styles: [['width', '100px']], src: photo.url },
    { type: 'frame', name: 'Ghost', styles: [['background-image', `url("${missing}")`]] },
  ] }] } })).created[0];
  const doc = entry.store.snapshot(), id = (name: string) => Object.values(doc.nodes).find(node => node.name === name)!.id;
  await h.registry.call('set_notes', { fileId, notes: [{ id: page, note: 'Desktop first' }, { id: id('Title'), note: 'Clamp to one line' }, { id: id('Photo'), note: 'Lazy load' }] }, 'Codex');
  const rev = entry.store.rev;
  h.stage.capture.mockResolvedValueOnce({ bytes: png(9), mime: 'image/png' });
  const result = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(entry.store.rev).toBe(rev);
  expect(result.path.replaceAll('\\', '/')).toMatch(/\.cache\/exports\/handoff-pricing-card-r\d+-[0-9a-f]{8}$/);
  expect(result.files).toEqual(['HANDOFF.md', 'board.jsx', 'manifest.json', 'screenshot.png', 'tokens.css', photo.url, texture.url].sort());
  expect(result).toMatchObject({ rev, notes: 3, assets: 2 });
  expect(result.warnings).toEqual([expect.stringContaining('Space Grotesk'), expect.stringContaining(missing)]);
  expect(h.stage.capture).toHaveBeenLastCalledWith(board, 'png', 1);
  const read = (name: string) => readFile(join(result.path, name), 'utf8');
  expect(await read('tokens.css')).toContain('--ink: #111111;');
  const jsx = await read('board.jsx');
  expect(jsx).toContain(`src={"${photo.url}"}`); expect(jsx).toContain(`url(${texture.url})`); expect(jsx).toContain('var(--ink)');
  expect([...(await readFile(join(result.path, photo.url)))]).toEqual([...png(1)]);
  const manifest = JSON.parse(await read('manifest.json'));
  expect(manifest).toMatchObject({ schema: 1, file: 'Handoff', fileId, rev, page: { id: page, note: 'Desktop first' }, root: { id: board, name: 'Pricing Card', width: 360, height: 480 }, tokens: { '--ink': '#111111' } });
  expect(manifest.nodes).toHaveLength(5);
  expect(manifest.warnings).toEqual(result.warnings);
  expect(manifest.notes.map((note: { name: string }) => note.name)).toEqual(['Title', 'Photo']);
  expect(manifest.fonts).toEqual([{ family: 'Inter', weights: ['400', '500'], styles: ['normal'], source: 'catalogue' }, { family: 'Space Grotesk', weights: ['700'], styles: ['normal'] }]);
  expect(manifest.assets).toEqual(expect.arrayContaining([{ path: photo.url, bytes: 9, usedBy: [id('Photo')] }, { path: texture.url, bytes: 9, usedBy: [board] }]));
  const md = await read('HANDOFF.md');
  expect(md).toMatch(/## Notes from the designer[\s\S]*Desktop first[\s\S]*Title \(`[^`]+`\): Clamp to one line[\s\S]*Photo \(`[^`]+`\): Lazy load/);
  expect(md).toContain('360 × 480 px'); expect(md).toContain('## Port rules');
  // No renderer: the bundle still lands, without a screenshot, and says so.
  h.stage.capture.mockRejectedValueOnce(Error('no browser'));
  const again = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(again.path).not.toBe(result.path);
  expect(await readdir(result.path)).toContain('screenshot.png'); // the earlier bundle is kept as it was
  expect(again.files).not.toContain('screenshot.png');
  expect(await readdir(again.path)).not.toContain('screenshot.png');
  expect(again.warnings).toContainEqual(expect.stringContaining('Screenshot skipped'));
  const exports = await readdir(join(fileDir, '.cache', 'exports'));
  await expect(h.registry.call('export_handoff', { fileId, nodeId: 'nope' }, 'Codex')).rejects.toThrow('Unknown node');
  expect(await readdir(join(fileDir, '.cache', 'exports'))).toEqual(exports);
  expect(entry.store.rev).toBe(rev);
  h.turns.close(); await h.open.close();
});

test('bind adopts canvas values as tokens in one undo step, and spread stays out of write warnings', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'System' }, 'Codex');
  const fileId = 'System.chort', entry = await h.open.get(fileId), human = { kind: 'human' as const, id: 'local', name: 'You' };
  const page = Object.keys(entry.store.snapshot().pages)[0];
  const card = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Card', styles: [['padding', '8px 16px'], ['gap', '16px'], ['background-color', '#FFF'], ['border-radius', '12px']], off: [['margin', '8px']] }] } })).created[0];
  const body = (text: string) => JSON.parse(text.slice(text.indexOf('\n') + 1));
  const created = body((await h.registry.call('set_tokens', { fileId, bind: true, tokens: [
    { type: 'spacing', name: '--space-2', value: '8px' }, { type: 'spacing', name: '--space-4', value: '16px' }, { type: 'spacing', name: '--gutter', value: '16px' }, { type: 'color', name: '--surface', value: 'rgb(255, 255, 255)' },
  ] }, 'Codex')).text);
  expect(created).toMatchObject({ bound: 2, unbound: ['16px is shared by --space-4, --gutter; nothing bound for it'] });
  expect(entry.store.snapshot().nodes[card].styles).toEqual([['padding', 'var(--space-2) 16px'], ['gap', '16px'], ['background-color', 'var(--surface)'], ['border-radius', '12px']]);
  expect(entry.store.snapshot().nodes[card].off).toEqual([['margin', '8px']]);
  // ⌘Z only undoes the person's own commits; the agent's bind is one commit, undone as its turn.
  const depth = entry.store.stacks().undo.length;
  await entry.store.undoTurn();
  expect(entry.store.stacks().undo).toHaveLength(depth - 1);
  expect(entry.store.snapshot().tokens).toEqual({});
  expect(entry.store.snapshot().nodes[card].styles[0]).toEqual(['padding', '8px 16px']);
  await h.registry.call('set_tokens', { fileId, tokens: [{ type: 'radius', name: '--radius-m', value: '12px' }] }, 'Codex');
  expect(body((await h.registry.call('set_tokens', { fileId, tokens: [{ type: 'radius', name: '--radius-s', value: '4px' }] }, 'Codex')).text).bound).toBeUndefined();
  expect(body((await h.registry.call('set_tokens', { fileId, bind: true, tokens: [{ name: '--radius-m', value: '12px' }] }, 'Codex')).text).bound).toBe(1);
  expect(entry.store.snapshot().nodes[card].styles).toContainEqual(['border-radius', 'var(--radius-m)']);

  const next = `n${entry.store.snapshot().nextId.toString(36)}`;
  h.stage.check.mockImplementationOnce(async () => ({ issues: [{ rule: 'spread', nodeId: next, message: 'Card uses 9 font sizes' }, { rule: 'off-token', nodeId: next, message: 'Text spacing off-token' }] }) as any);
  const written = body((await h.registry.call('write_html', { fileId, targetNodeId: card, html: '<p>Hi</p>' }, 'Codex')).text);
  expect(written.created[0].id).toBe(next);
  expect(written.warnings).toEqual([`[${next}] Text spacing off-token`]);
  h.turns.close(); await h.open.close();
});

test('write_html echoes top-level and named nodes, and counts the rest', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Echo' }, 'Codex');
  const parse = (result: { text: string }) => JSON.parse(result.text.split('\n').slice(1).join('\n')) as { created: { id: string; name: string }[]; createdTotal: number };
  const board = parse(await h.registry.call('create_artboard', { fileId: 'Echo.chort', styles: { width: '200px', height: '100px' } }, 'Codex')).created[0].id;
  const text = { type: 'text' as const, name: 'Hi', styles: [], text: 'Hi' };
  h.stage.normalize.mockImplementationOnce(async () => ({ nodes: [{ type: 'frame' as const, name: 'Hero', styles: [], children: [{ type: 'frame' as const, name: 'div', styles: [], children: [text] }, { type: 'frame' as const, name: 'Actions', styles: [], children: [text] }] }], ignoredStyles: {}, warnings: [] }));
  const body = parse(await h.registry.call('write_html', { fileId: 'Echo.chort', targetNodeId: board, html: '<div layer-name="Hero"><div>Hi</div><div layer-name="Actions">Hi</div></div>' }, 'Codex'));
  expect(body.created.map(node => node.name)).toEqual(['Hero', 'Actions']);
  expect(body.createdTotal).toBe(5);
});

test('write_html checks only what it wrote: a new section keeps its warning, a sibling section with issues stays out', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Scoped' }, 'Codex');
  const fileId = 'Scoped.chort', entry = await h.open.get(fileId), human = { kind: 'human' as const, id: 'local', name: 'You' };
  const page = Object.keys(entry.store.snapshot().pages)[0];
  const board = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [], children: [{ type: 'frame', name: 'Other', styles: [] }] }] } })).created[0];
  const other = Object.values(entry.store.snapshot().nodes).find(node => node.name === 'Other')!.id;
  const next = `n${entry.store.snapshot().nextId.toString(36)}`;
  // Stands in for the bridge: it reports issues only on the nodes it is given.
  h.stage.check.mockImplementationOnce(async (_id: string, nodes?: string[]) => ({ issues: [{ rule: 'contrast', nodeId: next, message: 'New text low contrast' }, { rule: 'contrast', nodeId: other, message: 'Other low contrast' }].filter(issue => !nodes || nodes.includes(issue.nodeId)) }) as any);
  const written = JSON.parse((await h.registry.call('write_html', { fileId, targetNodeId: board, html: '<p>Hi</p>' }, 'Codex')).text.split('\n').slice(1).join('\n'));
  expect(written.warnings).toEqual([`[${next}] New text low contrast`]);
  expect(h.stage.check).toHaveBeenLastCalledWith(board, expect.arrayContaining([next]));
  expect(h.stage.check.mock.lastCall![1]).not.toContain(other);
  h.turns.close(); await h.open.close();
});

test('check_design and get_tokens stay inside the read budget and name the call for the rest', async () => {
  const h = await setup();
  await h.registry.call('open_file', { name: 'Budget' }, 'Codex');
  const fileId = 'Budget.chort';
  const read = (result: { text: string }) => JSON.parse(result.text.split('\n').slice(1).join('\n'));
  const board = read(await h.registry.call('create_artboard', { fileId, styles: { width: '100px', height: '100px' } }, 'Codex')).created[0].id;
  const issues = Array.from({ length: 600 }, (_, i) => ({ rule: i % 3 ? 'off-token' : 'contrast', nodeId: board, message: `Issue ${i} ${'x'.repeat(60)}` }));
  h.stage.check.mockImplementation(async () => ({ issues }) as any);
  const seen: string[] = [];
  let args: Record<string, unknown> | undefined = { fileId, nodeId: board, widths: [375, 1440] };
  while (args) {
    const result = await h.registry.call('check_design', args, 'Codex');
    expect(h.stage.check).toHaveBeenLastCalledWith(board, undefined, [375, 1440]); // every page keeps the widths
    expect(result.text.length).toBeLessThan(25_000);
    const page = read(result);
    expect(page.total).toBe(600);
    expect(page.counts).toEqual({ contrast: 200, 'off-token': 400 });
    seen.push(...page.issues.map((issue: { message: string }) => issue.message));
    args = page.next?.[0].args;
  }
  expect(seen.length).toBe(600);
  expect(new Set(seen).size).toBe(600);
  for (let i = 0; i < 6; i++) await h.registry.call('set_tokens', { fileId, tokens: Array.from({ length: 100 }, (_, j) => ({ type: 'color' as const, name: `--c-${i}-${j}`, value: `color-mix(in srgb, red ${j}%, var(--${'y'.repeat(40)}, blue))` })) }, 'Codex');
  for (const format of ['css', 'tailwind'] as const) {
    const names: string[] = [];
    let call: Record<string, unknown> | undefined = { fileId, format };
    while (call) {
      const text = (await h.registry.call('get_tokens', call, 'Codex')).text;
      expect(text.length).toBeLessThan(25_000);
      // Pasted whole it is still CSS: apart from comments, every line is a declaration or a brace.
      for (const line of text.replace(/\/\*.*?\*\//gs, '').split('\n').filter(line => line.trim())) expect(line).toMatch(/^(?::root|@theme) \{$|^\}$|^  --[\w-]+: [^;]+;$/);
      names.push(...[...text.matchAll(/^  (--[\w-]+):/gm)].map(match => match[1]));
      const trailer = /\n\n\/\* (\{.*\}) \*\/$/.exec(text);
      call = trailer ? JSON.parse(trailer[1]).next[0].args : undefined;
    }
    expect(names.length).toBe(600);
    expect(new Set(names).size).toBe(600);
  }
  h.turns.close(); await h.open.close();
});

test('set_image and update_styles ingest external image URLs and support component overrides', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-tools-img-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const pngA = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1]);
  const pngB = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 2]);
  const pngC = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 3]);
  const assets = createAssets({
    root,
    fetch: (async (url: string | URL | Request) => {
      const s = String(url);
      return new Response(s.includes('b.png') ? pngB : s.includes('c.png') ? pngC : pngA, { headers: { 'content-type': 'image/png' } });
    }) as typeof fetch,
    resolveHost: async () => ['93.184.215.14'],
  });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async () => ({ nodes: [], ignoredStyles: {}, warnings: [] })),
    sanitizeMarkup: vi.fn(async (m: { text?: string; svg?: string }) => m),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 100, height: 100 }]))),
    computed: vi.fn(async () => ({})), fontFamilies: vi.fn(async () => []), imageJpeg: vi.fn(), combinedPdf: vi.fn(),
    textValues: vi.fn(async () => ({})), check: vi.fn(async () => ({ issues: [] })), rect: vi.fn(async () => ({ x: 0, y: 0, width: 100, height: 100 })),
    capture: vi.fn(), record: vi.fn(), close: vi.fn(async () => {}),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => stage });
  const focus = createFocus();
  const turns = createTurns({ events, doc: f => open.current(f) });
  const agents = createAgents({ events, state });
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers: { get: () => stage } as any, assets, fonts: { info: async () => ({}) } as any, exporter: createExporter({ capture: vi.fn() }) });
  try {
    await registry.call('open_file', { name: 'Img' }, 'Codex');
    const fileId = 'Img.chort', entry = await open.get(fileId);
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const card = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: 'p1', nodes: [{ type: 'frame', name: 'Card', styles: [['width', '200px'], ['height', '200px']], children: [{ type: 'image', name: 'Hero', styles: [], src: '' }] }] } })).created[0];
    const imgId = Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Hero')!.id;
    await registry.call('create_component', { fileId, nodeId: card }, 'Codex');
    const inst = JSON.parse((await registry.call('create_instance', { fileId, componentId: card, parentId: 'p1' }, 'Codex')).text.split('\n').slice(1).join('\n')).instance as string;
    const instImg = Object.values(entry.store.snapshot().nodes).find(n => n.parent === inst && n.type === 'image')!.id;

    await registry.call('get_node_info', { fileId, nodeIds: [imgId] }, 'Codex');
    // set_image on main ingests external URL and propagates to instance; override on instance sticks.
    await registry.call('set_image', { fileId, updates: [{ nodeId: imgId, src: 'https://example.com/a.png', alt: 'A' }] }, 'Codex');
    const mainSrcA = entry.store.snapshot().nodes[imgId].src!;
    expect(mainSrcA).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
    expect(entry.store.snapshot().nodes[instImg].src).toBe(mainSrcA);

    await registry.call('set_image', { fileId, updates: [{ nodeId: instImg, src: 'https://example.com/b.png', alt: 'B' }] }, 'Codex');
    const instSrcB = entry.store.snapshot().nodes[instImg].src!;
    expect(instSrcB).not.toBe(mainSrcA);
    expect(entry.store.snapshot().nodes[instImg].over).toContain('@src');
    // Existing asset ref validates cleanly without re-fetching.
    await registry.call('set_image', { fileId, updates: [{ nodeId: imgId, src: mainSrcA }] }, 'Codex');
    expect(entry.store.snapshot().nodes[instImg].src).toBe(instSrcB);

    // update_styles ingests external url(...) and data:image/... url(...) in background-image / background.
    const validPngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
    await registry.call('update_styles', { fileId, updates: [{ nodeIds: [card], styles: { backgroundImage: 'url("https://example.com/c.png")', background: `linear-gradient(red, blue), url(data:image/png;base64,${validPngB64})` } }] }, 'Codex');
    const bgImg = entry.store.snapshot().nodes[card].styles.find(([k]) => k === 'background-image')![1];
    expect(bgImg).toMatch(/^url\(assets\/[a-f0-9]{64}\.png\)$/);
    expect(entry.store.snapshot().nodes[card].styles.find(([k]) => k === 'background')![1]).toMatch(/^linear-gradient\(red, blue\), url\(assets\/[a-f0-9]{64}\.png\)$/);

    // set_image accepts SVG and ICO data URIs and get_fill_image resolves them.
    await registry.call('set_image', { fileId, updates: [{ nodeId: imgId, src: 'data:image/svg+xml,<svg width="10" height="10"><rect width="10" height="10"/></svg>' }] }, 'Codex');
    const svgSrc = entry.store.snapshot().nodes[imgId].src!;
    expect(svgSrc).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);
    stage.imageJpeg.mockResolvedValueOnce({ data: 'AA==', width: 10, height: 10 });
    expect((await registry.call('get_fill_image', { fileId, nodeId: imgId }, 'Codex')).text).toContain(svgSrc);

    const pngBytes = Buffer.from(validPngB64, 'base64');
    const icoHeader = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    icoHeader.writeUInt32LE(pngBytes.length, 14);
    const icoB64 = Buffer.concat([icoHeader, pngBytes]).toString('base64');
    await registry.call('set_image', { fileId, updates: [{ nodeId: instImg, src: `data:image/x-icon;base64,${icoB64}` }] }, 'Codex');
    const icoSrc = entry.store.snapshot().nodes[instImg].src!;
    expect(icoSrc).toMatch(/^assets\/[a-f0-9]{64}\.ico$/);
    stage.imageJpeg.mockResolvedValueOnce({ data: 'AA==', width: 1, height: 1 });
    expect((await registry.call('get_fill_image', { fileId, nodeId: instImg }, 'Codex')).text).toContain(icoSrc);
  } finally { turns.close(); await open.close(); }
});

test('get_computed_styles defaults to curated design set, supports properties and all: true', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Styles' }, 'Codex');
    const fileId = 'Styles.chort';
    const board = JSON.parse((await h.registry.call('create_artboard', { fileId, styles: { width: '100px', height: '100px' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    h.stage.computed.mockResolvedValue({ [board]: { box: { x: 0, y: 0, width: 100, height: 100 }, styles: { color: 'rgb(0, 0, 0)', 'font-size': '16px', 'webkit-tap-highlight-color': 'rgba(0, 0, 0, 0)', 'accent-color': 'auto', top: 'auto', 'min-width': '0px', 'max-width': 'none', opacity: '1', 'box-shadow': 'none', overflow: 'visible', 'border-radius': '8px' } } });
    const parse = (r: { text: string }) => JSON.parse(r.text.slice(r.text.indexOf('\n') + 1));
    const curated = parse(await h.registry.call('get_computed_styles', { fileId, nodeIds: [board] }, 'Codex'));
    expect(Object.keys(curated[board].styles).sort()).toEqual(['border-radius', 'color', 'font-size']); // initial values drop out by default
    const picked = parse(await h.registry.call('get_computed_styles', { fileId, nodeIds: [board], properties: ['fontSize', 'accent-color'] }, 'Codex'));
    expect(Object.keys(picked[board].styles).sort()).toEqual(['accent-color', 'font-size']);
    const full = parse(await h.registry.call('get_computed_styles', { fileId, nodeIds: [board], all: true }, 'Codex'));
    expect(Object.keys(full[board].styles)).toEqual(expect.arrayContaining(['webkit-tap-highlight-color', 'opacity', 'top']));
    expect(parse(await h.registry.call('get_computed_styles', { fileId, nodeIds: [board], properties: ['opacity'] }, 'Codex'))[board].styles).toEqual({ opacity: '1' });
  } finally { h.turns.close(); await h.open.close(); }
});

test('get_screenshot defaults to webp, passes maxLongEdge/maxAspect, and warns when heavily downscaled', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Shot' }, 'Codex');
    const fileId = 'Shot.chort';
    const board = JSON.parse((await h.registry.call('create_artboard', { fileId, styles: { width: '1440px', height: '4000px' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    const box = { x: 0, y: 0, width: 1440, height: 4000 };
    h.stage.capture.mockResolvedValueOnce({ bytes: Uint8Array.from([1]), mime: 'image/webp', box });
    const rects = h.stage.rect.mock.calls.length;
    const tall = await h.registry.call('get_screenshot', { fileId, nodeId: board, maxLongEdge: 1200, maxAspect: 4 }, 'Codex');
    expect(h.stage.capture).toHaveBeenLastCalledWith(board, 'webp', 1, { maxLongEdge: 1200, maxAspect: 4, region: undefined });
    expect(h.stage.rect.mock.calls.length).toBe(rects); // the capture's own box sizes the reply
    expect(tall.text).toContain('downscaled to 30%');
    expect(tall.text).toContain('region');
    // No region or maxAspect: a board over 2:1 that would shrink below 40% shows its top at 2:1 and names the slices below.
    h.stage.rect.mockResolvedValueOnce(box);
    h.stage.capture.mockResolvedValueOnce({ bytes: Uint8Array.from([1]), mime: 'image/webp', box });
    const auto = await h.registry.call('get_screenshot', { fileId, nodeId: board }, 'Codex');
    expect(h.stage.capture).toHaveBeenLastCalledWith(board, 'webp', 1, { maxLongEdge: 1200, maxAspect: 2, region: undefined });
    expect(auto.text.split('\n')[0]).toBe(`${fileId}: ${board} 600×1200px (top 2880 of 4000px; next shows the rest)`);
    expect(JSON.parse(auto.text.split('\n')[1]).next).toEqual([{ tool: 'get_screenshot', args: { fileId, nodeId: board, region: { x: 0, y: 2880, width: 1440, height: 1120 } } }]);
  } finally { h.turns.close(); await h.open.close(); }
});

test('batch reads/writes, worker batch hooks, manage_states, manage_resources, expectedRev and session focus', async () => {
  const h = await setup();
  const sanitizeBatch = vi.fn(async (items: { id: string; text?: string; svg?: string }[]) => Object.fromEntries(items.map(i => [i.id, i.text !== undefined ? { text: i.text } : { svg: i.svg }])));
  const normalizeBatch = vi.fn(async (items: { html: string }[]) => items.map(i => ({ nodes: [{ type: 'text' as const, name: 'Text', styles: [], text: i.html.replace(/<[^>]+>/g, '') }], ignoredStyles: {}, warnings: [] })));
  (h.stage as any).sanitizeMarkupBatch = sanitizeBatch;
  (h.stage as any).normalizeBatch = normalizeBatch;
  const parse = (r: { text: string }) => JSON.parse(r.text.slice(r.text.indexOf('\n') + 1));
  try {
    // Session focus isolation: session A opens FileA, session B opens FileB, editor focus untouched.
    await h.registry.call('open_file', { name: 'FileA' }, 'Codex', undefined, 'sess-a');
    await h.registry.call('open_file', { name: 'FileB' }, 'Codex', undefined, 'sess-b');
    expect(h.focus.get('sess-a').file).toBe('FileA.chort');
    expect(h.focus.get('sess-b').file).toBe('FileB.chort');
    expect(h.focus.get().file).toBeNull();

    const boardRes = parse(await h.registry.call('create_artboard', { name: 'Main', styles: { width: '400px', height: '300px' } }, 'Codex', undefined, 'sess-a'));
    expect(boardRes.rev).toBeGreaterThan(0);
    const board = boardRes.created[0].id as string;

    const writeRes = parse(await h.registry.call('write_html', { targetNodeId: board, html: '<p>One</p>', expectedRev: boardRes.rev }, 'Codex', undefined, 'sess-a'));
    expect(writeRes.rev).toBe(boardRes.rev + 1);
    const t1 = writeRes.created[0].id as string;
    const dupRes = parse(await h.registry.call('duplicate_nodes', { nodes: [{ id: t1 }] }, 'Codex', undefined, 'sess-a'));
    expect(dupRes.rev).toBe(writeRes.rev + 1);
    const t2 = dupRes.roots[0].to as string;

    // Batch get_node_info & worker batching
    const batchInfo = parse(await h.registry.call('get_node_info', { nodeIds: [t1, t2] }, 'Codex', undefined, 'sess-a'));
    expect(batchInfo.nodes.map((n: { node: { id: string } }) => n.node.id)).toEqual([t1, t2]);
    await h.registry.call('set_text_content', { updates: [{ nodeId: t1, html: 'Alpha' }, { nodeId: t2, html: 'Beta' }], expectedRev: dupRes.rev }, 'Codex', undefined, 'sess-a');
    expect(normalizeBatch).toHaveBeenCalledTimes(1);
    await h.registry.call('get_jsx', { nodeId: board }, 'Codex', undefined, 'sess-a');
    expect(sanitizeBatch).toHaveBeenCalledTimes(1);

    // expectedRev conflict rejected atomically
    await expect(h.registry.call('update_styles', { updates: [{ nodeIds: [t1], styles: { color: 'red' } }], expectedRev: 0 }, 'Codex', undefined, 'sess-a')).rejects.toThrow('revision conflict');
    await expect(h.registry.call('delete_nodes', { nodeIds: [t2], expectedRev: 0 }, 'Codex', undefined, 'sess-a')).rejects.toThrow('revision conflict');
    await expect(h.registry.call('move_nodes', { moves: [{ nodeId: t2, before: t1 }], expectedRev: 0 }, 'Codex', undefined, 'sess-a')).rejects.toThrow('revision conflict');

    // manage_states (edit, pick, reset_overrides)
    await h.registry.call('create_component', { nodeId: board }, 'Codex', undefined, 'sess-a');
    const edited = parse(await h.registry.call('manage_states', { action: 'edit', nodeId: board, add: ['hover', 'active'] }, 'Codex', undefined, 'sess-a'));
    expect(edited.states.sort()).toEqual(['active', 'hover']);
    const inst = parse(await h.registry.call('create_instance', { componentId: board, parentId: 'p1' }, 'Codex', undefined, 'sess-a')).instance as string;
    const picked = parse(await h.registry.call('manage_states', { action: 'pick', nodeIds: [inst], state: 'hover' }, 'Codex', undefined, 'sess-a'));
    expect(picked.state).toBe('hover');
    await h.registry.call('update_styles', { updates: [{ nodeIds: [inst], styles: { opacity: '0.5' } }] }, 'Codex', undefined, 'sess-a');
    await h.registry.call('manage_states', { action: 'reset_overrides', nodeId: inst, deep: true }, 'Codex', undefined, 'sess-a');
    expect((await h.open.get('FileA.chort')).store.snapshot().nodes[inst].over).toBeUndefined();

    // manage_resources archive/unarchive/rename
    const folder = parse(await h.registry.call('manage_resources', { action: 'create_folder', name: 'Work' }, 'Codex'));
    await h.registry.call('manage_resources', { action: 'rename', resourceId: folder.id, name: 'Projects' }, 'Codex');
    const arch = parse(await h.registry.call('manage_resources', { action: 'archive', resourceIds: ['Projects'] }, 'Codex'));
    expect(arch.moved).toEqual(['archive/Projects']);
    const unarch = parse(await h.registry.call('manage_resources', { action: 'unarchive', resourceIds: ['archive/Projects'] }, 'Codex'));
    expect(unarch.moved).toEqual(['Projects']);
  } finally { h.turns.close(); await h.open.close(); }
});

test('export_handoff includes System page note across pages and supports tailwind format', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'SysHandoff' }, 'Codex');
    const fileId = 'SysHandoff.chort';
    const sysPage = JSON.parse((await h.registry.call('create_page', { fileId, name: 'System' }, 'Codex')).text.split('\n').slice(1).join('\n')).pageId as string;
    await h.registry.call('set_notes', { fileId, notes: [{ id: sysPage, note: 'Use 150ms ease-out motion everywhere.' }] }, 'Codex');
    await h.registry.call('set_tokens', { fileId, tokens: [{ type: 'color', name: '--brand', value: '#0F62FE' }] }, 'Codex');
    const board = JSON.parse((await h.registry.call('create_artboard', { fileId, pageId: 'p1', name: 'Landing', styles: { width: '1440px', height: '900px', backgroundColor: 'var(--brand)' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    const out = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board, format: 'tailwind' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(out.notes).toBe(1);
    const md = await readFile(join(out.path, 'HANDOFF.md'), 'utf8');
    expect(md).toContain('Use 150ms ease-out motion everywhere.');
    await h.registry.call('set_notes', { fileId, notes: [{ id: board, note: 'First line.\nSecond line.' }] }, 'Codex');
    const multi = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(await readFile(join(multi.path, 'HANDOFF.md'), 'utf8')).toContain('): First line.\n  Second line.');
    expect(md).toContain('Tailwind classes');
    const tokensCss = await readFile(join(out.path, 'tokens.css'), 'utf8');
    expect(tokensCss).toContain('@theme {');
    expect(tokensCss).toContain('--color-brand: #0F62FE;');
    const jsx = await readFile(join(out.path, 'board.jsx'), 'utf8');
    expect(jsx).toContain('[background-color:var(--color-brand)]');

    const shadcnTokens = (await h.registry.call('get_tokens', { fileId, format: 'shadcn' }, 'Codex')).text;
    expect(shadcnTokens).toContain(':root {\n  --brand: #0F62FE;\n}');
    expect(shadcnTokens).toContain('@theme inline {\n  --color-brand: var(--brand);\n}');

    const shadcnOut = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board, format: 'shadcn' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    const shadcnMd = await readFile(join(shadcnOut.path, 'HANDOFF.md'), 'utf8');
    expect(shadcnMd).toContain('@shadcn/lint');
    expect(shadcnMd).toContain('components/ui/*');
    const shadcnCss = await readFile(join(shadcnOut.path, 'tokens.css'), 'utf8');
    expect(shadcnCss).toContain(':root {\n  --brand: #0F62FE;\n}');
    expect(shadcnCss).toContain('@theme inline {\n  --color-brand: var(--brand);\n}');
    const shadcnJsx = await readFile(join(shadcnOut.path, 'board.jsx'), 'utf8');
    expect(shadcnJsx).toContain('[background-color:var(--brand)]');
    const shadcnManifest = JSON.parse(await readFile(join(shadcnOut.path, 'manifest.json'), 'utf8'));
    expect(shadcnManifest.format).toBe('shadcn');

    // Handoff board.jsx is pretty-printed (multi-line) with component/layer comments and manifest records instanceOf.
    const btnMain = JSON.parse((await h.registry.call('create_artboard', { fileId, pageId: sysPage, name: 'Button', styles: { width: '120px', height: '40px' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    await h.registry.call('create_component', { fileId, nodeId: btnMain }, 'Codex');
    const btnInst = JSON.parse((await h.registry.call('create_instance', { fileId, componentId: btnMain, parentId: board }, 'Codex')).text.split('\n').slice(1).join('\n')).instance as string;
    await h.registry.call('rename_nodes', { fileId, updates: [{ nodeId: btnInst, name: 'Save CTA' }] }, 'Codex');
    const prettyOut = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board, format: 'shadcn' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    const prettyJsx = await readFile(join(prettyOut.path, 'board.jsx'), 'utf8');
    expect(prettyJsx.split('\n').length).toBeGreaterThan(3);
    expect(prettyJsx).toContain('{/* Save CTA (instance of Button) */}');
    const prettyManifest = JSON.parse(await readFile(join(prettyOut.path, 'manifest.json'), 'utf8'));
    expect(prettyManifest.nodes.find((n: { id: string }) => n.id === btnInst)).toMatchObject({ id: btnInst, instanceOf: btnMain, componentName: 'Button' });
    const prettyMd = await readFile(join(prettyOut.path, 'HANDOFF.md'), 'utf8');
    expect(prettyMd).toContain(`compare_url({nodeId: "${board}", url})`);

    // Roundtrip: import_tokens on shadcn globals.css -> export_handoff("shadcn" & "tailwind") + filtered get_tokens emits no cyclic var(--x).
    await h.registry.call('import_tokens', { fileId, css: ':root { --background: oklch(1 0 0); --radius: 0.5rem; } @theme inline { --color-background: var(--background); }' }, 'Codex');
    const rtShadcn = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board, format: 'shadcn' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    const rtShadcnJsx = await readFile(join(rtShadcn.path, 'board.jsx'), 'utf8');
    const rtShadcnCss = await readFile(join(rtShadcn.path, 'tokens.css'), 'utf8');
    // Tokens ship once in tokens.css; board.jsx only refers to them.
    expect(rtShadcnJsx).not.toContain('[--background:');
    expect(rtShadcnCss).toContain('--background: oklch(1 0 0);');
    expect(rtShadcnCss).not.toContain('--background: var(--background)');
    const rtTailwind = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeId: board, format: 'tailwind' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    const rtTailwindCss = await readFile(join(rtTailwind.path, 'tokens.css'), 'utf8');
    expect(rtTailwindCss).toContain('--color-background: oklch(1 0 0);');
    expect(rtTailwindCss).not.toContain('--color-background: var(--color-background)');
    const filtered = (await h.registry.call('get_tokens', { fileId, format: 'shadcn', namePattern: '--color-*' }, 'Codex')).text;
    expect(filtered).not.toContain('--background: var(--background)');

    // Batch export_handoff({nodeIds}) freezes multiple boards into one bundle with shared tokens.css, deduplicated assets, collision-safe board folders, and aggregated notes.
    const board2 = JSON.parse((await h.registry.call('create_artboard', { fileId, pageId: 'p1', name: 'Landing', styles: { width: '390px', height: '844px', backgroundColor: 'var(--background)' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    await h.registry.call('set_notes', { fileId, notes: [{ id: board2, note: 'Mobile sticky CTA at bottom.' }] }, 'Codex');
    const entry = await h.open.get(fileId), human = { kind: 'human' as const, id: 'local', name: 'You' };
    const sharedPhoto = await createAssets({ root: h.root }).ingestBytes(Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 7]), h.files.path(fileId));
    await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: board, nodes: [{ type: 'image', name: 'Hero', styles: [['width', '100px']], src: sharedPhoto.url }] } });
    await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: board2, nodes: [{ type: 'image', name: 'Hero mobile', styles: [['width', '100px']], src: sharedPhoto.url }] } });
    const batch = JSON.parse((await h.registry.call('export_handoff', { fileId, nodeIds: [board, board2, board], format: 'shadcn' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(batch.boards).toHaveLength(2);
    expect(batch.boards.map((b: { dir: string }) => b.dir)).toEqual(['boards/landing', 'boards/landing-2']);
    expect(batch.assets).toBe(1);
    expect(batch.files).toEqual(expect.arrayContaining(['HANDOFF.md', 'tokens.css', 'manifest.json', sharedPhoto.url, 'boards/landing/board.jsx', 'boards/landing/screenshot.png', 'boards/landing/manifest.json', 'boards/landing-2/board.jsx', 'boards/landing-2/screenshot.png', 'boards/landing-2/manifest.json']));
    const batchMd = await readFile(join(batch.path, 'HANDOFF.md'), 'utf8');
    expect(batchMd).toContain('| Board | Folder | Node ID | Size | Notes | Assets |');
    expect(batchMd).toContain('Use 150ms ease-out motion everywhere.');
    expect(batchMd).toContain('Mobile sticky CTA at bottom.');
    expect(batchMd).toContain('@shadcn/lint');
    expect(batchMd).toContain('compare_url({nodeId, url})');
    const batchManifest = JSON.parse(await readFile(join(batch.path, 'manifest.json'), 'utf8'));
    expect(batchManifest.batch).toBe(true);
    expect(batchManifest.assets).toHaveLength(1);
    expect(batchManifest.assets[0].usedBy).toHaveLength(2);
    await expect(h.registry.call('export_handoff', { fileId }, 'Codex')).rejects.toThrow('Provide either nodeId or nodeIds');
    await expect(h.registry.call('export_handoff', { fileId, nodeId: board, nodeIds: [board2] }, 'Codex')).rejects.toThrow('Provide either nodeId or nodeIds');
  } finally { h.turns.close(); await h.open.close(); }
});

test('Wave 4 MCP tools: brief, humanChanges diff, import_tokens, import_paper, migrate-paper guide, state screenshot & multi-width check', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Wave4' }, 'Codex');
    const fileId = 'Wave4.chort';
    const board = JSON.parse((await h.registry.call('create_artboard', { fileId, name: 'Main', styles: { width: '1440px', height: '900px' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    await h.registry.call('set_notes', { fileId, notes: [{ id: 'brief', note: 'Calm editorial finance app.' }] }, 'Codex');
    const entry = await h.open.get(fileId);
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    await entry.store.commit(human, crypto.randomUUID(), { name: 'renameNodes', args: { ids: [board], name: 'Hero Board' } });
    const read = async (args: Record<string, unknown>, sessionId?: string) => JSON.parse((await h.registry.call('get_basic_info', { fileId, ...args }, 'Codex', undefined, sessionId)).text.split('\n').slice(1).join('\n'));
    const info = await read({});
    // This agent wrote the brief and has read the file since, so it is not resent; a new session and a changed brief get it.
    expect(info.brief).toBeUndefined();
    expect(info.humanChanges?.summary).toContain('Hero Board');
    expect((await read({}, 'fresh')).brief).toBe('Calm editorial finance app.');
    expect((await read({ cursor: 'pages:0' }, 'fresh-page')).brief).toBeUndefined();
    await entry.store.commit(human, crypto.randomUUID(), { name: 'setBrief', args: { brief: 'Bold retail app.' } });
    const changed = await read({});
    expect(changed).toMatchObject({ brief: 'Bold retail app.', humanChanges: { briefChanged: true } });
    const imported = JSON.parse((await h.registry.call('import_tokens', { fileId, css: '@theme { --color-brand: #0F62FE; --radius-md: 8px; }' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(imported.imported).toBe(2);
    const paper = JSON.parse((await h.registry.call('import_paper', { fileId, content: '<div layer-name="Imported" style={{ width: "300px" }}><p>Hi</p></div>' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(paper.kind).toBe('jsx');
    expect(paper.createdCount).toBeGreaterThan(0);
    // Importing multiple top-level frames places every imported board without stacking on (0,0) or each other.
    h.stage.normalize.mockResolvedValueOnce({
      nodes: [
        { type: 'frame', name: 'P1', styles: [['width', '300px'], ['height', '200px']] },
        { type: 'frame', name: 'P2', styles: [['width', '300px'], ['height', '200px']] },
      ],
      ignoredStyles: {},
      warnings: [],
    });
    const multiPaper = JSON.parse((await h.registry.call('import_paper', { fileId, content: '<div style="width:300px">A</div><div style="width:300px">B</div>' }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(multiPaper.createdCount).toBe(2);
    const afterImport = (await h.open.get(fileId)).store.snapshot();
    const p1Node = Object.values(afterImport.nodes).find(n => n.name === 'P1');
    const p2Node = Object.values(afterImport.nodes).find(n => n.name === 'P2');
    expect(p1Node?.styles.find(([k]) => k === 'left')?.[1]).not.toBe(p2Node?.styles.find(([k]) => k === 'left')?.[1]);
    expect((await h.registry.call('get_guide', { topic: 'migrate-paper' }, 'Codex')).text).toContain('Paper');
    await h.registry.call('check_design', { fileId, nodeId: board, widths: [375, 1440] }, 'Codex');
    expect(h.stage.check).toHaveBeenCalledWith(board, undefined, [375, 1440]);
    await h.registry.call('get_screenshot', { fileId, nodeId: board, state: 'hover' }, 'Codex');
    expect(h.stage.capture).toHaveBeenCalledWith(board, 'webp', 1, expect.objectContaining({ state: 'hover' }));

    // Duplicating a top-level board places the copy without stacking at the original's coordinates.
    await h.registry.call('write_html', { fileId, targetNodeId: board, html: '<div><span>A</span><span>B</span></div>' }, 'Codex');
    const dup = JSON.parse((await h.registry.call('duplicate_nodes', { fileId, nodes: [{ id: board }] }, 'Codex')).text.split('\n').slice(1).join('\n')) as { roots: { from: string; to: string; name: string }[]; map: Record<string, string> };
    const copy = dup.map[board];
    expect(dup.roots).toEqual([{ from: board, to: copy, name: expect.any(String) }]);
    const snap = (await h.open.get(fileId)).store.snapshot();
    const pos = (id: string) => ({
      left: snap.nodes[id].styles.find(([k]) => k === 'left')?.[1] ?? '0px',
      top: snap.nodes[id].styles.find(([k]) => k === 'top')?.[1] ?? '0px',
    });
    expect(pos(copy)).not.toEqual(pos(board));
    expect(Object.keys(dup.map).length).toBeGreaterThan(1);
    for (const [from, to] of Object.entries(dup.map)) expect([snap.nodes[to].name, snap.nodes[to].parent === dup.map[snap.nodes[from].parent] || to === copy]).toEqual([snap.nodes[from].name, true]);

    // Canvas-level comments (page-anchored) surface with nodeId: null, pageId, and offset.
    const pageId = snap.nodes[board].parent;
    await entry.store.commit(human, crypto.randomUUID(), { name: 'addComment', args: { nodeId: pageId, offset: { x: -150, y: 90 }, author: human, text: 'Canvas pin', at: '2026-11-23T00:00:00.000Z' } });
    const listed = JSON.parse((await h.registry.call('list_comment_threads', { fileId, pageId }, 'Codex')).text.split('\n').slice(1).join('\n')) as { threads: { id: string; nodeId: string | null; pageId: string; offset?: { x: number; y: number } }[] };
    expect(listed.threads[0]).toMatchObject({ nodeId: null, pageId, offset: { x: -150, y: 90 } });
    const thread = JSON.parse((await h.registry.call('get_comment_thread', { fileId, commentThreadId: listed.threads[0].id }, 'Codex')).text.split('\n').slice(1).join('\n')) as { nodeId: string | null; pageId: string; offset: { x: number; y: number } };
    expect(thread).toMatchObject({ nodeId: null, pageId, offset: { x: -150, y: 90 } });
  } finally { h.turns.close(); await h.open.close(); }
});

test('write_html fetches images outside the document queue and last-seen diffs clear on unload', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Queue' }, 'Codex');
    const fileId = 'Queue.chort';
    const board = JSON.parse((await h.registry.call('create_artboard', { fileId, name: 'Board', styles: { width: '300px', height: '200px' } }, 'Codex')).text.split('\n').slice(1).join('\n')).created[0].id as string;
    let releaseIngest!: () => void;
    const ingestStarted = new Promise<void>(resolve => {
      vi.spyOn(h.assets, 'ingest').mockImplementationOnce(async () => {
        resolve();
        await new Promise<void>(r => { releaseIngest = r; });
        return { hash: 'a'.repeat(64), mime: 'image/png', url: `assets/${'a'.repeat(64)}.png`, path: '' };
      });
    });
    h.stage.normalize.mockResolvedValueOnce({
      nodes: [{ type: 'image', name: 'Hero', styles: [], src: 'https://slow.example/a.png' }],
      ignoredStyles: {},
      warnings: [],
    });
    const pendingWrite = h.registry.call('write_html', { fileId, targetNodeId: board, html: '<img src="https://slow.example/a.png" />' }, 'Codex');
    await ingestStarted;
    // While write_html is stalled fetching the image, a concurrent human commit must complete immediately.
    const entry = await h.open.get(fileId);
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const humanCommit = await entry.store.commit(human, crypto.randomUUID(), { name: 'renameNodes', args: { ids: [board], name: 'Board Live' } });
    expect(humanCommit.rev).toBeGreaterThan(0);
    releaseIngest();
    await pendingWrite;

    // Unloading the open document drops the WeakMap last-seen cache so reopening starts fresh.
    await h.open.unload(fileId);
    const reopened = await h.open.get(fileId);
    await reopened.store.commit(human, crypto.randomUUID(), { name: 'renameNodes', args: { ids: [board], name: 'Board Reopened' } });
    const info = JSON.parse((await h.registry.call('get_basic_info', { fileId }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(info.humanChanges).toBeUndefined();
  } finally { h.turns.close(); await h.open.close(); }
});


test('create_artboard keeps an explicit workflow group across rename without grouping regular boards', async () => {
  const h = await setup();
  try {
    await h.registry.call('open_file', { name: 'Workflow' }, 'Codex');
    const fileId = 'Workflow.chort', layoutSet = crypto.randomUUID();
    const add = (group?: string) => h.registry.call('create_artboard', { fileId, name: 'Test', styles: { width: '400px', height: '300px' }, layoutSet: group }, 'Codex');
    await add();
    await add(layoutSet);
    const { store } = await h.open.get(fileId);
    const [ordinary, grouped] = Object.values(store.snapshot().nodes);
    expect(ordinary.layoutSet).toBeUndefined();
    expect(grouped.layoutSet).toBe(layoutSet);
    await h.registry.call('rename_nodes', { fileId, updates: [{ nodeId: grouped.id, name: 'Revised' }] }, 'Codex');
    expect(store.snapshot().nodes[grouped.id]).toMatchObject({ name: 'Revised', layoutSet });
    await expect(add('bad group')).rejects.toThrow();
  } finally { h.turns.close(); await h.open.close(); }
});

test('mobile failures are rechecked before closing feedback, confined to the affected board and reviewer', async () => {
  const h = await setup();
  try {
    const fileId = 'Mobile.chort';
    const call = async (tool: string, args: object) => {
      const { text } = await h.registry.call(tool, {fileId,...args}, 'Codex', undefined, 'review');
      return JSON.parse(text.slice(text.indexOf('\n') + 1));
    };
    await h.registry.call('open_file',{name:'Mobile'},'Codex');
    const board = async () => (await call('create_artboard',{styles:{width:'720px',height:'480px'}})).created[0].id;
    const a = await board(), b = await board();
    const entry = await h.open.get(fileId);
    const human = {kind:'human' as const,id:'local',name:'You'};
    for (const nodeId of [a,b,'p1']) await entry.store.commit(human,crypto.randomUUID(),parseOperation('addComment',{nodeId,offset:{x:0,y:0},text:'Review'},human));
    const [one,two,page] = Object.keys(entry.store.snapshot().comments);
    const resolve = (...commentThreadIds: string[]) => call('set_comment_thread_status',{commentThreadIds,status:'resolved'});
    const fail = {issues:[{rule:'overflow' as const,nodeId:a,message:'[390px] content clipped',width:390}]};
    h.stage.check.mockResolvedValueOnce(fail);
    const checked = await call('check_design',{nodeId:a,widths:[390,720]});
    expect(checked.screenshots).toEqual([{tool:'get_screenshot',args:{fileId,nodeId:a,width:390}}]);
    await call('check_design',{nodeId:a,widths:[720]});
    h.stage.check.mockResolvedValueOnce(fail).mockResolvedValueOnce(fail);
    await expect(resolve(one,two)).rejects.toThrow(/390px/);
    expect(entry.store.snapshot().comments[two].status).toBe('open');
    await resolve(two);
    await expect(resolve(page)).rejects.toThrow(/390px/);
    expect(h.stage.check).toHaveBeenLastCalledWith(a,undefined,[390]);
    await resolve(one,page);
    expect(entry.store.snapshot().comments[page].status).toBe('resolved');
  } finally { h.turns.close(); await h.open.close(); }
});

test('read shortcuts preserve strictness, and guides can be loaded by section or in full', async () => {
  const h = await setup();
  try {
    const call = (tool:string,args:object) => h.registry.call(tool,args,'Codex');
    await call('open_file',{name:'Read'});
    const created = await call('create_artboard',{styles:{width:'720px',height:'480px'}});
    const nodeId = JSON.parse(created.text.split('\n').slice(1).join('\n')).created[0].id;
    for (const [tool,short,normal] of [
      ['get_computed_styles',{nodeId},{nodeIds:[nodeId]}],
      ['get_font_family_info',{family:'Inter'},{familyNames:['Inter']}],
      ['get_screenshot',{nodeId,maxEdge:450},{nodeId,maxLongEdge:450}],
      ['find_nodes',{text:'Red*'},{textValue:'Red*'}],
    ] as const) {
      expect((await call(tool,short)).text).toEqual((await call(tool,normal)).text);
      await expect(call(tool,{...short,...normal})).rejects.toThrow(/unknown key/);
    }
    const guide = (section?:string) => call('get_guide',{topic:'guide',section}).then(r=>r.text);
    const full = await guide('all'), intro = await guide();
    expect(intro.length).toBeLessThan(full.length / 2);
    expect(intro).toContain('code_project');
    expect(intro).toContain('Components');
    expect(full).toContain(await guide('Components'));
    await expect(guide('invalid')).rejects.toThrow(/Components/);
  } finally { h.turns.close(); await h.open.close(); }
});

const local = { kind: 'human' as const, id: 'local', name: 'You' };
const bodyOf = (result: { text: string }) => JSON.parse(result.text.slice(result.text.indexOf('\n') + 1));
// Board (glass-ribbon shader) > Title text, Mark svg.
async function motionFile() {
  const h = await setup(), fileId = 'Motion.chort';
  await h.registry.call('open_file', { name: 'Motion' }, 'Codex');
  const entry = await h.open.get(fileId), page = Object.keys(entry.store.snapshot().pages)[0];
  const human = (name: string, args: unknown) => entry.store.commit(local, 'human', parseOperation(name, args, local));
  const [board, title, mark] = (await human('insertNodes', { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [], shader: defaultLayer('glass-ribbon'), children: [
    { type: 'text', name: 'Title', styles: [], text: 'Hi' }, { type: 'svg', name: 'Mark', styles: [], svg: '<svg/>' },
  ] }] })).created;
  const call = (name: string, args: Record<string, unknown>) => h.registry.call(name, { fileId, ...args }, 'Codex');
  const motion = (nodeId: string, ...moves: unknown[]) => call('set_motion', { nodeIds: [nodeId], motion: moves });
  return { h, entry, page, board, title, mark, human, call, motion, node: (id: string) => entry.store.snapshot().nodes[id], close: async () => { h.turns.close(); await h.open.close(); } };
}

describe('set_motion', () => {
  test('sets and clears moves, and reports the length of the board', async () => {
    const t = await motionFile();
    try {
      expect(bodyOf(await t.motion(t.board, { effect: 'control', control: 'twist', from: 0, start: 1, duration: 2 })).boards).toEqual([{ nodeId: t.board, seconds: 3 }]);
      expect(t.node(t.board).motion).toEqual([{ effect: 'control', control: 'twist', from: 0, start: 1, duration: 2, ease: 'out' }]);
      expect(bodyOf(await t.motion(t.title, { effect: 'fade', start: 58.8, duration: 1.2 })).boards).toEqual([{ nodeId: t.board, seconds: 60 }]);
      expect(bodyOf(await t.call('set_motion', { nodeIds: [t.board, t.title], motion: null })).boards).toEqual([{ nodeId: t.board, seconds: 0 }]);
      expect(t.node(t.board).motion).toBeUndefined();
    } finally { await t.close(); }
  });

  test('refuses moves the layer cannot play and writes nothing', async () => {
    const t = await motionFile();
    try {
      const rev = t.entry.store.rev, twist = { effect: 'control', control: 'twist', from: 0 };
      await expect(t.motion(t.title, twist)).rejects.toThrow(/control does not work on/);
      await expect(t.motion(t.board, { ...twist, control: 'nope' })).rejects.toThrow(/no numeric shader control "nope"\. Use one of: twist/);
      await expect(t.motion(t.board, { ...twist, from: 999 })).rejects.toThrow(/needs from, between/);
      await expect(t.motion(t.title, { effect: 'draw' })).rejects.toThrow(/draw needs an svg/);
      await expect(t.motion(t.title, { effect: 'fade', control: 'twist', from: 0 })).rejects.toThrow(/only go with effect "control"/);
      await expect(t.motion(t.title, { effect: 'fade', start: 59, duration: 5 })).rejects.toThrow(/must end within 60 seconds/);
      expect(t.entry.store.rev).toBe(rev);
      await t.human('setShader', { ids: [t.board], shader: null });
      await expect(t.motion(t.board, twist)).rejects.toThrow(/Give it a shader with set_shader first/);
      await expect(t.call('set_motion', { nodeIds: [t.title], motion: [{ effect: 'fade' }], expectedRev: rev - 1 })).rejects.toThrow(/revision conflict/);
      expect(t.node(t.title).motion).toBeUndefined();
    } finally { await t.close(); }
  });

  test('checks the control again when a shader is cleared ahead of it in the queue', async () => {
    const t = await motionFile();
    try {
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      t.h.stage.apply.mockImplementationOnce(() => held);
      const cleared = t.human('setShader', { ids: [t.board], shader: null });
      const queued = vi.spyOn(t.entry.store, 'commit');
      const moved = t.motion(t.board, { effect: 'control', control: 'twist', from: 0 });
      const refused = expect(moved).rejects.toThrow(/no numeric shader control "twist"/);
      await vi.waitFor(() => expect(queued).toHaveBeenCalled());
      expect(t.node(t.board).shader).toBeDefined();
      release();
      await cleared; await refused;
      expect(t.node(t.board).motion).toBeUndefined();
    } finally { await t.close(); }
  });

  test('answers for its own commit when the layer is deleted right after it', async () => {
    const t = await motionFile();
    try {
      const commit = t.entry.store.commit;
      vi.spyOn(t.entry.store, 'commit').mockImplementationOnce(async (...args) => {
        const made = await commit(...args);
        await commit(local, 'human', { name: 'removeNodes', args: { ids: [t.title] } });
        return made;
      });
      expect(bodyOf(await t.motion(t.title, { effect: 'fade', duration: 2 })).boards).toEqual([{ nodeId: t.board, seconds: 2 }]);
      expect(t.node(t.title)).toBeUndefined();
    } finally { await t.close(); }
  });
});

describe('video export', () => {
  const exported = async (root: string) => (await readdir(root, { recursive: true })).filter(name => /\.(mp4|webm|tmp)$/.test(name));

  test('writes each video before the next one renders, and takes them back on a failure', async () => {
    const t = await motionFile();
    try {
      const onDisk: number[] = [];
      t.h.stage.record.mockImplementation(async (_id: string, format: string) => { onDisk.push((await exported(t.h.root)).length); return { bytes: Uint8Array.from([1, 2, 3, 4, 5]), mime: `video/${format}` }; });
      const nodes = { [t.board]: [{ format: 'mp4' }, { format: 'webm' }, { format: 'mp4' }] };
      const files = bodyOf(await t.call('export', { nodes }));
      expect(onDisk).toEqual([0, 1, 2]);
      expect(files).toEqual(['mp4', 'webm', 'mp4'].map(format => ({ nodeId: t.board, path: expect.stringMatching(new RegExp(`\\.${format}$`)), mime: `video/${format}`, bytes: 5 })));
      expect([...await readFile(files[2].path)]).toEqual([1, 2, 3, 4, 5]);
      t.h.stage.record.mockImplementationOnce(async () => ({ bytes: Uint8Array.from([1]), mime: 'video/mp4' })).mockImplementationOnce(async () => { expect(await exported(t.h.root)).toHaveLength(4); throw Error('render failed'); });
      await expect(t.call('export', { nodes })).rejects.toThrow('render failed');
      expect(await exported(t.h.root)).toHaveLength(3);
    } finally { await t.close(); }
  });

  test('gives saved rows the long limit and lasts as long as the motion', async () => {
    const t = await motionFile(), timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      await t.motion(t.title, { effect: 'fade', start: 1, duration: 1.2 });
      await t.human('setExports', { id: t.board, exports: [{ format: 'mp4', scale: '1x' }] });
      for (const nodes of ['nodes-with-exports-only', { [t.board]: [] }]) {
        timeout.mockClear();
        await t.call('export', { pageId: t.page, nodes });
        expect(timeout).toHaveBeenCalledWith(300_000);
        expect(t.h.stage.record).toHaveBeenLastCalledWith(t.board, 'mp4', 1, 3);
      }
      timeout.mockClear();
      await t.call('export', { nodes: { [t.board]: [{ format: 'png' }] } });
      expect(timeout).toHaveBeenCalledWith(60_000);
    } finally { timeout.mockRestore(); await t.close(); }
  });
});

test('published() memoizes JSON schema generation across repeated MCP registrations and requests', () => {
  type JsonSchemaOut = { type: string; properties: { name: { type: string }; target: { type: string; const: string } } };
  type StandardWrapped = { '~standard': { jsonSchema: { input: (options: unknown) => JsonSchemaOut } } };
  const inputSpy = vi.fn((options: unknown) => ({
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object',
    additionalProperties: false,
    properties: {
      name: { type: 'string', minLength: 1, maxLength: 100 },
      target: { type: 'string', const: (options as { target?: string; nested?: { v?: string } })?.nested?.v ?? (options as { target?: string })?.target ?? 'default' },
    },
  }));
  const fakeSchema = {
    '~standard': {
      version: 1,
      vendor: 'test',
      jsonSchema: { input: inputSpy },
    },
  };
  const firstWrap = published(fakeSchema) as unknown as StandardWrapped;
  const secondWrap = published(fakeSchema) as unknown as StandardWrapped;
  const out1 = firstWrap['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
  const out2 = secondWrap['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
  expect(out2).toBe(out1);
  expect(inputSpy).toHaveBeenCalledTimes(1);
  expect(out1).toEqual({
    type: 'object',
    properties: {
      name: { type: 'string' },
      target: { type: 'string', const: 'draft-2020-12' },
    },
  });
  const outDraft7 = secondWrap['~standard'].jsonSchema.input({ target: 'draft-07' });
  expect(inputSpy).toHaveBeenCalledTimes(2);
  expect(outDraft7.properties.target.const).toBe('draft-07');
  // Nested object options bypass cache instead of colliding on top-level key serialization.
  const nestedA = secondWrap['~standard'].jsonSchema.input({ nested: { v: 'a' } });
  const nestedB = secondWrap['~standard'].jsonSchema.input({ nested: { v: 'b' } });
  expect(nestedA.properties.target.const).toBe('a');
  expect(nestedB.properties.target.const).toBe('b');
  expect(inputSpy).toHaveBeenCalledTimes(4);
});
