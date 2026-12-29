import { mkdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Capture } from './export.ts';
import { THUMB_DEBOUNCE } from '../shared/config.ts';
import { isDocumentPath } from '../shared/document-path.ts';

type Timers = { setTimeout: typeof setTimeout; clearTimeout: typeof clearTimeout };

export function createThumbs({ root, capture, emitFiles, timers = globalThis, onError = () => {} }: {
  root: string; capture: Capture; emitFiles: () => void; timers?: Timers; onError?: (error: unknown) => void;
}) {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; nodeId?: string }>();
  const generations = new Map<string, number>();
  let disposed = false;
  const workspace = realpath(resolve(root));
  const ignoreMissing = (error: unknown) => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; };
  const cleanEmptyCache = async (cache: string) => {
    try { await rmdir(cache); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTEMPTY') onError(error);
    }
  };
  const pathFor = async (file: string) => {
    if (!isDocumentPath(file) || file.split('/').some((part, index) => !part || part.startsWith('.') || part.includes('\\') || part.includes('..') || index > 0 && part === 'archive')) throw new Error('Invalid file');
    const dir = join(await workspace, file);
    if (await realpath(dir) !== dir) throw new Error('File is outside the workspace');
    const cache = join(dir, '.cache');
    try { if (await realpath(cache) !== cache) throw new Error('Thumbnail cache is a symlink'); }
    catch (error) { ignoreMissing(error); }
    return join(cache, 'thumb.webp');
  };
  async function clear(file: string) {
    if (disposed) return;
    cancel(file);
    await rm(await pathFor(file), { force: true });
    if (!disposed) emitFiles();
  }
  async function create(file: string, nodeId?: string) {
    if (disposed) return;
    if (!nodeId) return clear(file);
    const version = generations.get(file) ?? 0;
    generations.set(file, version);
    const stale = () => disposed || (generations.get(file) ?? 0) !== version;
    const path = await pathFor(file);
    if (stale()) return;
    const { bytes, mime } = await capture(file, nodeId, 'webp', 1, { maxLongEdge: 480, maxAspect: 10 / 16 });
    if (stale()) return;
    if (mime !== 'image/webp') throw new Error('Thumbnail capture did not return WebP');
    const cache = join(await workspace, file, '.cache');
    let createdCache = false;
    try {
      await pathFor(file);
      if (stale()) return;
      // Non-recursive mkdir: if the document directory was deleted mid-capture, fail with ENOENT instead of resurrecting it.
      try { await mkdir(cache); createdCache = true; }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
      await pathFor(file);
    } catch (error) { ignoreMissing(error); return; }
    if (stale()) { if (createdCache) await cleanEmptyCache(cache); return; }
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, bytes);
      if (stale()) return;
      await rename(temp, path);
      if (stale()) { await rm(path, { force: true }); return; }
    } catch (error) { ignoreMissing(error); return; }
    finally {
      await rm(temp, { force: true });
      if (stale() && createdCache) await cleanEmptyCache(cache);
    }
    if (stale()) return;
    emitFiles();
    return path;
  }
  function schedule(file: string, nodeId?: string) {
    if (disposed) return;
    generations.set(file, (generations.get(file) ?? 0) + 1);
    const old = pending.get(file);
    if (old) timers.clearTimeout(old.timer);
    const timer = timers.setTimeout(() => {
      pending.delete(file);
      if (disposed) return;
      void create(file, nodeId).catch(error => {
        if (error instanceof Error && error.message === 'Node has no rendered box') return;
        onError(error);
      });
    }, THUMB_DEBOUNCE);
    pending.set(file, { timer, nodeId });
  }
  function cancel(file: string) {
    generations.set(file, (generations.get(file) ?? 0) + 1);
    const task = pending.get(file);
    if (task) timers.clearTimeout(task.timer);
    pending.delete(file);
  }
  function rekey(from: string, to: string) {
    const task = pending.get(from);
    cancel(from);
    cancel(to);
    if (!disposed && task) schedule(to, task.nodeId);
  }
  function dispose() {
    disposed = true;
    for (const [file, version] of generations) generations.set(file, version + 1);
    for (const task of pending.values()) timers.clearTimeout(task.timer);
    pending.clear();
  }
  return { schedule, create, clear, cancel, rekey, dispose };
}
