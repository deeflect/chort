import { afterEach, expect, test, vi } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';
import { createAssets } from '../src/core/assets.ts';
import { createHttp } from '../src/core/http.ts';
import type { AddressInfo } from 'node:net';
import { createFonts } from '../src/core/fonts.ts';
import { checkVideo, createExporter, encodeVideo, ffmpegArgs, findFfmpeg } from '../src/core/export.ts';
import { createApplication } from '../src/core/main.ts';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer as netServer } from 'node:net';
import { createServer as httpServer } from 'node:http';
import dns from 'node:dns';
import { dirname } from 'node:path';
import { createThumbs } from '../src/core/thumbs.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { PNG } from 'pngjs';
import { getJsx } from '../src/shared/jsx.ts';
import { tokenGroup } from '../src/shared/tokens.ts';
import type { Doc } from '../src/shared/types.ts';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function root() { const dir = await mkdtemp(join(tmpdir(), 'chort-media-')); roots.push(dir); return dir; }
const png = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);

test('assets validate bytes, cap redirects, and stay inside the workspace', async () => {
  const workspace = await root();
  const file = join(workspace, 'test.chort');
  await mkdir(file);
  const request = vi.fn(async () => new Response(png, { headers: { 'content-type': 'image/png' } }));
  const assets = createAssets({ root: workspace, fetch: request as typeof fetch });
  const first = await assets.ingest('https://example.com/image', file);
  expect(first.hash).toMatch(/^[a-f0-9]{64}$/);
  expect((await assets.resolve(file, first.hash)).mime).toBe('image/png');
  expect(await readFile(first.path)).toEqual(Buffer.from(png));
  await expect(assets.ingestBytes(png, file, 'image/jpeg')).rejects.toThrow('Unsupported image');
  await expect(assets.resolve(file, '../secret')).rejects.toThrow('Invalid asset hash');
  const outside = await root();
  const secret = join(outside, 'secret.png');
  await writeFile(secret, png);
  await expect(assets.ingest(secret, file)).rejects.toThrow('outside the chort workspace');
  await expect(assets.ingest(`file://${secret}`, file)).rejects.toThrow('outside the chort workspace');
  await expect(assets.ingest('ftp://example.com/a.png', file)).rejects.toThrow('Unsupported image source');
  await symlink(secret, join(file, 'link.png'));
  await expect(assets.ingest('link.png', file)).rejects.toThrow('outside');
  // Workspace-local file:// URLs and workspace-relative paths resolve cleanly while staying inside the workspace boundary.
  const sharedDir = join(workspace, 'shared-assets');
  await mkdir(sharedDir, { recursive: true });
  const wsImg = join(sharedDir, 'hero.png');
  await writeFile(wsImg, png);
  expect((await assets.ingest(`file://${wsImg}`, file)).url).toBe(first.url);
  expect((await assets.ingest('shared-assets/hero.png', file)).url).toBe(first.url);
  await expect(assets.ingest('/images/missing-hero.png', file)).rejects.toThrow(/root-relative web paths do not resolve in chort/);
  await expect(assets.ingest('missing/hero.png', file)).rejects.toThrow(/Image "missing\/hero\.png" not found/);
  const linkedFile = join(workspace, 'linked.chort');
  await mkdir(linkedFile);
  await symlink(outside, join(linkedFile, 'assets'));
  await expect(assets.ingestBytes(png, linkedFile)).rejects.toThrow('symlink');
  const redirected = createAssets({ root: workspace, fetch: (async () => new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } })) as typeof fetch });
  await expect(redirected.ingest('https://example.com', file)).rejects.toThrow('HTTP or HTTPS');
});

test('asset URLs reject private destinations before fetching, including redirects and DNS answers', async () => {
  const workspace = await root(), file = join(workspace, 'test.chort');
  await mkdir(file);
  const request = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:45678/private-image' } }));
  const assets = createAssets({ root: workspace, fetch: request as typeof fetch, resolveHost: async () => ['93.184.215.14'] });
  await expect(assets.ingest('https://example.test/image', file)).rejects.toThrow('Private network URL');
  expect(request).toHaveBeenCalledTimes(1);
  await expect(assets.ingest('http://127.0.0.1:45678/private-image', file)).rejects.toThrow('Private network URL');
  expect(request).toHaveBeenCalledTimes(1);
  const rebinding = createAssets({ root: workspace, fetch: request as typeof fetch, resolveHost: async () => ['93.184.215.14', '169.254.169.254'] });
  await expect(rebinding.ingest('https://example.test/image', file)).rejects.toThrow('Private network URL');
  expect(request).toHaveBeenCalledTimes(1);
  const privateHost = createAssets({ root: workspace, fetch: request as typeof fetch, resolveHost: async () => ['10.1.2.3'] });
  await expect(privateHost.ingest('https://internal.test/image', file)).rejects.toThrow('Private network URL');
  await expect(assets.ingest('http://[::ffff:127.0.0.1]/image', file)).rejects.toThrow('Private network URL');
  expect(request).toHaveBeenCalledTimes(1);
  const local = createAssets({ root: workspace, fetch: (async () => new Response(png, { headers: { 'content-type': 'image/png' } })) as typeof fetch });
  await expect(local.ingest('http://127.0.0.1:45678/image', file, undefined, 'http://127.0.0.1:45678')).resolves.toHaveProperty('mime', 'image/png');
  await expect(local.ingest('http://127.0.0.1:45679/image', file, undefined, 'http://127.0.0.1:45678')).rejects.toThrow('Private network URL');
  const forgedLocal = createAssets({ root: workspace, fetch: request as typeof fetch, resolveHost: async () => ['10.1.2.3'] });
  await expect(forgedLocal.ingest('http://localhost:45678/image', file, undefined, 'http://localhost:45678')).rejects.toThrow('Private network URL');
  const portless = createAssets({ root: workspace, fetch: (async () => new Response(png, { headers: { 'content-type': 'image/png' } })) as typeof fetch, resolveHost: async () => ['::1', '127.0.0.1'] });
  await expect(portless.ingest('http://chort-release2.localhost:45678/image', file, undefined, 'http://chort-release2.localhost:45678')).resolves.toHaveProperty('mime', 'image/png');
  await expect(portless.ingest('http://chort-release2.localhost:45678/image', file)).rejects.toThrow('Private network URL');
});

test('default asset download connects to the vetted address with the original Host', async () => {
  const workspace = await root(), file = join(workspace, 'test.chort');
  await mkdir(file);
  let host = '';
  const server = httpServer((request, response) => {
    host = request.headers.host ?? '';
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(png);
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://asset.localhost:${(server.address() as AddressInfo).port}`;
  const resolver = vi.fn(async () => ['::1', '127.0.0.1']);
  const lookup = vi.spyOn(dns, 'lookup').mockImplementation(() => { throw Error('unexpected DNS lookup'); });
  const oldFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async () => { throw Error('global fetch must not be used'); }) as typeof fetch;
  try {
    const asset = await createAssets({ root: workspace, resolveHost: resolver }).ingest(`${origin}/image`, file, undefined, origin);
    expect(asset.mime).toBe('image/png');
    expect(host).toBe(new URL(origin).host);
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(lookup).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    globalThis.fetch = oldFetch;
    await new Promise<void>(done => server.close(() => done()));
  }
});

test('default asset download reaches an IPv6-only localhost listener', async () => {
  const workspace = await root(), file = join(workspace, 'test.chort');
  await mkdir(file);
  const server = httpServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'image/png' });
    response.end(png);
  });
  await new Promise<void>(done => server.listen(0, '::1', done));
  const origin = `http://asset.localhost:${(server.address() as AddressInfo).port}`;
  try {
    await expect(createAssets({ root: workspace }).ingest(`${origin}/image`, file, undefined, origin)).resolves.toHaveProperty('mime', 'image/png');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
});

test('default asset download rejects private redirects and stops on abort', async () => {
  const workspace = await root(), file = join(workspace, 'test.chort');
  await mkdir(file);
  let reached!: () => void;
  let invalidMimeClosed = false;
  const server = httpServer((request, response) => {
    if (request.url === '/redirect') {
      response.writeHead(302, { location: 'http://127.0.0.1/private' });
      response.end();
    } else if (request.url === '/invalid-status') {
      response.writeHead(600);
      response.end(png);
    } else if (request.url === '/invalid-mime') {
      response.on('close', () => { invalidMimeClosed = true; });
      response.writeHead(200, { 'content-type': 'text/plain' });
      response.flushHeaders();
    } else if (request.url === '/body') {
      response.writeHead(200, { 'content-type': 'image/png' });
      response.write(png);
      reached();
    } else reached();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const origin = `http://asset.localhost:${(server.address() as AddressInfo).port}`;
  const assets = createAssets({ root: workspace, resolveHost: async () => ['127.0.0.1'] });
  try {
    await expect(assets.ingest(`${origin}/redirect`, file, undefined, origin)).rejects.toThrow('Private network URL');
    await expect(assets.ingest(`${origin}/invalid-status`, file, undefined, origin)).rejects.toThrow();
    await expect(assets.ingest(`${origin}/invalid-mime`, file, undefined, origin)).rejects.toThrow('Unsupported image content type');
    await vi.waitFor(() => expect(invalidMimeClosed).toBe(true));
    for (const path of ['headers', 'body']) {
      const waiting = new Promise<void>(done => { reached = done; });
      const controller = new AbortController();
      const pending = assets.ingest(`${origin}/${path}`, file, controller.signal, origin);
      await waiting;
      controller.abort();
      await expect(pending).rejects.toThrow();
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
});

test('Fontsource variants cache and work offline', async () => {
  const workspace = await root();
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) return Response.json([{ id: 'abel', family: 'Abel', weights: [400], styles: ['normal'], defSubset: 'latin' }]);
    if (path.endsWith('/v1/fonts/abel')) return Response.json({ id: 'abel', family: 'Abel', weights: [400], styles: ['normal'], defSubset: 'latin', variants: { 400: { normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/abel@latest/latin-400-normal.woff2' } } } } } });
    return new Response(Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0]));
  });
  const fonts = createFonts({ root: workspace, fetch: request as typeof fetch });
  expect((await fonts.list())[0].family).toBe('Abel');
  expect((await fonts.info('Abel')).files).toEqual([]);
  expect(await fonts.ensure('Abel', [400])).toContain('@font-face');
  expect((await fonts.info('Abel')).files[0].url).toContain('/fonts/abel-latin-400-normal.woff2');
  const calls = request.mock.calls.length;
  await fonts.ensure('Abel', [400]);
  expect(request).toHaveBeenCalledTimes(calls);
  const offline = createFonts({ root: workspace, fetch: vi.fn(async () => { throw new Error('offline'); }) as typeof fetch });
  expect((await offline.list())[0].source).toBe('cached');
  expect(await offline.ensure('Abel', [400])).toContain('@font-face');
  const local = createFonts({ root: await root(), fetch: vi.fn(async () => { throw new Error('offline'); }) as typeof fetch, localFonts: async () => [{ family: 'System', weights: [400] }] });
  expect(await local.list()).toEqual([{ family: 'System', source: 'local', weights: [400] }]);
  expect(await local.ensure('System')).toBe('');
});

test('Fontsource rejects unsafe metadata and oversized font bytes', async () => {
  const workspace = await root();
  const badId = createFonts({ root: workspace, fetch: (async () => Response.json([{ id: '../escape', family: 'Bad', weights: [400], styles: ['normal'], defSubset: 'latin' }])) as typeof fetch });
  await expect(badId.list()).resolves.toEqual([]);
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) return Response.json([{ id: 'safe', family: 'Safe', weights: [400], styles: ['normal'], defSubset: 'latin' }]);
    if (path.endsWith('/v1/fonts/safe')) return Response.json({ id: 'safe', family: 'Safe', weights: [400], styles: ['normal'], defSubset: 'latin', variants: { 400: { normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/safe@latest/latin-400-normal.woff2' } } } } } });
    return new Response(new Uint8Array(5_000_001), { headers: { 'content-length': '5000001' } });
  });
  const fonts = createFonts({ root: await root(), fetch: request as typeof fetch });
  await expect(fonts.ensure('Safe')).rejects.toThrow('size limit');
});

test('export validates all formats and thumbnail is atomic and clearable', async () => {
  const workspace = await root();
  const file = 'test.chort';
  await mkdir(join(workspace, file));
  const capture = vi.fn(async (_file: string, _node: string, format: string) => ({ bytes: Uint8Array.from([1, 2]), mime: format === 'webp' ? 'image/webp' : `image/${format}` }));
  const exporter = createExporter({ capture });
  for (const format of ['png', 'jpg', 'webp', 'pdf', 'svg'] as const) expect((await exporter.render(file, 'n1', format)).bytes).toEqual(Uint8Array.from([1, 2]));
  await expect(exporter.render(file, 'n1', 'png', 0)).rejects.toThrow('scale');
  const emitFiles = vi.fn();
  const thumbs = createThumbs({ root: workspace, capture, emitFiles });
  await thumbs.create(file, 'n1');
  expect(capture).toHaveBeenLastCalledWith(file, 'n1', 'webp', 1, { maxLongEdge: 480, maxAspect: 10 / 16 });
  expect(await readFile(join(workspace, file, '.cache', 'thumb.webp'))).toEqual(Buffer.from([1, 2]));
  await thumbs.create(file);
  await expect(readFile(join(workspace, file, '.cache', 'thumb.webp'))).rejects.toThrow();
  expect(emitFiles).toHaveBeenCalledTimes(2);
});

test('thumbnail cancellation cannot recreate a moved file and cache symlinks are rejected', async () => {
  const workspace = await root();
  const file = 'test.chort';
  await mkdir(join(workspace, file));
  let finish!: (value: { bytes: Uint8Array; mime: string }) => void;
  const capture = vi.fn(() => new Promise<{ bytes: Uint8Array; mime: string }>(resolve => { finish = resolve; }));
  const emitFiles = vi.fn();
  const thumbs = createThumbs({ root: workspace, capture, emitFiles });
  const work = thumbs.create(file, 'n1');
  await vi.waitFor(() => expect(capture).toHaveBeenCalled());
  thumbs.cancel(file);
  finish({ bytes: Uint8Array.of(1), mime: 'image/webp' });
  await work;
  await expect(readFile(join(workspace, file, '.cache', 'thumb.webp'))).rejects.toThrow();
  const outside = await root();
  await symlink(outside, join(workspace, file, '.cache'));
  await expect(thumbs.clear(file)).rejects.toThrow('symlink');
  expect(emitFiles).not.toHaveBeenCalled();
});

test('video assets: magic bytes pick the container, size caps name the limit', async () => {
  const workspace = await root();
  const file = join(workspace, 'test.chort');
  await mkdir(file);
  const assets = createAssets({ root: workspace });
  const box = (brand: string) => Uint8Array.from([0, 0, 0, 20, ...Buffer.from('ftyp'), ...Buffer.from(brand), 0, 0, 2, 0]);
  const ebml = (doc: string) => Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x82, 0x84, ...Buffer.from(doc), 0, 0]);
  expect((await assets.ingestBytes(box('isom'), file, 'video/mp4')).url).toMatch(/^assets\/[a-f0-9]{64}\.mp4$/);
  expect((await assets.ingestBytes(box('qt  '), file, 'video/quicktime')).url).toMatch(/\.mov$/);
  const webm = await assets.ingestBytes(ebml('webm'), file, 'video/webm');
  expect(webm.url).toMatch(/\.webm$/);
  expect((await assets.resolve(file, webm.hash)).mime).toBe('video/webm');
  await expect(assets.ingestBytes(ebml('matroska'), file)).rejects.toThrow('Unsupported');
  await expect(assets.ingestBytes(box('isom'), file, 'video/webm')).rejects.toThrow('Unsupported');
  const big = new Uint8Array(11 * 1024 * 1024); big.set(box('isom'));
  expect((await assets.ingestBytes(big, file)).url).toMatch(/\.mp4$/);
  big.set(png);
  await expect(assets.ingestBytes(big, file)).rejects.toThrow('Image exceeds 10 MB');
  const fetched = createAssets({ root: workspace, fetch: (async () => new Response(box('isom'), { headers: { 'content-type': 'video/mp4', 'content-length': String(101 * 1024 * 1024) } })) as typeof fetch });
  await expect(fetched.ingest('https://example.com/clip.mp4', file)).rejects.toThrow('Video exceeds 100 MB');
});

test('asset route answers single byte ranges', async () => {
  const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
  const server = await createHttp({ port: 0, asset: async () => ({ bytes, mime: 'video/mp4' }) });
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/files/a.chort/assets/${'a'.repeat(64)}.mp4`;
    const whole = await fetch(url);
    expect([whole.status, whole.headers.get('accept-ranges'), (await whole.arrayBuffer()).byteLength]).toEqual([200, 'bytes', 100]);
    const part = await fetch(url, { headers: { range: 'bytes=10-19' } });
    expect([part.status, part.headers.get('content-range'), [...new Uint8Array(await part.arrayBuffer())]]).toEqual([206, 'bytes 10-19/100', [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]]);
    const tail = await fetch(url, { headers: { range: 'bytes=-5' } });
    expect([tail.status, tail.headers.get('content-range')]).toEqual([206, 'bytes 95-99/100']);
    await tail.arrayBuffer();
    const open = await fetch(url, { headers: { range: 'bytes=90-' } });
    expect([open.status, open.headers.get('content-range')]).toEqual([206, 'bytes 90-99/100']);
    await open.arrayBuffer();
    for (const range of ['bytes=100-200', 'bytes=5-2', 'bytes=0-1,4-5', 'items=0-1', 'bytes=-0']) {
      const bad = await fetch(url, { headers: { range } });
      expect([range, bad.status, bad.headers.get('content-range')]).toEqual([range, 416, 'bytes */100']);
      await bad.arrayBuffer();
    }
    expect((await fetch(url.replace('.mp4', '.exe'))).status).toBe(404);
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test('asset route streams Range requests from disk and sets immutable Cache-Control on fonts and hashed dist assets', async () => {
  const workspace = await root();
  const file = join(workspace, 'clip.chort');
  await mkdir(join(file, 'assets'), { recursive: true });
  await mkdir(join(workspace, 'dist', 'assets'), { recursive: true });
  const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
  const hash = 'b'.repeat(64);
  const assetPath = join(file, 'assets', `${hash}.mp4`);
  await writeFile(assetPath, bytes);
  await writeFile(join(workspace, 'dist', 'assets', 'app-12345678.js'), 'console.log(1);');
  const seenExt: (string | undefined)[] = [];
  const server = await createHttp({
    port: 0,
    root: workspace,
    asset: async (_file, _hash, ext) => { seenExt.push(ext); return { path: assetPath, mime: 'video/mp4' }; },
    font: async () => ({ bytes: Uint8Array.from([0x77, 0x4f, 0x46, 0x32]), mime: 'font/woff2' }),
  });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const url = `${base}/files/clip.chort/assets/${hash}.mp4`;
    const whole = await fetch(url);
    expect([whole.status, whole.headers.get('content-length'), whole.headers.get('cache-control'), (await whole.arrayBuffer()).byteLength]).toEqual([200, '100', 'public, max-age=31536000, immutable', 100]);
    expect(seenExt).toEqual(['mp4']);
    const part = await fetch(url, { headers: { range: 'bytes=10-19' } });
    expect([part.status, part.headers.get('content-range'), part.headers.get('content-length'), [...new Uint8Array(await part.arrayBuffer())]]).toEqual([206, 'bytes 10-19/100', '10', [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]]);
    const tail = await fetch(url, { headers: { range: 'bytes=-5' } });
    expect([tail.status, tail.headers.get('content-range'), [...new Uint8Array(await tail.arrayBuffer())]]).toEqual([206, 'bytes 95-99/100', [95, 96, 97, 98, 99]]);
    const bad = await fetch(url, { headers: { range: 'bytes=200-300' } });
    expect([bad.status, bad.headers.get('content-range')]).toEqual([416, 'bytes */100']);
    await bad.arrayBuffer();
    const font = await fetch(`${base}/fonts/inter-latin-400-normal.woff2`);
    expect([font.status, font.headers.get('cache-control')]).toEqual([200, 'public, max-age=31536000, immutable']);
    await font.arrayBuffer();
    const hashed = await fetch(`${base}/assets/app-12345678.js`);
    expect([hashed.status, hashed.headers.get('cache-control')]).toEqual([200, 'public, max-age=31536000, immutable']);
    await hashed.arrayBuffer();
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test('assets resolve directly with known extension and ingestBytes skips rewriting existing hash', async () => {
  const workspace = await root();
  const file = join(workspace, 'dedup.chort');
  await mkdir(file);
  const assets = createAssets({ root: workspace });
  const first = await assets.ingestBytes(png, file, 'image/png');
  const { stat } = await import('node:fs/promises');
  const before = await stat(first.path);
  const second = await assets.ingestBytes(png, file, 'image/png');
  const after = await stat(second.path);
  expect(second.url).toBe(first.url);
  expect(after.ino).toBe(before.ino);
  expect((await assets.resolve(file, first.hash, 'png')).mime).toBe('image/png');
  await expect(assets.resolve(file, first.hash, 'jpg')).rejects.toThrow('Asset not found');
});

test('JSX writes a video with only its set flags', () => {
  const doc: Doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'Page', order: 'a', background: 'white' } }, nodes: {
    a: { id: 'a', type: 'frame', name: 'Root', parent: 'p', order: 'a', styles: [] },
    v: { id: 'v', type: 'video', name: 'Clip', parent: 'a', order: 'a', tag: 'video', styles: [['object-fit', 'cover']], src: 'assets/x.mp4', video: { loop: true, autoplay: true } },
  }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {} };
  const jsx = getJsx(doc, 'v', {});
  expect(jsx).toMatch(/^<video id=\{"v"\}.*objectFit.* src=\{"assets\/x.mp4"\} loop autoPlay playsInline \/>$/);
  doc.nodes.v.video = { muted: true };
  expect(getJsx(doc, 'v', {})).toMatch(/ src=\{"assets\/x.mp4"\} muted playsInline \/>$/);
});

test('JSX compiles and renders tags, tokens, inline HTML and SVG once', () => {
  const doc: Doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'Page', order: 'a', background: 'white' } }, nodes: {
    a: { id: 'a', type: 'frame', name: 'Root', parent: 'p', order: 'a', tag: 'section', styles: [['background-color', 'var(--color-x)']] },
    b: { id: 'b', type: 'text', name: 'Text', parent: 'a', order: 'a', tag: 'h1', styles: [], text: '<span style="color:red">` ${x} &amp; \\"</span>' },
    c: { id: 'c', type: 'svg', name: 'Icon', parent: 'a', order: 'b', styles: [], svg: '<svg viewBox="0 0 10 10"><path d="M0 0h10"/></svg>' },
  }, dividers: {}, tokenMeta: {}, tokens: { '--color-x': 'red' }, comments: {} };
  const jsx = getJsx(doc, 'a', { b: { text: doc.nodes.b.text }, c: { svg: doc.nodes.c.svg } });
  expect(jsx).toContain('<section id={"a"}');
  expect(jsx).toContain('"--color-x": "red"');
  expect(jsx).toContain('backgroundColor');
  expect(jsx).toContain('<h1 id={"b"}');
  expect(jsx).toContain('dangerouslySetInnerHTML=');
  expect(jsx).toContain('` ${x}');
  const js = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} as unknown };
  new Function('require', 'module', 'exports', js)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0]);
  expect(html).toContain('--color-x:red;background-color:var(--color-x)');
  expect(html).toContain('<span style="color:red">` ${x} &amp; \\"</span>');
  expect(getJsx(doc, 'a', { b: { text: doc.nodes.b.text }, c: { svg: doc.nodes.c.svg } }, { format: 'tailwind' })).toContain(JSON.stringify(doc.nodes.b.text));
  expect(html.match(/<svg\b/g)).toHaveLength(1);
  expect(html).toContain('viewBox="0 0 10 10"');
  expect(html).toContain('<h1');
  expect(html).not.toContain('all:unset;display:block');
  expect(getJsx(doc, 'a', { b: { text: doc.nodes.b.text }, c: { svg: doc.nodes.c.svg } }, { resetStyles: true })).toContain('"all": "unset"');
  expect(tokenGroup('--color-primary')).toBe('Colors');
  expect(tokenGroup('--radius-lg')).toBe('Radius');
});

test('Tailwind JSX aligns var(--...) token references with @theme namespace prefixes', () => {
  const doc: Doc = {
    schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'Page', order: 'a', background: 'white' } },
    nodes: {
      a: { id: 'a', type: 'frame', name: 'Card', parent: 'p', order: 'a', styles: [['background-color', 'var(--brand)'], ['border-radius', 'var(--sm)'], ['padding', 'var(--gap)'], ['font-family', 'var(--display)'], ['font-size', 'var(--h1)']] },
    },
    dividers: {},
    tokens: { '--brand': '#0F62FE', '--sm': '8px', '--gap': '16px', '--display': 'Inter', '--h1': '32px' },
    tokenMeta: { '--brand': { type: 'color' }, '--sm': { type: 'radius' }, '--gap': { type: 'spacing' }, '--display': { type: 'fontFamily' }, '--h1': { type: 'fontSize' } },
    comments: {},
  };
  const tw = getJsx(doc, 'a', {}, { format: 'tailwind' });
  expect(tw).toContain('[--color-brand:#0F62FE]');
  expect(tw).toContain('[background-color:var(--color-brand)]');
  expect(tw).toContain('[border-radius:var(--radius-sm)]');
  expect(tw).toContain('[padding:var(--spacing-gap)]');
  expect(tw).toContain('var(--font-display)');
  expect(tw).toContain('var(--text-h1)');
  expect(tw).not.toContain('all:unset');
  const inline = getJsx(doc, 'a', {}, { format: 'inline-styles' });
  expect(inline).toContain('var(--brand)');
  expect(inline).not.toContain('var(--color-brand)');
});

test('JSX keeps authored cascade order and applies important declarations in Chrome', async () => {
  const doc: Doc = { schema: 2, nextId: 2, pages: {}, nodes: {
    a: { id: 'a', type: 'frame', name: 'Box', parent: 'p', order: 'a', tag: 'button', styles: [['margin-left', '2px'], ['margin', '10px'], ['margin-left', '4px'], ['color', 'red !important'], ['color', 'blue']] },
  }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {} };
  const jsx = getJsx(doc, 'a', {}, { resetStyles: true });
  const js = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} as { props: { ref: (element: { style: { setProperty: ReturnType<typeof vi.fn> } }) => void } } };
  new Function('require', 'module', 'exports', js)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0]);
  expect(html).toContain('margin:10px;margin-left:4px');
  expect(html).toContain('all:unset;display:block');
  const setProperty = vi.fn();
  mod.exports.props.ref({ style: { setProperty } });
  expect(setProperty).toHaveBeenCalledWith('color', 'red', 'important');
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setContent(html);
    const color = await page.evaluate(source => {
      const element = document.getElementById('a');
      if (!element) throw new Error('Exported element missing');
      new Function('element', `(${source})(element)`)(element);
      return getComputedStyle(element).color;
    }, mod.exports.props.ref.toString());
    expect(color).toBe('rgb(255, 0, 0)');
  } finally { await browser.close(); }
}, 30_000);

test('JSX treats braces and hostile quotes as literal text and attributes', () => {
  const evil = '{globalThis.__chortJsxExecuted=1}';
  const id = 'a" onClick={globalThis.__chortJsxExecuted=2}';
  const doc: Doc = { schema: 2, nextId: 2, pages: {}, nodes: {
    [id]: { id, type: 'text', name: 'Literal', parent: 'p', order: 'a', tag: 'script', styles: [], text: evil },
  }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {} };
  const jsx = getJsx(doc, id, { [id]: { text: evil } });
  const js = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const mod = { exports: {} as unknown };
  new Function('require', 'module', 'exports', js)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0]);
  expect(html).toContain(evil);
  expect(html).toContain('id="a&quot; onClick={globalThis.__chortJsxExecuted=2}"');
  expect(html).toContain('<div');
  expect((globalThis as typeof globalThis & { __chortJsxExecuted?: number }).__chortJsxExecuted).toBeUndefined();
  doc.nodes[id].text = '<script>globalThis.__chortJsxExecuted=3</script>';
  const scriptJs = ts.transpileModule(`module.exports = (${getJsx(doc, id, { [id]: { text: '&lt;script&gt;globalThis.__chortJsxExecuted=3&lt;/script&gt;' } })});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } }).outputText;
  const scriptMod = { exports: {} as unknown };
  new Function('require', 'module', 'exports', scriptJs)(createRequire(import.meta.url), scriptMod, scriptMod.exports);
  expect(renderToStaticMarkup(scriptMod.exports as Parameters<typeof renderToStaticMarkup>[0])).toContain('&lt;script&gt;');
  expect((globalThis as typeof globalThis & { __chortJsxExecuted?: number }).__chortJsxExecuted).toBeUndefined();
});

test('Tailwind JSX keeps invalid CSS names inside the style object', () => {
  const key = 'x" data-probe={globalThis.__chortJsxExecuted=4} y="';
  const doc: Doc = { schema: 2, nextId: 2, pages: {}, nodes: {
    a: { id: 'a', type: 'frame', name: 'Safe', parent: 'p', order: 'a', styles: [[key, '1'], ['color', 'red']] },
  }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {} };
  const jsx = getJsx(doc, 'a', {}, { format: 'tailwind' });
  const compiled = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true });
  expect(compiled.diagnostics).toHaveLength(0);
  const js = compiled.outputText;
  const mod = { exports: {} as { props: Record<string, any> } };
  new Function('require', 'module', 'exports', js)(createRequire(import.meta.url), mod, mod.exports);
  expect(mod.exports.props['data-probe']).toBeUndefined();
  expect(mod.exports.props.style[key]).toBe('1');
  expect(mod.exports.props.className).toContain('[color:red]');
  expect((globalThis as typeof globalThis & { __chortJsxExecuted?: number }).__chortJsxExecuted).toBeUndefined();
});

test('video export builds fixed ffmpeg arguments and enforces limits', async () => {
  const input = ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-c:v', 'mjpeg', '-framerate', '30', '-i', '-'];
  const even = ['-pix_fmt', 'yuv420p', '-vf', 'scale=in_range=pc:out_range=tv,pad=ceil(iw/2)*2:ceil(ih/2)*2', '-color_range', 'tv'];
  expect(ffmpegArgs('mp4', '/t/x.mp4')).toEqual([...input, '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', ...even, '-movflags', '+faststart', '/t/x.mp4']);
  expect(ffmpegArgs('webm', '/t/x.webm')).toEqual([...input, '-c:v', 'libvpx-vp9', '-crf', '32', '-b:v', '0', '-row-mt', '1', ...even, '/t/x.webm']);
  for (const seconds of [0.5, 61, NaN]) expect(() => checkVideo(seconds, 1)).toThrow('1 to 60 seconds');
  for (const scale of [0, -1, 2.5, NaN]) expect(() => checkVideo(5, scale)).toThrow('at most 2');
  expect(() => checkVideo(5, 2, 2000)).toThrow('4000 px on its long edge; the limit is 3840 px');
  expect(() => checkVideo(60, 2, 1920)).not.toThrow();
  const record = vi.fn();
  await expect(createExporter({ capture: vi.fn(), record }).render('f', 'n', 'mp4', 1, 61)).rejects.toThrow('1 to 60 seconds');
  await expect(createExporter({ capture: vi.fn(), record }).render('f', 'n', 'webm', 3, 5)).rejects.toThrow('at most 2');
  expect(record).not.toHaveBeenCalled();
  expect(await findFfmpeg(['/nonexistent/ffmpeg'])).toBeNull();
  const frames = vi.fn();
  await expect(encodeVideo('mp4', frames, async () => null)).rejects.toThrow('Video export needs ffmpeg. Install it (macOS: brew install ffmpeg) and try again.');
  expect(frames).not.toHaveBeenCalled();
});

const ffmpeg = await findFfmpeg();
test.skipIf(!ffmpeg)('records a shader board to MP4 and WebM (skipped when ffmpeg is not found)', async () => {
  const workspace = await root();
  const socket = netServer();
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(done => socket.close(() => done()));
  const app = await createApplication({ workspace, port });
  try {
    const file = (await app.files.create('Video export')).file, entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    // Odd size on purpose: the encoder pads to even dimensions.
    const board = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '101px'], ['height', '51px'], ['background', '#ffffff']], children: [
      { type: 'frame', name: 'Shader', styles: [['width', '80px'], ['height', '40px']], shader: { kind: 'mesh', colors: ['#5B8CFF', '#FF7A59'], speed: 1, scale: 1 } }] }] } })).created[0];
    const still = (await app.exporter.render(file, board, 'png', 1)).bytes;
    const probe = join(dirname(ffmpeg!), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
    for (const format of ['mp4', 'webm'] as const) {
      const { bytes, mime } = await app.exporter.render(file, board, format, 1, 1);
      expect(mime).toBe(`video/${format}`);
      expect(bytes.length).toBeGreaterThan(1000);
      if (format === 'mp4') expect(Buffer.from(bytes.subarray(4, 8)).toString()).toBe('ftyp');
      else expect([...bytes.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
      if (existsSync(probe)) {
        const out = join(workspace, `out.${format}`);
        await writeFile(out, bytes);
        const info = JSON.parse(spawnSync(probe, ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', out], { encoding: 'utf8' }).stdout).streams[0];
        expect([info.width, info.height, Number(info.nb_read_frames)]).toEqual([102, 52, 30]);
      }
    }
    // A worker left frozen at 29/30 s would paint a different shader than live time (0 in the worker).
    expect(Buffer.from((await app.exporter.render(file, board, 'png', 1)).bytes).equals(Buffer.from(still))).toBe(true);
  } finally { await app.close(); }
}, 120000);

test('a timed capture keeps the box at rest, and a video plays the motion of its board', async () => {
  const workspace = await root();
  const socket = netServer();
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(done => socket.close(() => done()));
  const app = await createApplication({ workspace, port });
  try {
    const file = (await app.files.create('Motion export')).file, entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const [board] = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '200px'], ['height', '120px'], ['background', '#ffffff']], children: [
      { type: 'frame', name: 'Shader', styles: [['width', '200px'], ['height', '20px']], shader: { kind: 'mesh', colors: ['#5B8CFF', '#FF7A59'], speed: 0, scale: 1 } },
      { type: 'frame', name: 'Riser', styles: [['width', '60px'], ['height', '30px'], ['background', '#000000']], motion: [{ effect: 'rise', start: 0, duration: 1, ease: 'linear' }], children: [
        { type: 'frame', name: 'Inside', styles: [['width', '20px'], ['height', '10px'], ['background', '#ff0000']] }] }] }] } })).created;
    const idOf = (name: string) => Object.values(entry.store.snapshot().nodes).find(node => node.name === name)!.id;
    const stage = app.workers.get(file)!, shot = (id: string, time?: number) => entry.store.run(() => stage.capture(id, 'png', 1, time === undefined ? {} : { time }));
    const pixel = (bytes: Uint8Array, x: number, y: number) => { const image = PNG.sync.read(Buffer.from(bytes)), at = (y * image.width + x) * 4; return [...image.data.subarray(at, at + 3)]; };
    const still = await shot(board), rest = await shot(idOf('Riser')), timed = await shot(idOf('Riser'), 0.5);
    expect(timed.box).toEqual(rest.box);
    expect(PNG.sync.read(Buffer.from(timed.bytes)).height).toBe(30);
    // Half way up it is still 20 px low: the top of its own box is empty and the rest is half faded.
    expect(pixel(timed.bytes, 50, 5)).toEqual([255, 255, 255]);
    expect(pixel(timed.bytes, 50, 25)[0]).toBeGreaterThan(100);
    expect(pixel(timed.bytes, 50, 25)[0]).toBeLessThan(150);
    // A layer inside a moving frame is captured with that frame's move.
    expect(pixel((await shot(idOf('Inside'))).bytes, 5, 5)).toEqual([255, 0, 0]);
    expect(pixel((await shot(idOf('Inside'), 0.5)).bytes, 5, 5)).toEqual([255, 255, 255]);
    if (ffmpeg) {
      const out = join(workspace, 'motion.mp4');
      await writeFile(out, (await app.exporter.render(file, board, 'mp4', 1, 1)).bytes);
      const raw = spawnSync(ffmpeg, ['-v', 'error', '-i', out, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1 << 26 }).stdout;
      expect(raw.length).toBe(200 * 120 * 30);
      // Brightness inside the riser's rest box: white at first, black once it has landed.
      const levels = [0, 10, 20, 29].map(frame => raw[frame * 200 * 120 + 45 * 200 + 50]);
      expect(levels[0]).toBeGreaterThan(245);
      expect(levels[3]).toBeLessThan(25);
      expect(levels).toEqual([...levels].sort((a, b) => b - a));
      expect(new Set(levels).size).toBeGreaterThan(2);
    }
    expect(Buffer.from((await shot(board)).bytes).equals(Buffer.from(still.bytes))).toBe(true);
  } finally { await app.close(); }
}, 60000);

test('a capture paints only its own page, and every board stays measurable after', async () => {
  const workspace = await root();
  const socket = netServer();
  await new Promise<void>(done => socket.listen(0, '127.0.0.1', done));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(done => socket.close(() => done()));
  const app = await createApplication({ workspace, port });
  try {
    const file = (await app.files.create('Pages export')).file, entry = await app.open.get(file);
    const human = { kind: 'human', id: 'local', name: 'You' } as const;
    const first = Object.keys(entry.store.snapshot().pages)[0];
    await entry.store.commit(human, crypto.randomUUID(), { name: 'addPage', args: { name: 'Second' } });
    const second = Object.keys(entry.store.snapshot().pages).find(page => page !== first)!;
    const board = async (page: string, background: string) => (await entry.store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['left', '0px'], ['top', '0px'], ['width', '200px'], ['height', '200px'], ['background', background]] }] } })).created[0];
    const red = await board(first, '#ff0000'), blue = await board(second, '#0000ff');
    const pixel = async (id: string) => [...PNG.sync.read(Buffer.from((await app.exporter.render(file, id, 'png', 1)).bytes)).data.subarray(0, 3)];
    expect(await pixel(red)).toEqual([255, 0, 0]);
    expect(await pixel(blue)).toEqual([0, 0, 255]);
    const boxes = await entry.store.run(() => app.workers.get(file)!.measure([red, blue]));
    expect([boxes[red]?.width, boxes[blue]?.width]).toEqual([200, 200]);
  } finally { await app.close(); }
}, 60000);

test('assets ingest data:image URIs, ICO, and sanitized SVGs and serve SVGs sandboxed', async () => {
  const workspace = await root();
  const file = join(workspace, 'embed.chort');
  await mkdir(file);
  const validPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
  const icoHeader = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
  icoHeader.writeUInt32LE(validPng.length, 14);
  const ico = Buffer.concat([icoHeader, validPng]);
  const assets = createAssets({
    root: workspace,
    fetch: (async (url: string | URL | Request) => {
      const s = String(url);
      if (s.endsWith('.ico')) return new Response(ico, { headers: { 'content-type': 'image/vnd.microsoft.icon' } });
      return new Response('<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>', { headers: { 'content-type': 'image/svg+xml; charset=utf-8' } });
    }) as typeof fetch,
    resolveHost: async () => ['93.184.215.14'],
  });

  const fromPngData = await assets.ingest(`data:image/png;base64,${validPng.toString('base64')}`, file);
  expect(fromPngData.url).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
  expect(await readFile(fromPngData.path)).toEqual(validPng);
  const percentPng = validPng.toString('hex').replace(/../g, '%$&');
  expect((await assets.ingest(`data:image/png,${percentPng}`, file)).url).toBe(fromPngData.url);

  const fromIcoData = await assets.ingest(`data:image/x-icon;base64,${ico.toString('base64')}`, file);
  expect(fromIcoData.url).toMatch(/^assets\/[a-f0-9]{64}\.ico$/);
  expect((await assets.resolve(file, fromIcoData.hash, 'ico')).mime).toBe('image/x-icon');

  const fromMsIcoData = await assets.ingest(`data:image/vnd.microsoft.icon;base64,${ico.toString('base64')}`, file);
  expect(fromMsIcoData.url).toBe(fromIcoData.url);

  const fromRemoteIco = await assets.ingest('https://example.com/favicon.ico', file);
  expect(fromRemoteIco.url).toBe(fromIcoData.url);

  const fromRemoteSvg = await assets.ingest('https://example.com/logo.svg', file);
  expect(fromRemoteSvg.url).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);
  expect(await readFile(fromRemoteSvg.path, 'utf8')).toContain('xmlns="http://www.w3.org/2000/svg"');

  // Unencoded UTF-8 SVG with '%' inside width="100%" and dirty markup to sanitize.
  const dirtySvg = '<?xml version="1.0"?><?xml-stylesheet href="https://evil.test/x.css"?><svg width="100%" viewBox="0 0 10 10" onload="alert(1)"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><style>@import url(https://evil.test/a); rect { fill: url(#g); background: url(https://evil.test/b); }</style><script>alert(1)</script><foreignObject><div>x</div></foreignObject><animate attributeName="href" to="javascript:alert(1)"/><a href="javascript:alert(1)"><rect width="10" height="10" onclick="alert(1)" fill="url(#g)"/></a></svg>';
  const fromSvgData = await assets.ingest(`data:image/svg+xml;charset=utf-8,${dirtySvg}`, file);
  expect(fromSvgData.url).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);
  const sanitized = await readFile(fromSvgData.path, 'utf8');
  expect(sanitized).toContain('xmlns="http://www.w3.org/2000/svg"');
  expect(sanitized).toContain('width="100%"');
  expect(sanitized).toContain('url(#g)');
  expect(sanitized).not.toMatch(/<script|<foreignObject|<animate|onload|onclick|javascript:|xml-stylesheet|@import|evil\.test/i);

  const fromSvgB64 = await assets.ingest(`data:image/svg+xml;base64,${Buffer.from('<svg viewBox="0 0 4 4"><rect width="4" height="4"/></svg>').toString('base64')}`, file);
  expect(fromSvgB64.url).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);

  // Pathological unclosed forbidden tags must sanitize in linear time (not O(n^2)).
  const pathological = `<svg viewBox="0 0 4 4">${'<script x>'.repeat(32_000)}<rect width="4" height="4"/></svg>`;
  const started = performance.now();
  const fromPathological = await assets.ingestBytes(Buffer.from(pathological), file, 'image/svg+xml');
  expect(performance.now() - started).toBeLessThan(250);
  const cleanedPathological = await readFile(fromPathological.path, 'utf8');
  expect(cleanedPathological).toContain('<rect width="4" height="4"/>');
  expect(cleanedPathological).not.toMatch(/<script/i);

  await expect(assets.ingest('data:image/svg+xml,<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg/>', file)).rejects.toThrow('Unsupported');
  await expect(assets.ingest('data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==', file)).rejects.toThrow('Unsupported');
  await expect(assets.ingest('data:video/mp4;base64,AAAA', file)).rejects.toThrow('Unsupported');
  await expect(assets.ingest('data:image/svg+xml,<html><body>nope</body></html>', file)).rejects.toThrow('Unsupported');

  // HTTP upload & serving with sandbox CSP on SVG.
  const server = await createHttp({
    port: 0,
    asset: async (_f, hash, ext) => assets.resolve(file, hash, ext),
    upload: async (_f, bytes, mime) => assets.ingestBytes(bytes, file, mime),
  });
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const upSvg = await fetch(`${base}/files/embed.chort/assets`, { method: 'POST', headers: { 'content-type': 'image/svg+xml' }, body: '<svg viewBox="0 0 8 8"><rect width="8" height="8" onload="alert(1)"/></svg>' });
    expect(upSvg.status).toBe(200);
    const svgRes = await upSvg.json() as { url: string };
    expect(svgRes.url).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);

    const getSvg = await fetch(`${base}/files/embed.chort/${svgRes.url}`);
    expect(getSvg.status).toBe(200);
    expect(getSvg.headers.get('content-type')).toBe('image/svg+xml');
    expect(getSvg.headers.get('content-security-policy')).toContain('sandbox');
    expect(await getSvg.text()).not.toContain('onload');

    const upIco = await fetch(`${base}/files/embed.chort/assets`, { method: 'POST', headers: { 'content-type': 'image/vnd.microsoft.icon' }, body: ico });
    expect(upIco.status).toBe(200);
    const icoRes = await upIco.json() as { url: string };
    expect(icoRes.url).toMatch(/^assets\/[a-f0-9]{64}\.ico$/);
    const getIco = await fetch(`${base}/files/embed.chort/${icoRes.url}`);
    expect([getIco.status, getIco.headers.get('content-type'), getIco.headers.get('content-security-policy')]).toEqual([200, 'image/x-icon', expect.not.stringContaining('sandbox')]);
    await getIco.arrayBuffer();

    // Early magic-byte rejection + socket destruction on invalid or oversize streams without draining 100 MB.
    const { connect: tcpConnect } = await import('node:net');
    const serverPort = (server.address() as AddressInfo).port;
    const rawBad = await new Promise<{ head: string; closed: boolean }>((resolve, reject) => {
      const sock = tcpConnect(serverPort, '127.0.0.1', () => {
        sock.write(
          `POST /files/embed.chort/assets HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${serverPort}\r\n` +
          `Content-Type: video/mp4\r\n` +
          `Content-Length: 52428800\r\n\r\n` +
          'NOT_AN_MP4_HEADER_GARBAGE_STREAM_PAYLOAD',
        );
      });
      let received = '';
      sock.setEncoding('utf8');
      sock.on('data', chunk => { received += chunk; });
      sock.on('error', err => {
        if (received) resolve({ head: received, closed: true });
        else reject(err);
      });
      sock.on('close', () => resolve({ head: received, closed: true }));
    });
    expect(rawBad.closed).toBe(true);
    expect(rawBad.head).toContain('HTTP/1.1 400');
    expect(rawBad.head).toContain('Unsupported image or video');

    const rawOversize = await new Promise<{ head: string; closed: boolean }>((resolve, reject) => {
      const sock = tcpConnect(serverPort, '127.0.0.1', () => {
        sock.write(
          `POST /files/embed.chort/assets HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${serverPort}\r\n` +
          `Content-Type: image/png\r\n` +
          `Content-Length: 20971520\r\n\r\n`,
        );
      });
      let received = '';
      sock.setEncoding('utf8');
      sock.on('data', chunk => { received += chunk; });
      sock.on('error', err => {
        if (received) resolve({ head: received, closed: true });
        else reject(err);
      });
      sock.on('close', () => resolve({ head: received, closed: true }));
    });
    expect(rawOversize.closed).toBe(true);
    expect(rawOversize.head).toContain('HTTP/1.1 400');
    expect(rawOversize.head).toContain('Image exceeds 10 MB');

    // Parallel multi-image upload burst queues cleanly under the concurrency cap without failing Promise.all.
    const burst = await Promise.all(Array.from({ length: 8 }, async () => {
      const res = await fetch(`${base}/files/embed.chort/assets`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) });
      expect(res.status).toBe(200);
      return (await res.json() as { url: string }).url;
    }));
    expect(new Set(burst).size).toBe(1);

    // SVG with >4096 bytes of leading whitespace before <svg succeeds, while >4096 spaces + garbage rejects early without draining Content-Length.
    const paddedSvg = `${' '.repeat(5000)}<svg viewBox="0 0 8 8"><rect width="8" height="8"/></svg>`;
    const upPaddedSvg = await fetch(`${base}/files/embed.chort/assets`, { method: 'POST', headers: { 'content-type': 'image/svg+xml' }, body: paddedSvg });
    expect(upPaddedSvg.status).toBe(200);
    expect(((await upPaddedSvg.json()) as { url: string }).url).toMatch(/^assets\/[a-f0-9]{64}\.svg$/);

    const rawPaddedGarbage = await new Promise<{ head: string; closed: boolean }>((resolve, reject) => {
      const sock = tcpConnect(serverPort, '127.0.0.1', () => {
        sock.write(
          `POST /files/embed.chort/assets HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${serverPort}\r\n` +
          `Content-Type: image/svg+xml\r\n` +
          `Content-Length: 5242880\r\n\r\n` +
          `${' '.repeat(5000)}NOT_AN_SVG_STREAM`,
        );
      });
      let received = '';
      sock.setEncoding('utf8');
      sock.on('data', chunk => { received += chunk; });
      sock.on('error', err => {
        if (received) resolve({ head: received, closed: true });
        else reject(err);
      });
      sock.on('close', () => resolve({ head: received, closed: true }));
    });
    expect(rawPaddedGarbage.closed).toBe(true);
    expect(rawPaddedGarbage.head).toContain('HTTP/1.1 400');
    expect(rawPaddedGarbage.head).toContain('Unsupported image or video');
  } finally { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
});

test('upload queue keeps buffered small PNGs healthy behind held uploads and unblocks behind disconnected heavy uploads', async () => {
  const { connect: tcpConnect } = await import('node:net');
  const boxMp4 = Uint8Array.from([0, 0, 0, 20, ...Buffer.from('ftypisom'), 0, 0, 2, 0, 0, 0, 0, 0]);
  let holdUploads = true;
  let inFlight = 0;
  const gates: (() => void)[] = [];
  let badSerialize = false;

  const server = await createHttp({
    port: 0,
    upload: async (_file, bytes, mime) => {
      inFlight++;
      if (holdUploads) await new Promise<void>(resolve => { gates.push(resolve); });
      inFlight--;
      if (badSerialize) return { unserializable: 1n };
      return { url: `assets/${'c'.repeat(64)}.png`, size: bytes.byteLength, mime };
    },
  });

  try {
    const port = (server.address() as AddressInfo).port;
    const endpoint = `http://127.0.0.1:${port}/files/queue.chort/assets`;

    // 1. Hold a full-weight video upload (weight 4 == UPLOAD_CAPACITY), queue a small PNG whose body finishes buffering in Node 22, then release.
    const heldVideo = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.from(boxMp4) });
    await vi.waitFor(() => expect(inFlight).toBe(1));

    const queuedSmall = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) });
    await new Promise(resolve => setTimeout(resolve, 40));
    expect(inFlight).toBe(1);

    holdUploads = false;
    while (gates.length) gates.shift()!();
    const [heldRes, smallRes] = await Promise.all([heldVideo, queuedSmall]);
    expect(heldRes.status).toBe(200);
    expect(smallRes.status).toBe(200);
    expect(await smallRes.json()).toMatchObject({ size: png.byteLength, mime: 'image/png' });

    // 2. Hold 2 small uploads (weight 2/4), queue a heavy video (weight 4) ahead of a small PNG (weight 1), disconnect the heavy video, and verify the small PNG proceeds immediately while the 2 held uploads remain held.
    holdUploads = true;
    const heldA = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) });
    const heldB = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) });
    await vi.waitFor(() => expect(inFlight).toBe(2));

    const videoClosed = new Promise<void>(resolve => {
      const sock = tcpConnect(port, '127.0.0.1', () => {
        sock.write(
          `POST /files/queue.chort/assets HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${port}\r\n` +
          `Content-Type: video/mp4\r\n` +
          `Content-Length: ${boxMp4.byteLength}\r\n\r\n`,
        );
        sock.write(Buffer.from(boxMp4));
      });
      sock.on('close', () => resolve());
      setTimeout(() => sock.destroy(), 50);
    });

    await new Promise(resolve => setTimeout(resolve, 20));
    let behindEntered = false;
    const origHold = holdUploads;
    void origHold;
    // Allow the next upload that enters deps.upload to finish without waiting on gates, while keeping heldA & heldB parked on existing gates.
    holdUploads = false;
    const behindSmall = fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) }).then(async res => {
      behindEntered = true;
      return res;
    });
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(behindEntered).toBe(false);

    await videoClosed;
    const behindRes = await behindSmall;
    expect(behindRes.status).toBe(200);
    expect(gates).toHaveLength(2);

    while (gates.length) gates.shift()!();
    const [resA, resB] = await Promise.all([heldA, heldB]);
    expect([resA.status, resB.status]).toEqual([200, 200]);

    // 3. Serialization failure before writeHead(200) returns clean 400 JSON instead of ERR_HTTP_HEADERS_SENT.
    badSerialize = true;
    const errRes = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png) });
    expect(errRes.status).toBe(400);
    expect(((await errRes.json()) as { error: string }).error).toMatch(/BigInt/i);
  } finally {
    holdUploads = false;
    while (gates.length) gates.shift()!();
    server.closeAllConnections();
    await new Promise<void>(done => server.close(() => done()));
  }
});
