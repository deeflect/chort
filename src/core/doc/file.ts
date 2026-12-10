import { createHash } from 'node:crypto';
import { watch as fsWatch, watchFile, unwatchFile } from 'node:fs';
import { mkdir, open, readFile, rename, stat, unlink } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { SAVE_DEBOUNCE } from '../../shared/config.ts';
import type { Comment, Doc, Page } from '../../shared/types.ts';
import { migrate } from './migrate.ts';

const sorted = <T>(record: Record<string, T>) => Object.entries(record).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
const formatMap = <T>(record: Record<string, T>) => {
  const entries = sorted(record);
  if (!entries.length) return '{}';
  return `{\n${entries.map(([key, value]) => `    ${JSON.stringify(key)}: ${JSON.stringify(value)}`).join(',\n')}\n  }`;
};
export function serialize(doc: Doc): string {
  const { nodes, pages, dividers, tokens, tokenMeta, themes, comments, ...header } = doc;
  const commentedPages: Record<string, Page & { pageComments: Record<string, Comment> }> = Object.create(null);
  const nodeComments: Record<string, Comment> = Object.create(null);
  // 0.1.6 requires node anchors in the top-level comments map and preserves extra page fields on save.
  for (const [id, comment] of sorted(comments)) {
    const anchor = comment.nodeId;
    if (Object.hasOwn(pages, anchor)) {
      const page = commentedPages[anchor] ??= { ...pages[anchor], pageComments: Object.create(null) };
      page.pageComments[id] = comment;
    } else nodeComments[id] = comment;
  }
  const hasThemes = themes && Object.keys(themes).length > 0;
  const themesJson = hasThemes
    ? `,\n  "themes": {\n${sorted(themes).map(([t, map]) => `    ${JSON.stringify(t)}: ${formatMap(map).replace(/\n  /g, '\n    ')}`).join(',\n')}\n  }`
    : '';
  return `{\n  "schema": ${header.schema},\n  "nextId": ${header.nextId},\n  "pages": ${formatMap({ ...pages, ...commentedPages })},\n  "dividers": ${formatMap(dividers)},\n  "nodes": ${formatMap(nodes)},\n  "tokens": ${formatMap(tokens)},\n  "tokenMeta": ${formatMap(tokenMeta)}${themesJson},\n  "comments": ${formatMap(nodeComments)}${header.brief ? `,\n  "brief": ${JSON.stringify(header.brief)}` : ''}${header.thumbnail ? `,\n  "thumbnail": ${JSON.stringify(header.thumbnail)}` : ''}\n}\n`;
}

export function createDocumentFile(path: string, deps: { onExternal?: (doc: Doc) => Promise<void>; onError?: (error: unknown) => void; onSaved?: () => void; onCheckExternal?: (check: () => Promise<void>) => Promise<void>; onMissing?: () => Promise<void> | void; baseline?: { hash: string | null; stat: string | null } } = {}) {
  // A rebound file (after a rename) starts from the old file's verified bytes so its first save still detects external edits.
  let lastSavedHash: string | null = deps.baseline?.hash ?? null;
  // Inode, size, mtime and ctime of the bytes lastSavedHash describes; while the file still matches, it is not read back to compare.
  // ctime catches a same-size edit inside a coarse mtime (exFAT, network volumes) or a restore that keeps mtime.
  let lastSavedStat: string | null = deps.baseline?.stat ?? null;
  const fingerprint = (stats: Stats) => `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
  const unchanged = async () => lastSavedStat !== null && fingerprint(await stat(path)) === lastSavedStat;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: Doc | undefined;
  let saving: Promise<void> = Promise.resolve();
  let watcher: ReturnType<typeof fsWatch> | undefined;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let renaming = false;
  let closed = false;
  const fileName = basename(path);
  const hash = (bytes: string) => createHash('sha256').update(bytes).digest('hex');
  const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';
  const moved = () => new Error('Document was moved or deleted outside chort');
  async function load(): Promise<Doc> {
    // Stat before reading: a write in between leaves an older fingerprint, which only costs a full check later.
    const stats = await stat(path);
    const bytes = await readFile(path, 'utf8');
    lastSavedHash = hash(bytes); lastSavedStat = fingerprint(stats);
    return migrate(JSON.parse(bytes));
  }
  async function save(doc: Doc): Promise<void> {
    const bytes = serialize(doc);
    const temp = join(dirname(path), `.doc-${crypto.randomUUID()}.tmp`);
    // Only a brand-new file gets its folder; a saved one that vanished is not recreated as a bare folder without assets or history.
    if (lastSavedHash === null) await mkdir(dirname(path), { recursive: true });
    try {
      try {
        const current = lastSavedHash !== null && await unchanged() ? lastSavedHash : hash(await readFile(path, 'utf8'));
        if (lastSavedHash !== null && current !== lastSavedHash) throw new Error('External edit conflicts with an unsaved commit');
      } catch (error) { if (!isMissing(error)) throw error; if (lastSavedHash !== null) throw moved(); }
      const handle = await open(temp, 'wx');
      let written: Stats;
      try { await handle.writeFile(bytes); await handle.sync(); written = await handle.stat(); } finally { await handle.close(); }
      const nextHash = hash(bytes);
      const oldHash = lastSavedHash, oldStat = lastSavedStat;
      lastSavedHash = nextHash; lastSavedStat = null;
      renaming = true;
      try {
        try { await rename(temp, path); } catch (error) { lastSavedHash = oldHash; lastSavedStat = oldStat; throw error; }
        // The rename can change ctime, so fingerprint the final file, and only while it is still the inode and mtime we wrote; otherwise the next save does the full check.
        const final = await stat(path).catch(() => null);
        if (final && final.ino === written.ino && final.size === written.size && final.mtimeMs === written.mtimeMs) lastSavedStat = fingerprint(final);
      } finally { renaming = false; }
      if (process.platform !== 'win32') {
        const dir = await open(dirname(path), 'r');
        try { await dir.sync(); } finally { await dir.close(); }
      }
    } catch (error) { await unlink(temp).catch(() => {}); throw error; }
  }
  function schedule(doc: Doc) {
    // The store hands out frozen documents; anything else is copied so a later change cannot alter the save.
    pending = Object.isFrozen(doc) ? doc : structuredClone(doc);
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { void flush().catch(error => deps.onError?.(error)); }, SAVE_DEBOUNCE);
  }
  async function flush() {
    if (timer) clearTimeout(timer);
    timer = undefined;
    const previous = saving;
    saving = (async () => {
      await previous.catch(() => {});
      const next = pending;
      if (!next) return;
      await save(next);
      if (pending === next) pending = undefined;
      if (!pending) deps.onSaved?.();
    })();
    await saving;
  }
  async function checkExternal() {
    let missing = false;
    const previous = saving;
    saving = (async () => {
      await previous.catch(() => {});
      let stats: Stats, bytes: string;
      try {
        if (await unchanged()) return;
        stats = await stat(path);
        bytes = await readFile(path, 'utf8');
      } catch (error) {
        if (!isMissing(error)) throw error;
        if (pending || !deps.onMissing) throw moved();
        // A disk closed by a rename or unload is not the open document any more.
        missing = !closed; return;
      }
      if (hash(bytes) === lastSavedHash) { lastSavedStat = fingerprint(stats); return; }
      if (pending) throw new Error('External edit conflicts with an unsaved commit');
      const doc = migrate(JSON.parse(bytes));
      await deps.onExternal?.(doc);
      lastSavedHash = hash(bytes); lastSavedStat = fingerprint(stats);
      if (!pending) deps.onSaved?.();
    })();
    await saving;
    // Outside the save chain, so onMissing may close this file without waiting on itself.
    if (missing) await deps.onMissing?.();
  }
  const runExternalCheck = () => deps.onCheckExternal ? deps.onCheckExternal(checkExternal) : checkExternal();
  function watch() {
    const check = () => {
      if (closed || renaming) return;
      if (checkTimer) clearTimeout(checkTimer);
      checkTimer = setTimeout(async () => {
        checkTimer = undefined;
        if (closed || renaming) return;
        try {
          if (await unchanged().catch(() => false)) return;
          await runExternalCheck();
        } catch (error) { deps.onError?.(error); }
      }, SAVE_DEBOUNCE);
    };
    // Windows cannot rename a folder while its directory watcher is open; stat polling still detects external edits.
    if (process.platform !== 'win32') {
      watcher = fsWatch(dirname(path), (_event, name) => { if (!name || name.toString() === fileName) check(); });
      watcher.on('error', error => deps.onError?.(error));
    }
    watchFile(path, { interval: 1000 }, check);
    return () => { watcher?.close(); watcher = undefined; unwatchFile(path, check); if (checkTimer) { clearTimeout(checkTimer); checkTimer = undefined; } };
  }
  const retryInExclusive = async () => { await flush(); await checkExternal(); deps.onSaved?.(); };
  return {
    load, save, schedule, flush,
    baseline: () => ({ hash: lastSavedHash, stat: lastSavedStat }),
    retry: () => deps.onCheckExternal ? deps.onCheckExternal(retryInExclusive) : retryInExclusive(),
    retryInExclusive, watch,
    close: async () => {
      closed = true;
      if (checkTimer) { clearTimeout(checkTimer); checkTimer = undefined; }
      watcher?.close(); watcher = undefined;
      unwatchFile(path);
      await flush();
      if (checkTimer) { clearTimeout(checkTimer); checkTimer = undefined; }
    },
  };
}
