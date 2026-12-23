import { expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../src/web/client/state.ts';
import { api } from '../src/web/client/api.ts';
import { ClientSocket } from '../src/web/client/socket.ts';

vi.mock('../src/web/client/mirror.ts', () => ({ ClientMirror: class {} }));
vi.mock('../src/web/client/api.ts', () => ({ api: vi.fn(async () => ({ source: 'system', files: [] })) }));

test('the editor font loader accepts a browser system font without a cached file', async () => {
  const originalStyle = globalThis.getComputedStyle;
  const originalDocument = globalThis.document;
  vi.stubGlobal('getComputedStyle', () => ({ fontFamily: '-apple-system' }));
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  const setFontFaces = vi.fn();
  const client = {
    current: 'Board.chort',
    documents: new Map([['Board.chort', { doc: { nodes: { n1: { id: 'n1', type: 'text' } } } }]]),
    mirror: { renderer: { element: () => ({}), setFontFaces } },
    fontRules: new Map(), fontFailures: new Set(), fail: vi.fn(), emit: vi.fn(),
  };
  try {
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    expect(client.fail).not.toHaveBeenCalled();
    expect(client.fontRules.get('-apple-system')?.css).toBe('');
    expect(setFontFaces).toHaveBeenCalledWith('');
  } finally { vi.stubGlobal('getComputedStyle', originalStyle); vi.stubGlobal('document', originalDocument); }
});

test('a font lookup that failed is not repeated on every commit', async () => {
  const originalStyle = globalThis.getComputedStyle;
  const originalDocument = globalThis.document;
  vi.stubGlobal('getComputedStyle', () => ({ fontFamily: 'Broken Family' }));
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  vi.mocked(api).mockClear().mockRejectedValue(Error('Network down'));
  const client = {
    current: 'Board.chort',
    documents: new Map([['Board.chort', { doc: { nodes: { n1: { id: 'n1', type: 'text' } } } }]]),
    mirror: { renderer: { element: () => ({}), setFontFaces: vi.fn() } },
    fontRules: new Map(), fontFailures: new Set(), fail: vi.fn(), emit: vi.fn(),
  };
  try {
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    expect(api).toHaveBeenCalledTimes(1);
    expect(client.fail).toHaveBeenCalledTimes(1);
  } finally { vi.stubGlobal('getComputedStyle', originalStyle); vi.stubGlobal('document', originalDocument); vi.mocked(api).mockReset().mockImplementation(async () => ({ source: 'system', files: [] }) as never); }
});

test('file and history refreshes run at most once a second and always once after the last event', async () => {
  vi.useFakeTimers();
  try {
    const throttle = (WorkspaceClient.prototype as any).throttle;
    const client = { throttled: new Map(), throttle };
    const run = vi.fn(async () => {});
    for (let i = 0; i < 5; i++) throttle.call(client, 'files', run);
    expect(run).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(client.throttled.size).toBe(0);
  } finally { vi.useRealTimers(); }
});

test('the editor re-syncs fonts when a parent, an instance state or a custom property changes, and not for a reorder', () => {
  const doc = { nodes: { a: { id: 'a', type: 'frame', parent: 'p', order: 'a', styles: [] }, t: { id: 't', type: 'text', parent: 'p', order: 'b', styles: [] } } };
  const client = {
    current: 'Board.chort',
    documents: new Map([['Board.chort', { doc: structuredClone(doc), rev: 0 }]]),
    mirror: { commit: () => true }, socket: { watch: vi.fn() }, commitListeners: [], loadFonts: vi.fn(), emit: vi.fn(),
  };
  const commit = (path: string[], value: unknown) => (WorkspaceClient.prototype as any).message.call(client, { type: 'commit', file: 'Board.chort', rev: client.documents.get('Board.chort')!.rev + 1, patches: [{ op: 'replace', path, value }] });
  commit(['nodes', 't', 'order'], 'c');
  expect(client.loadFonts).not.toHaveBeenCalled();
  commit(['nodes', 't', 'parent'], 'a');
  commit(['nodes', 't', 'state'], 'hover');
  commit(['nodes', 'a', 'styles'], [['--face', 'Georgia']]);
  expect(client.loadFonts).toHaveBeenCalledTimes(3);
});

test('a cold draft requests the weights it uses before rendering catalogue faces', async () => {
  vi.stubGlobal('getComputedStyle', (id: string) => ({ fontFamily: '"Inter", sans-serif', fontWeight: id }));
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  vi.mocked(api).mockClear().mockResolvedValueOnce({ source: 'catalogue', files: [
    { weight: 400, style: 'normal', url: '/fonts/inter-latin-400-normal.woff2' },
    { weight: 600, style: 'normal', url: '/fonts/inter-latin-600-normal.woff2' },
  ] } as never);
  const nodes = { a: { id: '400', type: 'text' }, b: { id: '600', type: 'text' } };
  const client = {
    current: 'Draft.chort', documents: new Map([['Draft.chort', { doc: { nodes } }]]),
    mirror: { renderer: { element: (id: string) => id, setFontFaces: vi.fn() } },
    fontRules: new Map(), fontFailures: new Set(), fail: vi.fn(), emit: vi.fn(),
  };
  try {
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    expect(api).toHaveBeenCalledWith('fonts.info', { family: 'Inter', weights: [400, 600] });
    expect(client.fontRules.get('Inter')?.css).toContain('inter-latin-600-normal.woff2');
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    expect(api).toHaveBeenCalledTimes(1);
    nodes.b.id = '700';
    vi.mocked(api).mockResolvedValueOnce({ source: 'catalogue', files: [
      { weight: 700, style: 'normal', url: '/fonts/inter-latin-700-normal.woff2' },
    ] } as never);
    await (WorkspaceClient.prototype as any).loadFonts.call(client);
    expect(api).toHaveBeenCalledTimes(2);
    expect(client.fontRules.get('Inter')?.css).toContain('inter-latin-700-normal.woff2');
    expect(client.fail).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

test('a weight whose download failed is asked for again when a file reopens, not on every commit', async () => {
  vi.stubGlobal('getComputedStyle', (id: string) => ({ fontFamily: '"Inter", sans-serif', fontWeight: id }));
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  const regular = { weight: 400, style: 'normal', url: '/fonts/inter-latin-400-normal.woff2' };
  const bold = { weight: 700, style: 'normal', url: '/fonts/inter-latin-700-normal.woff2' };
  vi.mocked(api).mockClear()
    .mockResolvedValueOnce({ source: 'catalogue', weights: [400, 700], files: [regular] } as never)
    .mockResolvedValueOnce({ source: 'catalogue', weights: [400, 700], files: [regular, bold] } as never);
  // 500 is not in the catalogue: the nearest weight covers it.
  const nodes = { a: { id: '400', type: 'text' }, b: { id: '700', type: 'text' }, c: { id: '500', type: 'text' } };
  const client = {
    current: 'Draft.chort', documents: new Map([['Draft.chort', { doc: { nodes } }]]),
    mirror: { renderer: { element: (id: string) => id, setFontFaces: vi.fn() } },
    fontRules: new Map(), fontFailures: new Set(), fail: vi.fn(), emit: vi.fn(),
  };
  const load = () => (WorkspaceClient.prototype as any).loadFonts.call(client);
  try {
    await load();
    await load();
    expect(api).toHaveBeenCalledTimes(1);
    client.fontFailures.clear(); // a file reopens
    await load();
    expect(api).toHaveBeenCalledTimes(2);
    expect(client.fontRules.get('Inter')?.css).toContain('inter-latin-700-normal.woff2');
    client.fontFailures.clear();
    await load();
    expect(api).toHaveBeenCalledTimes(2);
    expect(client.fail).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); }
});

test('showing a page asks for the fonts of the text mounted on it', () => {
  const client = { mirror: { renderer: { setPage: vi.fn() } }, loadFonts: vi.fn() };
  WorkspaceClient.prototype.showPage.call(client as never, 'p2');
  expect(client.mirror.renderer.setPage).toHaveBeenCalledWith('p2');
  expect(client.loadFonts).toHaveBeenCalledTimes(1);
});

// A client without a socket or a renderer: what it asks of either is recorded.
function clientOn(documents: [string, object][] = [], current: string | null = null) {
  const heard: (string | undefined)[] = [];
  const mirror = { file: '', rev: -1, snapshot: vi.fn((file: string, _doc: unknown, rev: number) => { mirror.file = file; mirror.rev = rev; }), clear: vi.fn(), commit: () => true };
  const client = Object.assign(Object.create(WorkspaceClient.prototype), {
    current, documents: new Map(documents), history: new Map(), saveErrors: new Map(), throttled: new Map(), fontFailures: new Set(), fontRules: new Map(),
    listeners: new Set([(file?: string) => heard.push(file)]), commitListeners: new Set(), loadFonts: vi.fn(), mirror,
    socket: { watch: vi.fn(), watching: (file: string) => documents.some(([name]) => name === file), focus: vi.fn() },
  });
  return { client, heard, mirror };
}
const board = (rev: number, name = 'A') => ({ doc: { nodes: { n1: { id: 'n1', name } } }, rev, turn: null, undo: false, redo: false });

test('a watched tab opens with one mount and no second request, and an unchanged snapshot does not mount again', () => {
  const { client, mirror } = clientOn([['A.chort', board(4)]]);
  client.open('A.chort');
  expect(mirror.snapshot).toHaveBeenCalledTimes(1);
  expect(client.socket.watch).not.toHaveBeenCalled();
  client.message({ type: 'snapshot', file: 'A.chort', ...board(4) });
  expect(mirror.snapshot).toHaveBeenCalledTimes(1);
  // A restarted server can reach the same revision with another document.
  client.message({ type: 'snapshot', file: 'A.chort', ...board(4, 'B') });
  expect(mirror.snapshot).toHaveBeenCalledTimes(2);
  client.open('Never.chort');
  expect(client.socket.watch).toHaveBeenCalledWith('Never.chort');
});

test('a change in another open file names that file, so the visible editor can skip it', () => {
  const { client, heard } = clientOn([['A.chort', board(1)], ['B.chort', board(1)]], 'A.chort');
  client.message({ type: 'commit', file: 'B.chort', rev: 2, patches: [] });
  client.message({ type: 'turn', file: 'B.chort', turn: null });
  client.message({ type: 'saveErrors', list: [] });
  expect(heard).toEqual(['B.chort', 'B.chort', undefined]);
});

test('files and agents are read again after a lost connection, not on the first one', () => {
  let status!: (connected: boolean, error?: string) => void;
  const onStatus = vi.spyOn(ClientSocket.prototype, 'onStatus').mockImplementation(callback => { status = callback; return () => true; });
  const client = new WorkspaceClient({} as HTMLElement);
  const files = vi.spyOn(client, 'refreshFiles').mockResolvedValue(), agents = vi.spyOn(client, 'refreshAgents').mockResolvedValue();
  status(true);
  expect(files).not.toHaveBeenCalled();
  status(false, 'Connection lost; reconnecting');
  status(true);
  expect([files.mock.calls.length, agents.mock.calls.length]).toEqual([1, 1]);
  onStatus.mockRestore();
});

test('each family shows as soon as it is ready, while the next one is still downloading', async () => {
  vi.stubGlobal('getComputedStyle', (id: string) => ({ fontFamily: id, fontWeight: '400' }));
  vi.stubGlobal('document', { fonts: { ready: Promise.resolve() } });
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  vi.mocked(api).mockReset().mockImplementation((async (_name: string, { family }: { family: string }) => {
    if (family === 'Slow') await slow;
    return { source: 'cached', weights: [400], files: [{ weight: 400, style: 'normal', url: `/fonts/${family}.woff2` }] };
  }) as never);
  const setFontFaces = vi.fn();
  const text = (id: string) => ({ id, type: 'text' });
  const client = { current: 'A', documents: new Map([['A', { doc: { nodes: { a: text('Fast'), b: text('Slow') } } }]]),
    mirror: { renderer: { element: (id: string) => id, setFontFaces } }, fontRules: new Map(), fontFailures: new Set(), fail: vi.fn(), emit: vi.fn() };
  try {
    const done = (WorkspaceClient.prototype as any).loadFonts.call(client);
    await vi.waitFor(() => expect(setFontFaces).toHaveBeenCalledWith(expect.stringContaining('Fast')));
    expect(setFontFaces.mock.lastCall![0]).not.toContain('Slow');
    release(); await done;
    expect(setFontFaces.mock.lastCall![0]).toMatch(/Fast.*Slow/s);
    expect(client.fail).not.toHaveBeenCalled();
  } finally { vi.unstubAllGlobals(); vi.mocked(api).mockReset().mockImplementation(async () => ({ source: 'system', files: [] }) as never); }
});
