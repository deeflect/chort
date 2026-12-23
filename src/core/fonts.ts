import { lstat, mkdir, open, writeFile, rename, rm, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { FONT_FETCH_TIMEOUT, FONT_MAX_BYTES } from '../shared/config.ts';
import { isSystemFontFamily, nearestWeight } from '../shared/font-family.ts';
import { workspaceMetadataDir } from './workspace/metadata.ts';

type CatalogueFont = { id: string; family: string; weights: number[]; styles: string[]; defSubset: string };
type Font = CatalogueFont & { variants: Record<string, Record<string, Record<string, { url: { woff2?: string } }>>>; category?: unknown; license?: unknown };
type License = { type: string; url?: string; attribution?: string };
// Fontsource metadata gives the licence as an object on a font and as a bare id in the catalogue.
function licenseOf(value: unknown): License | undefined {
  const raw = typeof value === 'string' ? { type: value } : value && typeof value === 'object' ? value as Record<string, unknown> : undefined;
  if (typeof raw?.type !== 'string' || !raw.type) return undefined;
  return { type: raw.type, ...(typeof raw.url === 'string' ? { url: raw.url } : {}), ...(typeof raw.attribution === 'string' ? { attribution: raw.attribution } : {}) };
}
type LocalFont = { family: string; styles?: string[]; weights?: number[] };
type Fetch = typeof fetch;
const safe = (value: unknown): value is string => typeof value === 'string' && /^[a-z0-9-]+$/i.test(value);
function validFont(value: unknown): value is CatalogueFont {
  if (!value || typeof value !== 'object') return false;
  const font = value as Partial<CatalogueFont>;
  return safe(font.id) && typeof font.family === 'string' && !!font.family &&
    Array.isArray(font.weights) && font.weights.every(weight => Number.isInteger(weight) && weight >= 1 && weight <= 1000) &&
    Array.isArray(font.styles) && font.styles.every(style => style === 'normal' || style === 'italic') && safe(font.defSubset);
}
async function limited(response: Response, max: number): Promise<Uint8Array> {
  if (Number(response.headers.get('content-length')) > max) throw new Error('Font exceeds size limit');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Font response has no body');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw new Error('Font exceeds size limit');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks);
}

export function createFonts({ root, metadata = workspaceMetadataDir(root), fetch: request = globalThis.fetch, localFonts = async () => [] }: {
  root: string; metadata?: string; fetch?: Fetch; localFonts?: () => Promise<LocalFont[]>;
}) {
  const dir = join(metadata, 'fonts');
  async function safeDir() {
    await mkdir(metadata, { recursive: true });
    if ((await lstat(metadata)).isSymbolicLink()) throw Error('Font cache parent is a symlink');
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Font cache is a symlink');
  }
  async function safeRead(path: string) {
    await safeDir();
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { if (!(await handle.stat()).isFile()) throw Error('Unsafe font cache file'); return await handle.readFile(); }
    finally { await handle.close(); }
  }
  async function safeWrite(path: string, bytes: string | Uint8Array) {
    await safeDir();
    const temp = join(dir, `.${randomUUID()}.tmp`);
    try { await writeFile(temp, bytes, { flag: 'wx' }); await rename(temp, path); }
    finally { await rm(temp, { force: true }); }
  }
  let catalogue: CatalogueFont[] | undefined;
  let catalogueByFamily: Map<string, CatalogueFont> | undefined;
  let catalogueInflight: Promise<CatalogueFont[]> | undefined;
  const details = new Map<string, Font>();
  const detailInflight = new Map<string, Promise<Font>>();
  type FontInfo = { family: string; source: 'system' | 'local' | 'catalogue'; weights: number[]; styles: string[]; files: { weight: number; style: string; subset: string; url: string }[]; category?: string; license?: License };
  const infoCache = new Map<string, FontInfo>();
  const infoInflight = new Map<string, Promise<FontInfo>>();
  const fetchJson = async <T>(url: string, signal?: AbortSignal): Promise<T> => {
    const response = await request(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(FONT_FETCH_TIMEOUT)]) : AbortSignal.timeout(FONT_FETCH_TIMEOUT) });
    if (!response.ok) throw new Error(`Fontsource request failed: ${response.status}`);
    return response.json() as Promise<T>;
  };
  async function getCatalogue() {
    if (catalogue) return catalogue;
    return catalogueInflight ??= (async () => {
      await safeDir();
      try {
        const stored = JSON.parse((await safeRead(join(dir, 'catalogue.json'))).toString('utf8')) as unknown;
        const valid = Array.isArray(stored) ? stored.filter(validFont) : [];
        if (!Array.isArray(stored) || !valid.length) throw new Error('Invalid cached font catalogue');
        catalogue = valid;
      } catch {
        const fetched = await fetchJson<unknown>('https://api.fontsource.org/v1/fonts');
        const valid = Array.isArray(fetched) ? fetched.filter(validFont) : [];
        if (!Array.isArray(fetched) || !valid.length) throw new Error('Invalid Fontsource catalogue');
        catalogue = valid;
        await safeWrite(join(dir, 'catalogue.json'), JSON.stringify(catalogue));
      }
      catalogueByFamily = new Map(catalogue.map(font => [font.family.toLowerCase(), font]));
      return catalogue;
    })().finally(() => { catalogueInflight = undefined; });
  }
  async function find(family: string) {
    await getCatalogue();
    const entry = catalogueByFamily?.get(family.toLowerCase());
    if (!entry) throw new Error(`Unknown font family: ${family}`);
    return entry;
  }
  async function detail(entry: CatalogueFont): Promise<Font> {
    const hit = details.get(entry.id);
    if (hit) return hit;
    const inflight = detailInflight.get(entry.id);
    if (inflight) return inflight;
    const pending = (async () => {
      const path = join(dir, `${entry.id}.json`);
      try {
        const stored = JSON.parse((await safeRead(path)).toString('utf8')) as unknown;
        if (!validFont(stored) || !(stored as Font).variants || typeof (stored as Font).variants !== 'object') throw new Error('Invalid cached font metadata');
        details.set(entry.id, stored as Font);
        return stored as Font;
      }
      catch {
        const font = await fetchJson<Font>(`https://api.fontsource.org/v1/fonts/${entry.id}`);
        if (!validFont(font) || font.id !== entry.id || !font.variants || typeof font.variants !== 'object') throw new Error('Invalid Fontsource metadata');
        await safeWrite(path, JSON.stringify(font));
        details.set(entry.id, font);
        return font;
      }
    })().finally(() => { detailInflight.delete(entry.id); });
    detailInflight.set(entry.id, pending);
    return pending;
  }
  async function list() {
    await safeDir();
    const [fonts, locals, cached] = await Promise.all([getCatalogue().catch(() => []), localFonts(), readdir(dir).catch((): string[] => [])]);
    // Collect all hyphen-delimited prefixes of cached .woff2 filenames so lookup is O(1) per font instead of O(fonts * files).
    const cachedIds = new Set<string>();
    for (const file of cached) {
      if (!file.endsWith('.woff2')) continue;
      for (let i = file.indexOf('-'); i > 0; i = file.indexOf('-', i + 1)) cachedIds.add(file.slice(0, i));
    }
    return [...fonts.map(font => ({ family: font.family, source: cachedIds.has(font.id) ? 'cached' as const : 'catalogue' as const, weights: font.weights })),
      ...locals.map(font => ({ family: font.family, source: 'local' as const, weights: font.weights ?? [] }))];
  }
  async function info(family: string, weights?: number[], signal?: AbortSignal): Promise<FontInfo> {
    // Metadata lookups stay read-only. A renderer needs the faces on disk before it builds its stylesheet.
    if (weights?.length) {
      const current = await info(family);
      if (current.source !== 'catalogue' || weights.every(w => current.files.some(f => f.weight === w))) return current;
      await ensure(family, weights, signal);
      return info(family);
    }
    if (isSystemFontFamily(family)) return { family, source: 'system' as const, weights: [], styles: [], files: [] };
    const key = family.toLowerCase();
    const hit = infoCache.get(key);
    if (hit) return hit;
    const inflight = infoInflight.get(key);
    if (inflight) return inflight;
    const pending = (async (): Promise<FontInfo> => {
      const locals = await localFonts();
      const local = locals.find(font => font.family.toLowerCase() === key);
      if (local) {
        const result: FontInfo = { family: local.family, source: 'local', weights: local.weights ?? [], styles: local.styles ?? [], files: [] };
        infoCache.set(key, result);
        return result;
      }
      // Without a local font list an installed family (Arial) is not known to be missing: say so instead of a bare "unknown".
      const font = await detail(await find(family).catch(error => { throw locals.length ? error : Error(`${(error as Error).message} (installed fonts could not be listed, so a local copy is unconfirmed)`); }));
      const cached = new Set(await readdir(dir).catch((): string[] => []));
      const license = licenseOf(font.license);
      const result: FontInfo = { family: font.family, source: 'catalogue', weights: font.weights, styles: font.styles,
        ...(typeof font.category === 'string' ? { category: font.category } : {}), ...(license ? { license } : {}),
        files: Object.entries(font.variants).filter(([weight]) => font.weights.includes(Number(weight))).flatMap(([weight, styles]) => Object.entries(styles).filter(([style]) => style === 'normal' || style === 'italic').flatMap(([style, subsets]) => Object.entries(subsets).filter(([subset, value]) => safe(subset) && typeof value?.url?.woff2 === 'string' && cached.has(`${font.id}-${subset}-${weight}-${style}.woff2`)).map(([subset]) => ({ weight: Number(weight), style, subset, url: `/fonts/${font.id}-${subset}-${weight}-${style}.woff2` })))) };
      if (locals.length) infoCache.set(key, result); // without a local list, an installed copy may still win next time
      return result;
    })().finally(() => { infoInflight.delete(key); });
    infoInflight.set(key, pending);
    return pending;
  }
  async function ensure(family: string, weights: number[] = [400], signal?: AbortSignal): Promise<string> {
    if (isSystemFontFamily(family)) return '';
    const local = (await localFonts()).find(font => font.family.toLowerCase() === family.toLowerCase());
    if (local) return '';
    const font = await detail(await find(family));
    const resolvedWeights = [...new Set(weights.map(weight => nearestWeight(font.weights, weight)))];
    const faces: string[] = [];
    let firstError: unknown;
    for (const weight of resolvedWeights) {
      if (weight === undefined) continue;
      for (const style of font.styles) {
        const subset = font.defSubset;
        const url = safe(subset) && font.variants[String(weight)]?.[style]?.[subset]?.url?.woff2;
        if (typeof url !== 'string' || !url.startsWith(`https://cdn.jsdelivr.net/fontsource/fonts/${font.id}@`)) continue;
        const file = `${font.id}-${subset}-${weight}-${style}.woff2`;
        const path = join(dir, file);
        try {
          try { await safeRead(path); }
          catch {
            const response = await request(url, { signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(FONT_FETCH_TIMEOUT)]) : AbortSignal.timeout(FONT_FETCH_TIMEOUT) });
            if (!response.ok) throw new Error(`Font download failed: ${response.status}`);
            const bytes = await limited(response, FONT_MAX_BYTES);
            if (bytes[0] !== 0x77 || bytes[1] !== 0x4f || bytes[2] !== 0x46 || bytes[3] !== 0x32) throw new Error('Invalid WOFF2 font');
            await safeWrite(path, bytes);
            infoCache.delete(font.family.toLowerCase());
            infoCache.delete(family.toLowerCase());
          }
          faces.push(`@font-face{font-family:${JSON.stringify(font.family)};font-style:${style};font-weight:${weight};src:url(${JSON.stringify(`/fonts/${file}`)}) format("woff2")}`);
        } catch (error) { firstError ??= error; /* skip a single failed variant so remaining weights of the family still load */ }
      }
    }
    if (!faces.length) throw firstError ?? new Error(`No usable Fontsource files for ${font.family}`);
    return faces.join('\n');
  }
  async function read(name: string) {
    if (!/^[a-z0-9-]+\.woff2$/.test(name)) throw Error('Invalid font');
    return safeRead(join(dir, name));
  }
  return { list, info, ensure, read };
}
