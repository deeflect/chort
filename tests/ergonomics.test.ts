import { afterEach, describe, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import { createIcons } from '../src/core/icons.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createApi } from '../src/core/api.ts';
import { createHttp } from '../src/core/http.ts';
import { serialize } from '../src/core/doc/file.ts';
import { validate } from '../src/core/doc/validate.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { getJsx } from '../src/shared/jsx.ts';
import type { Doc, Normalized } from '../src/shared/worker.ts';

const execFileAsync = promisify(execFile);
const roots: string[] = [];
const human = { kind: 'human' as const, id: 'local', name: 'You' };
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function setupTools() {
  const root = await mkdtemp(join(tmpdir(), 'chort-ergo-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(),
    normalize: vi.fn(async (html: string): Promise<Normalized> => {
      const text = { type: 'text' as const, name: 'Text', styles: [], text: html.replace(/<[^>]+>/g, '') };
      return { nodes: [html.startsWith('<div') ? { type: 'frame', name: 'Box', styles: [], children: [text] } : text], ignoredStyles: {}, warnings: [] };
    }),
    sanitizeMarkup: vi.fn(async (markup: { text?: string; svg?: string }) => markup),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 320, height: 180 }]))),
    computed: vi.fn(async () => ({})),
    fontFamilies: vi.fn(async () => ['Inter']),
    imageJpeg: vi.fn(async () => ({ data: 'AA==', width: 2, height: 1 })),
    combinedPdf: vi.fn(async () => Uint8Array.from([37, 80, 68, 70])),
    textValues: vi.fn(async () => ({})),
    check: vi.fn(async () => ({ issues: [] })),
    rect: vi.fn(async () => ({ x: 0, y: 0, width: 320, height: 180 })),
    measureContent: vi.fn(async (_id: string, axes: 'height' | 'width' | 'both') => axes === 'width' ? { width: 260, height: 180 } : axes === 'height' ? { width: 320, height: 640 } : { width: 260, height: 520 }),
    capture: vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png', box: { x: 0, y: 0, width: 320, height: 180 } })),
    captureSheet: vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png', width: 680, height: 220 })),
    record: vi.fn(async (_n: string, format: string) => ({ bytes: Uint8Array.from([0]), mime: `video/${format}` })),
    close: vi.fn(async () => {}),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => stage });
  const focus = createFocus();
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const assets = createAssets({ root });
  const icons = createIcons({
    root,
    fetch: (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('/search?')) return new Response(JSON.stringify({ total: 2, icons: ['lucide:arrow-right', 'lucide:check'] }));
      if (s.includes('/lucide.json')) return new Response(JSON.stringify({ width: 24, height: 24, icons: { 'arrow-right': { body: '<path d="M5 12h14"/>' }, check: { body: '<path d="M20 6L9 17l-5-5"/>' } } }));
      return new Response('Not found', { status: 404 });
    }) as typeof fetch,
  });
  const exporter = createExporter({ capture: async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png' }) });
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers: { get: () => stage } as any, assets, fonts: { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any, icons, exporter });
  const call = (name: string, args: Record<string, unknown> = {}) => registry.call(name, args, 'Codex');
  const close = async () => { turns.close(); await open.close(); };
  return { root, events, files, open, focus, stage, agents, assets, exporter, registry, call, close };
}

const json = (text: string) => JSON.parse(text.slice(text.indexOf('\n') + 1));

describe('Token themes', () => {
  it('supports theme overrides, renames, deletions, CSS/Tailwind/shadcn export, import_tokens, serialization, and JSX', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Themed' });
      const board = json((await h.call('create_artboard', { name: 'Hero', styles: { width: '1280px', height: '720px' }, theme: 'dark' })).text);
      const boardId = board.created[0].id as string;

      await h.call('set_tokens', {
        tokens: [
          { name: '--background', type: 'color', value: '#ffffff', themes: { dark: '#0a0a0a', brand: '#f5f0ff' } },
          { name: '--surface', type: 'color', value: 'var(--background)', themes: { dark: 'var(--background)' } },
        ],
      });

      const tokensJson = json((await h.call('get_tokens', { format: 'json' })).text);
      expect(tokensJson.find((t: { name: string }) => t.name === '--background')?.themes).toEqual({ dark: '#0a0a0a', brand: '#f5f0ff' });

      const shadcnCss = (await h.call('get_tokens', { format: 'shadcn' })).text;
      expect(shadcnCss).toContain(':root {');
      expect(shadcnCss).toContain('.dark {');
      expect(shadcnCss).toContain('--background: #0a0a0a;');
      expect(shadcnCss).toContain('[data-theme="brand"] {');

      const tailwindCss = (await h.call('get_tokens', { format: 'tailwind' })).text;
      expect(tailwindCss).toContain('@theme {');
      expect(tailwindCss).toContain('[data-theme="dark"] {');
      expect(tailwindCss).toContain('--color-background: #0a0a0a;');

      // Rename updates theme keys AND alias references inside theme values.
      await h.call('set_tokens', { tokens: [{ name: '--background', newName: '--canvas-bg' }] });
      const entry = await h.open.get('Themed.chort');
      const docAfterRename = entry.store.snapshot();
      expect(docAfterRename.themes?.dark?.['--canvas-bg']).toBe('#0a0a0a');
      expect(docAfterRename.themes?.dark?.['--surface']).toBe('var(--canvas-bg)');

      // Serialize + validate roundtrip preserves themes and node.theme.
      const saved = JSON.parse(serialize(docAfterRename)) as Doc;
      expect(() => validate(saved)).not.toThrow();
      expect(saved.themes?.dark?.['--canvas-bg']).toBe('#0a0a0a');
      expect(saved.nodes[boardId]?.theme).toBe('dark');

      // JSX includes data-theme.
      expect(getJsx(docAfterRename, boardId, {}, { format: 'inline-styles' })).toContain('data-theme="dark"');

      // import_tokens parses .dark and [data-theme="..."] blocks cleanly.
      const imp = json((await h.call('import_tokens', {
        css: ':root { --foreground: #111111; } .dark { --foreground: #fafafa; } [data-theme="warm"] { --foreground: #2b1e16; }',
      })).text);
      expect(imp.themes).toEqual(expect.arrayContaining(['dark', 'warm']));
      expect(entry.store.snapshot().themes?.dark?.['--foreground']).toBe('#fafafa');
      expect(entry.store.snapshot().themes?.warm?.['--foreground']).toBe('#2b1e16');

      // Deleting a theme clears node.theme references cleanly.
      await h.call('set_tokens', { deleteThemes: ['dark'] });
      expect(entry.store.snapshot().themes?.dark).toBeUndefined();
      expect(entry.store.snapshot().nodes[boardId]?.theme).toBeUndefined();
    } finally { await h.close(); }
  });

  it('renders node.theme, previewTheme, measureContent, and captureSheet in real headless Chromium', async () => {
    const vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
    await vite.listen();
    const port = (vite.httpServer!.address() as { port: number }).port;
    const workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${port}` });
    try {
      const doc: Doc = {
        schema: 2, nextId: 5,
        pages: { p1: { id: 'p1', name: 'Main', order: 'a0', background: '#0A0A0A' } },
        dividers: {},
        nodes: {
          n2: { id: 'n2', type: 'frame', name: 'Card', parent: 'p1', order: 'a0', styles: [['width', '240px'], ['height', '80px'], ['padding', '16px'], ['background-color', 'var(--bg)'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '12px']], theme: 'dark' },
          n3: { id: 'n3', type: 'frame', name: 'Inner', parent: 'n2', order: 'a0', styles: [['width', '140px'], ['height', '160px'], ['background-color', 'var(--accent)']] },
        },
        tokens: { '--bg': '#ffffff', '--accent': '#2563eb' },
        tokenMeta: { '--bg': { type: 'color' }, '--accent': { type: 'color' } },
        themes: { dark: { '--bg': '#111111' }, warm: { '--bg': '#fff7ed' } },
        comments: {},
      };
      const stage = workers.open('real.chort', doc);
      // Authored theme='dark' resolves --bg to rgb(17, 17, 17).
      const computed = await stage.computed(['n2']);
      expect(computed.n2?.styles['background-color']).toBe('rgb(17, 17, 17)');

      // measureContent('height') returns the CSS height (160px content-box for 160px child with default content-box).
      const fitH = await stage.measureContent('n2', 'height');
      expect(fitH?.width).toBe(240);
      expect(fitH?.height).toBe(160);

      // measureContent('both') hugs width (140px content-box) and height (160px content-box).
      const fitBoth = await stage.measureContent('n2', 'both');
      expect(fitBoth?.width).toBe(140);
      expect(fitBoth?.height).toBe(160);

      // captureSheet renders a real multi-theme WebP contact sheet without mutating the doc.
      const sheet = await stage.captureSheet('n2', 'webp', 1, [
        { label: 'default', theme: 'default' },
        { label: 'dark', theme: 'dark' },
        { label: 'warm', theme: 'warm' },
      ], { maxLongEdge: 1200 });
      expect(sheet.mime).toBe('image/webp');
      expect(sheet.bytes.byteLength).toBeGreaterThan(200);
      expect(sheet.width).toBeGreaterThan(240 * 2);

      // Authored theme is still intact after non-mutating sheet preview.
      const after = await stage.computed(['n2']);
      expect(after.n2?.styles['background-color']).toBe('rgb(17, 17, 17)');
    } finally {
      await workers.close();
      await vite.close();
    }
  }, 30_000);
});

describe('fit_to_content & contact sheets', () => {
  it('snaps frame size via write_html(fitToContent) and update_styles(fitToContent)', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Fit' });
      const boardId = json((await h.call('create_artboard', { name: 'Landing', styles: { width: '320px', height: '180px' } })).text).created[0].id as string;

      const wrote = json((await h.call('write_html', { targetNodeId: boardId, html: '<div>Hello world</div>', fitToContent: 'height' })).text);
      expect(wrote.fitted).toEqual({ id: boardId, width: 320, height: 640 });
      const entry = await h.open.get('Fit.chort');
      expect(Object.fromEntries(entry.store.snapshot().nodes[boardId].styles).height).toBe('640px');
      expect(Object.fromEntries(entry.store.snapshot().nodes[boardId].styles).width).toBe('320px');

      const updated = json((await h.call('update_styles', { updates: [{ nodeIds: [boardId], fitToContent: 'both' }] })).text);
      expect(updated.fitted?.[boardId]).toEqual({ width: 260, height: 520 });
      expect(Object.fromEntries(entry.store.snapshot().nodes[boardId].styles).width).toBe('260px');
      expect(Object.fromEntries(entry.store.snapshot().nodes[boardId].styles).height).toBe('520px');
    } finally { await h.close(); }
  });

  it('rejects a non-frame fitToContent before any commit, and turns a failed fit after the write into a warning', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'FitSafe' });
      const boardId = json((await h.call('create_artboard', { name: 'Landing', styles: { width: '320px', height: '180px' } })).text).created[0].id as string;
      const textId = json((await h.call('write_html', { targetNodeId: boardId, html: '<p>Hi</p>' })).text).created[0].id as string;
      const entry = await h.open.get('FitSafe.chort');
      const rev = entry.store.rev;
      await expect(h.call('update_styles', { updates: [{ nodeIds: [boardId], styles: { color: 'red' } }, { nodeIds: [textId], fitToContent: 'height' }] })).rejects.toThrow(`fitToContent requires a frame node: ${textId}`);
      expect(entry.store.rev).toBe(rev);

      h.stage.measureContent.mockRejectedValueOnce(Error('Cancelled'));
      const updated = json((await h.call('update_styles', { updates: [{ nodeIds: [boardId], styles: { color: 'blue' }, fitToContent: 'height' }] })).text);
      expect(updated).toMatchObject({ updated: [boardId], warnings: ['fitToContent skipped: Cancelled'] });
      expect(updated.fitted).toBeUndefined();
      expect(Object.fromEntries(entry.store.snapshot().nodes[boardId].styles).color).toBe('blue');

      h.stage.measureContent.mockRejectedValueOnce(Error('Cancelled'));
      const wrote = json((await h.call('write_html', { targetNodeId: boardId, html: '<p>More</p>', fitToContent: 'height' })).text);
      expect(wrote.created).toHaveLength(1);
      expect(wrote.warnings).toContain('fitToContent skipped: Cancelled');
    } finally { await h.close(); }
  });

  it('update_styles and set_text_content return scoped design-check warnings for what they touched', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Warn' });
      const boardId = json((await h.call('create_artboard', { name: 'Landing', styles: { width: '320px', height: '180px' } })).text).created[0].id as string;
      const textId = json((await h.call('write_html', { targetNodeId: boardId, html: '<p>Hi</p>' })).text).created[0].id as string;
      h.stage.check.mockImplementationOnce((async (_id: string, nodes?: string[]) => ({ issues: [{ rule: 'contrast', nodeId: textId, message: 'Low contrast', status: 'unchecked' }, { rule: 'spread', nodeId: textId, message: 'Many sizes' }].filter(issue => nodes?.includes(issue.nodeId)) })) as any);
      const styled = json((await h.call('update_styles', { updates: [{ nodeIds: [textId], styles: { color: '#eee' } }] })).text);
      expect(styled.warnings).toEqual([`[${textId}] Low contrast (unchecked)`]);
      expect(h.stage.check).toHaveBeenLastCalledWith(boardId, [textId]);
      h.stage.check.mockImplementationOnce((async () => ({ issues: [{ rule: 'tiny-text', nodeId: textId, message: 'Tiny text' }] })) as any);
      expect(json((await h.call('set_text_content', { updates: [{ nodeId: textId, html: 'Hello' }] })).text).warnings).toEqual([`[${textId}] Tiny text`]);
      const clean = json((await h.call('update_styles', { updates: [{ nodeIds: [textId], styles: { color: '#111' } }] })).text);
      expect(clean.warnings).toBeUndefined();
      // A component state delta does not render as the canvas stands, so it is not checked.
      const checks = h.stage.check.mock.calls.length;
      await h.call('update_styles', { updates: [{ nodeIds: [boardId], styles: { color: 'red' }, state: 'hover' }] }).catch(() => {});
      expect(h.stage.check.mock.calls.length).toBe(checks);
    } finally { await h.close(); }
  });

  it('caps design-check warnings so a write result keeps its rev', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Cap' });
      const boardId = json((await h.call('create_artboard', { name: 'Landing', styles: { width: '320px', height: '180px' } })).text).created[0].id as string;
      const textId = json((await h.call('write_html', { targetNodeId: boardId, html: '<p>Hi</p>' })).text).created[0].id as string;
      h.stage.check.mockImplementationOnce((async () => ({ issues: Array.from({ length: 50 }, (_, i) => ({ rule: 'tiny-text', nodeId: textId, message: `Tiny text ${i}` })) })) as any);
      const styled = json((await h.call('update_styles', { updates: [{ nodeIds: [textId], styles: { color: '#eee' } }] })).text);
      expect(styled.warnings).toHaveLength(9);
      expect(styled.warnings.at(-1)).toBe('42 more; run check_design to inspect all.');
      expect(styled.rev).toEqual(expect.any(Number));
    } finally { await h.close(); }
  });

  it('captures component state and token theme contact sheets via get_screenshot', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Sheets' });
      const boardId = json((await h.call('create_artboard', { name: 'Button', styles: { width: '200px', height: '48px' } })).text).created[0].id as string;
      await h.call('create_component', { nodeId: boardId });
      await h.call('manage_states', { action: 'edit', nodeId: boardId, add: ['hover', 'disabled'] });
      await h.call('set_tokens', { tokens: [{ name: '--bg', type: 'color', value: '#fff', themes: { dark: '#111' } }] });

      const stateSheet = await h.call('get_screenshot', { nodeId: boardId, states: 'all' });
      expect(stateSheet.text).toContain('states [default, hover, disabled]');
      expect(stateSheet.images).toHaveLength(1);
      expect(h.stage.captureSheet).toHaveBeenCalledWith(boardId, 'webp', 1, [
        { label: 'default', state: 'default' },
        { label: 'hover', state: 'hover' },
        { label: 'disabled', state: 'disabled' },
      ], { maxLongEdge: 1200 });

      const themeSheet = await h.call('get_screenshot', { nodeId: boardId, themes: 'all' });
      expect(themeSheet.text).toContain('themes [default, dark]');
      expect(h.stage.captureSheet).toHaveBeenLastCalledWith(boardId, 'webp', 1, [
        { label: 'default', theme: 'default' },
        { label: 'dark', theme: 'dark' },
      ], { maxLongEdge: 1200 });

      const region = { x: 15, y: 5, width: 20, height: 40 };
      await h.call('get_screenshot', { nodeId: boardId, states: 'all', region, maxAspect: 1 });
      expect(h.stage.captureSheet).toHaveBeenLastCalledWith(boardId, 'webp', 1, expect.any(Array), { maxLongEdge: 1200, region, maxAspect: 1 });

      const box = { x: 0, y: 0, width: 320, height: 4000 };
      h.stage.rect.mockResolvedValueOnce(box);
      h.stage.capture.mockResolvedValueOnce({ box, mime: 'image/png', bytes: Uint8Array.of(1) });
      const settings = { nodeId: boardId, state: 'hover', theme: 'dark', scale: 2, format: 'png', maxLongEdge: 900 };
      const tall = await h.call('get_screenshot', settings);
      expect(json(tall.text).next[0].args).toEqual({ ...settings, fileId: 'Sheets.chort', region: { x: 0, y: 640, width: 320, height: 640 } });

      await expect(h.call('get_screenshot', { nodeId: boardId, states: 'all', themes: 'all' })).rejects.toThrow(/not both/i);
      await expect(h.call('get_screenshot', { nodeId: boardId, theme: 'nope' })).rejects.toThrow(/Unknown theme/i);
    } finally { await h.close(); }
  });
});

describe('search_icons', () => {
  const offline = vi.fn<typeof fetch>(() => { throw Error('Unexpected network request'); });

  it('defaults billing to Lucide outline and returns query-specific counts within the local latency budget', async () => {
    const library = createIcons({ root: '.', fetch: offline });
    const times: number[] = [];
    for (let i = 0; i < 25; i++) {
      const start = performance.now();
      const result = await library.lookup({ query: 'billing' });
      times.push(performance.now() - start);
      expect(result.appliedStyle).toBe('outline');
      expect(result.appliedPack).toBe('lucide');
      expect(result.availablePacks?.lucide).toBe(result.total);
      expect(result.availableStyles?.outline).toBeGreaterThanOrEqual(result.total ?? 0);
      expect(result.availableStyles?.solid).toBeGreaterThan(0);
      expect(result.icons).toHaveLength(8);
      expect(result.icons.every(hit => hit.id.startsWith('lucide:') && hit.style === 'outline' && hit.license && hit.svg)).toBe(true);
    }
    expect(times.sort((a, b) => a - b)[12]).toBeLessThan(5);
    expect(offline).not.toHaveBeenCalled();
  });

  it.each([
    ['outline', 'lucide'], ['thin', 'ph'], ['solid', 'heroicons'], ['duotone', 'ph'], ['sharp', 'ic'],
  ] as const)('locks the tool to %s and single pack %s without mixing packs', async (style, pack) => {
    const h = await setupTools();
    try {
      const result = json((await h.call('search_icons', { query: 'settings', style, limit: 30, includeSvg: false })).text);
      expect(result.appliedStyle).toBe(style);
      expect(result.appliedPack).toBe(pack);
      expect(result.icons.length).toBeGreaterThan(0);
      expect(result.icons.every((hit: { id: string; style: string; svg?: string }) => hit.id.startsWith(pack + ':') && hit.style === style && !hit.svg)).toBe(true);
    } finally { await h.close(); }
  });

  it('intersects pack and style, resolves exact IDs in order and keeps local misses offline', async () => {
    const library = createIcons({ root: '.', fetch: offline });
    const result = await library.lookup({ query: 'arrow right', prefix: 'ph', style: 'duotone', limit: 3 });
    expect(result.icons.length).toBeGreaterThan(0);
    for (const hit of result.icons) {
      expect(hit.id).toMatch(/^ph:.*-duotone$/);
      expect(hit).toMatchObject({ style: 'duotone', license: 'MIT' });
      expect(hit.svg).toContain('opacity=');
    }
    const exact = await library.lookup({ icons: ['lucide:arrow-right', 'ph:gear-duotone'], size: 20 });
    expect(exact.icons.map(hit => hit.id)).toEqual(['lucide:arrow-right', 'ph:gear-duotone']);
    expect(exact.icons[0].svg).toContain('width="20" height="20"');
    expect((await library.lookup({ query: 'gear', prefix: 'ph' })).availableStyles?.thin).toBeGreaterThan(0);
    expect((await library.lookup({ query: 'xyzmissing', prefix: 'ph' })).icons).toEqual([]);
    expect((await library.lookup({ query: 'gear', prefix: 'unknown', style: 'thin' })).icons).toEqual([]);
    expect((await library.lookup({ icons: ['ph:gear-duotone', 'lucide:arrow-right'], style: 'thin' })).missing).toEqual(['ph:gear-duotone', 'lucide:arrow-right']);
    expect(offline).not.toHaveBeenCalled();
  });

  it('searches Iconify, sanitizes SVGs, resolves aliases, and serves repeat lookups from local cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-icons-')); roots.push(root);
    let fetches = 0;
    const mockFetch = (async (url: string | URL) => {
      fetches++;
      const s = String(url);
      if (s.includes('/search?')) return new Response(JSON.stringify({ total: 1, icons: ['fixture:sparkle'] }));
      if (s.includes('/fixture.json')) return new Response(JSON.stringify({
        width: 24, height: 24,
        icons: { sparkle: { body: '<path onclick="alert(1)" d="M12 2l2 7h7"/><script>evil()</script>' } },
        aliases: { star: { parent: 'sparkle' } },
      }));
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const icons = createIcons({ root, fetch: mockFetch });
    const first = await icons.lookup({ query: 'sparkle', prefix: 'fixture', limit: 4, size: 20 });
    expect(first.icons).toHaveLength(1);
    expect(first.icons[0].id).toBe('fixture:sparkle');
    expect(first.icons[0].svg).toContain('width="20" height="20"');
    expect(first.icons[0].svg).not.toContain('<script');
    expect(first.icons[0].svg).not.toContain('onclick');
    expect(fetches).toBe(2);
    const fetchesAfterFirst = fetches;

    // Second instance reading the same workspace cache dir hits disk with 0 fetches.
    const coldIcons = createIcons({ root, fetch: mockFetch });
    const cached = await coldIcons.lookup({ icons: ['fixture:sparkle'], size: 16 });
    expect(cached.icons[0].svg).toContain('width="16" height="16"');
    expect(fetches).toBe(fetchesAfterFirst);

    // Alias resolves cleanly.
    const aliasRes = await icons.lookup({ icons: ['fixture:star'] });
    expect(aliasRes.icons[0].id).toBe('fixture:star');
    expect(aliasRes.icons[0].svg).toContain('<path');
  });
});

describe('chort wait & CLI parity', () => {
  it('blocks until human comment arrives, supports since + timeout exit code 6, and runs files/tokens/comments/screenshot via CLI', async () => {
    const h = await setupTools();
    const api = createApi({ events: h.events, root: h.root, port: 0, files: h.files, open: h.open, agents: h.agents, exporter: h.exporter, assets: h.assets });
    const server = await createHttp({ port: 0, api });
    const port = (server.address() as { port: number }).port;
    const cli = join(process.cwd(), 'bin', 'chort.mjs');
    const runCli = (args: string[]) => execFileAsync(process.execPath, [cli, ...args], { env: { ...process.env, CHORT_PORT: String(port) } });

    try {
      await h.call('open_file', { name: 'WaitTest' });
      const boardId = json((await h.call('create_artboard', { name: 'Hero', styles: { width: '800px', height: '600px' } })).text).created[0].id as string;
      await h.call('set_tokens', { tokens: [{ name: '--primary', type: 'color', value: '#111111', themes: { dark: '#ffffff' } }] });

      // chort files
      const filesOut = JSON.parse((await runCli(['files', '--json'])).stdout);
      expect(filesOut.some((f: { file: string }) => f.file === 'WaitTest.chort')).toBe(true);

      // chort tokens --format shadcn
      const tokensOut = (await runCli(['tokens', 'WaitTest.chort', '--format', 'shadcn'])).stdout;
      expect(tokensOut).toContain('.dark {');
      expect(tokensOut).toContain('--primary: #ffffff;');

      // chort screenshot writes PNG to disk
      const outPng = join(h.root, 'shot.png');
      const shotOut = JSON.parse((await runCli(['screenshot', 'WaitTest.chort', boardId, '--out', outPng, '--json'])).stdout);
      expect(shotOut.path).toBe(outPng);
      expect((await readFile(outPng)).byteLength).toBeGreaterThan(0);

      // chort wait times out with exit code 6
      const timedOut = await runCli(['wait', 'WaitTest.chort', '--timeout', '0.1', '--json']).catch(err => err);
      expect(timedOut.code).toBe(6);
      expect(JSON.parse(timedOut.stdout).timedOut).toBe(true);

      // chort wait wakes up on human comment (ignores agent commits)
      const since = new Date().toISOString();
      const waitConnected = new Promise<void>(resolve => {
        const onReq = (req: { url?: string }) => { if (req.url?.startsWith('/api')) { server.off('request', onReq); setTimeout(resolve, 50); } };
        server.on('request', onReq);
      });
      const waiting = runCli(['wait', 'WaitTest.chort', '--timeout', '5', '--json']);
      await waitConnected;
      // Agent write should NOT wake wait:
      await h.call('rename_nodes', { updates: [{ nodeId: boardId, name: 'Hero v2' }] });
      const entry = await h.open.get('WaitTest.chort');
      await entry.store.commit(human, 'h1', parseOperation('addComment', { nodeId: boardId, offset: { x: 10, y: 10 }, text: 'Make CTA louder' }, human));
      const woke = JSON.parse((await waiting).stdout);
      expect(woke).toMatchObject({ timedOut: false, event: 'comment', file: 'WaitTest.chort', nodeId: boardId, text: 'Make CTA louder' });

      // --since returns immediately when a human comment already landed after `since`.
      const immediate = JSON.parse((await runCli(['wait', 'WaitTest.chort', '--since', since, '--timeout', '2', '--json'])).stdout);
      expect(immediate).toMatchObject({ timedOut: false, event: 'comment', text: 'Make CTA louder' });

      // --since compares instants: a local-offset timestamp an hour after the comment must not wake on it,
      // even though it sorts before the comment's UTC string; the same instant an hour before does wake.
      const offset = (ms: number) => { const d = new Date(ms - 8 * 3_600_000); return `${d.toISOString().slice(0, 19)}-08:00`; };
      const commentAt = Date.parse(woke.at);
      const later = await runCli(['wait', 'WaitTest.chort', '--since', offset(commentAt + 3_600_000), '--timeout', '0.1', '--json']).catch(err => err);
      expect(later.code).toBe(6);
      expect(JSON.parse(later.stdout).timedOut).toBe(true);
      const earlier = JSON.parse((await runCli(['wait', 'WaitTest.chort', '--since', offset(commentAt - 3_600_000), '--timeout', '2', '--json'])).stdout);
      expect(earlier).toMatchObject({ timedOut: false, event: 'comment', text: 'Make CTA louder' });
      const bad = await runCli(['wait', 'WaitTest.chort', '--since', 'yesterday', '--timeout', '1', '--json']).catch(err => err);
      expect(bad.code).not.toBe(0);
      expect(`${bad.stdout}${bad.stderr}`).toContain('since must be an ISO 8601 timestamp');

      // chort comments lists the comment
      const commentsOut = JSON.parse((await runCli(['comments', 'WaitTest.chort', '--json'])).stdout);
      expect(commentsOut).toHaveLength(1);
      expect(commentsOut[0].messages[0].text).toBe('Make CTA louder');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await h.close();
    }
  }, 15_000);

  it('accepts fileId on get_guide, empty updates as no-ops, and hints maxLongEdge for maxDimension', async () => {
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'NoopTest' });
      expect((await h.call('get_guide', { fileId: 'NoopTest.chort', topic: 'media' })).text).toContain('Video layer');
      const u = JSON.parse((await h.call('update_styles', { fileId: 'NoopTest.chort', updates: [] })).text.split('\n')[1]);
      expect(u).toMatchObject({ updated: [] });
      const r = JSON.parse((await h.call('rename_nodes', { fileId: 'NoopTest.chort', updates: [] })).text.split('\n')[1]);
      expect(r).toMatchObject({ renamed: [] });
      const i = JSON.parse((await h.call('set_image', { fileId: 'NoopTest.chort', updates: [] })).text.split('\n')[1]);
      expect(i).toMatchObject({ updated: [] });
      await expect(h.call('get_screenshot', { fileId: 'NoopTest.chort', nodeId: 'n1', maxDimension: 800 })).rejects.toThrow(/use "maxLongEdge"/);
    } finally {
      await h.close();
    }
  });

  it('sorts files ahead of folders, validates set_notes cleanly, and encodes compare_url diffs as capped WebP', async () => {
    const { PNG } = await import('pngjs');
    const makePng = (w: number, h: number, r: number) => {
      const png = new PNG({ width: w, height: h });
      for (let i = 0; i < png.data.length; i += 4) { png.data[i] = r; png.data[i + 3] = 255; }
      return new Uint8Array(PNG.sync.write(png));
    };
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'Design' });
      const board = json((await h.call('create_artboard', { name: 'Landing', styles: { width: '1440px', height: '2400px' } })).text).created[0].id as string;
      await h.call('manage_resources', { action: 'create_file', name: 'ClosedFile' });
      await new Promise(r => setTimeout(r, 20));
      await h.call('manage_resources', { action: 'create_folder', name: 'NewerFolder' });

      const listed = json((await h.call('list_resources', {})).text).items as { id: string; type: string }[];
      expect(listed.map(item => item.id)).toEqual(['Design.chort', 'ClosedFile.chort', 'NewerFolder']);

      await expect(h.call('set_notes', { notes: [{ id: board, note: 'x'.repeat(4001) }] })).rejects.toThrow(/Note for .* exceeds 4,000 characters \(got 4001\)/);
      await expect(h.call('set_notes', { notes: [{ id: 'brief', note: 'x'.repeat(16001) }] })).rejects.toThrow(/Brief exceeds 16,000 characters \(got 16001\)/);

      const boardPng = makePng(20, 40, 255);
      const livePng = makePng(20, 40, 0);
      const stageWithEncode = {
        ...h.stage,
        capture: vi.fn(async () => ({ bytes: boardPng, mime: 'image/png', box: { x: 0, y: 0, width: 20, height: 40 } })),
        encodeImage: vi.fn(async () => ({ data: 'UklGRg==', mimeType: 'image/webp', width: 10, height: 20 })),
      };
      const workers = { get: () => stageWithEncode, captureUrl: vi.fn(async () => ({ bytes: livePng, width: 20, height: 40 })) };
      const turns = createTurns({ events: h.events, doc: f => h.open.current(f) });
      try {
        const reg = createToolRegistry({ files: h.files, open: h.open, focus: h.focus, turns, agents: h.agents, workers: workers as any, assets: h.assets, fonts: { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any, exporter: h.exporter });
        const res = await reg.call('compare_url', { fileId: 'Design.chort', nodeId: board, url: 'https://example.com' }, 'Codex');
        expect(stageWithEncode.encodeImage).toHaveBeenCalledWith(expect.any(Uint8Array), 'webp', 1200);
        expect(res.images).toEqual([{ data: 'UklGRg==', mimeType: 'image/webp' }]);
        expect(json(res.text)).toMatchObject({ diffPct: 100, diffImageSize: { width: 10, height: 20 } });
      } finally { turns.close(); }
    } finally {
      await h.close();
    }
  });

  it('normalizes workspace fileId paths, aliases common agent arguments, explains theme casing, and accepts small system element heights', async () => {
    const { join } = await import('node:path');
    const { manifestSchema } = await import('../src/shared/code.ts');
    const h = await setupTools();
    try {
      await h.call('open_file', { name: 'PathTest' });
      const absPath = join(h.root, 'PathTest.chort');
      // Absolute path inside workspace resolves cleanly; path outside workspace is rejected.
      const info = json((await h.call('get_basic_info', { fileId: absPath })).text);
      expect(info.pages).toHaveLength(1);
      await expect(h.call('open_file', { fileId: '/etc/Outside.chort' })).rejects.toThrow('Invalid file path');

      // get_screenshot aliases maxSize -> maxLongEdge.
      const boardId = json((await h.call('create_artboard', { fileId: absPath, name: 'Card', styles: { width: '320px', height: '180px' } })).text).created[0].id as string;
      await h.call('get_screenshot', { fileId: absPath, nodeId: boardId, maxSize: 430 });
      expect(h.stage.capture).toHaveBeenLastCalledWith(boardId, 'webp', 1, expect.objectContaining({ maxLongEdge: 430 }));

      // update_pages aliases flat { pageId, name } into updates: [{ ... }].
      const pageId = info.pages[0].id as string;
      const renamed = json((await h.call('update_pages', { fileId: absPath, pageId, name: 'Main' })).text);
      expect(renamed.updated).toEqual([pageId]);

      // manage_resources accepts singular resourceId for archive/unarchive.
      await h.call('manage_resources', { action: 'create_file', name: 'ArchiveMe' });
      const archived = json((await h.call('manage_resources', { action: 'archive', resourceId: 'ArchiveMe.chort' })).text);
      expect(archived.moved).toEqual(['archive/ArchiveMe.chort']);

      // set_tokens gives an actionable lowercase hint for capitalized theme names.
      await expect(h.call('set_tokens', {
        fileId: absPath,
        tokens: [{ name: '--bg', value: '#fff', themes: { Night: '#111' } }],
      })).rejects.toThrow(/Invalid theme name "Night".*e\.g\. "night"/);

      // Missing image inside the workspace does not claim it is a root-relative web path.
      await expect(h.assets.ingest(join(h.root, 'missing.png'), absPath)).rejects.toThrow(/not found\. Use a file path/);
      await expect(h.assets.ingest('/images/missing.png', absPath)).rejects.toThrow(/root-relative web paths do not resolve in chort/);

      // Small system elements (e.g., 32px badge/chip) parse cleanly in chort.json.
      expect(manifestSchema.parse({
        version: 1,
        boards: [],
        system: { elements: [{ id: 'badge', name: 'Badge', module: 'ui/badge.tsx', export: 'Badge', height: 32 }] },
      }).system?.elements?.[0].height).toBe(32);
    } finally {
      await h.close();
    }
  });
});
