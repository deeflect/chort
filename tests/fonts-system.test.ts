import { expect, test, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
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
