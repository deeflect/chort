import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import { diffBoardPng } from '../src/core/code/drift.ts';
import { stitchMatrix } from '../src/core/worker/code-board.ts';
import { createServer, type AddressInfo } from 'node:net';

// Solid white PNG with an optional black rectangle.
function png(width: number, height: number, box?: { x: number; y: number; width: number; height: number }) {
  const img = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, dark = box && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = dark ? 0 : 255;
    img.data[i + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(img));
}

it('diffBoardPng reports 0% for identical, small drift and a tight worst region for heavy drift', () => {
  const base = png(100, 100);
  expect(diffBoardPng(base, png(100, 100))).toEqual({ diffPct: 0, diffPixels: 0 });
  const small = diffBoardPng(base, png(100, 100, { x: 10, y: 10, width: 10, height: 10 }));
  expect(small.diffPct).toBe(1);
  expect(small.diffPct).toBeLessThan(15);
  const heavy = diffBoardPng(base, png(100, 100, { x: 20, y: 30, width: 50, height: 40 }));
  expect(heavy.diffPct).toBe(20);
  expect(heavy.worstRegion).toEqual({ x: 20, y: 30, width: 50, height: 40 });
  // Size mismatch pads to the larger canvas, so the extra area counts as drift.
  expect(diffBoardPng(png(100, 50), png(100, 100)).worstRegion).toEqual({ x: 0, y: 50, width: 100, height: 50 });
});

it('stitchMatrix lays tiles in a labelled grid as PNG or WebP', async () => {
  const tiles = ['default', 'hover'].flatMap(state => [{ w: 120, h: 60 }, { w: 60, h: 60 }].map(v => ({ label: `${state} · ${v.w}`, bytes: png(v.w, v.h), width: v.w, height: v.h })));
  const sheet = await stitchMatrix(tiles, 'png');
  // padding 24*2 + columns 120+60 + gap 24; rows 2*(28 label + 60) + gap 24.
  expect(sheet).toMatchObject({ width: 252, height: 248 });
  const decoded = PNG.sync.read(Buffer.from(sheet.bytes));
  expect([decoded.width, decoded.height]).toEqual([252, 248]);
  const webp = await stitchMatrix(tiles.slice(0, 1), 'webp');
  expect(Buffer.from(webp.bytes).toString('ascii', 8, 12)).toBe('WEBP');
  expect(webp).toMatchObject({ width: 168, height: 136 });
}, 60000);

async function freeCodePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', () => r()));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}
let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-drift-test-')));
  app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

it('check gates seeded boards on port drift and capture matrix stitches states x widths', async () => {
  const { file } = (await app.api('code/create', { name: 'Drift' })).body as { file: string };
  const dir = join(root, file);
  const manifest = JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8'));
  manifest.boards[0].origin = { file: 'Source.chort', nodeId: 'n1', rev: 1, portId: 'welcome-port', seeded: true };
  await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest));
  await mkdir(join(dir, '.chort-port/welcome-port'), { recursive: true });
  await writeFile(join(dir, '.chort-port/welcome-port/screenshot.png'), png(960, 640));
  await app.api('code/trust', { file });

  const { createCode } = await import('../src/core/code/service.ts');
  const reviewed: { width: number; format?: string; audit?: boolean; steps: unknown[] }[] = [];
  const comments: unknown[] = [], selections: unknown[] = [];
  const service = createCode({
    files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: [],
    runtime: { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true, revision: 1 }), stop: async () => {}, forget: async () => {}, close: async () => {} } as never,
    reviewBoard: async (_url, view, steps, format, _browser, _thumb, _full, _edge, opts) => {
      reviewed.push({ width: view.width, format, audit: opts?.audit, steps });
      // Rendered board has a 480x320 block the Canvas reference lacks (25% of 960x640).
      return { errors: [], findings: [], bytes: format ? png(view.width, view.height, { x: 0, y: 0, width: 480, height: 320 }) : undefined, thumbnail: undefined, boardThumbnail: undefined };
    },
    emitComment: event => comments.push(event),
    emitSelection: event => selections.push(event),
  });
  try {
    const report = await service.call('check', { file }) as { ok: boolean; boards: { findings: { rule: string; detail: string; heuristic?: boolean }[]; portDrift?: unknown }[] };
    expect(report.ok).toBe(false);
    expect(report.boards[0].portDrift).toEqual({ diffPct: 25, worstRegion: { x: 0, y: 0, width: 480, height: 320 } });
    expect(report.boards[0].findings).toContainEqual({ rule: 'port-drift', detail: '25% pixels differ from Canvas reference (region 0,0 480x320)', heuristic: false });
    // Only the primary viewport pays for a screenshot, and it still runs the render audit.
    expect(reviewed.map(r => [r.width, r.format, r.audit])).toEqual([[960, 'png', true], [390, undefined, undefined]]);

    reviewed.length = 0;
    const shot = await service.call('capture', { file, boardId: 'welcome', matrix: true }) as { path: string; matrix: { states: string[]; viewports: { width: number }[] }; mime: string };
    expect(shot.matrix.states).toEqual(['default', 'hover']);
    expect(shot.matrix.viewports.map(v => v.width)).toEqual([960, 390]);
    expect(shot.path).toBe(join(dir, '.cache/capture-welcome-matrix.png'));
    expect(reviewed).toHaveLength(4);
    expect(reviewed.filter(r => r.steps.length).map(r => r.width).sort()).toEqual([390, 960]);
    const sheet = PNG.sync.read(await readFile(shot.path));
    expect([sheet.width, sheet.height]).toEqual([24 * 2 + 960 + 390 + 24, 24 * 2 + 2 * (28 + 640) + 24]);

    const clipped = await service.call('capture', { file, boardId: 'welcome', clip: { x: 10, y: 10, width: 100, height: 50 } }) as { path: string; clip: unknown };
    expect(clipped.clip).toEqual({ x: 10, y: 10, width: 100, height: 50 });
    expect(clipped.path).toContain('-clip.png');

    await service.call('selection', { file, boardId: 'welcome', source: 'boards/welcome.board.tsx:1:1', rect: { x: 1, y: 2, width: 3, height: 4 } });
    expect(selections).toMatchObject([{ file, boardId: 'welcome', source: 'boards/welcome.board.tsx:1:1', rect: { x: 1, y: 2, width: 3, height: 4 }, fileHash: expect.stringMatching(/^[\da-f]{64}$/) }]);
    await service.call('comment', { file, boardId: 'welcome', source: 'boards/welcome.board.tsx:1:1', text: 'Tighten' });
    expect(comments).toMatchObject([{ kind: 'comment', source: 'boards/welcome.board.tsx:1:1', fileHash: expect.stringMatching(/^[\da-f]{64}$/) }]);
  } finally { await service.close(); }
}, 60000);
