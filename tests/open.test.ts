import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, readFile, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';

describe('open documents', () => {
  it('does not reopen a document when get races with close', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-close-race-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    try {
      const file = (await files.create('Board')).file;
      const pending = open.get(file);
      const closing = open.close();
      await expect(pending).rejects.toThrow('Workspace is closing');
      await closing;
      expect(open.list()).toEqual([]);
      await expect(open.get(file)).rejects.toThrow('Workspace is closing');
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('recounts pages in the file list when doc.json changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-list-counts-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    try {
      const file = (await files.create('Board')).file;
      expect((await files.info(file)).pages).toBe(1);
      const entry = await open.get(file);
      await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'addPage', args: { name: 'Second' } });
      await open.flush(file);
      expect((await files.list()).find(item => item.file === file)?.pages).toBe(2);
    } finally { await open.close(); await rm(root, { recursive: true, force: true }); }
  });
  it('opens a file whose history index is empty or torn, keeping doc.json and the checkpoint snapshots', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const raw of ['', '[{', '{"rows":1}']) {
      const root = await mkdtemp(join(tmpdir(), 'chort-open-torn-history-'));
      const events = createEvents(), state = createWorkspaceState(root); await state.load();
      const files = createFiles({ root, events, state });
      let open = createOpenDocuments({ files, events, state });
      try {
        const file = (await files.create('Board')).file;
        const turn = crypto.randomUUID();
        await (await open.get(file)).store.commit({ kind: 'human', id: 'local', name: 'You' }, turn, { name: 'addPage', args: { name: 'Kept' } });
        await open.close();
        const folder = files.path(file);
        await writeFile(join(folder, '.history', 'index.json'), raw);
        open = createOpenDocuments({ files, events, state });
        const entry = await open.get(file);
        expect(Object.values(entry.store.snapshot().pages).map(page => page.name)).toContain('Kept');
        expect(entry.history.list()).toEqual([]);
        expect(await readFile(join(folder, '.history', `${turn}.json`), 'utf8')).toBeTruthy();
      } finally { await open.close(); await rm(root, { recursive: true, force: true }); }
    }
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
  it('forgets the counts of a renamed file, so a new file at its old path with the same mtime and size is recounted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-list-forget-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    try {
      const file = (await files.create('Board')).file, docPath = join(root, file, 'doc.json');
      const one = await readFile(docPath, 'utf8'), doc = JSON.parse(one);
      const extra = `p${(doc.nextId++).toString(36)}`;
      doc.pages[extra] = { ...Object.values(doc.pages)[0] as object, id: extra, name: 'Extra', order: 'z' };
      const two = JSON.stringify(doc), when = new Date('2026-01-01T00:00:00Z');
      await writeFile(docPath, one.padEnd(two.length)); await utimes(docPath, when, when);
      expect((await files.list()).find(item => item.file === file)?.pages).toBe(1);
      await files.rename(file, 'Moved');
      await mkdir(join(root, file)); await writeFile(docPath, two); await utimes(docPath, when, when);
      expect((await files.list()).find(item => item.file === file)?.pages).toBe(2);
      // Replaced by rename with the same size and mtime: only the inode differs.
      const other = join(root, file, 'other.json');
      await writeFile(other, one.padEnd(two.length)); await utimes(other, when, when); await rename(other, docPath);
      expect((await files.list()).find(item => item.file === file)?.pages).toBe(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('retains a valid copy across malformed external edits until repair', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-malformed-'));
    const callbacks = new Map<number, () => void>(); let timerId = 0;
    const setTimer = ((callback: () => void) => { callbacks.set(++timerId, callback); return timerId as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { callbacks.delete(timer as unknown as number); }) as typeof clearTimeout;
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state, setTimer, clearTimer });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const file = (await files.create('Board')).file;
      const entry = await open.get(file);
      const path = join(files.path(file), 'doc.json');
      const original = await readFile(path, 'utf8');
      await writeFile(path, '{ malformed');
      [...callbacks.values()][0]();
      await vi.waitFor(() => expect(open.saveError(file)?.message).toBeTruthy());
      expect(open.list()).toContain(file);
      await expect(open.unload(file)).rejects.toThrow();
      await expect(open.close()).rejects.toThrow();
      expect(await open.get(file)).toBe(entry);
      await writeFile(path, original);
      await open.retrySave(file);
      expect(open.saveError(file)).toBeNull();
      await open.close();
      expect(open.list()).toEqual([]);
      const pendingTimers = callbacks.size;
      open.release(file);
      expect(callbacks.size).toBe(pendingTimers);
    } finally { spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
  });
  it('keeps one in-flight load and unloads only after the last watcher releases', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-'));
    const callbacks = new Map<number, () => void>(); let id = 0;
    const setTimer = ((callback: () => void) => { callbacks.set(++id, callback); return id as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { callbacks.delete(timer as unknown as number); }) as typeof clearTimeout;
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state, setTimer, clearTimer });
    try {
      const file = (await files.create('Board')).file;
      const [a, b] = await Promise.all([open.get(file), open.get(file)]);
      expect(a).toBe(b);
      open.retain(file);
      expect(callbacks.size).toBe(0);
      open.release(file);
      expect(callbacks.size).toBe(1);
      const idle = [...callbacks.values()][0]; callbacks.clear(); idle();
      expect(await open.get(file)).toBe(a); // a new caller invalidates a queued idle unload
      expect(open.list()).toContain(file);
      const nextIdle = [...callbacks.values()][0]; callbacks.clear(); nextIdle();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(open.list()).toEqual([]);
      // Two tabs that start watching while the file is being unloaded are both still counted after it.
      await open.get(file);
      const unloading = open.unload(file);
      open.retain(file); open.retain(file);
      await unloading;
      await open.get(file);
      open.release(file);
      for (const callback of [...callbacks.values()]) callback();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(open.list()).toContain(file);
      open.release(file);
      for (const callback of [...callbacks.values()]) callback();
      await vi.waitFor(() => expect(open.list()).toEqual([]));
    } finally { await open.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('waits for active store work before shutdown preflight', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-preflight-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    try {
      const file = (await files.create('Board')).file;
      const entry = await open.get(file);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const active = entry.store.exclusive(() => gate);
      let completed = false;
      const preflight = open.preflightClose().then(() => { completed = true; });
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(completed).toBe(false);
      release(); await active; await preflight;
      expect(completed).toBe(true);
    } finally { await open.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('does not deadlock a file-exclusive flush behind an external reload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-reload-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    try {
      const file = (await files.create('Board')).file;
      const entry = await open.get(file);
      let release!: () => void;
      const gate = new Promise<void>(resolve => { release = resolve; });
      const active = entry.store.exclusive(() => gate);
      let queued!: () => void;
      const watcherQueued = new Promise<void>(resolve => { queued = resolve; });
      const exclusive = entry.store.exclusive;
      entry.store.exclusive = ((fn: any) => { queued(); return exclusive(fn); }) as typeof entry.store.exclusive;
      const path = join(files.path(file), 'doc.json');
      const doc = JSON.parse(await readFile(path, 'utf8'));
      Object.values(doc.pages as Record<string, { name: string }>)[0].name = 'External repair';
      await writeFile(path, JSON.stringify(doc));
      await watcherQueued;
      const flush = entry.store.exclusive(() => entry.disk.flush());
      release(); await active;
      await flush;
      expect(Object.values(entry.store.snapshot().pages).some(page => page.name === 'External repair')).toBe(true);
    } finally { await open.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('does not unload a commit queued during idle disk validation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-idle-commit-'));
    const callbacks = new Map<number, () => void>(); let timerId = 0;
    const setTimer = ((callback: () => void) => { callbacks.set(++timerId, callback); return timerId as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { callbacks.delete(timer as unknown as number); }) as typeof clearTimeout;
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    let release!: () => void, started!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const entered = new Promise<void>(resolve => { started = resolve; });
    const closeStage = vi.fn(async () => {});
    const open = createOpenDocuments({ files, events, state, setTimer, clearTimer, worker: async () => ({ apply: async () => { started(); await gate; }, rollback: async () => {}, close: closeStage }) });
    try {
      const file = (await files.create('Board')).file;
      const entry = await open.get(file);
      const retry = entry.disk.retry;
      let commit!: Promise<unknown>;
      entry.disk.retry = async () => { const checking = retry(); commit = entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'late', { name: 'addPage', args: { name: 'Late page' } }); await checking; };
      const retryInExclusive = entry.disk.retryInExclusive;
      let rejected!: Promise<unknown>;
      entry.disk.retryInExclusive = async () => { await retryInExclusive(); rejected = entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'too-late', { name: 'addPage', args: { name: 'Too late' } }); void rejected.catch(() => {}); };
      let exclusiveCount = 0;
      const exclusive = entry.store.exclusive;
      entry.store.exclusive = ((fn: any) => { exclusiveCount++; return exclusive(fn); }) as typeof entry.store.exclusive;
      [...callbacks.values()][0]();
      await entered;
      await vi.waitFor(() => expect(exclusiveCount).toBeGreaterThanOrEqual(2));
      const queuedLate = entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'queued-late', { name: 'addPage', args: { name: 'Queued too late' } });
      void queuedLate.catch(() => {});
      expect(closeStage).not.toHaveBeenCalled();
      expect(open.list()).toContain(file);
      release(); await commit;
      await vi.waitFor(() => expect(open.list()).toEqual([]));
      await expect(rejected).rejects.toThrow('Document is closing');
      await expect(queuedLate).rejects.toThrow('Document is closing');
      expect(closeStage).toHaveBeenCalledOnce();
      expect((await readFile(join(files.path(file), 'doc.json'), 'utf8'))).toContain('Late page');
    } finally { release(); await open.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('keeps an unsaved document loaded after idle save conflict and reports it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-conflict-'));
    const callbacks = new Map<number, () => void>(); let id = 0;
    const setTimer = ((callback: () => void) => { callbacks.set(++id, callback); return id as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { callbacks.delete(timer as unknown as number); }) as typeof clearTimeout;
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state, setTimer, clearTimer });
    const errors: string[] = [];
    events.on('saveError', ({ state }) => { if (state) errors.push(state.message); });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    let path = '', original = '';
    try {
      const file = (await files.create('Board')).file;
      const entry = await open.get(file);
      path = join(files.path(file), 'doc.json');
      original = await readFile(path, 'utf8');
      await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'unsaved', { name: 'addPage', args: { name: 'Unsaved page' } });
      await writeFile(path, original.replace('"nextId":', '"external": true, "nextId":'));
      open.retain(file);
      open.release(file);
      [...callbacks.values()][0]();
      await vi.waitFor(() => expect(open.saveError(file)?.conflict).toBe(true));
      expect(open.list()).toContain(file);
      expect(Object.values((await open.get(file)).store.snapshot().pages).some(page => page.name === 'Unsaved page')).toBe(true);
      expect((await readFile(path, 'utf8'))).toContain('"external": true');
      expect(errors).toContain('External edit conflicts with an unsaved commit');
      await writeFile(path, original);
      await open.flush(file);
      expect(open.saveError(file)).toBeNull();
    } finally { spy.mockRestore(); if (path && original) await writeFile(path, original); await open.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('reports a completed move even when opened-state persistence fails afterward', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-move-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    try {
      const file = (await files.create('Before')).file;
      const moved: { from: string; to: string | null }[] = [];
      events.on('fileMoved', event => moved.push(event));
      const error = vi.spyOn(console, 'error').mockImplementation(() => {});
      vi.spyOn(state, 'update').mockRejectedValueOnce(Error('disk failed'));
      try { expect((await files.rename(file, 'After')).file).toBe('After.chort'); }
      finally { error.mockRestore(); }
      expect(moved).toEqual([{ from: file, to: 'After.chort' }]);
      expect((await files.list()).map(item => item.file)).toEqual(['After.chort']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rebinds a renamed file by re-keying the worker without reopening it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-rebind-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const rekey = vi.fn(async () => {});
    const closeStage = vi.fn(async () => {});
    const worker = vi.fn(async () => ({ apply: async () => {}, rollback: async () => {}, rekey, close: closeStage }));
    let open!: ReturnType<typeof createOpenDocuments>;
    const files = createFiles({ root, events, state, flush: file => open.flush(file), exclusive: (file, fn) => open.exclusive(file, fn), rekey: (from, to) => open.move(from, to) });
    open = createOpenDocuments({ files, events, state, worker });
    try {
      const file = (await files.create('Before')).file;
      const entry = await open.get(file);
      await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'addPage', args: { name: 'Two' } });
      await files.rename(file, 'After');
      expect(worker).toHaveBeenCalledTimes(1);
      expect(rekey).toHaveBeenCalledWith('After.chort');
      expect(closeStage).not.toHaveBeenCalled();
      expect(open.list()).toEqual(['After.chort']);
      expect((await open.get('After.chort')).store).toBe(entry.store);
      await open.close();
      expect(closeStage).toHaveBeenCalledTimes(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('unloads clean files and re-arms timers for remaining files when close() fails partway', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-partial-close-'));
    const callbacks = new Map<number, () => void>(); let timerId = 0;
    const setTimer = ((callback: () => void) => { callbacks.set(++timerId, callback); return timerId as unknown as ReturnType<typeof setTimeout>; }) as typeof setTimeout;
    const clearTimer = ((timer: ReturnType<typeof setTimeout>) => { callbacks.delete(timer as unknown as number); }) as typeof clearTimeout;
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    let failFirst = true;
    const closed: string[] = [];
    const open = createOpenDocuments({
      files, events, state, setTimer, clearTimer,
      worker: async file => ({
        apply: async () => {}, rollback: async () => {},
        close: async () => {
          if (file === 'One.chort' && failFirst) { failFirst = false; throw Error('close failed'); }
          closed.push(file);
        },
      }),
    });
    try {
      const one = (await files.create('One')).file;
      const two = (await files.create('Two')).file;
      await open.get(one);
      await open.get(two);
      await expect(open.close()).rejects.toThrow('close failed');
      // Clean file Two was still unloaded, and remaining file One has its idle timer re-armed.
      expect(closed).toEqual([two]);
      expect(open.list()).toEqual([one]);
      expect(callbacks.size).toBe(1);
      await open.close();
      expect(open.list()).toEqual([]);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
