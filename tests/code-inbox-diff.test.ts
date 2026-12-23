import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { createApi } from '../src/core/api.ts';
import { createEvents } from '../src/core/events.ts';
import { diffPortJsx, updateOrigin } from '../src/core/code/promote.ts';
import { createServer, type AddressInfo } from 'node:net';

async function freeCodePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

const line = (id: string, name: string, style: Record<string, string>, text?: string) =>
  `<div data-node-id="${id}" data-name=${JSON.stringify(name)} style={${JSON.stringify(style)}}${text === undefined ? ' />' : `>{${JSON.stringify(text)}}</div>`}`;

it('diffs Canvas port snapshots by node id: text first, then changed, added and removed styles', () => {
  const before = [line('a', 'Hero', { color: 'red', width: '10px' }), line('b', 'Title', {}, 'Ship faster')].join('\n');
  expect(diffPortJsx(before, before)).toEqual([]);
  const after = [line('a', 'Hero', { color: 'blue', 'font-size': '14px' }), line('b', 'Title', {}, 'Ship }} now'), line('c', 'New', { color: 'red' })].join('\n');
  expect(diffPortJsx(before, after)).toEqual([
    { nodeId: 'b', name: 'Title', prop: 'text', from: 'Ship faster', to: 'Ship }} now' },
    { nodeId: 'a', name: 'Hero', prop: 'color', from: 'red', to: 'blue' },
    { nodeId: 'a', name: 'Hero', prop: 'font-size', from: '', to: '14px' },
    { nodeId: 'a', name: 'Hero', prop: 'width', from: '10px', to: '' },
    { nodeId: 'c', name: 'New', prop: 'layer', from: '', to: 'New (c)' },
  ]);
  expect(diffPortJsx(after, before)).toContainEqual({ nodeId: 'c', name: 'New', prop: 'layer', from: 'New (c)', to: '' });
  const wide = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`--v${i}`, String(i)]));
  expect(diffPortJsx(line('a', 'A', {}), line('a', 'A', wide))).toHaveLength(40);
  const withNote = (note: string, style: Record<string, string>) =>
    `<div data-node-id="n1" data-layer=${`{${JSON.stringify({ type: 'frame', note })}}`} data-name="Card" style={${JSON.stringify(style)}} />`;
  expect(diffPortJsx(
    withNote('Remove style={{}} } data-name="fake" here', { color: 'red', width: '100px' }),
    withNote('Remove style={{}} } data-name="fake" here', { color: 'blue', width: '100px' }),
  )).toEqual([{ nodeId: 'n1', name: 'Card', prop: 'color', from: 'red', to: 'blue' }]);
});

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-inbox-test-')));
  app = await createApplication({ workspace: root, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

it('freezes one measured revision in editor, MCP and Code, and publishes a complete refresh or none', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('Fit')).file;
  const { store } = await app.open.get(canvas);
  await store.commit(human, 'seed', { name: 'setTokens', args: { set: { '--ink': '#123456' } } });
  const nodeId = (await store.commit(human, 'seed', { name: 'insertNodes', args: { parent: 'p1', nodes: [{
    type: 'frame', name: 'Hero', styles: [['width', '640px'], ['height', 'fit-content'], ['background', 'var(--ink)']],
    children: [{ type: 'frame', name: 'Content', styles: [['height', '1120px']] }],
  }] } })).created[0];
  const size = { width: 640, height: 1120 }, rev = store.rev;
  const editor = (await app.api('export.handoff', { file: canvas, nodeId })).body as { path: string };
  const mcp = JSON.parse((await app.registry.call('export_handoff', { fileId: canvas, nodeId }, 'Codex')).text.split('\n').slice(1).join('\n'));
  const { file, items: [{ id }] } = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [nodeId] })).body as { file: string; items: { id: string }[] };
  const dir = join(root, file), packets = join(dir, '.chort-port'), original = join(packets, id);
  const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
  const manifestPath = join(dir, 'chort.json');
  expect((await json(manifestPath)).boards[0].viewports[0]).toEqual(size);
  for (const path of [editor.path, mcp.path, original]) {
    const png = await readFile(join(path, 'screenshot.png'));
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([640, 1120]);
    expect(await json(join(path, 'manifest.json'))).toMatchObject({ rev, [path === original ? 'size' : 'root']: size });
  }
  const deps = { files: app.files, open: app.open, state: app.state, assets: app.assets, template: join(process.cwd(), 'templates/code') };
  const args = { file, id, action: 'refresh' as const };
  await store.commit(human, 'remove', { name: 'setTokens', args: { remove: ['--ink'] } });
  const frozen = store.rev;
  const next = await updateOrigin({ ...deps, captureDoc: async () => {
    await store.commit(human, 'late', { name: 'setNote', args: { id: nodeId, note: 'After capture' } });
    throw Error('no renderer');
  } }, args);
  expect(next.origin!.rev).toBe(frozen);
  const current = join(packets, next.origin!.portId!);
  expect(await readdir(original)).toEqual(expect.arrayContaining(['screenshot.png', 'tokens.incoming.css']));
  expect((await readdir(current)).sort()).toEqual(['PORT.md', 'board.jsx', 'manifest.json', 'nodes.jsx']);
  expect(await json(join(current, 'manifest.json'))).toMatchObject({ rev: frozen, notes: [], tokens: {}, warnings: [expect.stringContaining('no renderer')] });
  expect((await json(manifestPath)).boards[0].origin).toEqual(next.origin);
  const existing = await readdir(packets);
  await expect(updateOrigin({ ...deps, captureDoc: async () => {
    await writeFile(manifestPath, (await readFile(manifestPath, 'utf8')) + '\n');
    throw Error('no renderer');
  } }, args)).rejects.toThrow('Manifest changed');
  expect(await readdir(packets)).toEqual(existing);
  expect((await json(manifestPath)).boards[0].origin).toEqual(next.origin);
}, 30000);

it('pages through structural edits and theme changes, including same-named layers', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('Structure')).file;
  const { store } = await app.open.get(canvas);
  const nodeId = (await store.commit(human, 'seed', { name: 'insertNodes', args: { parent: 'p1', nodes: [{
    type: 'frame', name: 'Panel', styles: [['width', '500px'], ['height', '300px']],
  }] } })).created[0];
  const { file, items: [{ id }] } = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [nodeId] })).body as { file: string; items: { id: string }[] };
  await store.commit(human, 'change', { name: 'batch', args: { operations: [
    { name: 'setTokens', args: { set: { '--ink': 'black' }, themes: { dark: { '--ink': 'white' } } } },
    { name: 'setTheme', args: { ids: [nodeId], theme: 'dark' } },
    { name: 'insertNodes', args: { parent: nodeId, nodes: Array.from({ length: 26 }, () => ({ type: 'frame' as const, name: 'Row', styles: [] })) } },
  ] } });
  const diff = async (offset: number) => (await app.api('code/origin', { file, id, action: 'diff', offset })).body as { review: string; changes: unknown[] };
  const first = await diff(0);
  expect(first).toMatchObject({ total: 29, nextOffset: 25 });
  expect(first.changes).toHaveLength(25);
  expect(await diff(25)).toMatchObject({ total: 29, offset: 25, changes: { length: 4 } });
  const changes = Array.from({ length: 29 }, (_, i) => i);
  expect((await app.api('code/origin', { file, id, action: 'request', changes, review: first.review })).body).toMatchObject({ created: 29, skipped: 0 });
  const comments = (await app.api('code/comments', { file })).body as { edit: { prop: string; to: string } }[];
  expect(comments.map(c => c.edit)).toContainEqual({ prop: 'theme dark --ink', from: '', to: 'white' });
  expect(comments.map(c => c.edit)).toContainEqual({ prop: 'theme', from: '', to: 'dark' });
  expect(new Set(comments.filter(c => c.edit.prop === 'layer').map(c => c.edit.to)).size).toBe(26);
}, 30000);

it('reviews 26 Canvas changes read-only, requests only picked ones once, and replaces the reference without touching source', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('Concepts')).file;
  const entry = await app.open.get(canvas);
  await entry.store.commit(human, 'seed', { name: 'insertNodes', args: { parent: 'p1', nodes: [{
    type: 'frame', name: 'Hero', styles: [['width', '640px'], ['height', '400px'], ['background-color', '#ffffff']],
    children: [{ type: 'text', name: 'Title', styles: [['color', '#111111']], text: 'Ship faster' }],
  }] } });
  const nodes = Object.values(entry.store.snapshot().nodes);
  const hero = nodes.find(n => n.name === 'Hero')!, title = nodes.find(n => n.name === 'Title')!;
  const promoted = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [hero.id], name: 'Inbox' })).body as { file: string; items: { id: string; module: string }[] };
  const boardId = promoted.items[0].id, dir = join(root, promoted.file);

  // 2 tweaks + 24 new layers = 26 changes, two pages.
  await entry.store.commit(human, 'tweak', { name: 'batch', args: { operations: [
    { name: 'setStyles', args: { ids: [hero.id], set: [['background-color', '#000000']] } },
    { name: 'setText', args: { id: title.id, text: 'Ship today' } },
    { name: 'insertNodes', args: { parent: hero.id, nodes: Array.from({ length: 24 }, () => ({ type: 'frame' as const, name: 'Row', styles: [] })) } },
  ] } });
  const manifestPath = join(dir, 'chort.json');
  const manifestBefore = await readFile(manifestPath, 'utf8');
  const module = join(dir, JSON.parse(manifestBefore).boards[0].module);
  const sourceBefore = await readFile(module, 'utf8');
  const emitComment = vi.fn();
  const deps = { files: app.files, open: app.open, state: app.state, assets: app.assets, template: join(process.cwd(), 'templates/code'), emitComment };
  const review = async (offset = 0) => await updateOrigin(deps, { file: promoted.file, id: boardId, action: 'diff', offset });
  const threads = async () => (await app.api('code/comments', { file: promoted.file })).body as { id: string; status: string; edit?: unknown; messages: { text: string }[] }[];

  const page1 = await review(0), page2 = await review(25);
  expect(page1).toMatchObject({ total: 26, offset: 0, nextOffset: 25, next: expect.stringContaining('--request') });
  expect(page1.changes!.slice(0, 2)).toEqual([
    { index: 0, nodeId: title.id, name: 'Title', prop: 'text', from: 'Ship faster', to: 'Ship today', requested: false },
    { index: 1, nodeId: hero.id, name: 'Hero', prop: 'background-color', from: '#ffffff', to: '#000000', requested: false },
  ]);
  expect(page2).toMatchObject({ total: 26, offset: 25, review: page1.review, changes: [{ index: 25 }] });
  expect(page2.nextOffset).toBeUndefined();
  expect(await threads()).toEqual([]);
  expect(emitComment).not.toHaveBeenCalled();

  // The same two, sent concurrently and then again (with a duplicate index), leave exactly two open threads.
  const request = () => updateOrigin(deps, { file: promoted.file, id: boardId, action: 'request', changes: [1, 0, 1], review: page1.review });
  const [a, b] = await Promise.all([request(), request()]);
  expect(a.created! + b.created!).toBe(2);
  expect(await request()).toMatchObject({ created: 0, skipped: 2 });
  const open = await threads();
  expect(open.map(t => ({ status: t.status, edit: t.edit }))).toEqual([
    { status: 'open', edit: { prop: 'text', from: 'Ship faster', to: 'Ship today' } },
    { status: 'open', edit: { prop: 'background-color', from: '#ffffff', to: '#000000' } },
  ]);
  expect(open[0].messages[0].text).toBe('Canvas tweak on "Title": text changed from Ship faster to Ship today');
  expect(emitComment).toHaveBeenCalledTimes(2);
  expect(emitComment).toHaveBeenCalledWith(expect.objectContaining({ file: promoted.file, boardId, source: expect.stringContaining(':1:1'), edit: { prop: 'text', from: 'Ship faster', to: 'Ship today' } }));
  const { task } = await request();
  for (const part of [`board "Hero"`, promoted.file, JSON.parse(manifestBefore).boards[0].module, canvas, `rev ${entry.store.rev}`, 'reference stays at rev', open[0].id, open[1].id]) expect(task).toContain(part);
  expect((await review()).changes!.slice(0, 3).map(c => c.requested)).toEqual([true, true, false]);

  // A newer draft revision requires a fresh review even when its visible diff is identical.
  await entry.store.commit(human, 'edit', { name: 'setText', args: { id: title.id, text: 'New headline' } });
  await entry.store.commit(human, 'restore', { name: 'setText', args: { id: title.id, text: 'Ship today' } });
  expect((await review()).review).not.toBe(page1.review);
  await expect(request()).rejects.toThrow('changed since this review');

  // A stale review or an index outside it posts nothing.
  await entry.store.commit(human, 'late', { name: 'setText', args: { id: title.id, text: 'Ship tomorrow' } });
  await expect(updateOrigin(deps, { file: promoted.file, id: boardId, action: 'request', changes: [2], review: page1.review })).rejects.toThrow('changed since this review');
  await expect(updateOrigin(deps, { file: promoted.file, id: boardId, action: 'request', changes: [99], review: (await review()).review })).rejects.toThrow('No change 99');
  expect(await threads()).toHaveLength(2);
  expect(await readFile(manifestPath, 'utf8')).toBe(manifestBefore);

  // Replacing the reference moves the baseline only.
  await updateOrigin(deps, { file: promoted.file, id: boardId, action: 'refresh' });
  expect(await readFile(module, 'utf8')).toBe(sourceBefore);
  expect(await review()).toMatchObject({ total: 0, changes: [] });
  expect(await updateOrigin(deps, { file: promoted.file, id: boardId, action: 'status' })).toMatchObject({ origin: { nodeId: hero.id, rev: entry.store.rev } });

  await rm(join(dir, '.chort-port', JSON.parse(await readFile(manifestPath, 'utf8')).boards[0].origin.portId, 'nodes.jsx'));
  await expect(review()).rejects.toThrow('--refresh');
}, 30000);

it('wakes chort wait on Code comments with source/edit, on picks only when asked, and attaches a best-effort screenshot', async () => {
  const events = createEvents();
  const capture = vi.fn(async (_args: unknown) => ({ path: '/tmp/shot.webp', mime: 'image/webp' }));
  const api = createApi({ root: '/tmp', port: 0, events, code: { call: (action: string, args: unknown) => action === 'capture' ? capture(args) : Promise.resolve([]) } as never,
    files: { resolveFileId: async (file: string) => file } as never, open: {} as never, agents: {} as never, assets: {} as never });
  const file = 'Draft.chort-code', at = new Date().toISOString();
  const edit = { prop: 'color', from: 'red', to: 'blue' };
  const later = (fn: () => void) => setTimeout(fn, 20); // wait subscribes after resolving the file id
  const comment = api('wait', { file, timeoutMs: 2000 });
  later(() => events.emit('codeComment', { file, kind: 'comment', threadId: 't1', boardId: 'home', text: 'hi', at, source: 'boards/home.board.tsx:1:1', fileHash: 'abc', edit }));
  expect((await comment).body).toEqual({ timedOut: false, event: 'comment', file, threadId: 't1', boardId: 'home', text: 'hi', at, source: 'boards/home.board.tsx:1:1', fileHash: 'abc', edit });

  const ignored = api('wait', { file, timeoutMs: 100 });
  later(() => events.emit('codeSelection', { file, boardId: 'home', source: 'boards/home.board.tsx:3:5', at }));
  expect((await ignored).body).toEqual({ timedOut: true });

  const rect = { x: 10, y: 50, width: 100, height: 40 };
  const pick = api('wait', { file, includePick: true, screenshot: true, timeoutMs: 2000 });
  later(() => events.emit('codeSelection', { file, boardId: 'home', source: 'boards/home.board.tsx:3:5', rect, at }));
  expect((await pick).body).toEqual({ timedOut: false, event: 'selection', file, boardId: 'home', source: 'boards/home.board.tsx:3:5', rect, at, screenshot: { path: '/tmp/shot.webp', mime: 'image/webp' } });
  expect(capture).toHaveBeenCalledWith({ file, boardId: 'home', format: 'webp', clip: { x: 0, y: 26, width: 148, height: 88 } });

  capture.mockRejectedValueOnce(Error('no chrome'));
  const failed = api('wait', { file, screenshot: true, timeoutMs: 2000 });
  later(() => events.emit('codeComment', { file, kind: 'reply', threadId: 't1', boardId: 'home', text: 'more', at }));
  expect((await failed).body).toEqual({ timedOut: false, event: 'reply', file, threadId: 't1', boardId: 'home', text: 'more', at });
});
