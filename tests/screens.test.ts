import { afterEach, describe, expect, test, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { PNG } from 'pngjs';
import { createApi } from '../src/core/api.ts';
import { createAgents } from '../src/core/agents.ts';
import { createAssets } from '../src/core/assets.ts';
import { createEvents } from '../src/core/events.ts';
import { createExporter } from '../src/core/export.ts';
import { createFocus } from '../src/core/focus.ts';
import { createHttp } from '../src/core/http.ts';
import { extractScreenKey, imageDimensions, planScreenSync } from '../src/core/screens.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createTurns } from '../src/core/turns.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import type { Actor } from '../src/shared/types.ts';

const execFileAsync = promisify(execFile);
const CLI = resolve('bin/chort.mjs');
const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

function makePng(width: number, height: number, rgb: [number, number, number]): Uint8Array {
  const png = new PNG({ width, height });
  for (let i = 0; i < width * height; i++) {
    png.data[i * 4] = rgb[0];
    png.data[i * 4 + 1] = rgb[1];
    png.data[i * 4 + 2] = rgb[2];
    png.data[i * 4 + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(png));
}

async function createTestServer() {
  const root = await mkdtemp(join(tmpdir(), 'chort-screens-'));
  const events = createEvents();
  const state = createWorkspaceState(root);
  await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async () => ({ nodes: [], ignoredStyles: {}, warnings: [] })),
    sanitizeMarkup: vi.fn(async (m: { text?: string; svg?: string }) => m),
    compileShaders: vi.fn(async () => []),
    measure: vi.fn(async () => ({})),
    computed: vi.fn(async () => ({})),
    fontFamilies: vi.fn(async () => ['Inter']),
    imageJpeg: vi.fn(async () => ({ data: 'AA==', width: 2, height: 1 })),
    combinedPdf: vi.fn(async () => Uint8Array.from([37, 80, 68, 70])),
    textValues: vi.fn(async () => ({})),
    check: vi.fn(async () => ({ issues: [] })),
    rect: vi.fn(async () => ({ x: 0, y: 0, width: 200, height: 50 })),
    measureContent: vi.fn(async () => ({ width: 200, height: 120 })),
    capture: vi.fn(async () => ({ bytes: makePng(10, 10, [10, 20, 30]), mime: 'image/png', box: { x: 0, y: 0, width: 10, height: 10 } })),
    captureSheet: vi.fn(async () => ({ bytes: makePng(10, 10, [10, 20, 30]), mime: 'image/png', width: 10, height: 10 })),
    record: vi.fn(async () => ({ bytes: Uint8Array.from([0]), mime: 'video/mp4' })),
    close: vi.fn(async () => {}),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => stage });
  const focus = createFocus();
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const assets = createAssets({ root });
  const registry = createToolRegistry({
    files, open, focus, turns, agents,
    workers: { get: () => stage } as any,
    assets,
    fonts: { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any,
    exporter: createExporter({ capture: async () => ({ bytes: makePng(10, 10, [1, 2, 3]), mime: 'image/png' }) }),
  });
  let port = 0;
  const api = createApi({ root, port: 0, files, open, agents, events, assets, turns });
  const server = await createHttp({
    port: 0,
    api,
    upload: async (id, bytes, mime) => {
      const file = await files.resolveFileId(id);
      await files.info(file);
      return open.exclusive(file, () => assets.ingestBytes(bytes, files.path(file), mime));
    },
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Expected TCP port');
  port = addr.port;
  cleanups.push(async () => {
    await new Promise<void>(r => server.close(() => r()));
    turns.close();
    await open.close();
    await rm(root, { recursive: true, force: true });
  });
  return { root, port, files, open, assets, registry, api };
}

describe('screens sync core', () => {
  test('reads dimensions from PNG and JPEG headers', () => {
    const png = makePng(786, 1704, [12, 34, 56]);
    expect(imageDimensions(png)).toEqual({ width: 786, height: 1704 });
    // Minimal JPEG with SOF0 marker: width=320 (0x0140), height=640 (0x0280)
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x02, 0x80, 0x01, 0x40, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);
    expect(imageDimensions(jpeg)).toEqual({ width: 320, height: 640 });
  });

  test('sync_screens upserts in place, preserves positions/comments, prunes safely, and surfaces board notes on get_comment_thread', async () => {
    const h = await createTestServer();
    await h.registry.call('open_file', { name: 'App' }, 'Codex');
    const png1 = makePng(786, 1704, [20, 40, 80]);
    const png2 = makePng(786, 1704, [200, 80, 40]);
    const data1 = 'data:image/png;base64,' + Buffer.from(png1).toString('base64');
    const data2 = 'data:image/png;base64,' + Buffer.from(png2).toString('base64');

    const first = JSON.parse((await h.registry.call('sync_screens', {
      fileId: 'App.chort',
      page: 'iOS',
      screens: [
        { key: 'App/HomeView.swift#0', name: 'HomeView', src: data1, scale: 2, note: 'Source: App/HomeView.swift:18\nPreview: Home (iPhone 16 Pro)' },
        { key: 'App/SettingsView.swift#0', name: 'SettingsView', src: data1, width: 393, height: 852, note: 'Source: App/SettingsView.swift:42' },
      ],
    }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(first).toMatchObject({ pageName: 'iOS', added: 2, updated: 0, unchanged: 0, removed: 0 });

    const entry = await h.open.get('App.chort');
    const doc1 = entry.store.snapshot();
    // Empty "Page 1" was renamed to "iOS" rather than leaving an orphan blank page.
    expect(Object.values(doc1.pages).map(p => p.name)).toEqual(['iOS']);
    const homeId = first.boards[0].id as string;
    const settingsId = first.boards[1].id as string;
    expect(extractScreenKey(doc1.nodes[homeId].note)).toBe('App/HomeView.swift#0');

    // Move HomeView manually and leave an open area comment on its Screen child.
    const homeImgId = Object.values(doc1.nodes).find(n => n.parent === homeId && n.type === 'image')!.id;
    await entry.store.commit(human, 'move', {
      name: 'batch',
      args: {
        operations: [
          parseOperation('setStyles', { ids: [homeId], set: [['left', '555px'], ['top', '222px']] }, human),
          parseOperation('addComment', { nodeId: homeImgId, offset: { x: 40, y: 60 }, region: { x: 10, y: 20, width: 80, height: 30 }, text: 'Tighten padding' }, human, '2026-12-25T10:00:00Z'),
        ],
      },
    });
    const revAfterComment = entry.store.rev;

    // Identical re-sync is a strict no-op (no rev bump).
    const noop = JSON.parse((await h.registry.call('sync_screens', {
      fileId: 'App.chort',
      page: 'iOS',
      screens: [
        { key: 'App/HomeView.swift#0', name: 'HomeView', src: data1, scale: 2, note: 'Source: App/HomeView.swift:18\nPreview: Home (iPhone 16 Pro)' },
        { key: 'App/SettingsView.swift#0', name: 'SettingsView', src: data1, width: 393, height: 852, note: 'Source: App/SettingsView.swift:42' },
      ],
    }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(noop).toMatchObject({ added: 0, updated: 0, unchanged: 2, rev: revAfterComment });

    // Re-sync with updated HomeView PNG + prune: SettingsView removed, HomeView updated in place with position & comment preserved.
    const second = JSON.parse((await h.registry.call('sync_screens', {
      fileId: 'App.chort',
      page: 'iOS',
      prune: true,
      screens: [
        { key: 'App/HomeView.swift#0', name: 'HomeView · Updated', src: data2, scale: 2, note: 'Source: App/HomeView.swift:18\nPreview: Home (iPhone 16 Pro)' },
      ],
    }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(second).toMatchObject({ added: 0, updated: 1, unchanged: 0, removed: 1 });
    expect(second.boards[0].id).toBe(homeId);

    const doc2 = entry.store.snapshot();
    expect(doc2.nodes[settingsId]).toBeUndefined();
    expect(doc2.nodes[homeId].styles).toEqual(expect.arrayContaining([['left', '555px'], ['top', '222px']]));
    const commentId = Object.keys(doc2.comments)[0];
    expect(doc2.comments[commentId].nodeId).toBe(homeImgId);

    // Pruning when HomeView still has an open comment must keep it and report keptWithComments.
    const pruneAttempt = planScreenSync(doc2, [], { page: 'iOS', prune: true, actor: human });
    expect(pruneAttempt.removed).toBe(0);
    expect(pruneAttempt.keptWithComments).toEqual([{ key: 'App/HomeView.swift#0', id: homeId, name: 'HomeView · Updated' }]);

    // get_comment_thread surfaces the owning board name + Swift source note directly.
    const thread = JSON.parse((await h.registry.call('get_comment_thread', { fileId: 'App.chort', commentThreadId: commentId }, 'Codex')).text.split('\n').slice(1).join('\n'));
    expect(thread.board).toMatchObject({ id: homeId, name: 'HomeView · Updated', note: expect.stringContaining('Source: App/HomeView.swift:18') });
  });

  test('screens.sync only auto-creates on genuine missing files and validates assets before creating .chort', async () => {
    const h = await createTestServer();
    // Missing file with unresolved asset ref must fail BEFORE creating an orphan .chort folder.
    const fakeAsset = `assets/${'a'.repeat(64)}.png`;
    await expect(h.api('screens.sync', {
      file: 'Ghost.chort',
      screens: [{ key: 'home', name: 'Home', src: fakeAsset, width: 390, height: 844 }],
    })).rejects.toThrow(/Asset not found/);
    expect((await readdir(h.root)).filter(f => !f.startsWith('.') && f.endsWith('.chort'))).toEqual([]);

    // Missing file with empty screens auto-creates cleanly when create !== false.
    const emptyCreated = (await h.api('screens.sync', { file: 'Fresh.chort', screens: [] })).body as { file: string; added: number };
    expect(emptyCreated).toMatchObject({ file: 'Fresh.chort', added: 0 });

    // Corrupt doc.json on an existing .chort must throw (never swallow or create "Corrupt 2.chort").
    await mkdir(join(h.root, 'Corrupt.chort'), { recursive: true });
    await writeFile(join(h.root, 'Corrupt.chort', 'doc.json'), '{corrupt-json', 'utf8');
    await expect(h.api('screens.sync', { file: 'Corrupt.chort', screens: [] })).rejects.toThrow();
    expect((await readdir(h.root)).filter(f => f.startsWith('Corrupt'))).toEqual(['Corrupt.chort']);

    // Existing .chort directory whose doc.json was deleted must not silently create "Damaged 2.chort".
    await mkdir(join(h.root, 'Damaged.chort'), { recursive: true });
    await expect(h.api('screens.sync', { file: 'Damaged.chort', screens: [] })).rejects.toThrow();
    expect((await readdir(h.root)).filter(f => f.startsWith('Damaged'))).toEqual(['Damaged.chort']);
  });

  test('sync_screens bounds concurrent asset ingests and cleans up all newly ingested assets on failure', async () => {
    const h = await createTestServer();
    await h.registry.call('open_file', { name: 'Batch' }, 'Codex');

    let active = 0, peak = 0;
    const origIngest = h.assets.ingest.bind(h.assets);
    const spy = vi.spyOn(h.assets, 'ingest').mockImplementation(async (...args) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise(r => setTimeout(r, 10));
      try { return await origIngest(...args); }
      finally { active--; }
    });

    const manyScreens = Array.from({ length: 20 }, (_, i) => ({
      key: `screen-${i}`,
      name: `Screen ${i}`,
      src: 'data:image/png;base64,' + Buffer.from(makePng(16, 16, [i * 10, 50, 100])).toString('base64'),
    }));
    await h.registry.call('sync_screens', { fileId: 'Batch.chort', screens: manyScreens }, 'Codex');
    expect(peak).toBeLessThanOrEqual(8);
    expect(peak).toBeGreaterThan(1);
    spy.mockRestore();

    // Now test atomic rollback of newly ingested assets when a batch fails mid-way (e.g. video source on screen #5).
    await h.registry.call('open_file', { name: 'Rollback' }, 'Codex');
    const mp4Path = join(h.root, 'bad.mp4');
    await writeFile(mp4Path, Uint8Array.from([0, 0, 0, 20, ...Buffer.from('ftypisom'), 0, 0, 2, 0, ...Buffer.from('isommp41')]));
    const failingBatch = [
      ...Array.from({ length: 5 }, (_, i) => ({
        key: `ok-${i}`,
        name: `OK ${i}`,
        src: 'data:image/png;base64,' + Buffer.from(makePng(12, 12, [100 + i, 20, 30])).toString('base64'),
      })),
      { key: 'bad-video', name: 'BadVideo', src: mp4Path },
    ];
    await expect(h.registry.call('sync_screens', { fileId: 'Rollback.chort', screens: failingBatch }, 'Codex'))
      .rejects.toThrow(/requires an image source/);
    const rollbackAssets = await readdir(join(h.files.path('Rollback.chort'), 'assets')).catch(() => []);
    expect(rollbackAssets).toEqual([]);
  });

  test('planScreenSync skips structuredClone on unchanged syncs, resolves duplicate markers deterministically, and checks deep comments linearly', () => {
    const src = `assets/${'b'.repeat(64)}.png`;
    // Construct two boards with identical [chort-screen: dup] marker in reverse object-key order vs canonical `order`.
    const baseDoc = {
      schema: 2 as const,
      nextId: 20,
      pages: { p1: { id: 'p1', name: 'iOS', order: 'a0', background: '#000' } },
      dividers: {},
      tokens: {},
      tokenMeta: {},
      nodes: {
        n9: {
          id: 'n9', type: 'frame' as const, name: 'Later order', parent: 'p1', order: 'b0',
          styles: [['position', 'absolute'], ['left', '500px'], ['top', '0px'], ['width', '390px'], ['height', '844px']] as [string, string][],
          note: '[chort-screen: dup]',
        },
        n10: { id: 'n10', type: 'image' as const, name: 'Screen', parent: 'n9', order: 'a0', src, styles: [['width', '100%'], ['height', '100%']] as [string, string][] },
        n2: {
          id: 'n2', type: 'frame' as const, name: 'Home', parent: 'p1', order: 'a0',
          styles: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['width', '390px'], ['height', '844px']] as [string, string][],
          note: '[chort-screen: dup]',
        },
        n3: { id: 'n3', type: 'image' as const, name: 'Screen', parent: 'n2', order: 'a0', src, styles: [['width', '100%'], ['height', '100%']] as [string, string][] },
        // Deep descendant chain under n9 with an open comment at leaf n13:
        n11: { id: 'n11', type: 'frame' as const, name: 'G1', parent: 'n9', order: 'a1', styles: [] },
        n12: { id: 'n12', type: 'frame' as const, name: 'G2', parent: 'n11', order: 'a0', styles: [] },
        n13: { id: 'n13', type: 'text' as const, name: 'Leaf', parent: 'n12', order: 'a0', text: 'Hi', styles: [] },
      },
      comments: {
        c1: { id: 'c1', nodeId: 'n13', offset: { x: 1, y: 1 }, status: 'open' as const, messages: [{ author: human, text: 'Keep me', at: '2026-12-25T00:00:00Z' }] },
      },
    };

    const cloneSpy = vi.spyOn(globalThis, 'structuredClone');
    try {
      // Unchanged sync (no prune) picks n2 deterministically (order 'a0' < 'b0') and performs zero structuredClone calls!
      const noopPlan = planScreenSync(baseDoc, [{ key: 'dup', name: 'Home', src, width: 390, height: 844 }], { page: 'iOS', actor: human });
      expect(noopPlan.operations).toHaveLength(0);
      expect(noopPlan.unchanged).toBe(1);
      expect(noopPlan.boards[0].id).toBe('n2');
      expect(cloneSpy).not.toHaveBeenCalled();

      // With prune: true, n2 stays matched while duplicate n9 is protected by its deep descendant open comment (still 0 ops, 0 clones).
      const prunedWithComment = planScreenSync(baseDoc, [{ key: 'dup', name: 'Home', src, width: 390, height: 844 }], { page: 'iOS', prune: true, actor: human });
      expect(prunedWithComment.removed).toBe(0);
      expect(prunedWithComment.keptWithComments).toEqual([{ key: 'dup', id: 'n9', name: 'Later order' }]);
      expect(cloneSpy).not.toHaveBeenCalled();
    } finally {
      cloneSpy.mockRestore();
    }
  });
});

describe('chort xcode sync CLI', () => {
  test('syncs a SnapshotPreviews export directory with JSON sidecars into a .chort file', async () => {
    const h = await createTestServer();
    const exportDir = await mkdtemp(join(tmpdir(), 'chort-snap-dir-'));
    cleanups.push(() => rm(exportDir, { recursive: true, force: true }));

    await writeFile(join(exportDir, 'HomeView_Dark.png'), makePng(1179, 2556, [30, 30, 40]));
    await writeFile(join(exportDir, 'HomeView_Dark.json'), JSON.stringify({
      display_name: 'Dark Mode',
      group: 'MyApp/HomeView.swift',
      context: {
        preview: { line: 42, preferred_color_scheme: 'dark' },
        simulator: { device_name: 'iPhone 16 Pro' },
      },
    }));

    const { stdout } = await execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', '--from', exportDir, '--to', 'SnapshotApp.chort', '--page', 'iOS', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port) } });

    const out = JSON.parse(stdout);
    expect(out).toMatchObject({ file: 'SnapshotApp.chort', pageName: 'iOS', added: 1, updated: 0, unchanged: 0 });
    const entry = await h.open.get('SnapshotApp.chort');
    const doc = entry.store.snapshot();
    const board = doc.nodes[out.boards[0].id];
    expect(board.name).toBe('HomeView · Dark Mode');
    // 1179x2556 on iPhone 16 Pro (3x) -> 393x852 logical pt
    expect(board.styles).toEqual(expect.arrayContaining([['width', '393px'], ['height', '852px']]));
    expect(board.note).toContain('Source: MyApp/HomeView.swift:42');
    expect(board.note).toContain('iPhone 16 Pro, dark');
  });

  test('syncs both iOS and macOS previews through Xcode MCP bridge without modifying the Swift project', async () => {
    const h = await createTestServer();
    const fixtureDir = await mkdtemp(join(tmpdir(), 'chort-xcode-fixture-'));
    cleanups.push(() => rm(fixtureDir, { recursive: true, force: true }));

    const projDir = join(fixtureDir, 'DemoApp.xcodeproj');
    await mkdir(projDir, { recursive: true });
    const iosPng = join(fixtureDir, 'ios-preview.png');
    const macPng = join(fixtureDir, 'mac-preview.png');
    await writeFile(iosPng, makePng(1179, 2556, [40, 120, 220]));
    await writeFile(macPng, makePng(1600, 1000, [220, 120, 40]));

    const mockBridge = join(fixtureDir, 'mock-mcpbridge.mjs');
    await writeFile(mockBridge, `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      let activeDest = 'iPhone 16 Pro';
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-xcode', version: '1.0' } } });
        if (msg.method !== 'tools/call') return;
        const { name, arguments: args } = msg.params;
        const ok = (structured) => send({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: structured, content: [{ type: 'text', text: JSON.stringify(structured) }] } });
        if (name === 'XcodeOpenWorkspace') return ok({ workspaceIdentifier: 'ws1', workspacePath: args.path, activeScheme: 'DemoApp', activeRunDestination: activeDest });
        if (name === 'XcodeCloseWorkspace') return ok({ message: 'closed' });
        if (name === 'XcodeListRunDestinations') return ok({
          activeDestinationDisplayTitle: activeDest,
          destinations: [
            { displayTitle: 'iPhone 16 Pro', group: 'Simulators', isActive: activeDest === 'iPhone 16 Pro', isEligible: true, isSimulator: true, isGenericDevice: false, platformIdentifier: 'com.apple.platform.iphonesimulator' },
            { displayTitle: 'My Mac', group: 'Devices', isActive: activeDest === 'My Mac', isEligible: true, isSimulator: false, isGenericDevice: false, platformIdentifier: 'com.apple.platform.macosx' },
          ],
        });
        if (name === 'XcodeSwitchRunDestination') { activeDest = args.displayTitle; return ok({ activeDestinationDisplayTitle: activeDest, activeSchemeName: 'DemoApp', message: 'switched' }); }
        if (name === 'XcodeGrep') return ok({ results: ['DemoApp/HomeView.swift', 'DemoAppTests/HomeTests.swift'], pattern: args.pattern, searchPath: '.', matchCount: 2, truncated: false });
        if (name === 'XcodeRead') return ok({
          filePath: args.filePath, totalLines: 10, linesRead: 10, startLine: 1, fileSize: 120,
          content: '     1\\timport SwiftUI\\n     2\\t#Preview("Light") { HomeView() }\\n     3\\t// #Preview("Commented Out") { HomeView() }\\n     4\\t#Preview("Dark") { HomeView().preferredColorScheme(.dark) }\\n',
        });
        if (name === 'RenderPreview') {
          const isMac = activeDest === 'My Mac';
          const displayName = args.previewDefinitionIndexInFile === 0 ? 'Light' : 'Dark';
          return ok({
            displayName,
            sourceLineNumber: args.previewDefinitionIndexInFile === 0 ? 2 : 4,
            previewSnapshotPath: isMac ? ${JSON.stringify(macPng)} : ${JSON.stringify(iosPng)},
            renderedDestination: isMac
              ? { deviceModelName: 'My Mac', platformName: 'macOS', systemVersion: '27.0' }
              : { deviceModelName: 'iPhone 16 Pro', platformName: 'iOS Simulator', systemVersion: '27.0' },
          });
        }
        send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: 'Unknown tool ' + name }] } });
      });
    `);

    const { stdout } = await execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', projDir, '--platform', 'both', '--to', 'DemoApp.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port), CHORT_XCODE_BRIDGE: mockBridge } });

    const out = JSON.parse(stdout);
    expect(out.file).toBe('DemoApp.chort');
    expect(out.pages).toHaveLength(2);
    expect(out.pages[0]).toMatchObject({ pageName: 'iOS', destination: 'iPhone 16 Pro', added: 2 });
    expect(out.pages[1]).toMatchObject({ pageName: 'macOS', destination: 'My Mac', added: 2 });

    const entry = await h.open.get('DemoApp.chort');
    const doc = entry.store.snapshot();
    expect(Object.values(doc.pages).map(p => p.name).sort()).toEqual(['iOS', 'macOS']);
    const iosBoard = doc.nodes[out.pages[0].boards[1].id];
    const macBoard = doc.nodes[out.pages[1].boards[0].id];
    expect(iosBoard.name).toBe('HomeView · Dark');
    expect(iosBoard.styles).toEqual(expect.arrayContaining([['width', '393px'], ['height', '852px']]));
    expect(iosBoard.note).toContain('Source: DemoApp/HomeView.swift:4');
    expect(macBoard.name).toBe('HomeView · Light');
    // 1600x1000 on My Mac (2x) -> 800x500 logical pt
    expect(macBoard.styles).toEqual(expect.arrayContaining([['width', '800px'], ['height', '500px']]));
  });

  test('validates duplicate/invalid keys in --from DIR before creating files or uploading, and hardens mcpbridge timeout/EPIPE/snapshots', async () => {
    const h = await createTestServer();
    const badDir = await mkdtemp(join(tmpdir(), 'chort-bad-dir-'));
    const bridgeDir = await mkdtemp(join(tmpdir(), 'chort-bridge-hard-'));
    cleanups.push(() => rm(badDir, { recursive: true, force: true }));
    cleanups.push(() => rm(bridgeDir, { recursive: true, force: true }));

    // 1. Duplicate keys via sidecars in --from DIR -> fails before creating DupApp.chort.
    await writeFile(join(badDir, 'A.png'), makePng(100, 100, [10, 20, 30]));
    await writeFile(join(badDir, 'A.json'), JSON.stringify({ group: 'App/View.swift', display_name: 'Same' }));
    await writeFile(join(badDir, 'B.png'), makePng(100, 100, [40, 50, 60]));
    await writeFile(join(badDir, 'B.json'), JSON.stringify({ group: 'App/View.swift', display_name: 'Same' }));

    await expect(execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', '--from', badDir, '--to', 'DupApp.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port) } })).rejects.toThrow(/Duplicate screen key/);
    expect((await readdir(h.root)).filter(f => !f.startsWith('.') && f.endsWith('.chort'))).toEqual([]);

    // 2. Invalid key containing ']' in --from DIR -> fails before creating BadKeyApp.chort.
    await writeFile(join(badDir, 'B.json'), JSON.stringify({ group: 'App/View.swift', display_name: 'Bad]Key' }));
    await expect(execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', '--from', badDir, '--to', 'BadKeyApp.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port) } })).rejects.toThrow(/Invalid screen key/);
    expect((await readdir(h.root)).filter(f => !f.startsWith('.') && f.endsWith('.chort'))).toEqual([]);

    // 3. Hung mcpbridge -> enforces CHORT_XCODE_TIMEOUT_MS cleanly without hanging in finally.
    const projDir = join(bridgeDir, 'Hung.xcodeproj');
    await mkdir(projDir, { recursive: true });
    const hungBridge = join(bridgeDir, 'hung-bridge.mjs');
    await writeFile(hungBridge, `process.stdin.resume(); setInterval(() => {}, 1000);`);
    await expect(execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', projDir, '--to', 'Hung.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port), CHORT_XCODE_BRIDGE: hungBridge, CHORT_XCODE_TIMEOUT_MS: '80' } }))
      .rejects.toThrow(/timed out after 80ms/);

    // 4. Bridge that floods stderr and immediately destroys stdin/exits (EPIPE + stderr cap).
    const epipeBridge = join(bridgeDir, 'epipe-bridge.mjs');
    await writeFile(epipeBridge, `
      process.stderr.write('X'.repeat(40000) + 'FATAL_BRIDGE_TAIL\\n');
      process.stdin.destroy();
      setTimeout(() => process.exit(2), 10);
    `);
    await expect(execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', projDir, '--to', 'Epipe.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port), CHORT_XCODE_BRIDGE: epipeBridge } }))
      .rejects.toThrow(/FATAL_BRIDGE_TAIL/);

    // 5. Bridge returning a symlink or non-image file in previewSnapshotPath -> rejected cleanly.
    const realPng = join(bridgeDir, 'real.png');
    const linkPng = join(bridgeDir, 'link.png');
    const textFake = join(bridgeDir, 'not-an-image.png');
    await writeFile(realPng, makePng(100, 100, [1, 2, 3]));
    await symlink(realPng, linkPng);
    await writeFile(textFake, 'not-a-png-file', 'utf8');
    const badSnapBridge = join(bridgeDir, 'badsnap-bridge.mjs');
    await writeFile(badSnapBridge, `
      import { createInterface } from 'node:readline';
      const rl = createInterface({ input: process.stdin });
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      rl.on('line', (line) => {
        if (!line.trim()) return;
        const msg = JSON.parse(line);
        if (msg.method === 'initialize') return send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1.0' } } });
        if (msg.method !== 'tools/call') return;
        const { name, arguments: args } = msg.params;
        const ok = (s) => send({ jsonrpc: '2.0', id: msg.id, result: { structuredContent: s, content: [{ type: 'text', text: JSON.stringify(s) }] } });
        if (name === 'XcodeOpenWorkspace') return ok({ workspaceIdentifier: 'ws1' });
        if (name === 'XcodeCloseWorkspace') return ok({ message: 'closed' });
        if (name === 'XcodeGrep') return ok({ results: ['App/A.swift'] });
        if (name === 'XcodeRead') return ok({ content: '#Preview("A") { A() }\\n#Preview("B") { B() }' });
        if (name === 'RenderPreview') {
          return ok({ previewSnapshotPath: args.previewDefinitionIndexInFile === 0 ? ${JSON.stringify(linkPng)} : ${JSON.stringify(textFake)} });
        }
      });
    `);
    await expect(execFileAsync(process.execPath, [
      CLI, 'xcode', 'sync', projDir, '--to', 'BadSnap.chort', '--json',
    ], { env: { ...process.env, CHORT_PORT: String(h.port), CHORT_XCODE_BRIDGE: badSnapBridge } }))
      .rejects.toThrow(/not a regular file.*not a valid PNG, WebP, or JPEG/);
  });
});
