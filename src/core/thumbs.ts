import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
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
  const workspace = realpath(resolve(root));
  const pathFor = async (file: string) => {
    if (!isDocumentPath(file) || file.split('/').some((part, index) => !part || part.startsWith('.') || part.includes('\\') || part.includes('..') || index > 0 && part === 'archive')) throw new Error('Invalid file');
    const dir = join(await workspace, file);
    if (await realpath(dir) !== dir) throw new Error('File is outside the workspace');
    const cache = join(dir, '.cache');
    try { if (await realpath(cache) !== cache) throw new Error('Thumbnail cache is a symlink'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    return join(cache, 'thumb.webp');
  };
  async function clear(file: string) {
    cancel(file);
    await rm(await pathFor(file), { force: true });
    emitFiles();
  }
  async function create(file: string, nodeId?: string) {
    const version = generations.get(file) ?? 0;
    if (!nodeId) return clear(file);
    const path = await pathFor(file);
    const { bytes, mime } = await capture(file, nodeId, 'webp', 1, { maxLongEdge: 480, maxAspect: 10 / 16 });
    if ((generations.get(file) ?? 0) !== version) return;
    if (mime !== 'image/webp') throw new Error('Thumbnail capture did not return WebP');
    await pathFor(file);
    await mkdir(join(await workspace, file, '.cache'), { recursive: true });
    await pathFor(file);
    const temp = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temp, bytes);
      if ((generations.get(file) ?? 0) !== version) return;
      await rename(temp, path);
      if ((generations.get(file) ?? 0) !== version) { await rm(path, { force: true }); return; }
    }
    finally { await rm(temp, { force: true }); }
    emitFiles();
    return path;
  }
  function schedule(file: string, nodeId?: string) {
    generations.set(file, (generations.get(file) ?? 0) + 1);
    const old = pending.get(file);
    if (old) timers.clearTimeout(old.timer);
    const timer = timers.setTimeout(() => {
      pending.delete(file);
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
    if (task) schedule(to, task.nodeId);
  }
  function dispose() {
    for (const task of pending.values()) timers.clearTimeout(task.timer);
    pending.clear();
  }
  return { schedule, create, clear, cancel, rekey, dispose };
}
