import { describe, expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createThumbs } from '../src/core/thumbs.ts';
import { createRunnerLifecycle, type ApprovedBundle } from '../src/core/code/runner.ts';
import { MAX_COMMENTS_BYTES, appendComments, comments } from '../src/core/code/comments.ts';

function createControlledTimers() {
  const callbacks = new Map<number, () => void>();
  let nextId = 0;
  const setTimer = ((callback: () => void) => {
    const id = ++nextId;
    callbacks.set(id, callback);
    return id as unknown as ReturnType<typeof setTimeout>;
  }) as typeof setTimeout;
  const clearTimer = ((timer: ReturnType<typeof setTimeout>) => {
    callbacks.delete(timer as unknown as number);
  }) as typeof clearTimeout;
  const fireAll = () => {
    const pending = [...callbacks.values()];
    callbacks.clear();
    for (const fn of pending) fn();
  };
  return { callbacks, setTimer, clearTimer, fireAll };
}

describe('open documents watcher refcount & flush history safety', () => {
  it('accumulates watcher refcounts on move so releasing one watcher does not unload an actively watched document', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-move-watchers-'));
    const { callbacks, setTimer, clearTimer, fireAll } = createControlledTimers();
    const events = createEvents(), state = createWorkspaceState(root);
    await state.load();
    let open!: ReturnType<typeof createOpenDocuments>;
    const files = createFiles({
      root,
      events,
      state,
      flush: file => open.flush(file),
      exclusive: (file, fn) => open.exclusive(file, fn),
      rekey: (from, to) => open.move(from, to),
    });
    open = createOpenDocuments({ files, events, state, setTimer, clearTimer });
    try {
      const from = (await files.create('Before')).file;
      const to = 'After.chort';
      await open.get(from);
      open.retain(from);
      // A second watcher retains the destination name before rebind transfers the existing watcher.
      open.retain(to);
      await files.rename(from, 'After');

      expect(open.list()).toEqual([to]);
      expect(callbacks.size).toBe(0);

      // Releasing only one of the two watchers must leave refcount=1 and NOT arm an idle unload timer.
      open.release(to);
      expect(callbacks.size).toBe(0);
      fireAll();
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(open.list()).toEqual([to]);

      // Releasing the second watcher drops refcount to 0 and unloads on idle.
      open.release(to);
      expect(callbacks.size).toBe(1);
      fireAll();
      await vi.waitFor(() => expect(open.list()).toEqual([]));
    } finally {
      await open.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps history usable on an open document after flush when a subsequent rename fails before rebind', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-open-flush-history-'));
    const events = createEvents(), state = createWorkspaceState(root);
    await state.load();
    let open!: ReturnType<typeof createOpenDocuments>;
    const files = createFiles({
      root,
      events,
      state,
      flush: file => open.flush(file),
      exclusive: (file, fn) => open.exclusive(file, fn),
      rekey: (from, to) => open.move(from, to),
    });
    open = createOpenDocuments({ files, events, state });
    try {
      const source = (await files.create('Source')).file;
      await files.create('Taken');
      const entry = await open.get(source);
      const actor = { kind: 'human' as const, id: 'local', name: 'You' };
      const firstTurn = crypto.randomUUID();
      await entry.store.commit(actor, firstTurn, { name: 'addPage', args: { name: 'First' } });

      // files.rename calls open.flush(source) first, then fails because Taken.chort already exists.
      await expect(files.rename(source, 'Taken')).rejects.toThrow(/already exists/);

      // The still-open document must record further history checkpoints and restore cleanly.
      const secondTurn = crypto.randomUUID();
      await entry.store.commit(actor, secondTurn, { name: 'addPage', args: { name: 'Second' } });
      await open.flush(source);

      expect(entry.history.list().map(row => row.id)).toEqual([secondTurn, firstTurn]);
      const beforeSecond = await entry.history.before(secondTurn);
      expect(Object.values(beforeSecond.pages).map(page => page.name)).toContain('First');
      expect(Object.values(beforeSecond.pages).map(page => page.name)).not.toContain('Second');

      const indexOnDisk = JSON.parse(await readFile(join(files.path(source), '.history', 'index.json'), 'utf8')) as { id: string }[];
      expect(indexOnDisk.map(row => row.id)).toEqual([secondTurn, firstTurn]);
    } finally {
      await open.close();
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('thumbs deleted-doc & dispose races', () => {
  it('never resurrects a zombie .cache folder when the document directory is deleted mid-capture', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-thumbs-deleted-'));
    const file = 'Gone.chort';
    const docDir = join(workspace, file);
    await mkdir(docDir);
    let resolveCapture!: (value: { bytes: Uint8Array; mime: string }) => void;
    let enteredCapture!: () => void;
    const captureStarted = new Promise<void>(resolve => { enteredCapture = resolve; });
    const capture = vi.fn(() => {
      enteredCapture();
      return new Promise<{ bytes: Uint8Array; mime: string }>(resolve => { resolveCapture = resolve; });
    });
    const emitFiles = vi.fn();
    const onError = vi.fn();
    const thumbs = createThumbs({ root: workspace, capture, emitFiles, onError });
    try {
      const pending = thumbs.create(file, 'n1');
      await captureStarted;
      await rm(docDir, { recursive: true, force: true });
      resolveCapture({ bytes: Uint8Array.from([1, 2, 3]), mime: 'image/webp' });
      const result = await pending;

      expect(result).toBeUndefined();
      await expect(lstat(docDir)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(emitFiles).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    } finally {
      thumbs.dispose();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('increments generations and marks disposed so in-flight captures abort without writing or emitting', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-thumbs-dispose-'));
    const directFile = 'Direct.chort';
    const scheduledFile = 'Scheduled.chort';
    await mkdir(join(workspace, directFile));
    await mkdir(join(workspace, scheduledFile));

    const { setTimer, clearTimer, fireAll } = createControlledTimers();
    const resolvers = new Map<string, (value: { bytes: Uint8Array; mime: string }) => void>();
    const capture = vi.fn((file: string) => new Promise<{ bytes: Uint8Array; mime: string }>(resolve => {
      resolvers.set(file, resolve);
    }));
    const emitFiles = vi.fn();
    const onError = vi.fn();
    const thumbs = createThumbs({
      root: workspace,
      capture,
      emitFiles,
      onError,
      timers: { setTimeout: setTimer, clearTimeout: clearTimer },
    });
    try {
      const directWork = thumbs.create(directFile, 'n1');
      thumbs.schedule(scheduledFile, 'n2');
      fireAll();
      await vi.waitFor(() => expect(resolvers.size).toBe(2));

      thumbs.dispose();

      for (const resolve of resolvers.values()) {
        resolve({ bytes: Uint8Array.from([9, 8, 7]), mime: 'image/webp' });
      }
      await expect(directWork).resolves.toBeUndefined();
      await new Promise(resolve => setTimeout(resolve, 20));

      await expect(lstat(join(workspace, directFile, '.cache'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(lstat(join(workspace, scheduledFile, '.cache'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(emitFiles).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();

      // Post-dispose calls are inert.
      thumbs.schedule(directFile, 'n1');
      fireAll();
      await expect(thumbs.create(directFile, 'n1')).resolves.toBeUndefined();
      expect(capture).toHaveBeenCalledTimes(2);
      expect(emitFiles).not.toHaveBeenCalled();
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

describe('code runner serialized register & guarded stop', () => {
  it('serializes concurrent register() calls without interleaving project.start() and project.stop()', async () => {
    const bundles = new Map<string, ApprovedBundle>();
    const events: string[] = [];
    let active = 0;
    let maxActive = 0;
    let releaseFirstStart!: () => void;
    const firstStartGate = new Promise<void>(resolve => { releaseFirstStart = resolve; });
    let startCalls = 0;
    let failSecondStart = true;

    const project = {
      async start() {
        const call = ++startCalls;
        active++;
        maxActive = Math.max(maxActive, active);
        events.push(`start:${call}:begin`);
        try {
          if (call === 1) await firstStartGate;
          if (call === 2 && failSecondStart) {
            failSecondStart = false;
            throw Error('astro boot failed');
          }
        } finally {
          events.push(`start:${call}:end`);
          active--;
        }
      },
      async stop() {
        active++;
        maxActive = Math.max(maxActive, active);
        events.push('stop:begin');
        await new Promise(resolve => setTimeout(resolve, 5));
        events.push('stop:end');
        active--;
      },
    };

    const lifecycle = createRunnerLifecycle({
      bundles,
      project,
      getAstro: () => undefined,
      closeServer: async () => {},
    });

    const first = lifecycle.register({ a: { dir: '/proj/a', stamp: 's1', astro: 'project' } });
    const second = lifecycle.register({ a: { dir: '/proj/a', stamp: 's2', astro: false } });
    const third = lifecycle.register({ b: { dir: '/proj/b', stamp: 's3', astro: 'project' } });
    const fourth = lifecycle.register({ b: { dir: '/proj/b', stamp: 's4', astro: 'project' } });

    await vi.waitFor(() => expect(events).toEqual(['start:1:begin']));
    // Queued updates must not mutate `bundles` while the first startup is still running.
    expect(bundles.get('a')?.astro).toBe('project');
    expect(bundles.has('b')).toBe(false);

    releaseFirstStart();
    await first;
    await second;
    await expect(third).rejects.toThrow('astro boot failed');
    await fourth;

    expect(maxActive).toBe(1);
    expect(events).toEqual([
      'start:1:begin',
      'start:1:end',
      'stop:begin',
      'stop:end',
      'start:2:begin',
      'start:2:end',
      'start:3:begin',
      'start:3:end',
    ]);
    expect(bundles.get('a')?.stamp).toBe('s2');
    expect(bundles.get('b')?.stamp).toBe('s4');
  });

  it('logs astro.clear() failure during stop() and still closes server and exits once', async () => {
    const order: string[] = [];
    const logged: unknown[][] = [];
    const lifecycle = createRunnerLifecycle({
      bundles: new Map(),
      project: {
        start: async () => {},
        stop: async () => { order.push('project.stop'); },
      },
      getAstro: () => ({
        clear: async () => {
          order.push('astro.clear');
          throw Error('astro teardown boom');
        },
      }),
      closeServer: async () => { order.push('server.close'); },
      exit: () => { order.push('process.exit'); },
      logError: (...args: unknown[]) => { logged.push(args); },
    });

    await Promise.all([lifecycle.stop(), lifecycle.stop()]);

    expect(order).toEqual(['project.stop', 'astro.clear', 'server.close', 'process.exit']);
    expect(logged).toHaveLength(1);
    expect(String(logged[0][0])).toContain('astro clear');
    expect((logged[0][1] as Error).message).toBe('astro teardown boom');
  });

  it('waits for an in-flight register() before stop(), skips queued/post-stop register(), and shares stopPromise', async () => {
    const bundles = new Map<string, ApprovedBundle>();
    const events: string[] = [];
    let startCalls = 0;
    let enteredStart!: () => void;
    const startEntered = new Promise<void>(resolve => { enteredStart = resolve; });
    let releaseStart!: () => void;
    const startGate = new Promise<void>(resolve => { releaseStart = resolve; });
    let enteredProjectStop!: () => void;
    const projectStopEntered = new Promise<void>(resolve => { enteredProjectStop = resolve; });
    let releaseProjectStop!: () => void;
    const projectStopGate = new Promise<void>(resolve => { releaseProjectStop = resolve; });

    const lifecycle = createRunnerLifecycle({
      bundles,
      project: {
        async start() {
          startCalls++;
          events.push('start:begin');
          enteredStart();
          await startGate;
          events.push('start:end');
        },
        async stop() {
          events.push('project.stop:begin');
          enteredProjectStop();
          await projectStopGate;
          events.push('project.stop:end');
        },
      },
      getAstro: () => ({
        clear: async () => { events.push('astro.clear'); },
      }),
      closeServer: async () => { events.push('server.close'); },
      exit: () => { events.push('process.exit'); },
    });

    const inFlight = lifecycle.register({ first: { dir: '/proj/first', stamp: 's1', astro: 'project' } });
    await startEntered;

    const queued = lifecycle.register({ queued: { dir: '/proj/queued', stamp: 's2', astro: 'project' } });

    const stopFirst = lifecycle.stop();
    const stopSecond = lifecycle.stop();
    expect(stopSecond).toBe(stopFirst);

    let stopFirstDone = false;
    let stopSecondDone = false;
    void stopFirst.then(() => { stopFirstDone = true; });
    void stopSecond.then(() => { stopSecondDone = true; });

    const afterStop = lifecycle.register({ after: { dir: '/proj/after', stamp: 's3', astro: 'project' } });
    await afterStop;

    // stop() must wait for the in-flight project.start() to settle before calling project.stop().
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(events).toEqual(['start:begin']);
    expect(stopFirstDone).toBe(false);
    expect(stopSecondDone).toBe(false);
    expect([...bundles.keys()]).toEqual(['first']);

    releaseStart();
    await inFlight;
    await queued;
    await projectStopEntered;

    // Concurrent stop() callers must stay pending until teardown finishes.
    await new Promise(resolve => setTimeout(resolve, 15));
    expect(stopFirstDone).toBe(false);
    expect(stopSecondDone).toBe(false);
    expect(events).toEqual(['start:begin', 'start:end', 'project.stop:begin']);
    expect(startCalls).toBe(1);
    expect([...bundles.keys()]).toEqual(['first']);

    releaseProjectStop();
    await Promise.all([stopFirst, stopSecond]);

    expect(stopFirstDone).toBe(true);
    expect(stopSecondDone).toBe(true);
    expect(startCalls).toBe(1);
    expect([...bundles.keys()]).toEqual(['first']);
    expect(events).toEqual([
      'start:begin',
      'start:end',
      'project.stop:begin',
      'project.stop:end',
      'astro.clear',
      'server.close',
      'process.exit',
    ]);
  });
});

describe('code comments 8 MB storage cap & cleanup recovery', () => {
  const makeStoredThread = (index: number, textLength: number) => ({
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    boardId: 'main',
    source: 'src/App.tsx:1:1',
    offset: { x: 0, y: 0 },
    status: 'open' as const,
    messages: [{ text: 'x'.repeat(textLength), at: '2026-12-26T00:00:00.000Z' }],
  });

  it('rejects new comments, replies, notes, and batch appends that would exceed 8 MB without bricking storage', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-comments-cap-'));
    const path = join(dir, 'comments.json');
    try {
      // Build a valid comments.json ~6 KB below the 8 MB limit.
      const chunkThreads = Array.from({ length: 520 }, (_, i) => makeStoredThread(i + 1, 15_900));
      let serialized = JSON.stringify(chunkThreads, null, 2) + '\n';
      while (Buffer.byteLength(serialized, 'utf8') > MAX_COMMENTS_BYTES - 6000) {
        chunkThreads.pop();
        serialized = JSON.stringify(chunkThreads, null, 2) + '\n';
      }
      const fillerNeeded = MAX_COMMENTS_BYTES - Buffer.byteLength(serialized, 'utf8') - 4096;
      if (fillerNeeded > 200) {
        chunkThreads.push(makeStoredThread(9999, Math.min(15_900, fillerNeeded - 180)));
        serialized = JSON.stringify(chunkThreads, null, 2) + '\n';
      }
      expect(Buffer.byteLength(serialized, 'utf8')).toBeLessThanOrEqual(MAX_COMMENTS_BYTES);
      expect(Buffer.byteLength(serialized, 'utf8')).toBeGreaterThan(MAX_COMMENTS_BYTES - 8000);
      await writeFile(path, serialized);

      const firstId = chunkThreads[0].id;
      const bigText = 'y'.repeat(12_000);

      await expect(comments(dir, 'comment', {
        boardId: 'main',
        source: 'src/App.tsx:1:1',
        text: bigText,
      })).rejects.toThrow('Comment storage exceeds 8 MB limit');

      await expect(comments(dir, 'reply', {
        id: firstId,
        text: bigText,
      })).rejects.toThrow('Comment storage exceeds 8 MB limit');

      await expect(comments(dir, 'resolve', {
        id: firstId,
        note: bigText,
      })).rejects.toThrow('Comment storage exceeds 8 MB limit');

      await expect(appendComments(dir, [{
        boardId: 'main',
        source: 'src/App.tsx:1:1',
        text: bigText,
      }])).rejects.toThrow('Comment storage exceeds 8 MB limit');

      // File on disk must remain untouched and <= 8 MB so reading and deleting still work.
      expect((await stat(path)).size).toBeLessThanOrEqual(MAX_COMMENTS_BYTES);
      const listed = await comments(dir, 'comments', {}) as { id: string }[];
      expect(listed).toHaveLength(chunkThreads.length);

      await comments(dir, 'delete-comment', { id: firstId });
      const created = await comments(dir, 'comment', {
        boardId: 'main',
        source: 'src/App.tsx:2:1',
        text: 'Fits after deleting an old thread',
      }) as { id: string };
      expect(created.id).toBeTruthy();
      expect((await stat(path)).size).toBeLessThanOrEqual(MAX_COMMENTS_BYTES);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('allows delete-comment cleanup to recover an already-over-8MB comments.json file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-comments-recover-'));
    const path = join(dir, 'comments.json');
    try {
      const threads = Array.from({ length: 525 }, (_, i) => makeStoredThread(i + 1, 15_950));
      const oversized = JSON.stringify(threads, null, 2) + '\n';
      expect(Buffer.byteLength(oversized, 'utf8')).toBeGreaterThan(MAX_COMMENTS_BYTES);
      await writeFile(path, oversized);

      // Normal reads reject the oversized file, while delete-comment can still clean up threads to recover.
      await expect(comments(dir, 'comments', {})).rejects.toThrow('Invalid comment storage');

      let idx = 0;
      while ((await stat(path)).size > MAX_COMMENTS_BYTES) {
        await comments(dir, 'delete-comment', { id: threads[idx++].id });
      }

      const recovered = await comments(dir, 'comments', {}) as { id: string }[];
      expect(recovered).toHaveLength(threads.length - idx);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
