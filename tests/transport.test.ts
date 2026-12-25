import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import type { AddressInfo } from 'node:net';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createApi } from '../src/core/api.ts';
import { createHttp, guard } from '../src/core/http.ts';
import { createSocket } from '../src/core/socket.ts';
import { createFocus } from '../src/core/focus.ts';
import { createImporter } from '../src/core/import.ts';
import { createAssets } from '../src/core/assets.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Doc } from '../src/shared/types.ts';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-transport-')); dirs.push(root);
  const events = createEvents(); const state = createWorkspaceState(root); await state.load();
  let open: ReturnType<typeof createOpenDocuments>;
  const files = createFiles({ root, events, state, flush: file => open.flush(file), exclusive: (file, fn) => open.exclusive(file, fn), rekey: (from, to) => open.move(from, to) });
  open = createOpenDocuments({ files, state, events });
  const turns = createTurns({ events }); const agents = createAgents({ events, state });
  let api = createApi({ root, port: 0, files, open, agents });
  const server = await createHttp({ port: 0, api: (method, args) => api(method, args) });
  const port = (server.address() as AddressInfo).port;
  api = createApi({ root, port, files, open, agents });
  const focus = createFocus();
  const socket = createSocket({ server, open, events, turns, focus, guard: headers => guard({ headers }, port) });
  const base = `http://127.0.0.1:${port}`;
  const post = async (method: string, body: unknown) => fetch(`${base}/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const close = async () => { await socket.close(); await open.close(); turns.close(); await new Promise<void>(resolve => server.close(() => resolve())); };
  return { root, files, open, focus, post, base, port, close };
}
async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return ws;
}
function next(ws: WebSocket, type: string): Promise<any> {
  return new Promise(resolve => { const receive = (bytes: Buffer) => { const value = JSON.parse(bytes.toString()); if (value.type === type) { ws.off('message', receive); resolve(value); } }; ws.on('message', receive); });
}

describe('workspace transports', () => {
  it('serves production PNG assets with their image content type', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-static-')); dirs.push(root);
    const bytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    await mkdir(join(root, 'dist', 'assets'), { recursive: true });
    await writeFile(join(root, 'dist', 'assets', 'favicon.png'), bytes);
    const server = await createHttp({ port: 0, root });
    try {
      const port = (server.address() as AddressInfo).port;
      const response = await fetch(`http://127.0.0.1:${port}/assets/favicon.png`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('image/png');
      expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('marks thumbnail bytes same-site so other sites cannot probe which files exist (CORE-3)', async () => {
    const server = await createHttp({ port: 0, thumb: async () => ({ bytes: Uint8Array.from([1]), mime: 'image/webp' }) });
    try {
      const port = (server.address() as AddressInfo).port;
      for (const query of ['file=A.chort', 'file=Missing.chort&board=x']) {
        const response = await fetch(`http://127.0.0.1:${port}/api/thumb?${query}`);
        expect(response.headers.get('cross-origin-resource-policy')).toBe('same-site');
        await response.arrayBuffer();
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
  it('replays authoritative save failures on reconnect, including resolved closed files', async () => {
    const app = await setup();
    const file = (await app.files.create('Unsaved')).file;
    const entry = await app.open.get(file);
    const path = join(app.files.path(file), 'doc.json');
    const original = await readFile(path, 'utf8');
    entry.disk.schedule({ ...entry.store.snapshot(), nextId: entry.store.snapshot().nextId + 1 });
    await writeFile(path, original.replace('"nextId":', '"external": true, "nextId":'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const statuses = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
      const first = new Promise<any>(resolve => ws.on('message', bytes => { const message = JSON.parse(bytes.toString()); if (message.type === 'saveErrors') resolve(message.list); }));
      await new Promise<void>(resolve => ws.once('open', resolve));
      const list = await first;
      ws.close();
      return list;
    };
    try {
      await expect(app.open.flush(file)).rejects.toThrow('External edit conflicts');
      expect(await statuses()).toEqual([{ file, state: { message: 'External edit conflicts with an unsaved commit', conflict: true } }]);
      await writeFile(path, original);
      await app.open.retrySave(file);
      expect(await statuses()).toEqual([]);
    } finally { spy.mockRestore(); await writeFile(path, original); await app.close(); }
  });

  it('keeps editor selection only while its socket is connected', async () => {
    const app = await setup();
    const file = (await app.files.create('Selected')).file;
    const ws = await connect(app.port);
    try {
      ws.send(JSON.stringify({ type: 'select', file, ids: ['n2'] }));
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(app.focus.getSelection(file)).toEqual(['n2']);
      await new Promise<void>(resolve => { ws.once('close', resolve); ws.close(); });
      await vi.waitFor(() => expect(app.focus.getSelection(file)).toEqual([]));
    } finally { ws.terminate(); await app.close(); }
  });
  it('guards JSON API and keeps create, rename, duplicate, archive and unarchive on disk', async () => {
    const app = await setup();
    try {
      expect((await app.post('files.create', { name: 'Recipe cards' })).status).toBe(200);
      const list = await (await app.post('files.list', {})).json() as { file: string }[];
      expect(list.map(item => item.file)).toEqual(['Recipe cards.chort']);
      expect((await fetch(`${app.base}/api/files.list`, { method: 'POST', headers: { 'content-type': 'application/jsonp' }, body: '{}' })).status).toBe(403);
      expect((await fetch(`${app.base}/api/files.list`, { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.test' }, body: '{}' })).status).toBe(403);
      expect((await app.post('files.rename', { file: 'Recipe cards.chort', name: '../escape' })).status).toBe(400);
      const loaded = await app.open.get('Recipe cards.chort');
      await loaded.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'addPage', args: { name: 'Pending page' } });
      const renamed = await (await app.post('files.rename', { file: 'Recipe cards.chort', name: 'Recipes' })).json() as { file: string };
      expect(renamed.file).toBe('Recipes.chort');
      expect(await readFile(join(app.root, renamed.file, 'doc.json'), 'utf8')).toContain('Pending page');
      const sameStore = await app.open.get(renamed.file);
      expect(sameStore.store).toBe(loaded.store);
      await sameStore.store.undo();
      expect(Object.keys(sameStore.store.snapshot().pages)).toHaveLength(1);
      const duplicated = await (await app.post('files.duplicate', { file: renamed.file })).json() as { file: string };
      expect(duplicated.file).toBe('Recipes copy.chort');
      const archived = await (await app.post('files.archive', { file: renamed.file, archived: true })).json() as { file: string };
      expect(archived.file).toBe('archive/Recipes.chort');
      const restored = await (await app.post('files.archive', { file: archived.file, archived: false })).json() as { file: string };
      expect(restored.file).toBe('Recipes.chort');
      expect(await readFile(join(app.root, restored.file, 'doc.json'), 'utf8')).toContain('Page 1');
    } finally { await app.close(); }
  });

  it('creates folders and moves files through the manual API', async () => {
    const app = await setup();
    try {
      const created = await (await app.post('folders.create', { name: 'Work' })).json() as { id: string };
      const nested = await (await app.post('folders.create', { name: 'Drafts', parent: created.id })).json() as { id: string; parentId: string };
      expect(nested).toMatchObject({ id: 'Work/Drafts', parentId: 'Work' });
      const empty = await (await app.post('folders.create', { name: 'Moodboards' })).json() as { id: string };
      const listedFolders = await (await app.post('folders.list', {})).json() as { id: string; parentId: string | null }[];
      expect(listedFolders.map(folder => ({ id: folder.id, parentId: folder.parentId }))).toEqual([
        { id: empty.id, parentId: null },
        { id: 'Work', parentId: null },
        { id: 'Work/Drafts', parentId: 'Work' },
      ]);
      await app.post('files.create', { name: 'Sketch' });
      const moved = await (await app.post('files.move', { file: 'Sketch.chort', parent: nested.id })).json() as { file: string; parent: string };
      expect(moved).toMatchObject({ file: 'Work/Drafts/Sketch.chort', parent: 'Work/Drafts' });
      expect(await readFile(join(app.root, moved.file, 'doc.json'), 'utf8')).toContain('Page 1');
      expect((await app.post('files.move', { file: moved.file, parent: '../bad' })).status).toBe(400);
      expect((await app.post('files.move', { file: moved.file })).status).toBe(400);
    } finally { await app.close(); }
  });

  it('refuses an archive symlink before moving any file', async () => {
    const app = await setup();
    const outside = await mkdtemp(join(tmpdir(), 'chort-outside-')); dirs.push(outside);
    try {
      await app.post('files.create', { name: 'Private' });
      await symlink(outside, join(app.root, 'archive'));
      const response = await app.post('files.archive', { file: 'Private.chort', archived: true });
      expect(response.status).toBe(400);
      expect(await readFile(join(app.root, 'Private.chort', 'doc.json'), 'utf8')).toContain('Page 1');
    } finally { await app.close(); }
  });

  it('streams one commit to two watchers and resends a snapshot after rewatch', async () => {
    const app = await setup();
    const file = (await (await app.post('files.create', { name: 'Board' })).json() as { file: string }).file;
    const a = await connect(app.port), b = await connect(app.port);
    try {
      const snapshots = [next(a, 'snapshot'), next(b, 'snapshot')];
      a.send(JSON.stringify({ type: 'watch', file })); b.send(JSON.stringify({ type: 'watch', file }));
      const [one, two] = await Promise.all(snapshots);
      expect(one.rev).toBe(0); expect(two.rev).toBe(0);
      const commits = [next(a, 'commit'), next(b, 'commit')];
      a.send(JSON.stringify({ type: 'op', id: 'op1', file, name: 'addPage', args: { name: 'Second' } }));
      const [c1, c2] = await Promise.all(commits);
      expect(c1.rev).toBe(1); expect(c2.rev).toBe(1);
      expect(Object.keys((await app.open.get(file)).store.snapshot().pages)).toHaveLength(2);
      const fresh = next(b, 'snapshot'); b.send(JSON.stringify({ type: 'watch', file }));
      expect((await fresh).rev).toBe(1);
      const history = await (await app.post('history.list', { file })).json() as { id: string }[];
      expect(history).toHaveLength(1);
      const restored = next(a, 'commit'); a.send(JSON.stringify({ type: 'restore', file, turnId: history[0].id }));
      expect((await restored).rev).toBe(2);
      const refused = next(a, 'result'); a.send(JSON.stringify({ type: 'restore', file, turnId: 'nope' }));
      expect((await refused).ok).toBe(false);
    } finally { a.close(); b.close(); await app.close(); }
  });

  it('answers a refused undo with its message, keyed undo, and commits nothing', async () => {
    const app = await setup();
    const file = (await (await app.post('files.create', { name: 'Board' })).json() as { file: string }).file;
    const ws = await connect(app.port);
    try {
      const snapshot = next(ws, 'snapshot'); ws.send(JSON.stringify({ type: 'watch', file })); await snapshot;
      const made = next(ws, 'commit');
      ws.send(JSON.stringify({ type: 'op', id: 'op1', file, name: 'addPage', args: { name: 'Mine' } }));
      await made;
      const { store } = await app.open.get(file);
      const page = Object.values(store.snapshot().pages).find(p => p.name === 'Mine')!.id;
      await store.commit({ kind: 'agent', id: 'a1', name: 'Agent' }, 't', { name: 'updatePage', args: { id: page, name: 'Theirs' } });
      const rev = store.rev;
      const result = next(ws, 'result'); ws.send(JSON.stringify({ type: 'undo', file }));
      expect(await result).toEqual({ type: 'result', id: 'undo', ok: false, error: "Can't undo: an agent changed the same layers since. Use History to step back." });
      expect(store.rev).toBe(rev);
    } finally { ws.close(); await app.close(); }
  });

  it('rejects malformed socket messages without crashing', async () => {
    const app = await setup(); const ws = await connect(app.port);
    try {
      for (const payload of ['null', '[]', '42', '{"type":"stop","file":"x","actorId":4}']) {
        const result = next(ws, 'result'); ws.send(payload); expect((await result).ok).toBe(false);
      }
      expect(ws.readyState).toBe(WebSocket.OPEN);
    } finally { ws.close(); await app.close(); }
  });
});

describe('history event', () => {
  it('reports whether the person can undo and redo after commits, undo and redo', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-can-')); dirs.push(root);
    const events = createEvents(); const state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, state, events });
    const seen: { undo: boolean; redo: boolean }[] = [];
    events.on('history', ({ undo, redo }) => seen.push({ undo, redo }));
    try {
      const { store } = await open.get((await files.create('Can')).file);
      await store.commit({ kind: 'agent', id: 'a', name: 'Agent' }, 't0', { name: 'addPage', args: { name: 'Page' } });
      expect(store.can()).toEqual({ undo: false, redo: false });
      await store.commit({ kind: 'human', id: 'local', name: 'You' }, 't1', { name: 'addPage', args: { name: 'Two' } });
      expect(store.can()).toEqual({ undo: true, redo: false });
      await store.undo();
      expect(store.can()).toEqual({ undo: false, redo: true });
      await store.redo();
      expect(seen).toEqual([{ undo: false, redo: false }, { undo: true, redo: false }, { undo: false, redo: true }, { undo: true, redo: false }]);
    } finally { await open.close(); }
  });
});

describe('import API', () => {
  it('returns uncommitted nodes for pasted HTML and for a page snapshot, dropping images it cannot fetch', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-import-')); dirs.push(root);
    const events = createEvents(); const state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const normalize = vi.fn(async (html: string) => ({ ignoredStyles: {}, warnings: [], nodes: [{ type: 'frame' as const, name: 'Pasted', styles: [], children: [
      { type: 'text' as const, name: 'Text', styles: [], text: html.replace(/<[^>]+>/g, '') }, { type: 'image' as const, name: 'Photo', styles: [], src: 'http://127.0.0.1:1/missing.png' }] }] }));
    const stage = { normalize, apply: vi.fn(), rollback: vi.fn(), commit: vi.fn(), close: vi.fn() };
    const open = createOpenDocuments({ files, state, events, worker: async () => stage as any });
    const snapshot = vi.fn(async (_url: string, width: number) => ({ html: '<div>Shot</div>', title: 'Shot', width, height: 500, warnings: ['capped'] }));
    const importer = createImporter({ files, open, workers: { get: () => stage, snapshot } as any, assets: createAssets({ root }) });
    const api = createApi({ root, port: 0, files, open, agents: createAgents({ events, state }), importer });
    try {
      const file = (await files.create('Import')).file, entry = await open.get(file), page = Object.keys(entry.store.snapshot().pages)[0];
      const before = entry.store.snapshot();
      const pasted = (await api('nodes.import', { file, html: '<p>Hello</p>', parent: page })).body as { nodes: { children: unknown[] }[]; warnings: string[] };
      expect(pasted.nodes[0].children).toEqual([{ type: 'text', name: 'Text', styles: [], text: 'Hello' }]);
      expect(pasted.warnings).toEqual([expect.stringMatching(/^image dropped: http:\/\/127\.0\.0\.1:1\/missing\.png/)]);
      expect(entry.store.snapshot()).toEqual(before); // nothing committed: the editor inserts, as one undo step
      const shot = (await api('nodes.snapshot', { file, url: 'http://localhost:9/', width: 393, parent: page })).body as { warnings: string[] };
      expect(snapshot).toHaveBeenCalledWith('http://localhost:9/', 393);
      expect(shot.warnings[0]).toBe('capped');
      await expect(api('nodes.import', { file, html: '<p>x</p>', parent: 'n999' })).rejects.toThrow('Unknown target');
      await expect(api('nodes.snapshot', { file, url: 'http://localhost:9/', width: 100, parent: page })).rejects.toThrow('320 to 3840');
      await expect(createApi({ root, port: 0, files, open, agents: createAgents({ events, state }) })('nodes.import', { file, html: 'x', parent: page })).rejects.toThrow('Import unavailable');
    } finally { await open.close(); }
  });
});

describe('worker warm-up', () => {
  it('closes a stage after its browser disconnects', async () => {
    const browser = { connected: true, close: vi.fn(async () => {}), newPage: async () => page };
    const page = { isClosed: () => false, browser: () => browser, goto: async () => {}, waitForFunction: async () => true, evaluate: async () => undefined, close: vi.fn(async () => { throw Error('Connection closed'); }) };
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: (async () => browser) as any });
    const stage = workers.open('Disconnected.chort', emptyDoc());
    await stage.mount(emptyDoc());
    await expect(stage.close()).rejects.toThrow('Connection closed');
    expect(workers.get('Disconnected.chort')).toBe(stage);
    browser.connected = false;
    await expect(stage.close()).resolves.toBeUndefined();
    expect(workers.get('Disconnected.chort')).toBeUndefined();
    await workers.close();
  });

  it('remounts the staged doc, not the last published one, when a recycle lands between apply and commit', async () => {
    const mounted: Doc[] = [];
    const launch = async () => {
      const browser = { connected: true, close: async () => { browser.connected = false; }, newPage: async () => ({
        isClosed: () => !browser.connected, browser: () => browser, goto: async () => {}, waitForFunction: async () => true, close: async () => {},
        evaluate: async (fn: (...args: any[]) => unknown, ...args: any[]) => { if (String(fn).includes('.mount(')) mounted.push(args[0]); return String(fn).includes('data-artboard-id') ? [] : undefined; },
      }) };
      return browser;
    };
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: launch as any });
    const published = emptyDoc(), staged = structuredClone(published);
    staged.tokens['--staged'] = '1';
    const stage = workers.open('Staged.chort', published);
    try {
      await stage.apply(staged, [{ op: 'add', path: ['tokens', '--staged'], value: '1' }], new AbortController().signal);
      await workers.recycle();
      await stage.measure([]);
      expect(mounted.at(-1)).toEqual(staged);
    } finally { await workers.close(); }
  });

  it('closes a partially initialized page and retries initialization', async () => {
    let attempts = 0;
    const pages: { close: ReturnType<typeof vi.fn>; goto: ReturnType<typeof vi.fn> }[] = [];
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: (async () => ({ connected: true, close: async () => {}, newPage: async () => {
      const page = { isClosed: () => false, browser: () => ({ connected: true }), goto: vi.fn(async () => { if (++attempts === 1) throw Error('navigation failed'); }), waitForFunction: async () => true, evaluate: async () => undefined, close: vi.fn(async () => {}) };
      pages.push(page);
      return page;
    } })) as any });
    const stage = workers.open('Retry.chort', emptyDoc());
    try {
      await expect(stage.mount(emptyDoc())).rejects.toThrow('navigation failed');
      await expect(stage.mount(emptyDoc())).resolves.toBeUndefined();
      expect(attempts).toBe(2);
      expect(pages[0].close).toHaveBeenCalledTimes(1);
    } finally { await workers.close(); }
  });

  it('starts the worker when the editor shows a file, shares it with the first write, and leaves a failed start to that write', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-warm-')); dirs.push(root);
    const events = createEvents(); const state = createWorkspaceState(root); await state.load();
    let release!: () => void, fail = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const page = { isClosed: () => false, browser: () => ({ connected: true }), goto: vi.fn(async () => gate), waitForFunction: async () => true, evaluate: async () => undefined, close: async () => {} };
    const launch = vi.fn(async () => { if (fail) throw Error('Chrome not found'); return { connected: true, newPage: async () => page, close: async () => {} }; });
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: launch as any });
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, state, events, worker: async (file, doc) => workers.open(file, doc) });
    const server = await createHttp({ port: 0 }); const port = (server.address() as AddressInfo).port;
    const socket = createSocket({ server, open, events, turns: createTurns({ events }), focus: createFocus(), guard: headers => guard({ headers }, port) });
    const ws = await connect(port);
    const op = (file: string, id: string) => { ws.send(JSON.stringify({ type: 'op', id, file, name: 'addPage', args: { name: id } })); return new Promise<any>(resolve => ws.on('message', bytes => { const value = JSON.parse(bytes.toString()); if (value.id === id) resolve(value); })); };
    try {
      const warm = (await files.create('Warm')).file;
      ws.send(JSON.stringify({ type: 'focus', file: warm, page: null }));
      await vi.waitFor(() => expect(page.goto).toHaveBeenCalledTimes(1)); // started before any write
      const write = op(warm, 'w1');
      release();
      expect((await write).ok).toBe(true);
      expect(launch).toHaveBeenCalledTimes(1); expect(page.goto).toHaveBeenCalledTimes(1);

      fail = true; await workers.recycle();
      const cold = (await files.create('Cold')).file;
      ws.send(JSON.stringify({ type: 'focus', file: cold, page: null }));
      await vi.waitFor(() => expect(launch).toHaveBeenCalledTimes(2)); // warm-up failed in the background
      expect((await open.get(cold)).store.snapshot()).toBeTruthy(); // opening still works
      expect(await op(cold, 'c1')).toMatchObject({ ok: false, error: 'Chrome not found' });
    } finally { ws.terminate(); await socket.close(); await open.close(); await workers.close(); await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('batches sanitizeMarkupBatch / normalizeBatch, guards recycle during activeOps, and updates fonts via setFontFaces', async () => {
    const calls: string[] = [];
    let releaseOp!: () => void;
    const opGate = new Promise<void>(resolve => { releaseOp = resolve; });
    const browserClose = vi.fn(async () => {});
    const browser = { connected: true, close: browserClose, newPage: async () => page };
    const page = {
      isClosed: () => false,
      browser: () => browser,
      goto: vi.fn(async (_url: string, opts?: unknown) => { calls.push(`goto:${JSON.stringify(opts)}`); }),
      waitForFunction: vi.fn(async () => true),
      evaluate: vi.fn(async (fn: (...args: any[]) => unknown, ...args: any[]) => {
        const src = String(fn);
        if (src.includes('sanitizeMarkupBatch')) return Object.fromEntries((args[0] as { id: string; text?: string; svg?: string }[]).map(item => [item.id, { ...(item.text !== undefined ? { text: `clean:${item.text}` } : {}), ...(item.svg !== undefined ? { svg: `svg:${item.svg}` } : {}) }]));
        if (src.includes('normalizeBatch')) return (args[0] as { html: string; target: unknown }[]).map(item => ({ nodes: [{ type: 'text', name: item.html, styles: [] }], ignoredStyles: {}, warnings: [] }));
        if (src.includes('setFontFaces')) { calls.push(`setFontFaces:${args[0]}`); return undefined; }
        if (src.includes('.mount(')) { calls.push('mount'); return undefined; }
        if (src.includes('.apply(')) { calls.push('apply'); return undefined; }
        if (src.includes('window.chortWorker.measure')) { await opGate; return {}; }
        if (src.includes('data-artboard-id')) return [{ family: 'Inter', weight: 400 }];
        return undefined;
      }),
      close: vi.fn(async () => {}),
    };
    let fontRule = '';
    const workers = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: (async () => browser) as any, ensureFonts: async () => fontRule });
    const stage = workers.open('Batch.chort', emptyDoc());
    try {
      // Empty batches short-circuit without launching the browser.
      expect(await stage.sanitizeMarkupBatch([])).toEqual({});
      expect(await stage.normalizeBatch([])).toEqual([]);
      expect(page.goto).not.toHaveBeenCalled();

      // Batched calls round-trip once and return keyed results.
      const sanitized = await stage.sanitizeMarkupBatch([{ id: 'n1', text: '<b>hi</b>' }, { id: 'n2', svg: '<svg/>' }]);
      expect(sanitized).toEqual({ n1: { text: 'clean:<b>hi</b>' }, n2: { svg: 'svg:<svg/>' } });
      const normalized = await stage.normalizeBatch([
        { html: '<p>One</p>', target: { parent: 'p1', mode: 'insert-children' } },
        { html: '<p>Two</p>', target: { parent: 'p1', mode: 'insert-children' } },
      ]);
      expect(normalized).toHaveLength(2);
      expect(calls[0]).toContain('domcontentloaded');

      // syncFonts updates font faces via setFontFaces instead of remounting.
      const mountsBefore = calls.filter(c => c === 'mount').length;
      fontRule = '@font-face{font-family:"Inter"}';
      const doc = emptyDoc();
      await stage.apply(doc, [{ op: 'add', path: ['tokens', '--x'], value: '1' }], new AbortController().signal);
      expect(calls).toContain('setFontFaces:@font-face{font-family:"Inter"}');
      expect(calls.filter(c => c === 'mount').length).toBe(mountsBefore);

      // recycle() does not kill the browser while an operation is active.
      const inflight = stage.measure(['a']);
      await vi.waitFor(() => expect(page.evaluate.mock.calls.some(call => String(call[0]).includes('measure'))).toBe(true));
      await workers.recycle();
      expect(browserClose).not.toHaveBeenCalled();
      releaseOp();
      await inflight;
      await workers.recycle();
      expect(browserClose).toHaveBeenCalledTimes(1);
    } finally { await workers.close(); }
  });

  it('scopes turn and history socket broadcasts to clients watching that file', async () => {
    const app = await setup();
    const aFile = (await (await app.post('files.create', { name: 'Alpha' })).json() as { file: string }).file;
    const bFile = (await (await app.post('files.create', { name: 'Beta' })).json() as { file: string }).file;
    const watcherA = await connect(app.port), watcherB = await connect(app.port);
    const seenB: { type: string; file?: string }[] = [];
    try {
      const snapA = next(watcherA, 'snapshot'), snapB = next(watcherB, 'snapshot');
      watcherA.send(JSON.stringify({ type: 'watch', file: aFile }));
      watcherB.send(JSON.stringify({ type: 'watch', file: bFile }));
      await Promise.all([snapA, snapB]);
      // Drain initial history messages sent on watch before listening for broadcasts.
      await new Promise(resolve => setTimeout(resolve, 20));
      watcherB.on('message', bytes => { const msg = JSON.parse(bytes.toString()); if (msg.type === 'turn' || msg.type === 'history') seenB.push({ type: msg.type, file: msg.file }); });
      const histA = next(watcherA, 'history');
      watcherA.send(JSON.stringify({ type: 'op', id: 'op1', file: aFile, name: 'addPage', args: { name: 'Two' } }));
      expect((await histA).file).toBe(aFile);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(seenB).toEqual([]);
    } finally { watcherA.close(); watcherB.close(); await app.close(); }
  });

  it('routes /mcp requests with query parameters (e.g. ?profile=core) to the MCP handler', async () => {
    const seen: string[] = [];
    const server = await createHttp({ port: 0, mcp: async (req, res) => { seen.push(req.url ?? ''); res.writeHead(200); res.end('ok'); } });
    const port = (server.address() as AddressInfo).port;
    try {
      expect((await fetch(`http://127.0.0.1:${port}/mcp?profile=core`, { method: 'POST' })).status).toBe(200);
      expect((await fetch(`http://127.0.0.1:${port}/mcp/claude-code?profile=core`, { method: 'POST' })).status).toBe(200);
      expect(seen).toEqual(['/mcp?profile=core', '/mcp/claude-code?profile=core']);
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });

  it('retries localFonts() after a transient launch failure and blocks cross-origin code/trust', async () => {
    let attempts = 0;
    const workers = createWorkerManager({
      baseUrl: 'http://127.0.0.1:1',
      launch: (async () => {
        if (++attempts === 1) throw Error('chrome busy');
        return {
          connected: true,
          close: async () => {},
          newPage: async () => ({
            isClosed: () => false,
            goto: async () => {},
            createCDPSession: async () => ({ send: async () => {} }),
            evaluate: async () => [{ family: 'Inter', style: 'Regular' }],
            close: async () => {},
          }),
        };
      }) as any,
    });
    try {
      expect(await workers.localFonts()).toEqual([]);
      expect(await workers.localFonts()).toEqual([{ family: 'Inter', weights: [400], styles: ['Regular'] }]);
      expect(attempts).toBe(2);
    } finally { await workers.close(); }

    // A list that times out is not kept, and two callers finding a dead browser share one relaunch.
    let launches = 0, lists = 0;
    const page = { isClosed: () => false, goto: async () => {}, createCDPSession: async () => ({ send: async () => {} }), evaluate: async () => ++lists === 1 ? null : [], close: async () => {} };
    const browsers: { connected: boolean }[] = [];
    const slow = createWorkerManager({ baseUrl: 'http://127.0.0.1:1', launch: (async () => {
      launches++;
      await new Promise(resolve => setTimeout(resolve, 5));
      const next = { connected: true, close: async () => {}, on: () => {}, once: () => {}, newPage: async () => page };
      browsers.push(next);
      return next;
    }) as any });
    try {
      await slow.localFonts(); await slow.localFonts(); await slow.localFonts();
      expect(lists).toBe(2);
      browsers[0].connected = false;
      await Promise.allSettled([slow.digest('http://a', 100), slow.digest('http://b', 100)]);
      expect(launches).toBe(2);
    } finally { await slow.close(); }

    const server = await createHttp({ port: 0, api: async () => ({ body: { ok: true } }) });
    const port = (server.address() as AddressInfo).port;
    try {
      const evil = await fetch(`http://127.0.0.1:${port}/api/code/trust`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
        body: JSON.stringify({ file: 'x.chort-code' }),
      });
      expect(evil.status).toBe(403);

      // Origin-less code/trust (astro/project), code/setup-open, code/setup-packages, and code/project-mode return 403 JSON { error }.
      for (const [method, payload] of [
        ['code/trust', { file: 'x.chort-code', astro: true }],
        ['code/trust', { file: 'x.chort-code', project: true }],
        ['code/setup-open', { root: '/tmp/site', trust: true }],
        ['code/setup-packages', { root: '/tmp/site', packages: [] }],
        ['code/project-mode', { file: 'x.chort-code', project: true }],
      ] as const) {
        const res = await fetch(`http://127.0.0.1:${port}/api/${method}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        });
        expect(res.status, method).toBe(403);
        expect(res.headers.get('content-type')).toContain('application/json');
        expect(await res.json()).toEqual({ error: expect.any(String) });
      }
    } finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  });
});
