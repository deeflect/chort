import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { createImporter } from '../src/core/import.ts';
import { createApi } from '../src/core/api.ts';
import type { Normalized } from '../src/shared/worker.ts';
import worker, { type Env } from '../site/worker.ts';

const human = { kind: 'human' as const, id: 'local', name: 'You' };
const png = (seed: number) => Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, seed]);
const roots: string[] = [];
afterEach(async () => { vi.unstubAllGlobals(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-audit-')); roots.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, events, state });
  const stage = {
    apply: vi.fn(async () => {}), rollback: vi.fn(async () => {}), commit: vi.fn(), close: vi.fn(async () => {}),
    normalize: vi.fn(async (html: string): Promise<Normalized> => ({ nodes: [{ type: 'text', name: 'Text', styles: [], text: html.replace(/<[^>]+>/g, '') }], ignoredStyles: {}, warnings: [] })),
    sanitizeMarkup: vi.fn(async (markup: { text?: string; svg?: string }) => markup),
    measure: vi.fn(async (ids: string[]) => Object.fromEntries(ids.map(id => [id, { x: 0, y: 0, width: 200, height: 50 }]))),
    rect: vi.fn(async () => ({ x: 0, y: 0, width: 200, height: 50 })),
    capture: vi.fn(async () => ({ bytes: png(9), mime: 'image/png' })),
  };
  const open = createOpenDocuments({ files, state, events, worker: async () => stage as any });
  const assets = createAssets({ root });
  const workers = { get: () => stage, snapshot: vi.fn() } as any;
  const turns = createTurns({ events, doc: file => open.current(file) });
  const agents = createAgents({ events, state });
  const fonts = { info: async (family: string) => ({ family, source: 'catalogue', weights: [400], styles: ['normal'], files: [] }) } as any;
  const registry = createToolRegistry({ files, open, focus: createFocus(), turns, agents, workers, assets, fonts, exporter: createExporter({ capture: async () => ({ bytes: png(9), mime: 'image/png' }) }) });
  const api = createApi({ root, port: 0, files, open, agents, assets, importer: createImporter({ files, open, workers, assets }) });
  const mcp = async (name: string, args: Record<string, unknown>) => JSON.parse((await registry.call(name, args, 'Codex')).text.split('\n').slice(1).join('\n'));
  const close = async () => { turns.close(); await open.close(); };
  return { root, files, open, stage, assets, api, mcp, close };
}

test('#9 #13 #14 both handoff entry points share checked reads and never replace an earlier bundle', async () => {
  const h = await setup();
  try {
    const file = (await h.files.create('Handoff')).file, fileDir = h.files.path(file), entry = await h.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const hover = await h.assets.ingestBytes(png(1), fileDir);
    // An asset link inside the document that escapes to a file outside the workspace.
    const outside = await mkdtemp(join(tmpdir(), 'chort-outside-')); roots.push(outside);
    await writeFile(join(outside, 'secret.png'), png(7));
    const escaped = `assets/${'e'.repeat(64)}.png`;
    await symlink(join(outside, 'secret.png'), join(fileDir, escaped));
    const created = (await entry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: page, nodes: [
      { type: 'frame', name: 'Card', component: true, styles: [['width', '100px'], ['height', '100px']], states: { hover: [['background-image', `url(${hover.url})`]] }, children: [{ type: 'image', name: 'Leak', styles: [], src: escaped }] },
      { type: 'frame', name: 'Card', styles: [['width', '200px'], ['height', '100px']] },
    ] } })).created;
    const [first, second] = created.filter(id => entry.store.snapshot().nodes[id].name === 'Card');
    const viaApi = async (nodeId: string) => (await h.api('export.handoff', { file, nodeId })).body as { path: string; warnings: string[] };
    const viaMcp = (nodeId: string) => h.mcp('export_handoff', { fileId: file, nodeId }) as Promise<{ path: string; warnings: string[] }>;
    const bundles: [string, { path: string; warnings: string[] }][] = [];
    for (const run of [viaApi, viaMcp]) for (const nodeId of [first, second]) bundles.push([nodeId, await run(nodeId)]);
    expect(new Set(bundles.map(([, out]) => out.path)).size).toBe(4);
    for (const [nodeId, out] of bundles) {
      const manifest = JSON.parse(await readFile(join(out.path, 'manifest.json'), 'utf8'));
      expect(manifest.root.id).toBe(nodeId);
      if (nodeId !== first) continue;
      expect(await readFile(join(out.path, 'board.jsx'), 'utf8')).toContain(hover.url);
      expect([...await readFile(join(out.path, hover.url))]).toEqual([...png(1)]);
      expect(manifest.assets.map((item: { path: string }) => item.path)).toEqual([hover.url]);
      await expect(readFile(join(out.path, escaped))).rejects.toThrow();
      expect(out.warnings).toContainEqual(expect.stringContaining(`${escaped} is referenced`));
    }
    // A `.cache` link out of the file is refused by both entry points, and nothing lands outside.
    const exportsOutside = await mkdtemp(join(tmpdir(), 'chort-exports-')); roots.push(exportsOutside);
    await rm(join(fileDir, '.cache'), { recursive: true, force: true });
    await symlink(exportsOutside, join(fileDir, '.cache'));
    await expect(viaApi(second)).rejects.toThrow('Unsafe export path');
    await expect(viaMcp(second)).rejects.toThrow('Unsafe export path');
    expect(await readdir(exportsOutside)).toEqual([]);
  } finally { await h.close(); }
});

test('#10 a rejected Paper import leaves the document and revision untouched through both entry points', async () => {
  const h = await setup();
  try {
    const file = (await h.files.create('Paper')).file, entry = await h.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const content = '<style>{`:root { --brand: #ff0000; }`}</style>\n<div layer-name="Hero" style={{ width: "300px" }}><p>Once</p></div>';
    const before = JSON.stringify(entry.store.snapshot()), rev = entry.store.rev;
    await expect(h.mcp('import_paper', { fileId: file, content, pageId: 'p999' })).rejects.toThrow('Unknown page');
    expect(entry.store.rev).toBe(rev); expect(JSON.stringify(entry.store.snapshot())).toBe(before);
    h.stage.normalize.mockResolvedValueOnce({ nodes: [], ignoredStyles: {}, warnings: [] });
    await expect(h.api('files.importPaper', { file, content })).rejects.toThrow('HTML produced no nodes');
    expect(entry.store.rev).toBe(rev); expect(JSON.stringify(entry.store.snapshot())).toBe(before);
    const once = (doc: ReturnType<typeof entry.store.snapshot>) => Object.values(doc.nodes).filter(node => node.text?.includes('Once')).length;
    await h.mcp('import_paper', { fileId: file, content, pageId: page });
    expect(entry.store.rev).toBe(rev + 1);
    expect(entry.store.snapshot().tokens['--brand']).toBe('#ff0000');
    expect(once(entry.store.snapshot())).toBe(1);
    await h.api('files.importPaper', { file, content });
    expect(entry.store.rev).toBe(rev + 2);
    expect(once(entry.store.snapshot())).toBe(2); // one more copy from the second entry point, not a partial one
    // Empty or all-dropped lenient imports do not commit a no-op batch or bump rev.
    const emptyJson = JSON.stringify({ pages: [{ name: entry.store.snapshot().pages[page].name, layers: [] }] });
    await h.api('files.importPaper', { file, content: emptyJson });
    expect(entry.store.rev).toBe(rev + 2);
    const brokenImg = { nodes: [{ type: 'image' as const, name: 'Broken', styles: [] as [string, string][], src: 'assets/0000000000000000000000000000000000000000000000000000000000000000.png' }], ignoredStyles: {}, warnings: [] };
    h.stage.normalize.mockResolvedValueOnce(brokenImg);
    await h.api('files.importPaper', { file, content: '<img src="broken" />' });
    expect(entry.store.rev).toBe(rev + 2);
    h.stage.normalize.mockResolvedValueOnce(brokenImg);
    await h.mcp('import_paper', { fileId: file, content: '<img src="broken" />', pageId: page });
    expect(entry.store.rev).toBe(rev + 2);
  } finally { await h.close(); }
});

test('#12 a cross-file component import carries its media (including token-backed media) into the destination', async () => {
  const h = await setup();
  try {
    const source = (await h.files.create('Source')).file, target = (await h.files.create('Target')).file;
    const sourceEntry = await h.open.get(source), sourcePage = Object.keys(sourceEntry.store.snapshot().pages)[0];
    const photo = await h.assets.ingestBytes(png(3), h.files.path(source));
    const tokenBg = await h.assets.ingestBytes(png(4), h.files.path(source));
    await sourceEntry.store.commit(human, 't', { name: 'setTokens', args: { set: { '--hero-bg': `url(${tokenBg.url})`, '--ink': '#999999' } } });
    const main = (await sourceEntry.store.commit(human, 'h', { name: 'insertNodes', args: { parent: sourcePage, nodes: [{ type: 'frame', name: 'Avatar', styles: [['width', '40px'], ['background-image', 'var(--hero-bg)']], children: [{ type: 'image', name: 'Photo', styles: [], src: photo.url }] }] } })).created[0];
    await sourceEntry.store.commit(human, 'h', { name: 'createComponent', args: { id: main } });
    const targetEntry = await h.open.get(target);
    await targetEntry.store.commit(human, 'existing', { name: 'setTokens', args: { set: { '--ink': '#123456' } } });
    const rev = targetEntry.store.rev;
    expect((await h.api('files.importFrom', { file: target, sourceFile: source, tokens: true, components: true, preview: true })).body)
      .toEqual({ componentsImported: 1, tokensImported: 1, tokensSkipped: 1, conflicts: ['--ink'] });
    expect(targetEntry.store.rev).toBe(rev);
    await expect(readFile(join(h.files.path(target), photo.url))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await h.api('files.importFrom', { file: target, sourceFile: source, tokens: true, components: true })).body).toMatchObject({ componentsImported: 1, tokensImported: 1 });
    await h.open.unload(source); await h.open.unload(target);
    await rm(join(h.files.path(source), 'assets'), { recursive: true });
    const reopened = (await h.open.get(target)).store.snapshot();
    expect(reopened.tokens['--ink']).toBe('#123456');
    const image = Object.values(reopened.nodes).find(node => node.name === 'Photo')!;
    const [, hash, ext] = /^assets\/([a-f0-9]{64})\.([a-z0-9]+)$/.exec(image.src!)!;
    expect([...await readFile((await h.assets.resolve(h.files.path(target), hash, ext)).path)]).toEqual([...png(3)]);
    const [, bgHash, bgExt] = /assets\/([a-f0-9]{64})\.([a-z0-9]+)/.exec(reopened.tokens['--hero-bg'])!;
    expect([...await readFile((await h.assets.resolve(h.files.path(target), bgHash, bgExt)).path)]).toEqual([...png(4)]);
  } finally { await h.close(); }
});

const system = { version: '0.1.0', commit: 'abc1234', os: 'macOS 15.6', arch: 'arm64' };
const env = (allowed: boolean): Env => ({ ASSETS: { fetch: async () => new Response('static') }, REPORT_LIMIT: { limit: async () => ({ success: allowed }) }, GITHUB_TOKEN: 'token', REPORT_REPO: 'owner/reports' });
// A request whose body is pulled chunk by chunk, counting what the handler actually read.
const streamed = (chunks: () => Uint8Array | undefined) => {
  const read = { bytes: 0 };
  const body = new ReadableStream<Uint8Array>({ pull(controller) { const chunk = chunks(); if (!chunk) return controller.close(); read.bytes += chunk.byteLength; controller.enqueue(chunk); } }, { highWaterMark: 0 });
  return { read, request: new Request('https://chort.design/api/report', { method: 'POST', body, duplex: 'half' } as RequestInit) };
};

test('#19 the report Worker rate limits before reading and caps the body while streaming', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => { calls.push(url); return new Response(JSON.stringify({ html_url: 'x' }), { status: 201 }); });
  const mib = new Uint8Array(1024 * 1024).fill(32);
  const limited = streamed(() => mib);
  expect((await worker.fetch(limited.request, env(false))).status).toBe(429);
  expect(limited.read.bytes).toBe(0);
  const huge = streamed(() => mib); // endless without a length header
  expect((await worker.fetch(huge.request, env(true))).status).toBe(400);
  expect(huge.read.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
  const parts = [...new TextEncoder().encode(JSON.stringify({ text: 'Streamed — ok', system }))];
  const valid = streamed(() => parts.length ? Uint8Array.from(parts.splice(0, 7)) : undefined);
  const response = await worker.fetch(valid.request, env(true));
  expect(response.status).toBe(200);
  expect(calls).toEqual(['https://api.github.com/repos/owner/reports/issues']);
});
