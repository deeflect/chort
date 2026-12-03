import { expect, test, vi } from 'vitest';
import { WorkspaceClient } from '../src/web/client/state.ts';
import { api } from '../src/web/client/api.ts';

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
    expect(client.fontRules.get('-apple-system')).toBe('');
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
