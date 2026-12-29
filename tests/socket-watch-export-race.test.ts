import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createEvents } from '../src/core/events.ts';
import { encodeVideo } from '../src/core/export.ts';
import { createFocus } from '../src/core/focus.ts';
import { createHttp } from '../src/core/http.ts';
import { createSocket } from '../src/core/socket.ts';
import { createTurns } from '../src/core/turns.ts';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function fakeEntry() {
  const doc = emptyDoc();
  return { store: { rev: 1, snapshot: () => doc, can: () => ({ undo: false, redo: false }) } };
}

async function setupSocketHarness(getImpl: (file: string) => Promise<unknown>) {
  const events = createEvents();
  const turns = createTurns({ events });
  const focus = createFocus();
  const refcounts = new Map<string, number>();
  const retains: string[] = [];
  const releases: string[] = [];
  const open = {
    get: vi.fn(getImpl),
    retain: vi.fn((file: string) => { retains.push(file); refcounts.set(file, (refcounts.get(file) ?? 0) + 1); }),
    release: vi.fn((file: string) => { releases.push(file); refcounts.set(file, (refcounts.get(file) ?? 0) - 1); }),
    saveError: () => null,
    saveErrors: () => [],
    retrySave: async () => {},
  };
  const server = await createHttp({ port: 0 });
  const port = (server.address() as AddressInfo).port;
  const socket = createSocket({ server, open: open as unknown as Parameters<typeof createSocket>[0]['open'], events, turns, focus, guard: () => true });
  const close = async () => { await socket.close(); turns.close(); await new Promise<void>(resolve => server.close(() => resolve())); };
  return { port, socket, events, open, refcounts, retains, releases, close };
}

async function connect(port: number) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  return ws;
}

function nextMessage(ws: WebSocket, type: string): Promise<Record<string, unknown>> {
  return new Promise(resolve => {
    const onMessage = (bytes: Buffer) => {
      const parsed = JSON.parse(bytes.toString()) as Record<string, unknown>;
      if (parsed.type === type) { ws.off('message', onMessage); resolve(parsed); }
    };
    ws.on('message', onMessage);
  });
}

describe('socket watch refcount lifecycle', () => {
  it('releases only once when a socket disconnects while snapshot() is pending and later rejects', async () => {
    const secondGet = deferred<ReturnType<typeof fakeEntry>>();
    let calls = 0;
    const harness = await setupSocketHarness(async () => (++calls === 1 ? fakeEntry() : secondGet.promise));
    const clientA = await connect(harness.port);
    const clientB = await connect(harness.port);
    try {
      const snapA = nextMessage(clientA, 'snapshot');
      clientA.send(JSON.stringify({ type: 'watch', file: 'shared.chort' }));
      await snapA;
      expect(harness.refcounts.get('shared.chort')).toBe(1);

      clientB.send(JSON.stringify({ type: 'watch', file: 'shared.chort' }));
      await vi.waitFor(() => expect(harness.open.get).toHaveBeenCalledTimes(2));
      expect(harness.refcounts.get('shared.chort')).toBe(2);

      await new Promise<void>(resolve => { clientB.once('close', resolve); clientB.close(); });
      await vi.waitFor(() => expect(harness.releases).toEqual(['shared.chort']));
      expect(harness.refcounts.get('shared.chort')).toBe(1);

      secondGet.reject(new Error('disk read failed'));
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(harness.releases).toEqual(['shared.chort']);
      expect(harness.refcounts.get('shared.chort')).toBe(1);

      await new Promise<void>(resolve => { clientA.once('close', resolve); clientA.close(); });
      await vi.waitFor(() => expect(harness.releases).toEqual(['shared.chort', 'shared.chort']));
      expect(harness.refcounts.get('shared.chort')).toBe(0);
    } finally { clientA.terminate(); clientB.terminate(); await harness.close(); }
  });

  it('does not leak retain or double-release when a socket disconnects before snapshot() resolves', async () => {
    const pending = deferred<ReturnType<typeof fakeEntry>>();
    const harness = await setupSocketHarness(() => pending.promise);
    const ws = await connect(harness.port);
    try {
      ws.send(JSON.stringify({ type: 'watch', file: 'resolving.chort' }));
      await vi.waitFor(() => expect(harness.open.get).toHaveBeenCalledTimes(1));
      expect(harness.refcounts.get('resolving.chort')).toBe(1);

      await new Promise<void>(resolve => { ws.once('close', resolve); ws.close(); });
      await vi.waitFor(() => expect(harness.releases).toEqual(['resolving.chort']));
      expect(harness.refcounts.get('resolving.chort')).toBe(0);

      pending.resolve(fakeEntry());
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(harness.retains).toEqual(['resolving.chort']);
      expect(harness.releases).toEqual(['resolving.chort']);
      expect(harness.refcounts.get('resolving.chort')).toBe(0);
    } finally { ws.terminate(); await harness.close(); }
  });

  it('ignores watch messages arriving after the socket close event has run', async () => {
    const harness = await setupSocketHarness(async () => fakeEntry());
    let serverWs: WebSocket | undefined;
    harness.socket.wss.once('connection', ws => { serverWs = ws; });
    const client = await connect(harness.port);
    try {
      await vi.waitFor(() => expect(serverWs).toBeDefined());
      await new Promise<void>(resolve => { client.once('close', resolve); client.close(); });
      await vi.waitFor(() => expect(serverWs!.readyState).toBe(WebSocket.CLOSED));

      serverWs!.emit('message', Buffer.from(JSON.stringify({ type: 'watch', file: 'late.chort' })));
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(harness.open.retain).not.toHaveBeenCalled();
      expect(harness.open.get).not.toHaveBeenCalled();
      expect(harness.open.release).not.toHaveBeenCalled();
    } finally { client.terminate(); await harness.close(); }
  });

  it('suppresses stale snapshot, history, and saveError when unwatched while get() is pending', async () => {
    const pending = deferred<ReturnType<typeof fakeEntry>>();
    const harness = await setupSocketHarness(() => pending.promise);
    const ws = await connect(harness.port);
    const received: Record<string, unknown>[] = [];
    ws.on('message', bytes => { received.push(JSON.parse(bytes.toString()) as Record<string, unknown>); });
    try {
      ws.send(JSON.stringify({ type: 'watch', file: 'unwatched.chort' }));
      await vi.waitFor(() => expect(harness.open.get).toHaveBeenCalledTimes(1));
      expect(harness.refcounts.get('unwatched.chort')).toBe(1);

      ws.send(JSON.stringify({ type: 'unwatch', file: 'unwatched.chort' }));
      await vi.waitFor(() => expect(harness.releases).toEqual(['unwatched.chort']));
      expect(harness.refcounts.get('unwatched.chort')).toBe(0);

      const entry = fakeEntry();
      const snapshotSpy = vi.spyOn(entry.store, 'snapshot');
      pending.resolve(entry);
      await new Promise(resolve => setTimeout(resolve, 40));

      expect(snapshotSpy).not.toHaveBeenCalled();
      expect(received.filter(msg => ['snapshot', 'history', 'saveError'].includes(String(msg.type)))).toEqual([]);
      expect(harness.refcounts.get('unwatched.chort')).toBe(0);
    } finally { ws.terminate(); await harness.close(); }
  });

  it('does not clobber a newer watch or release its refcount when a superseded watch rejects', async () => {
    const firstGet = deferred<ReturnType<typeof fakeEntry>>();
    let calls = 0;
    const harness = await setupSocketHarness(async () => (++calls === 1 ? firstGet.promise : fakeEntry()));
    const ws = await connect(harness.port);
    try {
      ws.send(JSON.stringify({ type: 'watch', file: 'reopen.chort' }));
      await vi.waitFor(() => expect(harness.open.get).toHaveBeenCalledTimes(1));
      expect(harness.refcounts.get('reopen.chort')).toBe(1);

      ws.send(JSON.stringify({ type: 'unwatch', file: 'reopen.chort' }));
      await vi.waitFor(() => expect(harness.releases).toEqual(['reopen.chort']));
      expect(harness.refcounts.get('reopen.chort')).toBe(0);

      const snap2 = nextMessage(ws, 'snapshot');
      ws.send(JSON.stringify({ type: 'watch', file: 'reopen.chort' }));
      await snap2;
      expect(harness.retains).toEqual(['reopen.chort', 'reopen.chort']);
      expect(harness.releases).toEqual(['reopen.chort']);
      expect(harness.refcounts.get('reopen.chort')).toBe(1);

      firstGet.reject(new Error('stale watch failed'));
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(harness.releases).toEqual(['reopen.chort']);
      expect(harness.refcounts.get('reopen.chort')).toBe(1);

      const historyMsg = nextMessage(ws, 'history');
      harness.events.emit('history', { file: 'reopen.chort', undo: true, redo: false });
      expect(await historyMsg).toMatchObject({ type: 'history', file: 'reopen.chort', undo: true, redo: false });

      await new Promise<void>(resolve => { ws.once('close', resolve); ws.close(); });
      await vi.waitFor(() => expect(harness.releases).toEqual(['reopen.chort', 'reopen.chort']));
      expect(harness.refcounts.get('reopen.chort')).toBe(0);
    } finally { ws.terminate(); await harness.close(); }
  });
});

describe('encodeVideo spawn error and exit race', () => {
  it('propagates missing binary spawn error without unhandledRejection when frames() awaits then writes', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const missing = join(tmpdir(), `chort-missing-ffmpeg-${crypto.randomUUID()}`);
    let afterFirstWrite = false;
    try {
      await expect(encodeVideo('mp4', async write => {
        await new Promise(resolve => setTimeout(resolve, 50));
        await write(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
        afterFirstWrite = true;
      }, async () => missing)).rejects.toMatchObject({ code: 'ENOENT' });
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(afterFirstWrite).toBe(false);
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it('propagates missing binary spawn error without unhandledRejection when frames() awaits and exits without writing', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const missing = join(tmpdir(), `chort-missing-ffmpeg-${crypto.randomUUID()}`);
    try {
      await expect(encodeVideo('mp4', async () => {
        await new Promise(resolve => setTimeout(resolve, 50));
      }, async () => missing)).rejects.toMatchObject({ code: 'ENOENT' });
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it.skipIf(process.platform === 'win32')('stops frames early when ffmpeg exits non-zero while frames() is suspended', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const dir = await mkdtemp(join(tmpdir(), 'chort-fail-ffmpeg-')); dirs.push(dir);
    const bin = join(dir, 'ffmpeg'), pidFile = join(dir, 'pid');
    await writeFile(bin, `#!/bin/sh\necho $$ > '${pidFile}'\necho "bad codec" >&2\nexit 1\n`, { mode: 0o755 });
    let afterWrite = false;
    try {
      await expect(encodeVideo('mp4', async write => {
        let pid = 0;
        await vi.waitFor(async () => { pid = Number((await readFile(pidFile, 'utf8')).trim()); expect(pid).toBeGreaterThan(0); });
        await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow(/ESRCH/); });
        await new Promise(resolve => setTimeout(resolve, 20));
        await write(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
        afterWrite = true;
      }, async () => bin)).rejects.toThrow('ffmpeg failed: bad codec');
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(afterWrite).toBe(false);
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it.skipIf(process.platform === 'win32')('fails fast when ffmpeg exits 0 before write() without waiting for stall timeout', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const dir = await mkdtemp(join(tmpdir(), 'chort-early-exit0-ffmpeg-')); dirs.push(dir);
    const bin = join(dir, 'ffmpeg'), pidFile = join(dir, 'pid');
    await writeFile(bin, `#!/bin/sh\necho $$ > '${pidFile}'\nexit 0\n`, { mode: 0o755 });
    let afterWrite = false;
    const started = Date.now();
    try {
      await expect(encodeVideo('mp4', async write => {
        let pid = 0;
        await vi.waitFor(async () => { pid = Number((await readFile(pidFile, 'utf8')).trim()); expect(pid).toBeGreaterThan(0); });
        await vi.waitFor(() => { expect(() => process.kill(pid, 0)).toThrow(/ESRCH/); });
        await new Promise(resolve => setTimeout(resolve, 20));
        await write(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]));
        afterWrite = true;
      }, async () => bin, 15_000)).rejects.toThrow(/ffmpeg failed: exited early/);
      expect(Date.now() - started).toBeLessThan(5_000);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(afterWrite).toBe(false);
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });

  it.skipIf(process.platform === 'win32')('fails fast when ffmpeg exits non-zero / closes stdin while blocked on backpressure drain', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    const dir = await mkdtemp(join(tmpdir(), 'chort-drain-epipe-ffmpeg-')); dirs.push(dir);
    const bin = join(dir, 'ffmpeg'), pidFile = join(dir, 'pid'), dieFile = join(dir, 'die');
    await writeFile(bin, `#!/bin/sh\necho $$ > '${pidFile}'\nwhile [ ! -f '${dieFile}' ]; do sleep 0.02; done\necho "pipe aborted" >&2\nexit 1\n`, { mode: 0o755 });
    const started = Date.now();
    try {
      let err: unknown;
      let blockedBeforeDie = false;
      let reachedDie = false;
      try {
        await encodeVideo('mp4', async write => {
          for (let i = 0; i < 100; i++) {
            try {
              if (Number((await readFile(pidFile, 'utf8')).trim()) > 0) break;
            } catch (readErr) { void readErr; }
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          let settled = false;
          const pendingWrite = write(new Uint8Array(512 * 1024)).finally(() => { settled = true; });
          await new Promise(resolve => setTimeout(resolve, 40));
          blockedBeforeDie = !settled;
          await writeFile(dieFile, '1');
          reachedDie = true;
          await pendingWrite;
        }, async () => bin, 15_000);
      } catch (caught) { err = caught; }
      expect(blockedBeforeDie).toBe(true);
      expect(reachedDie).toBe(true);
      expect(err).toBeInstanceOf(Error);
      const nodeErr = err as NodeJS.ErrnoException;
      expect(
        nodeErr.code === 'EPIPE' || /ffmpeg failed: (pipe aborted|stdin closed|exit 1)/.test(nodeErr.message),
      ).toBe(true);
      expect(Date.now() - started).toBeLessThan(5_000);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(unhandled).toEqual([]);
    } finally { process.off('unhandledRejection', onUnhandled); }
  });
});
