import { afterEach, beforeEach, expect, it } from 'vitest';
import { createServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { access, mkdir, mkdtemp, readFile, realpath, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createAssets } from '../src/core/assets.ts';
import { createCode, webpSize } from '../src/core/code/service.ts';
import type { createRuntimes } from '../src/core/code/runtime.ts';
import { reviewBoard } from '../src/core/worker/code-board.ts';
import { createEvents } from '../src/core/events.ts';
import { createApplication } from '../src/core/main.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';

function makeVp8(width: number, height: number, scaleBits = 0) {
  const buf = Buffer.alloc(34);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(26, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(14, 16);
  buf[23] = 0x9d; buf[24] = 0x01; buf[25] = 0x2a;
  buf.writeUInt16LE((width & 0x3fff) | (scaleBits << 14), 26);
  buf.writeUInt16LE((height & 0x3fff) | (scaleBits << 14), 28);
  return buf;
}

function makeVp8L(width: number, height: number) {
  const buf = Buffer.alloc(34);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(26, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8L', 12, 'ascii');
  buf.writeUInt32LE(14, 16);
  buf[20] = 0x2f;
  buf.writeUInt32LE((((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14)) >>> 0, 21);
  return buf;
}

function makeVp8X(width: number, height: number) {
  const buf = Buffer.alloc(34);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(26, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  const w = width - 1, h = height - 1;
  buf[24] = w & 0xff; buf[25] = (w >> 8) & 0xff; buf[26] = (w >> 16) & 0xff;
  buf[27] = h & 0xff; buf[28] = (h >> 8) & 0xff; buf[29] = (h >> 16) & 0xff;
  return buf;
}

function stubRuntime(onClose?: () => void | Promise<void>): ReturnType<typeof createRuntimes> {
  return {
    start: async () => ({ origin: 'http://127.0.0.1:9', bundle: 'stub' }),
    status: () => ({ revision: 1, running: true, origin: 'http://127.0.0.1:9', error: null }),
    origins: () => ['http://127.0.0.1:9'],
    forget: async () => {},
    stop: async () => {},
    close: async () => { await onClose?.(); return []; },
  };
}

const exists = (p: string) => access(p).then(() => true, () => false);

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-thumb-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function setup(opts: { reviewBoard?: typeof reviewBoard; thumbDelay?: number; onRuntimeClose?: () => void | Promise<void> } = {}) {
  const state = createWorkspaceState(root);
  await state.load();
  const files = createFiles({ root, events: createEvents(), state });
  const code = createCode({
    files,
    state,
    template: join(process.cwd(), 'templates/code'),
    parents: ['http://127.0.0.1:4117'],
    runtime: stubRuntime(opts.onRuntimeClose),
    reviewBoard: opts.reviewBoard,
    thumbDelay: opts.thumbDelay,
  });
  const { file } = await code.call('create', { name: 'Demo' }) as { file: string };
  const dir = join(root, file);
  await mkdir(join(dir, 'node_modules/typescript/bin'), { recursive: true });
  await writeFile(join(dir, 'node_modules/typescript/bin/tsc'), '');
  await mkdir(join(dir, 'node_modules/oxlint/bin'), { recursive: true });
  await writeFile(join(dir, 'node_modules/oxlint/bin/oxlint'), '');
  await code.call('trust', { file });
  return { code, file, dir };
}

it('parses VP8, VP8L, and VP8X WebP headers and rejects truncated or invalid buffers', () => {
  expect(webpSize(makeVp8(1440, 900, 3))).toEqual({ width: 1440, height: 900 });
  expect(webpSize(makeVp8L(390, 844))).toEqual({ width: 390, height: 844 });
  expect(webpSize(makeVp8X(1920, 2400))).toEqual({ width: 1920, height: 2400 });

  expect(webpSize(Buffer.alloc(0))).toBeNull();
  expect(webpSize(makeVp8X(800, 600).subarray(0, 29))).toBeNull();
  const badMagic = makeVp8(100, 100);
  badMagic.write('PNG ', 8, 'ascii');
  expect(webpSize(badMagic)).toBeNull();
  const badSync = makeVp8(100, 100);
  badSync[23] = 0;
  expect(webpSize(badSync)).toBeNull();
  const badVp8L = makeVp8L(100, 100);
  badVp8L[20] = 0;
  expect(webpSize(badVp8L)).toBeNull();
  const unknownChunk = makeVp8X(100, 100);
  unknownChunk.write('ANIM', 12, 'ascii');
  expect(webpSize(unknownChunk)).toBeNull();
});

it('resolves layout and other fast calls while a long check is pending on the review queue', async () => {
  let enteredCheck!: () => void;
  let releaseCheck!: () => void;
  const checkStarted = new Promise<void>(r => { enteredCheck = r; });
  const checkGate = new Promise<void>(r => { releaseCheck = r; });
  let captureEntered = false;

  const { code, file } = await setup({
    reviewBoard: async (_url, _view, _steps, format) => {
      if (!format) {
        enteredCheck();
        await checkGate;
        return { errors: [], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined };
      }
      captureEntered = true;
      return { errors: [], findings: [], bytes: makeVp8(960, 640), thumbnail: makeVp8(960, 640), boardThumbnail: makeVp8(960, 640) };
    },
  });
  try {
    const checkPromise = code.call('check', { file });
    await checkStarted;
    const capturePromise = code.call('capture', { file, boardId: 'welcome' });

    const layout = await code.call('layout', { file }) as { boards: { id: string }[] };
    expect(layout.boards.map(b => b.id)).toEqual(['welcome']);
    expect(await code.call('status', { file })).toMatchObject({ running: true });
    expect(captureEntered).toBe(false);

    releaseCheck();
    await expect(checkPromise).resolves.toMatchObject({ ok: true });
    await expect(capturePromise).resolves.toMatchObject({ boardId: 'welcome' });
    expect(captureEntered).toBe(true);
  } finally {
    releaseCheck?.();
    await code.close();
  }
});

it('reruns thumbnails after a mid-run edit and writes board-1 thumb even when board-0 throws', async () => {
  let pass = 0;
  let enterPass1Board0!: () => void;
  let releasePass1Board0!: () => void;
  const pass1Board0Entered = new Promise<void>(r => { enterPass1Board0 = r; });
  const pass1Board0Gate = new Promise<void>(r => { releasePass1Board0 = r; });
  let donePass2!: () => void;
  const pass2Done = new Promise<void>(r => { donePass2 = r; });
  const calls: string[] = [];

  const { code, file, dir } = await setup({
    thumbDelay: 5,
    reviewBoard: async (url, view) => {
      const id = url.pathname.split('/').pop()!;
      if (id === 'board0') pass++;
      const currentPass = pass;
      calls.push(`${currentPass}:${id}`);
      if (currentPass === 1 && id === 'board0') {
        enterPass1Board0();
        await pass1Board0Gate;
        throw Error('board0 failed');
      }
      const thumb = makeVp8X(view.width, view.height + currentPass);
      if (currentPass === 2 && id === 'board1') setTimeout(donePass2, 10);
      return { errors: [], findings: [], bytes: thumb, thumbnail: makeVp8X(view.width, view.height), boardThumbnail: thumb };
    },
  });
  try {
    await writeFile(join(dir, 'chort.json'), JSON.stringify({
      version: 1,
      boards: [
        { id: 'board0', name: 'Board 0', module: 'boards/welcome.board.tsx', export: 'Welcome', viewports: [{ width: 960, height: 640 }] },
        { id: 'board1', name: 'Board 1', module: 'boards/welcome.board.tsx', export: 'Welcome', viewports: [{ width: 390, height: 844 }] },
      ],
    }));

    await code.call('start', { file });
    await pass1Board0Entered;

    // Mid-run edit fires its debounce timer while pass 1 is still in flight.
    await code.call('token', { file, name: '--color-action', value: '#2255aa' });
    await new Promise(r => setTimeout(r, 20));

    releasePass1Board0();
    await pass2Done;
    await new Promise(r => setTimeout(r, 20));

    expect(calls).toEqual(['1:board0', '1:board1', '2:board0', '2:board1']);
    expect(webpSize(await readFile(join(dir, '.cache/board-board0.webp')))).toEqual({ width: 960, height: 642 });
    expect(webpSize(await readFile(join(dir, '.cache/board-board1.webp')))).toEqual({ width: 390, height: 846 });
    expect(webpSize(await readFile(join(dir, '.cache/thumb.webp')))).toEqual({ width: 960, height: 640 });
    const opened = await code.call('open', { file }) as { boardThumbSizes?: Record<string, { width: number; height: number }> };
    expect(opened.boardThumbSizes).toEqual({
      board0: { width: 960, height: 642 },
      board1: { width: 390, height: 846 },
    });

    // Fresh 30-byte headers + synced state prevent redundant reruns on subsequent start.
    await code.call('start', { file });
    await new Promise(r => setTimeout(r, 25));
    expect(calls).toHaveLength(4);
  } finally {
    releasePass1Board0?.();
    await code.close();
  }
});

it('awaits in-flight thumbnail capture before closing the preview runtime', async () => {
  const order: string[] = [];
  let entered!: () => void;
  let release!: () => void;
  const thumbEntered = new Promise<void>(r => { entered = r; });
  const thumbGate = new Promise<void>(r => { release = r; });

  const { code, file } = await setup({
    thumbDelay: 5,
    onRuntimeClose: () => { order.push('runtime-close'); },
    reviewBoard: async (_url, view) => {
      entered();
      await thumbGate;
      order.push('thumb-finish');
      const thumb = makeVp8(view.width, view.height);
      return { errors: [], findings: [], bytes: thumb, thumbnail: thumb, boardThumbnail: thumb };
    },
  });

  await code.call('start', { file });
  await thumbEntered;

  let settled = false;
  const closing = code.close().then(() => { settled = true; });
  await new Promise(r => setTimeout(r, 20));
  expect(settled).toBe(false);
  expect(order).toEqual([]);

  release();
  await closing;
  expect(order).toEqual(['thumb-finish', 'runtime-close']);
});

it('skips extra thumbnail screenshots on non-default captures and prunes capture files older than 24h', async () => {
  const withThumbCalls: boolean[] = [];
  const { code, file, dir } = await setup({
    reviewBoard: async (_url, view, _steps, _format, _browser, withThumb = true) => {
      withThumbCalls.push(withThumb);
      const img = makeVp8(view.width, view.height);
      return {
        errors: [],
        findings: [],
        bytes: img,
        thumbnail: withThumb ? img : undefined,
        boardThumbnail: withThumb ? img : undefined,
      };
    },
  });
  try {
    // Non-default viewport width skips thumb generation.
    await code.call('capture', { file, boardId: 'welcome', width: 390 });
    // Non-empty steps (via state) on default viewport also skips thumb generation.
    await code.call('capture', { file, boardId: 'welcome', state: 'hover' });
    expect(withThumbCalls).toEqual([false, false]);
    expect(await exists(join(dir, '.cache/thumb.webp'))).toBe(false);
    expect(await exists(join(dir, '.cache/board-welcome.webp'))).toBe(false);

    // Seed an aged capture (>24h), a recent capture (<24h), and an aged capture for another board.
    const aged = join(dir, '.cache/capture-welcome-800x600.png');
    const recent = join(dir, '.cache/capture-welcome-390x640.png');
    const otherBoard = join(dir, '.cache/capture-other-800x600.png');
    await writeFile(aged, 'old');
    await writeFile(recent, 'recent');
    await writeFile(otherBoard, 'other');
    const oldTime = new Date(Date.now() - 25 * 3600_000);
    await utimes(aged, oldTime, oldTime);
    await utimes(otherBoard, oldTime, oldTime);

    // Default capture requests thumbs and prunes aged capture-<board>-* files.
    await code.call('capture', { file, boardId: 'welcome' });
    expect(withThumbCalls).toEqual([false, false, true]);
    expect(await exists(aged)).toBe(false);
    expect(await exists(recent)).toBe(true);
    expect(await exists(otherBoard)).toBe(true);
    expect(await exists(join(dir, '.cache/thumb.webp'))).toBe(true);
    expect(await exists(join(dir, '.cache/board-welcome.webp'))).toBe(true);
    expect(await exists(join(dir, '.cache/capture-welcome-960x640.png'))).toBe(true);
  } finally {
    await code.close();
  }

  // Worker-level verify: reviewBoard(..., withThumb = false) returns bytes without taking thumbnail screenshots.
  const server = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html data-chort-ready="true"><body><div id="root" style="height:1600px">Tall</div></body></html>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const url = new URL('http://127.0.0.1:' + (server.address() as AddressInfo).port);
    const res = await reviewBoard(url, { width: 320, height: 240 }, [], 'png', undefined, false);
    expect(res.bytes?.byteLength).toBeGreaterThan(0);
    expect(res.thumbnail).toBeUndefined();
    expect(res.boardThumbnail).toBeUndefined();
  } finally {
    await new Promise<void>(r => server.close(() => r()));
  }
}, 30000);

async function freePort() {
  const socket = createNetServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

const PNG_1X1 = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251, 3, 253, 167, 163, 187, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);

it('seeds safe Draft preview thumbnails on new Astro and React handoffs before open or trust', async () => {
  const port = await freePort();
  const app = await createApplication({ workspace: root, dev: false, port });
  try {
    const canvas = (await app.files.create('Marketing')).file;
    const entry = await app.open.get(canvas);
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', {
      name: 'insertNodes',
      args: {
        parent: 'p1',
        nodes: [
          { type: 'frame', name: 'Landing', styles: [['width', '1280px'], ['height', '800px'], ['background-color', '#112233']], children: [{ type: 'text', name: 'Title', styles: [['color', '#ffffff']], text: 'Overprint' }] },
          { type: 'frame', name: 'Pricing', styles: [['width', '1280px'], ['height', '800px'], ['background-color', '#223344']], children: [{ type: 'text', name: 'Heading', styles: [['color', '#ffffff']], text: 'Plans' }] },
        ],
      },
    });
    const nodes = Object.values(entry.store.snapshot().nodes);
    const landing = nodes.find(n => n.name === 'Landing')!;
    const pricing = nodes.find(n => n.name === 'Pricing')!;

    // New Astro project: preview must not write; promote seeds thumbnail while remaining untrusted and unopened.
    const astroPlan = (await app.api('code/promote-preview', { sourceFile: canvas, nodeIds: [landing.id], framework: 'astro', name: 'Overprint Astro' })).body as { id: string };
    const astro = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [landing.id], framework: 'astro', name: 'Overprint Astro', expect: astroPlan.id })).body as { file: string; items: { id: string }[] };
    const astroInfo = await app.files.info(astro.file);
    expect(astroInfo.thumb).toBe(`/api/thumb?file=${encodeURIComponent(astro.file)}`);
    const astroRes = await fetch(`http://127.0.0.1:${port}${astroInfo.thumb}`);
    expect(astroRes.status).toBe(200);
    expect(astroRes.headers.get('content-type')).toBe('image/webp');
    const astroDims = webpSize(Buffer.from(await astroRes.arrayBuffer()));
    expect(astroDims).toEqual({ width: 480, height: 300 });
    const astroBoardRes = await fetch(`http://127.0.0.1:${port}/api/thumb?file=${encodeURIComponent(astro.file)}&board=${encodeURIComponent(astro.items[0].id)}`);
    expect(astroBoardRes.status).toBe(200);
    const astroOpen = (await app.api('code/open', { file: astro.file })).body as { trusted: boolean; thumb: string | null; boardThumbs: Record<string, string> };
    expect(astroOpen.trusted).toBe(false);
    expect(astroOpen.thumb).toBe(astroInfo.thumb);
    expect(astroOpen.boardThumbs[astro.items[0].id]).toContain('/api/thumb?');
    await expect(app.api('code/start', { file: astro.file })).rejects.toThrow(/Trust/i);

    // New MCP React project (untrusted) and multi-board React project (never opened) both get immediate thumbnails.
    const mcpReact = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [landing.id], framework: 'react', name: 'MCP React', fromMcp: true })).body as { file: string };
    expect((await app.files.info(mcpReact.file)).thumb).toBe(`/api/thumb?file=${encodeURIComponent(mcpReact.file)}`);
    expect((await app.api('code/open', { file: mcpReact.file })).body).toMatchObject({ trusted: false, thumb: `/api/thumb?file=${encodeURIComponent(mcpReact.file)}` });

    const multiReact = (await app.api('code/promote', { sourceFile: canvas, nodeIds: [landing.id, pricing.id], name: 'Multi React' })).body as { file: string; items: { id: string }[] };
    expect((await app.files.info(multiReact.file)).thumb).toBe(`/api/thumb?file=${encodeURIComponent(multiReact.file)}`);
    for (const item of multiReact.items) {
      expect(await exists(join(root, multiReact.file, '.cache', `board-${item.id}.webp`))).toBe(true);
    }
  } finally {
    await app.close();
  }
}, 30000);

it('prefers and refreshes real Code thumbnails after trusting a Draft-seeded project without executing before trust', async () => {
  const events = createEvents();
  const state = createWorkspaceState(root);
  await state.load();
  const files = createFiles({ root, events, state });
  const open = createOpenDocuments({ files, state, events });
  const assets = createAssets({ root });

  const canvas = (await files.create('Studio')).file;
  const entry = await open.get(canvas);
  await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', {
    name: 'insertNodes',
    args: {
      parent: 'p1',
      nodes: [
        { type: 'frame', name: 'Hero', styles: [['width', '960px'], ['height', '600px']] },
        { type: 'frame', name: 'About', styles: [['width', '960px'], ['height', '600px']] },
      ],
    },
  });
  const nodes = Object.values(entry.store.snapshot().nodes);
  const hero = nodes.find(n => n.name === 'Hero')!;
  const about = nodes.find(n => n.name === 'About')!;

  const draftPreview = makeVp8(480, 300);
  const realThumb = makeVp8(960, 600);
  const realBoardThumb = makeVp8X(960, 1200);
  let runtimeStarts = 0;
  let running = false;
  let reviewedDone!: () => void;
  const reviewed = new Promise<void>(r => { reviewedDone = r; });
  const reviewCalls: string[] = [];

  const code = createCode({
    files,
    state,
    open: () => open,
    assets,
    template: join(process.cwd(), 'templates/code'),
    parents: ['http://127.0.0.1:4117'],
    captureDoc: async () => ({ bytes: PNG_1X1, mime: 'image/png', width: 960, height: 600, thumbnail: draftPreview }),
    runtime: {
      start: async () => { runtimeStarts++; running = true; return { origin: 'http://127.0.0.1:9', bundle: 'stub' }; },
      status: () => ({ revision: 1, running, origin: running ? 'http://127.0.0.1:9' : null, error: null }),
      origins: () => running ? ['http://127.0.0.1:9'] : [],
      forget: async () => { running = false; },
      stop: async () => { running = false; },
      close: async () => [],
    },
    reviewBoard: async url => {
      reviewCalls.push(url.pathname);
      setTimeout(reviewedDone, 10);
      return { errors: [], findings: [], bytes: realThumb, thumbnail: realThumb, boardThumbnail: realBoardThumb };
    },
    thumbDelay: 5,
  });

  try {
    const promoted = await code.call('promote', { sourceFile: canvas, nodeIds: [hero.id], framework: 'astro', name: 'Studio Astro' }) as { file: string; items: { id: string }[] };
    const dir = join(root, promoted.file);

    // Before trust: seeded Draft preview exists, no runtime execution, no reviewBoard calls.
    expect(runtimeStarts).toBe(0);
    expect(reviewCalls).toEqual([]);
    expect((await files.info(promoted.file)).thumb).toBe(`/api/thumb?file=${encodeURIComponent(promoted.file)}`);
    expect(webpSize(await readFile(join(dir, '.cache/thumb.webp')))).toEqual({ width: 480, height: 300 });
    expect(webpSize(await readFile(join(dir, `.cache/board-${promoted.items[0].id}.webp`)))).toEqual({ width: 480, height: 300 });

    // Trust + start refreshes with the real Code thumbnails.
    await code.call('trust', { file: promoted.file, astro: true });
    await code.call('start', { file: promoted.file });
    await reviewed;
    await new Promise(r => setTimeout(r, 20));

    expect(runtimeStarts).toBeGreaterThan(0);
    expect(reviewCalls).toEqual([`/__board/${promoted.items[0].id}`]);
    expect(webpSize(await readFile(join(dir, '.cache/thumb.webp')))).toEqual({ width: 960, height: 600 });
    expect(webpSize(await readFile(join(dir, `.cache/board-${promoted.items[0].id}.webp`)))).toEqual({ width: 960, height: 1200 });

    // Adding a second Draft page into the existing trusted project must not overwrite the real Code primary thumbnail.
    await code.call('promote', { sourceFile: canvas, nodeIds: [about.id], target: { file: promoted.file, mode: 'board' } });
    expect(webpSize(await readFile(join(dir, '.cache/thumb.webp')))).toEqual({ width: 960, height: 600 });
  } finally {
    await code.close();
    await open.close();
  }
});
