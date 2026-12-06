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
    capture: vi.fn(async () => ({ bytes: Uint8Array.from([137, 80, 78, 71]), mime: 'image/png' })),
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

      await expect(h.call('get_screenshot', { nodeId: boardId, states: 'all', themes: 'all' })).rejects.toThrow(/not both/i);
      await expect(h.call('get_screenshot', { nodeId: boardId, theme: 'nope' })).rejects.toThrow(/Unknown theme/i);
    } finally { await h.close(); }
  });
});

describe('search_icons', () => {
  it('searches Iconify, sanitizes SVGs, resolves aliases, and serves repeat lookups from local cache', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-icons-')); roots.push(root);
    let fetches = 0;
    const mockFetch = (async (url: string | URL) => {
      fetches++;
      const s = String(url);
      if (s.includes('/search?')) return new Response(JSON.stringify({ total: 1, icons: ['lucide:sparkle'] }));
      if (s.includes('/lucide.json')) return new Response(JSON.stringify({
        width: 24, height: 24,
        icons: { sparkle: { body: '<path onclick="alert(1)" d="M12 2l2 7h7"/><script>evil()</script>' } },
        aliases: { star: { parent: 'sparkle' } },
      }));
      return new Response('Not found', { status: 404 });
    }) as typeof fetch;

    const icons = createIcons({ root, fetch: mockFetch });
    const first = await icons.lookup({ query: 'sparkle', prefix: 'lucide', limit: 4, size: 20 });
    expect(first.icons).toHaveLength(1);
    expect(first.icons[0].id).toBe('lucide:sparkle');
    expect(first.icons[0].svg).toContain('width="20" height="20"');
    expect(first.icons[0].svg).not.toContain('<script');
    expect(first.icons[0].svg).not.toContain('onclick');
    const fetchesAfterFirst = fetches;

    // Second instance reading the same workspace cache dir hits disk with 0 fetches.
    const coldIcons = createIcons({ root, fetch: mockFetch });
    const cached = await coldIcons.lookup({ icons: ['lucide:sparkle'], size: 16 });
    expect(cached.icons[0].svg).toContain('width="16" height="16"');
    expect(fetches).toBe(fetchesAfterFirst);

    // Alias resolves cleanly.
    const aliasRes = await icons.lookup({ icons: ['lucide:star'] });
    expect(aliasRes.icons[0].id).toBe('lucide:star');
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
      const waiting = runCli(['wait', 'WaitTest.chort', '--timeout', '5', '--json']);
      await new Promise(r => setTimeout(r, 120));
      // Agent write should NOT wake wait:
      await h.call('rename_nodes', { updates: [{ nodeId: boardId, name: 'Hero v2' }] });
      const entry = await h.open.get('WaitTest.chort');
      await entry.store.commit(human, 'h1', parseOperation('addComment', { nodeId: boardId, offset: { x: 10, y: 10 }, text: 'Make CTA louder' }, human));
      const woke = JSON.parse((await waiting).stdout);
      expect(woke).toMatchObject({ timedOut: false, event: 'comment', file: 'WaitTest.chort', nodeId: boardId, text: 'Make CTA louder' });

      // --since returns immediately when a human comment already landed after `since`.
      const immediate = JSON.parse((await runCli(['wait', 'WaitTest.chort', '--since', since, '--timeout', '2', '--json'])).stdout);
      expect(immediate).toMatchObject({ timedOut: false, event: 'comment', text: 'Make CTA louder' });

      // chort comments lists the comment
      const commentsOut = JSON.parse((await runCli(['comments', 'WaitTest.chort', '--json'])).stdout);
      expect(commentsOut).toHaveLength(1);
      expect(commentsOut[0].messages[0].text).toBe('Make CTA louder');
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
      await h.close();
    }
  });
});
