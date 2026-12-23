import { expect, test, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFonts } from '../src/core/fonts.ts';

test('browser-provided font families resolve offline without a download', async () => {
  const request = vi.fn(() => { throw new Error('unexpected font request'); });
  const localFonts = vi.fn(async () => []);
  const fonts = createFonts({ root: '/unused', fetch: request as typeof fetch, localFonts });
  for (const family of ['system-ui', 'sans-serif', '-apple-system', 'BlinkMacSystemFont']) {
    expect(await fonts.info(family)).toEqual({ family, source: 'system', weights: [], styles: [], files: [] });
    expect(await fonts.ensure(family)).toBe('');
  }
  expect(request).not.toHaveBeenCalled();
  expect(localFonts).not.toHaveBeenCalled();
});

test('info() deduplicates in-flight fetches, caches in memory, invalidates on ensure(), and list() matches hyphenated ids', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-fonts-dedup-'));
  let releaseDetail!: () => void;
  const gate = new Promise<void>(resolve => { releaseDetail = resolve; });
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) {
      return Response.json([
        { id: 'ibm-plex-mono', family: 'IBM Plex Mono', weights: [400], styles: ['normal'], defSubset: 'latin-ext' },
        { id: 'abel', family: 'Abel', weights: [400], styles: ['normal'], defSubset: 'latin' },
      ]);
    }
    if (path.endsWith('/v1/fonts/ibm-plex-mono')) {
      await gate;
      return Response.json({
        id: 'ibm-plex-mono', family: 'IBM Plex Mono', weights: [400], styles: ['normal'], defSubset: 'latin-ext',
        variants: { 400: { normal: { 'latin-ext': { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/ibm-plex-mono@latest/latin-ext-400-normal.woff2' } } } } },
      });
    }
    return new Response(Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0]));
  });
  try {
    const fonts = createFonts({ root, fetch: request as typeof fetch });
    const pending = Promise.all([fonts.info('IBM Plex Mono'), fonts.info('ibm plex mono'), fonts.info('IBM Plex Mono')]);
    releaseDetail();
    const [a, b, c] = await pending;
    expect(a).toEqual(b);
    expect(b).toEqual(c);
    expect(a.files).toEqual([]);
    // Only 1 catalogue fetch + 1 detail fetch across all 3 concurrent info() calls.
    expect(request).toHaveBeenCalledTimes(2);
    // Repeated call hits memory cache with zero additional fetches.
    await fonts.info('IBM Plex Mono');
    expect(request).toHaveBeenCalledTimes(2);
    // ensure() downloads the woff2 and invalidates info() cache.
    await fonts.ensure('IBM Plex Mono', [400]);
    expect((await fonts.info('IBM Plex Mono')).files[0]?.url).toBe('/fonts/ibm-plex-mono-latin-ext-400-normal.woff2');
    // list() detects hyphenated id with hyphenated subset as cached.
    const listed = await fonts.list();
    expect(listed.find(f => f.family === 'IBM Plex Mono')?.source).toBe('cached');
    expect(listed.find(f => f.family === 'Abel')?.source).toBe('catalogue');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('accepts CSS Fonts Level 4 weights (e.g. 950) and filters malformed catalogue entries instead of failing whole catalogue', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-fonts-lvl4-'));
  const metadata = join(root, '.chort');
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) {
      return Response.json([
        { id: 'heavy-sans', family: 'Heavy Sans', weights: [400, 950], styles: ['normal'], defSubset: 'latin' },
        { id: 'broken_id!', family: '', weights: [0, 1200], styles: ['oblique'], defSubset: '' },
        { id: 'inter', family: 'Inter', weights: [400, 700], styles: ['normal', 'italic'], defSubset: 'latin' },
      ]);
    }
    if (path.endsWith('/v1/fonts/heavy-sans')) {
      return Response.json({
        id: 'heavy-sans', family: 'Heavy Sans', weights: [400, 950], styles: ['normal'], defSubset: 'latin',
        variants: { 950: { normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/heavy-sans@latest/latin-950-normal.woff2' } } } } },
      });
    }
    return new Response(Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0]));
  });
  try {
    const fonts = createFonts({ root, metadata, fetch: request as typeof fetch });
    const listed = await fonts.list();
    expect(listed.map(f => ({ family: f.family, weights: f.weights }))).toEqual([
      { family: 'Heavy Sans', weights: [400, 950] },
      { family: 'Inter', weights: [400, 700] },
    ]);
    const css = await fonts.ensure('Heavy Sans', [950]);
    expect(css).toContain('font-weight:950');

    // Stale/malformed entries in cached catalogue.json are also filtered without re-fetching.
    await mkdir(join(metadata, 'fonts'), { recursive: true });
    await writeFile(join(metadata, 'fonts', 'catalogue.json'), JSON.stringify([
      { id: 'cached-thin', family: 'Cached Thin', weights: [1, 1000], styles: ['normal'], defSubset: 'latin' },
      { malformed: true },
    ]));
    const noFetch = vi.fn(() => { throw new Error('should use filtered cached catalogue'); });
    const cachedFonts = createFonts({ root, metadata, fetch: noFetch as typeof fetch });
    expect(await cachedFonts.list()).toEqual([{ family: 'Cached Thin', source: 'catalogue', weights: [1, 1000] }]);
    expect(noFetch).not.toHaveBeenCalled();
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('ensure() maps unsupported weights to nearest available and keeps loaded weights if one variant fails', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-fonts-fallback-'));
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) {
      return Response.json([
        { id: 'inter', family: 'Inter', weights: [400, 700], styles: ['normal', 'italic'], defSubset: 'latin' },
      ]);
    }
    if (path.endsWith('/v1/fonts/inter')) {
      return Response.json({
        id: 'inter', family: 'Inter', weights: [400, 700], styles: ['normal', 'italic'], defSubset: 'latin',
        variants: {
          400: {
            normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-400-normal.woff2' } } },
            italic: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-400-italic.woff2' } } },
          },
          700: {
            normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-700-normal.woff2' } } },
          },
        },
      });
    }
    if (path.includes('400-italic')) return new Response('nope', { status: 503 });
    return new Response(Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 0]));
  });
  try {
    const fonts = createFonts({ root, fetch: request as typeof fetch });
    const css = await fonts.ensure('Inter', [400, 600, 950]);
    expect(css).toContain('font-weight:400');
    expect(css).toContain('font-weight:700');
    expect(css).not.toContain('font-style:italic');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('rendering waits for an uncached font, retries offline failures, and keeps metadata requests read-only', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-fonts-cold-'));
  const entry = { id: 'inter', family: 'Inter', weights: [400, 600], styles: ['normal'], defSubset: 'latin' };
  let online = false;
  let release!: () => void;
  const download = new Promise<void>(resolve => { release = resolve; });
  const request = vi.fn(async (url: string | URL | Request) => {
    const path = String(url);
    if (path.endsWith('/v1/fonts')) return Response.json([entry]);
    if (path.endsWith('/v1/fonts/inter')) return Response.json({ ...entry, variants: {
      600: { normal: { latin: { url: { woff2: 'https://cdn.jsdelivr.net/fontsource/fonts/inter@latest/latin-600-normal.woff2' } } } },
    } });
    if (!online) throw Error('Offline');
    await download;
    return new Response(Uint8Array.of(0x77, 0x4f, 0x46, 0x32, 0));
  });
  try {
    const fonts = createFonts({ root, fetch: request as typeof fetch });
    expect((await fonts.info('Inter')).files).toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
    await expect(fonts.info('Inter', [600])).rejects.toThrow('Offline');
    online = true;
    const loading = fonts.info('Inter', [600]);
    await expect.poll(() => request.mock.calls.length).toBe(4);
    expect((await fonts.info('Inter')).files).toEqual([]);
    release();
    expect((await loading).files[0]?.url).toBe('/fonts/inter-latin-600-normal.woff2');
    await fonts.info('Inter', [600]);
    expect(request).toHaveBeenCalledTimes(4);
  } finally { release(); await rm(root, { recursive: true, force: true }); }
});
