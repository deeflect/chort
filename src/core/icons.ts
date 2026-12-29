import { constants } from 'node:fs';
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { sanitizeSvgBytes } from './assets.ts';
import { localIconLibrary, type IconStyle } from './icon-library.ts';
import { workspaceMetadataDir } from './workspace/metadata.ts';

const ICONIFY_API = 'https://api.iconify.design';
const FETCH_TIMEOUT = 10_000;
const MAX_RESPONSE_BYTES = 1024 * 1024;
const ICON_ID = /^([a-z0-9]+(?:-[a-z0-9]+)*):([a-z0-9]+(?:-[a-z0-9]+)*)$/;
const PREFIX_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

type IconEntry = { body: string; width: number; height: number; left?: number; top?: number };
export type IconResult = { id: string; svg?: string; style?: IconStyle; license?: string };
export type IconLookupResult = { icons: IconResult[]; total?: number; missing?: string[]; appliedStyle?: IconStyle | null; appliedPack?: string | null; availableStyles?: Record<IconStyle, number>; availablePacks?: Record<string, number> };

async function readLimited(response: Response, max = MAX_RESPONSE_BYTES): Promise<string> {
  if (Number(response.headers.get('content-length')) > max) throw Error('Iconify response exceeds size limit');
  const reader = response.body?.getReader();
  if (!reader) return response.text();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) throw Error('Iconify response exceeds size limit');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  return Buffer.concat(chunks).toString('utf8');
}

function buildSvg(entry: IconEntry, size?: number): string {
  const left = entry.left ?? 0;
  const top = entry.top ?? 0;
  const w = entry.width || 24;
  const h = entry.height || 24;
  const outW = size ?? w;
  const outH = size ? Math.round((size * h) / w) : h;
  // Remote Iconify bodies are third-party markup; the same sanitizer as uploaded SVG files.
  return Buffer.from(sanitizeSvgBytes(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${w} ${h}" width="${outW}" height="${outH}">${entry.body}</svg>`))).toString('utf8');
}

export function createIcons({ root, metadata = workspaceMetadataDir(root), fetch: request = globalThis.fetch }: {
  root: string; metadata?: string; fetch?: typeof fetch;
}) {
  const local = localIconLibrary();
  const dir = join(metadata, 'icons');
  const mem = new Map<string, IconEntry>();
  const searchCache = new Map<string, { at: number; total: number; icons: string[] }>();

  async function safeDir() {
    await mkdir(metadata, { recursive: true });
    if ((await lstat(metadata)).isSymbolicLink()) throw Error('Icon cache parent is a symlink');
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Icon cache is a symlink');
  }

  function cacheFile(prefix: string, name: string) {
    return join(dir, `${prefix}__${name}.json`);
  }

  async function readCache(prefix: string, name: string): Promise<IconEntry | undefined> {
    const id = `${prefix}:${name}`;
    const hit = mem.get(id);
    if (hit) return hit;
    try {
      await safeDir();
      const handle = await open(cacheFile(prefix, name), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        if (!(await handle.stat()).isFile()) return undefined;
        const parsed = JSON.parse((await handle.readFile()).toString('utf8')) as Partial<IconEntry>;
        if (typeof parsed.body !== 'string' || typeof parsed.width !== 'number' || typeof parsed.height !== 'number') return undefined;
        const entry: IconEntry = { body: parsed.body, width: parsed.width, height: parsed.height, ...(parsed.left ? { left: parsed.left } : {}), ...(parsed.top ? { top: parsed.top } : {}) };
        mem.set(id, entry);
        return entry;
      } finally { await handle.close(); }
    } catch { return undefined; }
  }

  async function writeCache(prefix: string, name: string, entry: IconEntry): Promise<void> {
    const id = `${prefix}:${name}`;
    mem.set(id, entry);
    if (mem.size > 2000) mem.delete(mem.keys().next().value!);
    try {
      await safeDir();
      const temp = join(dir, `.${randomUUID()}.tmp`);
      try { await writeFile(temp, JSON.stringify(entry), { flag: 'wx' }); await rename(temp, cacheFile(prefix, name)); }
      finally { await rm(temp, { force: true }); }
    } catch { /* disk cache is best-effort */ }
  }

  async function fetchJson<T>(url: string, signal?: AbortSignal): Promise<T> {
    const timeout = AbortSignal.timeout(FETCH_TIMEOUT);
    const response = await request(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw Error(`Iconify request failed (${response.status})`);
    return JSON.parse(await readLimited(response)) as T;
  }

  async function resolveIcons(ids: string[], size?: number, signal?: AbortSignal): Promise<{ found: Map<string, string>; missing: string[] }> {
    const found = new Map<string, string>();
    const byPrefix = new Map<string, string[]>();
    const missing: string[] = [];
    for (const raw of ids) {
      const m = ICON_ID.exec(raw.trim().toLowerCase());
      if (!m) { missing.push(raw); continue; }
      const [, prefix, name] = m;
      const id = `${prefix}:${name}`;
      const cached = await readCache(prefix, name);
      if (cached) { found.set(id, buildSvg(cached, size)); continue; }
      const list = byPrefix.get(prefix) ?? [];
      if (!list.includes(name)) list.push(name);
      byPrefix.set(prefix, list);
    }
    await Promise.all([...byPrefix.entries()].map(async ([prefix, names]) => {
      const url = `${ICONIFY_API}/${encodeURIComponent(prefix)}.json?icons=${names.map(encodeURIComponent).join(',')}`;
      const data = await fetchJson<{
        width?: number; height?: number;
        icons?: Record<string, { body?: string; width?: number; height?: number; left?: number; top?: number }>;
        aliases?: Record<string, { parent?: string }>;
      }>(url, signal);
      const defW = typeof data.width === 'number' && data.width > 0 ? data.width : 24;
      const defH = typeof data.height === 'number' && data.height > 0 ? data.height : 24;
      for (const name of names) {
        const id = `${prefix}:${name}`;
        let raw = data.icons?.[name];
        const aliasParent = !raw ? data.aliases?.[name]?.parent : undefined;
        if (!raw && aliasParent) raw = data.icons?.[aliasParent];
        if (!raw || typeof raw.body !== 'string') { missing.push(id); continue; }
        const entry: IconEntry = {
          body: raw.body,
          width: typeof raw.width === 'number' && raw.width > 0 ? raw.width : defW,
          height: typeof raw.height === 'number' && raw.height > 0 ? raw.height : defH,
          ...(typeof raw.left === 'number' && raw.left !== 0 ? { left: raw.left } : {}),
          ...(typeof raw.top === 'number' && raw.top !== 0 ? { top: raw.top } : {}),
        };
        await writeCache(prefix, name, entry);
        found.set(id, buildSvg(entry, size));
      }
    }));
    return { found, missing };
  }

  async function lookup(args: { query?: string; icons?: string[]; prefix?: string; style?: IconStyle; limit?: number; size?: number; includeSvg?: boolean }, signal?: AbortSignal): Promise<IconLookupResult> {
    const prefix = args.prefix?.trim().toLowerCase();
    if (prefix && !PREFIX_RE.test(prefix)) throw Error(`Invalid icon prefix: ${args.prefix}`);
    if (args.icons?.length) {
      const list = [...new Set(args.icons.map(s => s.trim().toLowerCase()))].slice(0, 60);
      const results = new Map<string, IconResult>();
      const remote: string[] = [];
      for (const id of list) {
        if (prefix && !id.startsWith(prefix + ':')) continue;
        const entry = local.byId.get(id);
        if (entry && (!args.style || entry.style === args.style)) {
          results.set(id, { id, style: entry.style, license: entry.license, svg: buildSvg(entry, args.size) });
        } else if (!entry && !args.style) remote.push(id);
      }
      if (remote.length) {
        const { found } = await resolveIcons(remote, args.size, signal);
        for (const [id, svg] of found) results.set(id, { id, svg });
      }
      const missing = list.filter(id => !results.has(id));
      return { icons: list.filter(id => results.has(id)).map(id => results.get(id)!), ...(missing.length ? { missing } : {}) };
    }
    const query = args.query?.trim();
    if (!query) throw Error('Provide either query or icons');
    const limit = Math.max(1, Math.min(30, args.limit ?? 8));
    const includeSvg = args.includeSvg ?? (limit <= 12);
    // Remote packs lack verified style metadata, so a style lock always stays local.
    if (!prefix || local.prefixes.has(prefix) || args.style) {
      const { hits, ...summary } = local.search(query, args.style ?? (prefix ? undefined : 'outline'), prefix, limit);
      const icons = hits.map((icon, i) => ({
        id: icon.id, style: icon.style, license: icon.license,
        ...(includeSvg && i < 12 ? { svg: buildSvg(icon, args.size) } : {}),
      }));
      return { ...summary, icons };
    }
    const cacheKey = `${query}\0${prefix ?? ''}\0${limit}`;
    let search = searchCache.get(cacheKey);
    if (!search || Date.now() - search.at > 10 * 60_000) {
      const params = new URLSearchParams({ query, limit: String(limit) });
      if (prefix) params.set('prefixes', prefix);
      const raw = await fetchJson<{ icons?: string[]; total?: number }>(`${ICONIFY_API}/search?${params}`, signal);
      search = { at: Date.now(), total: typeof raw.total === 'number' ? raw.total : (raw.icons?.length ?? 0), icons: Array.isArray(raw.icons) ? raw.icons.filter(i => typeof i === 'string' && i.startsWith(prefix + ':') && ICON_ID.test(i)).slice(0, limit) : [] };
      searchCache.set(cacheKey, search);
      if (searchCache.size > 200) searchCache.delete(searchCache.keys().next().value!);
    }
    if (!includeSvg || !search.icons.length) {
      return { total: search.total, icons: search.icons.map(id => ({ id })) };
    }
    const toFetch = search.icons.slice(0, 12);
    const { found } = await resolveIcons(toFetch, args.size, signal);
    return {
      total: search.total,
      icons: search.icons.map(id => (found.has(id) ? { id, svg: found.get(id)! } : { id })),
    };
  }

  return { lookup };
}
