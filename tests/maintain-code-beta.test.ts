import { afterEach, beforeEach, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { createCode } from '../src/core/code/service.ts';
import { createRuntimes } from '../src/core/code/runtime.ts';
import { promoteToCode } from '../src/core/code/promote.ts';
import { identity } from '../src/core/code/manifest.ts';
import { editStyle } from '../src/core/code/source.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const exists = (p: string) => access(p).then(() => true, () => false);
const TEMPLATE = join(process.cwd(), 'templates/code');
const PNG_1X1 = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
  31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251, 3, 253, 167,
  163, 187, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);

let app: Awaited<ReturnType<typeof createApplication>>;
let root: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-maintain-code-beta-')));
  app = await createApplication({ workspace: root, dev: false, port: await freePort() });
});

afterEach(async () => {
  await app.close();
  await rm(root, { recursive: true, force: true });
});

async function writeFakeVite(dir: string, closeDelayMs = 0) {
  const viteDir = join(dir, 'node_modules/vite');
  await mkdir(join(viteDir, 'dist/client'), { recursive: true });
  await writeFile(join(viteDir, 'package.json'), JSON.stringify({ name: 'vite', version: '8.0.0', type: 'module', main: './index.js' }));
  await writeFile(join(viteDir, 'index.js'), [
    "import { createServer as http } from 'node:http';",
    "import { existsSync, unlinkSync } from 'node:fs';",
    "import { join } from 'node:path';",
    "export const version = '8.0.0';",
    "export const createLogger = () => ({ error() {} });",
    "export async function createServer({ root, plugins }) {",
    "  const failMarker = join(root, '.fail-once');",
    "  if (existsSync(failMarker)) {",
    "    unlinkSync(failMarker);",
    "    await new Promise(r => setTimeout(r, 120));",
    "    throw new Error('simulated startup failure');",
    "  }",
    "  const fns = [];",
    "  const httpServer = http((req, res) => {",
    "    let i = 0;",
    "    const next = () => { const fn = fns[i++]; if (fn) fn(req, res, next); else { res.statusCode = 200; res.end('ok'); } };",
    "    next();",
    "  });",
    "  const server = {",
    "    httpServer,",
    "    middlewares: { use(fn) { fns.push(fn); } },",
    "    watcher: { on() {} },",
    "    ws: { on() {}, send() {} },",
    "    transformIndexHtml: async (_u, h) => h,",
    "    listen: () => new Promise(r => httpServer.listen(0, '127.0.0.1', r)),",
    `    close: () => new Promise(r => setTimeout(() => httpServer.close(() => r()), ${closeDelayMs})),`,
    "  };",
    "  for (const p of plugins) p.configureServer?.(server);",
    "  return server;",
    "}",
  ].join('\n'));
}

it('Item 1: serializes trust/lifecycle against :review, re-verifies trust before every runtime.start, and stops thumb loop restarts', async () => {
  const file = (await app.files.createCode('ReviewRace', TEMPLATE)).file;
  const dir = await realpath(join(root, file));
  const stamp = await identity(dir);

  // 1a. Lifecycle trust(false) waits on in-flight capture and blocks queued capture from restarting runtime.
  let starts = 0;
  let running = false;
  const events: string[] = [];
  const reviewGate = deferred<void>();
  const reviewEntered = deferred<void>();
  const mockRuntime = {
    start: async () => { starts++; running = true; events.push(`start:${starts}`); return { origin: 'http://127.0.0.1:49991', bundle: 'b' }; },
    status: () => ({ running, revision: 1, changes: [], origin: running ? 'http://127.0.0.1:49991' : null, error: null }),
    stop: async () => { running = false; events.push('stop'); },
    forget: async () => { running = false; events.push('forget'); },
    close: async () => { running = false; },
    origins: () => [],
  } as unknown as ReturnType<typeof createRuntimes>;

  const service = createCode({
    files: app.files,
    state: app.state,
    template: TEMPLATE,
    parents: [],
    runtime: mockRuntime,
    reviewBoard: async () => {
      events.push('review:enter');
      reviewEntered.resolve();
      await reviewGate.promise;
      events.push('review:exit');
      return { errors: [], findings: [], bytes: PNG_1X1, thumbnail: undefined, boardThumbnail: undefined };
    },
  });

  try {
    await service.call('trust', { file });
    const firstCapture = service.call('capture', { file, boardId: 'welcome' });
    await reviewEntered.promise;

    let trustResolved = false;
    const revoke = service.call('trust', { file, trusted: false }).then(r => { trustResolved = true; return r; });
    const secondCapture = service.call('capture', { file, boardId: 'welcome' });

    await new Promise(r => setTimeout(r, 25));
    expect(trustResolved).toBe(false);

    reviewGate.resolve();
    await firstCapture;
    await revoke;
    await expect(secondCapture).rejects.toThrow(/Trust/i);
    expect(starts).toBe(1);
    expect(running).toBe(false);
    expect(events.indexOf('review:exit')).toBeLessThan(events.lastIndexOf('forget'));
  } finally {
    await service.close();
  }

  // 1b. Outdated Optimize Dep retry re-verifies trust before restarting runtime.
  let retryStarts = 0;
  let retryRunning = false;
  const retryRuntime = {
    start: async () => { retryStarts++; retryRunning = true; return { origin: 'http://127.0.0.1:49992', bundle: 'b' }; },
    status: () => ({ running: retryRunning, revision: 1, changes: [], origin: retryRunning ? 'http://127.0.0.1:49992' : null, error: null }),
    stop: async () => {
      retryRunning = false;
      // Simulate trust revoked externally right before the retry calls runtime.start().
      await app.state.update(s => { if (s.codeTrust) delete s.codeTrust[stamp]; });
    },
    forget: async () => { retryRunning = false; },
    close: async () => { retryRunning = false; },
    origins: () => [],
  } as unknown as ReturnType<typeof createRuntimes>;

  const retryService = createCode({
    files: app.files,
    state: app.state,
    template: TEMPLATE,
    parents: [],
    runtime: retryRuntime,
    reviewBoard: async () => ({ errors: ['504 Outdated Optimize Dep'], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined }),
  });

  try {
    await retryService.call('trust', { file });
    await expect(retryService.call('capture', { file, boardId: 'welcome' })).rejects.toThrow(/Trust/i);
    expect(retryStarts).toBe(1);
    expect(retryRunning).toBe(false);
  } finally {
    await retryService.close();
  }

  // 1c. Revoking trust prevents an in-flight background thumb loop from restarting the runner.
  let thumbStarts = 0;
  let thumbRunning = false;
  const thumbEntered = deferred<void>();
  const thumbGate = deferred<void>();
  const thumbRuntime = {
    start: async () => { thumbStarts++; thumbRunning = true; return { origin: 'http://127.0.0.1:49993', bundle: 'b' }; },
    status: () => ({ running: thumbRunning, revision: 1, changes: [], origin: thumbRunning ? 'http://127.0.0.1:49993' : null, error: null }),
    stop: async () => { thumbRunning = false; },
    forget: async () => { thumbRunning = false; },
    close: async () => { thumbRunning = false; },
    origins: () => [],
  } as unknown as ReturnType<typeof createRuntimes>;

  const thumbService = createCode({
    files: app.files,
    state: app.state,
    template: TEMPLATE,
    parents: [],
    thumbDelay: 10,
    runtime: thumbRuntime,
    reviewBoard: async () => {
      thumbEntered.resolve();
      await thumbGate.promise;
      return { errors: [], findings: [], bytes: PNG_1X1, thumbnail: PNG_1X1, boardThumbnail: PNG_1X1 };
    },
  });

  try {
    await thumbService.call('trust', { file });
    await thumbService.call('start', { file });
    // Wait until the background thumb loop enters reviewBoard (past its initial runtime.start).
    await thumbEntered.promise;
    // Queue another thumb refresh while in flight, then revoke trust.
    await thumbService.call('start', { file });
    const startsBeforeRevoke = thumbStarts;
    await thumbService.call('trust', { file, trusted: false });
    thumbGate.resolve();
    await new Promise(r => setTimeout(r, 40));
    expect(thumbStarts).toBe(startsBeforeRevoke);
    expect(thumbRunning).toBe(false);
  } finally {
    await thumbService.close();
  }

  // 1d. Cross-bundle serialization by resolved linked root: stop on bundle B waits for review on bundle A.
  const repo = join(root, 'shared-repo');
  await mkdir(join(repo, 'boards'), { recursive: true });
  await writeFile(join(repo, 'boards/welcome.board.tsx'), 'export function Welcome() { return <main>Hi</main>; }\n');
  const fileA = (await app.files.createCode('LinkedA', TEMPLATE)).file;
  const fileB = (await app.files.createCode('LinkedB', TEMPLATE)).file;
  const crossEvents: string[] = [];
  const crossEntered = deferred<void>();
  const crossGate = deferred<void>();
  const crossRuntime = {
    start: async () => ({ origin: 'http://127.0.0.1:49994', bundle: 'b' }),
    status: () => ({ running: true, revision: 1, changes: [], origin: 'http://127.0.0.1:49994', error: null }),
    stop: async () => { crossEvents.push('stop'); },
    forget: async () => {},
    close: async () => {},
    origins: () => [],
  } as unknown as ReturnType<typeof createRuntimes>;

  const crossService = createCode({
    files: app.files,
    state: app.state,
    template: TEMPLATE,
    parents: [],
    runtime: crossRuntime,
    reviewBoard: async () => {
      crossEvents.push('review:start');
      crossEntered.resolve();
      await crossGate.promise;
      crossEvents.push('review:end');
      return { errors: [], findings: [], bytes: PNG_1X1, thumbnail: undefined, boardThumbnail: undefined };
    },
  });

  try {
    await crossService.call('trust', { file: fileA });
    await crossService.call('link', { file: fileA, root: repo });
    await crossService.call('trust', { file: fileB });
    await crossService.call('link', { file: fileB, root: repo });

    const capA = crossService.call('capture', { file: fileA, boardId: 'welcome' });
    await crossEntered.promise;
    const stopB = crossService.call('stop', { file: fileB });
    await new Promise(r => setTimeout(r, 25));
    expect(crossEvents).toEqual(['review:start']);
    crossGate.resolve();
    await Promise.all([capA, stopB]);
    expect(crossEvents).toEqual(['review:start', 'review:end', 'stop']);
  } finally {
    await crossService.close();
  }
});

it('Item 6: runtime.start waits for dying session exit during stop and never kills a healthy replacement in catch', async () => {
  const file = (await app.files.createCode('RuntimeStop', TEMPLATE)).file;
  const dir = await realpath(join(root, file));
  const stamp = await identity(dir);
  await writeFakeVite(dir, 180);

  const runtimes = createRuntimes([]);
  try {
    const first = await runtimes.start(dir, dir, stamp, stamp);
    expect((await fetch(`${first.origin}/chort.json`)).status).toBe(200);

    // Trigger stop() (which takes ~180ms for child exit) and immediately call start() concurrently.
    const stopping = runtimes.stop(dir);
    expect(runtimes.status(dir).running).toBe(false);
    const secondPromise = runtimes.start(dir, dir, stamp, stamp);

    const [, second] = await Promise.all([stopping, secondPromise]);
    expect(second.origin).not.toBe(first.origin);
    expect((await fetch(`${second.origin}/chort.json`)).status).toBe(200);
    await expect(fetch(`${first.origin}/chort.json`)).rejects.toThrow();

    // A failing start() on an old session must not kill a healthy replacement session in its catch block.
    await runtimes.stop(dir);
    await writeFile(join(dir, '.fail-once'), '1');
    const failing = runtimes.start(dir, dir, stamp, stamp, false);
    // Wait until the first runner consumes .fail-once (so the replacement starts cleanly) while failing is still pending.
    for (let i = 0; i < 100 && await exists(join(dir, '.fail-once')); i++) await new Promise(r => setTimeout(r, 10));
    const stopOld = runtimes.stop(dir);
    const replacementPromise = runtimes.start(dir, dir, stamp, stamp, false);

    const [failRes, , replacement] = await Promise.allSettled([failing, stopOld, replacementPromise]);
    expect(failRes.status).toBe('rejected');
    expect(replacement.status).toBe('fulfilled');
    if (replacement.status === 'fulfilled') {
      expect(runtimes.status(dir).running).toBe(true);
      expect((await fetch(`${replacement.value.origin}/chort.json`)).status).toBe(200);
    }
  } finally {
    await runtimes.close();
  }
}, 20000);

it('Item 18: promote binary assets use create-only writes and rollback never deletes pre-existing files', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('AssetRace')).file;
  const entry = await app.open.get(canvas);
  const ingested = await app.assets.ingestBytes(PNG_1X1, app.files.path(canvas), 'image/png');
  await entry.store.commit(human, 'seed-asset', {
    name: 'insertNodes',
    args: {
      parent: 'p1',
      nodes: [{
        type: 'frame',
        name: 'Hero',
        styles: [['width', '640px'], ['height', '400px']],
        children: [{ type: 'image', name: 'Photo', styles: [['width', '100px'], ['height', '100px']], src: ingested.url }],
      }],
    },
  });
  const hero = Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Hero')!;
  const targetFile = (await app.files.createCode('AssetTarget', TEMPLATE)).file;
  const targetDir = await realpath(join(root, targetFile));
  const targetStamp = await identity(targetDir);
  await app.state.update(s => { s.codeTrust = { ...(s.codeTrust ?? {}), [targetStamp]: { identity: targetStamp } }; });

  const destAsset = join(targetDir, 'public', ingested.url);
  const sentinel = Buffer.from('PRE-EXISTING-ASSET-BYTES');
  const manifestPath = join(targetDir, 'chort.json');

  // 18a. Pre-existing file created between plan and write is neither overwritten nor deleted on rollback.
  const failingExporter = {
    render: async () => {
      await mkdir(join(targetDir, 'public/assets'), { recursive: true });
      await writeFile(destAsset, sentinel);
      await writeFile(manifestPath, (await readFile(manifestPath, 'utf8')) + '\n');
      return { bytes: PNG_1X1, mime: 'image/png' };
    },
  };
  await expect(promoteToCode(
    { files: app.files, open: app.open, state: app.state, assets: app.assets, template: TEMPLATE, exporter: failingExporter },
    { sourceFile: canvas, nodeIds: [hero.id], target: { file: targetFile, mode: 'board' } },
  )).rejects.toThrow('Manifest changed while promoting');

  expect(await exists(destAsset)).toBe(true);
  expect(await readFile(destAsset)).toEqual(sentinel);

  // 18b. Succeeding promote also refuses to overwrite the pre-existing asset (and counts 0 copied).
  await rm(destAsset);
  const raceSuccessExporter = {
    render: async () => {
      await mkdir(join(targetDir, 'public/assets'), { recursive: true });
      await writeFile(destAsset, sentinel);
      return { bytes: PNG_1X1, mime: 'image/png' };
    },
  };
  const promoted = await promoteToCode(
    { files: app.files, open: app.open, state: app.state, assets: app.assets, template: TEMPLATE, exporter: raceSuccessExporter },
    { sourceFile: canvas, nodeIds: [hero.id], target: { file: targetFile, mode: 'board' } },
  );
  expect(promoted.assetsCopied).toBe(0);
  expect(await readFile(destAsset)).toEqual(sentinel);
});

it('Item 20: promote pin mode writes all packets before one atomic comments.json write and emits nothing on rollback', async () => {
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const canvas = (await app.files.create('PinAtomic')).file;
  const entry = await app.open.get(canvas);
  await entry.store.commit(human, 'seed-pins', {
    name: 'insertNodes',
    args: {
      parent: 'p1',
      nodes: [
        { type: 'frame', name: 'Pin One', styles: [['width', '320px'], ['height', '200px']] },
        { type: 'frame', name: 'Pin Two', styles: [['width', '320px'], ['height', '200px']] },
        { type: 'frame', name: 'Pin Three', styles: [['width', '320px'], ['height', '200px']] },
      ],
    },
  });
  const nodes = Object.values(entry.store.snapshot().nodes);
  const pin1 = nodes.find(n => n.name === 'Pin One')!;
  const pin2 = nodes.find(n => n.name === 'Pin Two')!;
  const pin3 = nodes.find(n => n.name === 'Pin Three')!;

  const targetFile = (await app.files.createCode('PinTarget', TEMPLATE)).file;
  const targetDir = await realpath(join(root, targetFile));
  const targetStamp = await identity(targetDir);
  await app.state.update(s => { s.codeTrust = { ...(s.codeTrust ?? {}), [targetStamp]: { identity: targetStamp } }; });

  // 20a. Failure while writing the second packet rolls back the first packet and leaves no dangling comments.json or events.
  const emittedOnFail: unknown[] = [];
  let renderCount = 0;
  const secondPacketConflict = {
    render: async () => {
      renderCount++;
      if (renderCount === 3) {
        // Planning already reserved 'pin-two' on iteration 2; occupying it now makes writePacketFiles fail on item 2 after item 1 writes.
        await mkdir(join(targetDir, '.chort-port', 'pin-two'), { recursive: true });
      }
      return { bytes: PNG_1X1, mime: 'image/png' };
    },
  };
  await expect(promoteToCode(
    {
      files: app.files, open: app.open, state: app.state, assets: app.assets, template: TEMPLATE,
      exporter: secondPacketConflict,
      emitComment: e => emittedOnFail.push(e),
    },
    { sourceFile: canvas, nodeIds: [pin1.id, pin2.id, pin3.id], target: { file: targetFile, mode: 'pin' } },
  )).rejects.toThrow(/EEXIST/);

  expect(await exists(join(targetDir, '.chort-port', 'pin-one'))).toBe(false);
  expect(await exists(join(targetDir, 'comments.json'))).toBe(false);
  expect(emittedOnFail).toHaveLength(0);

  // Clean up our synthetic conflict directory and test 20b: comments.json failure rolls back all packets.
  await rm(join(targetDir, '.chort-port', 'pin-two'), { recursive: true, force: true });
  await mkdir(join(targetDir, 'comments.json')); // invalid comment storage triggers appendComments error
  await expect(promoteToCode(
    {
      files: app.files, open: app.open, state: app.state, assets: app.assets, template: TEMPLATE,
      exporter: { render: async () => ({ bytes: PNG_1X1, mime: 'image/png' }) },
      emitComment: e => emittedOnFail.push(e),
    },
    { sourceFile: canvas, nodeIds: [pin1.id, pin2.id], target: { file: targetFile, mode: 'pin' } },
  )).rejects.toThrow('Invalid comment storage');

  expect(await exists(join(targetDir, '.chort-port', 'pin-one'))).toBe(false);
  expect(await exists(join(targetDir, '.chort-port', 'pin-two'))).toBe(false);
  expect(emittedOnFail).toHaveLength(0);

  // 20c. Clean pin promotion persists both threads atomically and emits both comment events.
  await rm(join(targetDir, 'comments.json'), { recursive: true, force: true });
  const emitted: unknown[] = [];
  const res = await promoteToCode(
    {
      files: app.files, open: app.open, state: app.state, assets: app.assets, template: TEMPLATE,
      exporter: { render: async () => ({ bytes: PNG_1X1, mime: 'image/png' }) },
      emitComment: e => emitted.push(e),
    },
    { sourceFile: canvas, nodeIds: [pin1.id, pin2.id], target: { file: targetFile, mode: 'pin' } },
  );
  expect(res.items).toHaveLength(2);
  expect(emitted).toHaveLength(2);
  const stored = JSON.parse(await readFile(join(targetDir, 'comments.json'), 'utf8')) as { id: string }[];
  expect(stored).toHaveLength(2);
  expect(await exists(join(targetDir, '.chort-port', 'pin-one', 'PORT.md'))).toBe(true);
  expect(await exists(join(targetDir, '.chort-port', 'pin-two', 'PORT.md'))).toBe(true);
});

it('Item 21: code/link rolls back chort.json when state.update fails', async () => {
  const file = (await app.files.createCode('LinkRollback', TEMPLATE)).file;
  const dir = await realpath(join(root, file));
  const manifestPath = join(dir, 'chort.json');
  const originalManifest = await readFile(manifestPath, 'utf8');
  expect(originalManifest).not.toContain('linkedRoot');

  const repo = join(root, 'repo-to-link');
  await mkdir(repo);

  let failUpdate = false;
  const wrappedState = {
    ...app.state,
    get: () => app.state.get(),
    update: async (fn: Parameters<typeof app.state.update>[0]) => {
      if (failUpdate) throw Error('Simulated state persistence failure');
      return app.state.update(fn);
    },
  };

  const service = createCode({
    files: app.files,
    state: wrappedState,
    template: TEMPLATE,
    parents: [],
  });
  try {
    await service.call('trust', { file });
    failUpdate = true;
    await expect(service.call('link', { file, root: repo })).rejects.toThrow('Simulated state persistence failure');
    expect(await readFile(manifestPath, 'utf8')).toBe(originalManifest);
  } finally {
    await service.close();
  }
});

it('Item 22: twRule opacity preserves var() tokens and scales unitless values > 1 before clamping', async () => {
  await writeFile(join(root, 'tokens.css'), '@import "tailwindcss";\n');
  const tsxPath = join(root, 'Op.tsx');
  await writeFile(tsxPath, 'export const Op = () => <div className="opacity-50 hover:opacity-80">Hi</div>;\n');

  const varRes = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: 'var(--opacity-muted)' });
  expect(varRes.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-[var(--opacity-muted)]"');

  const overOne = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '1.5' });
  expect(overOne.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-100"');

  const frac = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '.33' });
  expect(frac.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-[33%]"');

  const half = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '0.5' });
  expect(half.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-50"');

  const pct = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '40%' });
  expect(pct.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-40"');

  const pctOdd = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '33%' });
  expect(pctOdd.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-[33%]"');

  const pctClamp = await editStyle(root, 'Op.tsx:1:25', { prop: 'opacity', value: '150%' });
  expect(pctClamp.conflict).toBe(false);
  expect(await readFile(tsxPath, 'utf8')).toContain('className="hover:opacity-80 opacity-100"');
});
