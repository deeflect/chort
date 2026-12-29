import { describe, expect, it, vi } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { validate } from '../src/core/doc/validate.ts';
import { buildPortableRuntime } from '../src/core/shader-export.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { makeShader } from '../src/shared/shader.ts';
import type { Doc } from '../src/shared/types.ts';
import { WorkspaceClient } from '../src/web/client/state.ts';

interface ClientTestAccess {
  loadFonts: () => Promise<void>;
  message: (msg: Record<string, unknown>) => void;
}

vi.mock('../src/web/client/mirror.ts', () => ({
  ClientMirror: class {
    file = '';
    rev = 0;
    renderer = { element: () => null, setFontFaces: () => {}, setPage: () => {} };
    snapshot(file: string, _doc: Doc, rev: number) { this.file = file; this.rev = rev; }
    commit() { return true; }
    clear() { this.file = ''; this.rev = 0; }
    dispose() {}
  },
}));
vi.mock('../src/web/client/api.ts', () => ({ api: vi.fn(async () => []) }));

describe('validate three-color cycle detection', () => {
  it('validates a deep 4,000-node chain in linear time and detects direct, mutual, and tail-into-cycle loops', () => {
    const doc = emptyDoc();
    doc.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: '#000' };
    const depth = 4_000;
    let parent = 'p1';
    for (let i = 0; i < depth; i++) {
      const id = `n${(i + 2).toString(36)}`;
      doc.nodes[id] = { id, type: 'frame', name: `F${i}`, parent, order: 'a0', styles: [] };
      parent = id;
    }
    doc.nextId = depth + 10;

    const t0 = performance.now();
    validate(doc);
    expect(performance.now() - t0).toBeLessThan(200);

    // Direct self-cycle:
    const selfCycle = structuredClone(doc);
    selfCycle.nodes.n2.parent = 'n2';
    expect(() => validate(selfCycle)).toThrow('Cycle at n2');

    // 2-node mutual cycle with a tail leading into it (n4 -> n3 -> n2 -> n3):
    const tailCycle = emptyDoc();
    tailCycle.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: '#000' };
    tailCycle.nodes = {
      n4: { id: 'n4', type: 'frame', name: 'Tail', parent: 'n3', order: 'a0', styles: [] },
      n3: { id: 'n3', type: 'frame', name: 'B', parent: 'n2', order: 'a0', styles: [] },
      n2: { id: 'n2', type: 'frame', name: 'A', parent: 'n3', order: 'a0', styles: [] },
    };
    tailCycle.nextId = 10;
    expect(() => validate(tailCycle)).toThrow('Cycle at n4');
  });
});

describe('WorkspaceClient onBeforeUpdate finish lifecycle', () => {
  it('always runs finish() returned by onBeforeUpdate even when mirror.commit returns false or throws', () => {
    const client = new WorkspaceClient({} as HTMLElement);
    const internals = client as unknown as ClientTestAccess;
    vi.spyOn(internals, 'loadFonts').mockResolvedValue(undefined);
    const watchSpy = vi.spyOn(client.socket, 'watch').mockImplementation(() => {});
    vi.spyOn(client.socket, 'focus').mockImplementation(() => {});

    const doc = emptyDoc();
    doc.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: '#000' };
    doc.nodes.n2 = { id: 'n2', type: 'frame', name: 'Board', parent: 'p1', order: 'a0', styles: [] };
    doc.nextId = 3;

    internals.message({ type: 'snapshot', file: 'A.chort', doc, rev: 1, turn: null });
    client.open('A.chort');
    watchSpy.mockClear();

    const events: string[] = [];
    client.onBeforeUpdate(file => {
      events.push(`before:${file}`);
      return () => { events.push(`finish:${file}`); };
    });

    // 1. mirror.commit returns false -> finish() must still run and socket.watch must re-sync.
    vi.spyOn(client.mirror, 'commit').mockReturnValueOnce(false);
    internals.message({
      type: 'commit',
      file: 'A.chort',
      rev: 2,
      patches: [{ op: 'replace', path: ['nodes', 'n2', 'name'], value: 'Renamed' }],
    });
    expect(events).toEqual(['before:A.chort', 'finish:A.chort']);
    expect(watchSpy).toHaveBeenCalledWith('A.chort');
    expect(client.documents.get('A.chort')!.rev).toBe(1);

    // 2. mirror.commit succeeds -> finish() runs right after state.doc updates.
    events.length = 0;
    vi.spyOn(client.mirror, 'commit').mockImplementationOnce(rev => { client.mirror.rev = rev; return true; });
    internals.message({
      type: 'commit',
      file: 'A.chort',
      rev: 2,
      patches: [{ op: 'replace', path: ['nodes', 'n2', 'name'], value: 'Renamed' }],
    });
    expect(events).toEqual(['before:A.chort', 'finish:A.chort']);
    expect(client.documents.get('A.chort')!.rev).toBe(2);
    expect(client.documents.get('A.chort')!.doc.nodes.n2.name).toBe('Renamed');

    // 3. mirror.commit throws -> finish() still runs via finally.
    events.length = 0;
    vi.spyOn(client.mirror, 'commit').mockImplementationOnce(() => { throw Error('renderer boom'); });
    expect(() => internals.message({
      type: 'commit',
      file: 'A.chort',
      rev: 3,
      patches: [],
    })).toThrow('renderer boom');
    expect(events).toEqual(['before:A.chort', 'finish:A.chort']);
  });
});

describe('buildPortableRuntime GLSL compaction', () => {
  it('preserves multi-line #define backslash continuations with a newline before following declarations', () => {
    const customGlsl = '#define FOO(x) \\\n  ((x) * 2.0)\nvec4 shade(vec2 uv, vec2 q) { return vec4(FOO(uv.x), 0.0, 0.0, 1.0); }';
    const shader = makeShader([
      { kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1, passes: [{ fragment: customGlsl }] },
      { kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1, passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { vec4 base = sampleTex(uv); return base; }' }] },
      { kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1, passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { vec4 base = sampleTex(uv); return base * 0.5; }' }] },
    ]);
    expect(shader).not.toBeNull();
    const { code } = buildPortableRuntime([shader!]);
    expect(code).toContain('#define FOO(x) \\\\\\n((x) * 2.0)\\nvec4 shade(');
    expect(code).not.toContain('((x)*2.0)vec4');
  });
});

describe('createStore commit abort and worker recovery', () => {
  it('interrupts a hung stage.apply when the commit signal aborts and rolls back promptly', async () => {
    const doc = emptyDoc();
    doc.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: '#fff' };
    doc.nodes.n2 = { id: 'n2', type: 'frame', name: 'Board', parent: 'p1', order: 'a0', styles: [] };
    doc.nextId = 3;

    let interrupted = 0;
    let rolledBack = 0;
    const store = createStore({
      doc,
      file: 'Test.chort',
      stage: {
        apply: () => new Promise<void>(() => {}), // hangs forever unless interrupted/raced
        rollback: async () => { rolledBack++; },
        interrupt: () => { interrupted++; },
      },
    });
    const ac = new AbortController();
    setTimeout(() => ac.abort(new Error('Commit timed out')), 30);
    const t0 = Date.now();
    await expect(
      store.commit(
        { kind: 'agent', id: 'claude-code', name: 'Claude Code' },
        't1',
        { name: 'renameNodes', args: { ids: ['n2'], name: 'Next' } },
        ac.signal,
      ),
    ).rejects.toThrow('Commit timed out');
    expect(Date.now() - t0).toBeLessThan(500);
    expect(interrupted).toBe(1);
    expect(rolledBack).toBe(1);
    expect(store.snapshot().nodes.n2.name).toBe('Board');
  });

  it('closes idle worker browsers without crashing and only reports active disconnects once', async () => {
    const crashes: string[] = [];
    let closed = 0;
    const listeners = new Map<string, (() => void)[]>();
    let connected = true;
    const fakePage = {
      isClosed: () => !connected,
      browser: () => fakeBrowser,
      goto: async () => {},
      waitForFunction: async () => {},
      evaluate: async () => ({ width: 100, height: 100 }),
      close: async () => {},
    };
    const fakeBrowser = {
      get connected() { return connected; },
      once: (event: string, fn: () => void) => { listeners.set(event, [...(listeners.get(event) ?? []), fn]); },
      newPage: async () => fakePage,
      close: async () => { closed++; connected = false; for (const fn of listeners.get('disconnected') ?? []) fn(); listeners.clear(); },
      process: () => null,
    };
    const workers = createWorkerManager({
      baseUrl: 'http://127.0.0.1:4117',
      launch: (async () => { connected = true; return fakeBrowser; }) as never,
      onCrash: reason => crashes.push(reason),
      idleBrowserMs: 30,
    });
    const doc = emptyDoc();
    doc.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: '#fff' };
    const stage = workers.open('A.chort', doc);
    await stage.rect('p1');
    // Closing the last page triggers clean idle browser shutdown with zero crash reports.
    await stage.close();
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(closed).toBe(1);
    expect(crashes).toEqual([]);

    // Active disconnect reports exactly once.
    const stage2 = workers.open('B.chort', doc);
    await stage2.rect('p1');
    connected = false;
    for (const fn of listeners.get('disconnected') ?? []) fn();
    expect(crashes).toEqual(['disconnected']);
    await stage2.close();
    await workers.close();
  });
});
