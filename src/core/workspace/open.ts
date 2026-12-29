import { isCodePath } from '../../shared/document-path.ts';
import { join } from 'node:path';
import type { Doc, Patch } from '../../shared/types.ts';
import { createDocumentFile } from '../doc/file.ts';
import { createStore } from '../doc/store.ts';
import { createHistory } from '../doc/history.ts';
import { createEvents } from '../events.ts';
import { createFiles } from './files.ts';
import { createWorkspaceState } from './state.ts';
import { UNLOAD_IDLE } from '../../shared/config.ts';

type Stage = { apply: (doc: Doc, patches: Patch[], signal: AbortSignal) => Promise<void>; rollback: (inverse: Patch[]) => Promise<void>; mount?: (doc: Doc) => Promise<void>; commit?: (doc: Doc) => void; warm?: () => void; rekey?: (to: string) => Promise<void> | void; close?: () => Promise<void> };
type Deps = { files: ReturnType<typeof createFiles>; state: ReturnType<typeof createWorkspaceState>; events: ReturnType<typeof createEvents>; worker?: (file: string, doc: Doc) => Promise<Stage>; onCommit?: (file: string, doc: Doc) => void; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout };

// An unreadable history index costs the checkpoint list, never the document; its snapshots stay on disk.
async function loadHistory(history: ReturnType<typeof createHistory>, file: string) {
  try { await history.load(); }
  catch (error) {
    if (!(error instanceof SyntaxError) && (error as Error).message !== 'Invalid history index') throw error;
    console.warn(`chort opened ${file} without checkpoints; its history index is unreadable:`, (error as Error).message);
  }
}

export function createOpenDocuments(deps: Deps) {
  const loaded = new Map<string, Promise<Awaited<ReturnType<typeof load>>>>();
  const ready = new Map<string, Awaited<ReturnType<typeof load>>>();
  const watchers = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const unloading = new Map<string, Promise<void>>();
  const activity = new Map<string, number>();
  const saveErrors = new Map<string, { message: string; conflict: boolean }>();
  let closing = false;
  const report = (file: string, error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    const state = { message, conflict: message === 'External edit conflicts with an unsaved commit' };
    saveErrors.set(file, state);
    deps.events.emit('saveError', { file, state });
    console.error(`chort save/watch ${file}:`, error);
  };
  const saved = (file: string) => { if (saveErrors.delete(file)) deps.events.emit('saveError', { file, state: null }); };
  const setTimer = deps.setTimer ?? setTimeout, clearTimer = deps.clearTimer ?? clearTimeout;
  function touch(file: string) {
    if (closing || !loaded.has(file)) return;
    const previous = timers.get(file); if (previous) clearTimer(previous);
    timers.delete(file);
    if (watchers.get(file)) return;
    const when = activity.get(file) ?? 0;
    timers.set(file, setTimer(() => {
      timers.delete(file);
      if (watchers.get(file) || activity.get(file) !== when) return;
      const attempt = (async () => { const entry = await loaded.get(file); if (entry && !watchers.get(file) && activity.get(file) === when) { await entry.disk.retry(); await unload(file, when); } })();
      unloading.set(file, attempt);
      void attempt.catch(error => { if (!(error instanceof Error && error.message.startsWith('Unresolved save/watch error for '))) report(file, error); }).finally(() => { if (unloading.get(file) === attempt) unloading.delete(file); });
    }, UNLOAD_IDLE));
  }
  async function load(file: string) {
    if (isCodePath(file)) throw Error('This is a Code (.chort-code) project; use `code_project` with action "boards" and this fileId, `chort code ...` CLI, or MCP `?profile=code` instead of Draft tools');
    await deps.files.info(file);
    let store: ReturnType<typeof createStore>;
    let currentFile = file;
    const makeDisk = (name: string, baseline?: { hash: string | null; stat: string | null }) => {
      let checkInitial = !!baseline;
      return createDocumentFile(join(deps.files.path(name), 'doc.json'), {
        baseline,
        onExternal: async doc => {
          // A rebound disk skips load(); ignore the first baseline check if disk still matches the in-memory snapshot.
          if (checkInitial) {
            checkInitial = false;
            if (JSON.stringify(doc) === JSON.stringify(store.snapshot())) return;
          }
          const next = await store.reloadInExclusive(doc);
          if (next.nextId !== doc.nextId) disk.schedule(next);
          deps.events.emit('reloaded', { file: currentFile });
        },
        onCheckExternal: check => store.exclusive(check),
        // Runs inside store.exclusive, so it drops the entry directly instead of going through unload().
        onMissing: async () => {
          const file = currentFile;
          if (ready.get(file)?.store !== store) return;
          store.seal();
          stop();
          // The folder is gone: history has nothing to flush into, so it is not closed (its flush would recreate the folder).
          try { await stage?.close?.(); } catch (error) { console.error(`chort close stage ${file}:`, error); }
          loaded.delete(file); ready.delete(file); watchers.delete(file); activity.delete(file);
          const timer = timers.get(file); if (timer) clearTimer(timer); timers.delete(file);
          saved(file);
          deps.events.emit('fileMoved', { from: file, to: null });
          deps.events.emit('files', {});
        },
        onError: error => { if (!store.isClosing()) report(currentFile, error); },
        onSaved: () => { checkInitial = false; saved(currentFile); },
      });
    };
    let disk = makeDisk(file);
    const doc = await disk.load();
    let history = createHistory({ folder: deps.files.path(file) });
    await loadHistory(history, file);
    let stage = await deps.worker?.(file, doc);
    store = createStore({ file, doc, stage, beforePublish: (previous, next, commit) => history.record(previous, next, commit), afterPublish: commit => {
      const doc = store.snapshot();
      disk.schedule(doc);
      deps.onCommit?.(currentFile, doc);
      deps.events.emit('commit', { file: currentFile, commit });
      deps.events.emit('history', { file: currentFile, ...store.can() });
      // Page and artboard counts change only with pages, whole nodes or a reparent; thumbnails announce their own 'files' after THUMB_DEBOUNCE.
      if (commit.patches.some(({ path }) => !path.length || path[0] === 'pages' || path[0] === 'nodes' && (path.length === 2 || path[2] === 'parent'))) deps.events.emit('files', {});
    } });
    let stop = disk.watch();
    return {
      store,
      get disk() { return disk; },
      get history() { return history; },
      warm: () => stage?.warm?.(),
      close: async () => {
        let first: unknown;
        try { await disk.close(); } catch (error) { first ??= error; }
        try { await history.close(); } catch (error) { first ??= error; }
        try { stop(); } catch (error) { first ??= error; }
        try { await stage?.close?.(); } catch (error) { first ??= error; }
        if (first !== undefined) throw first;
      },
      rebind: async (to: string) => {
        const prevFile = currentFile;
        const nextDisk = makeDisk(to, disk.baseline());
        const nextHistory = createHistory({ folder: deps.files.path(to) }); await loadHistory(nextHistory, to);
        let nextStage = stage;
        let createdStage = false;
        if (!stage?.rekey) { nextStage = await deps.worker?.(to, store.snapshot()); createdStage = true; }
        let nextStop: (() => void) | undefined;
        let rekeyed = false;
        try {
          nextStop = nextDisk.watch();
          if (stage?.rekey) { await stage.rekey(to); rekeyed = true; }
          await disk.close(); await history.close(); stop();
          if (createdStage) await stage?.close?.();
        } catch (error) {
          nextStop?.();
          if (rekeyed) await stage?.rekey?.(prevFile)?.catch?.(() => {});
          if (createdStage) await nextStage?.close?.();
          throw error;
        }
        currentFile = to; store.moveFile(to);
        if (createdStage) store.setStage(nextStage);
        disk = nextDisk; history = nextHistory; stage = nextStage; stop = nextStop;
      },
    };
  }
  async function get(file: string, by?: string) {
    if (closing) throw Error('Workspace is closing');
    activity.set(file, (activity.get(file) ?? 0) + 1);
    await unloading.get(file)?.catch(() => {});
    if (closing) throw Error('Workspace is closing');
    let pending = loaded.get(file);
    if (!pending) { pending = load(file); loaded.set(file, pending); pending.then(entry => ready.set(file, entry), () => { if (loaded.get(file) === pending) loaded.delete(file); }); }
    const entry = await pending;
    if (closing) throw Error('Workspace is closing');
    if (entry.store.file !== file) throw Error('File moved');
    touch(file);
    if (by) { await deps.state.update(state => { state.opened[file] = new Date().toISOString(); }); deps.events.emit('opened', { file, by }); }
    return entry;
  }
  async function unloadLocked(file: string, when?: number) {
    const timer = timers.get(file); if (timer) clearTimer(timer); timers.delete(file);
    const entry = await loaded.get(file);
    if (when !== undefined && (watchers.get(file) || activity.get(file) !== when)) return;
    if (entry) {
      entry.store.seal();
      try {
        await entry.disk.retryInExclusive();
        if (ready.get(file) !== entry) return; // dropped by onMissing
        if (saveErrors.has(file)) throw Error(`Unresolved save/watch error for ${file}: ${saveErrors.get(file)!.message}`);
        await entry.close(); loaded.delete(file); ready.delete(file); activity.delete(file); saved(file); // watchers stay: a tab can start watching while this waits, and each one releases its own
      } catch (error) { entry.store.unseal(); throw error; }
    }
  }
  async function unload(file: string, when?: number) { const entry = await loaded.get(file); if (entry) await entry.store.exclusive(() => unloadLocked(file, when)); }
  return {
    get,
    retain: (file: string) => { watchers.set(file, (watchers.get(file) ?? 0) + 1); const timer = timers.get(file); if (timer) clearTimer(timer); timers.delete(file); },
    release: (file: string) => { const count = watchers.get(file) ?? 0; if (count <= 1) watchers.delete(file); else watchers.set(file, count - 1); touch(file); },
    async flush(file: string) {
      try {
        const pending = loaded.get(file);
        const entry = await pending;
        if (!entry || loaded.get(file) !== pending) return;
        await entry.disk.flush();
        await entry.history.close();
      } catch (error) { report(file, error); throw error; }
    },
    async retrySave(file: string) { try { await (await get(file)).disk.retry(); } catch (error) { report(file, error); throw error; } },
    async preflightClose() { for (const file of [...loaded.keys()]) { try { await (await loaded.get(file))?.disk.retry(); } catch (error) { report(file, error); throw error; } if (saveErrors.has(file)) throw Error(`Unresolved save/watch error for ${file}: ${saveErrors.get(file)!.message}`); } },
    saveError: (file: string) => saveErrors.get(file) ?? null,
    saveErrors: () => [...saveErrors].map(([file, state]) => ({ file, state })),
    async exclusive<T>(file: string, fn: () => Promise<T>) { const entry = await loaded.get(file); return entry ? entry.store.exclusive(fn) : fn(); },
    unload,
    async move(from: string, to: string | null) {
      if (to === from) return;
      const pending = loaded.get(from);
      if (pending) {
        const entry = await pending;
        if (to) {
          await entry.rebind(to);
          loaded.delete(from); loaded.set(to, Promise.resolve(entry));
          ready.delete(from); ready.set(to, entry);
          const error = saveErrors.get(from); saved(from);
          if (error) { saveErrors.set(to, error); deps.events.emit('saveError', { file: to, state: error }); }
          const count = watchers.get(from); if (count) { watchers.delete(from); watchers.set(to, (watchers.get(to) ?? 0) + count); }
          const act = activity.get(from); if (act !== undefined) { activity.delete(from); activity.set(to, (activity.get(to) ?? 0) + act); }
          const timer = timers.get(from); if (timer) clearTimer(timer); timers.delete(from);
          touch(to);
        } else {
          await entry.close();
          loaded.delete(from); ready.delete(from); watchers.delete(from); activity.delete(from);
          const timer = timers.get(from); if (timer) clearTimer(timer); timers.delete(from);
          saved(from);
        }
      } else {
        const count = watchers.get(from);
        if (count) {
          watchers.delete(from);
          if (to) {
            watchers.set(to, (watchers.get(to) ?? 0) + count);
            const timer = timers.get(to); if (timer) clearTimer(timer); timers.delete(to);
          }
        }
      }
    },
    async close() {
      closing = true;
      try {
        await Promise.allSettled([...unloading.values()]);
        await this.preflightClose();
        for (const timer of timers.values()) clearTimer(timer);
        timers.clear();
        let firstError: unknown;
        for (const file of [...loaded.keys()]) {
          try { await unload(file); }
          catch (error) { firstError ??= error; }
        }
        if (firstError !== undefined) throw firstError;
      } catch (error) {
        closing = false;
        for (const file of loaded.keys()) touch(file);
        throw error;
      }
    },
    list: () => [...loaded.keys()],
    peek: (file: string) => loaded.get(file)?.then(entry => entry.store.snapshot()),
    current: (file: string) => ready.get(file)?.store.snapshot(),
  };
}
