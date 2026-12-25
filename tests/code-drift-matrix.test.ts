import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import type { CodeMethods, ReviewResult } from '../src/shared/code.ts';
import { comparePort, diffBoardPng } from '../src/core/code/drift.ts';
import { crop } from '../src/core/code/impact.ts';
import { stitchMatrix } from '../src/core/worker/code-board.ts';
import { createServer, type AddressInfo } from 'node:net';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const runCli = promisify(execFile);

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

it('blocks at 15% and leaves smaller differences advisory', () => {
  const base = Buffer.from(png(1000, 100));
  for (const [width, diffPct, heuristic] of [[149, 14.9, true], [150, 15, false]] as const) {
    const result: ReviewResult = { errors: [], findings: [] };
    comparePort(result, { file: 'Draft.chort', rev: 1, nodeId: 'n1' }, base, png(1000, 100, { x: 0, y: 0, width, height: 100 }));
    expect(result.portDrift?.diffPct).toBe(diffPct);
    expect(result.findings[0].heuristic).toBe(heuristic);
  }
});

it('keeps a changed pixel in wide, sparse crops even when the percentage rounds to zero', () => {
  const reference = Buffer.from(png(1000, 500));
  const src = PNG.sync.read(reference);
  for (const pixel of [src.width - 1, (src.height - 1) * src.width]) src.data.fill(0, pixel * 4, pixel * 4 + 3);
  const actual = PNG.sync.write(src);
  const diff = diffBoardPng(reference, actual);
  expect(diff).toMatchObject({ diffPixels: 2, diffPct: 0 });
  expect(crop(actual, diff.worstRegion!, diff.firstChangedX)).not.toBe(crop(reference, diff.worstRegion!, diff.firstChangedX));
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
    expect(report.boards[0].portDrift).toMatchObject({ diffPct: 25, worstRegion: { x: 0, y: 0, width: 480, height: 320 } });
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

it('retains port evidence after completion, scopes acceptance to both images, and replays declared states in a final check', async () => {
  const { file } = (await app.api('code/create', { name: 'Finish' })).body as { file: string };
  const dir = join(root, file), packet = join(dir, '.chort-port/port');
  const manifest = JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8'));
  manifest.boards[0].origin = { file: 'Source.chort', nodeId: 'n1', rev: 1, portId: 'port', seeded: true };
  await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest));
  await mkdir(packet, { recursive: true });
  await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({ files: ['motion.ts'], compilerOptions: { skipLibCheck: true } }));
  await mkdir(join(dir, 'node_modules/oxlint/bin'), { recursive: true });
  await writeFile(join(dir, 'node_modules/oxlint/bin/oxlint'), '');
  let changeDuringRender = false;
  let fillWidth = 960;
  const renders: string[] = [];
  const ref = join(packet, 'screenshot.png');
  await writeFile(ref, png(960, 640));
  await app.api('code/trust', { file });
  const { createCode } = await import('../src/core/code/service.ts');
  const service = createCode({
    files: app.files, state: app.state, open: () => app.open, assets: app.assets, template: join(process.cwd(), 'templates/code'), parents: [],
    runtime: { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true }), close: async () => {} } as never,
    reviewBoard: async (url, view, steps, format) => {
      renders.push(url.pathname + '@' + view.width);
      if (changeDuringRender) {
        changeDuringRender = false;
        await writeFile(join(dir, 'motion.ts'), 'export const changed = true;');
      }
      if (url.pathname === '/__element/cta' && format) {
        expect(url.searchParams.get('reference')).toBe('1');
        expect(view).toEqual({ width: 140, height: 44 });
      }
      return {
        errors: steps.length ? ['broken hover'] : [], findings: [], thumbnail: undefined, boardThumbnail: undefined,
        bytes: format ? png(view.width, view.height, { x: 0, y: 0, width: fillWidth, height: 640 }) : undefined,
      };
    },
  });
  try {
    await expect(runCli(process.execPath, [join(process.cwd(), 'bin/chort.mjs'), 'code', 'origin', 'welcome', '--accept-drift', '', '--note', 'empty', '--file', file], { env: { ...process.env, CHORT_PORT: String(app.port) } })).rejects.toThrow();
    expect(JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8')).boards[0].origin.seeded).toBe(true);
    // A bare origin command used to mark the board ported; now it only reads and fails loudly while it is Starter code.
    await expect(runCli(process.execPath, [join(process.cwd(), 'bin/chort.mjs'), 'code', 'origin', 'welcome', '--file', file], { env: { ...process.env, CHORT_PORT: String(app.port) } })).rejects.toThrow(/still Starter code[\s\S]*--done/);
    expect(JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8')).boards[0].origin.seeded).toBe(true);
    await expect(runCli(process.execPath, [join(process.cwd(), 'bin/chort.mjs'), 'code', 'origin', 'welcome', '--request', '0', '--file', file], { env: { ...process.env, CHORT_PORT: String(app.port) } })).rejects.toThrow(/--review token/);
    await service.call('origin', { file, id: 'welcome', action: 'clear-seeded' });
    const check = async (args = {}) => service.call('check', { file, ...args }) as Promise<CodeMethods['code/check']['result']>;
    const initial = await check();
    expect(initial).toMatchObject({ ok: false, scope: 'quick', boards: [{ portDrift: { diffPct: 100 } }] });
    const accept = { fingerprint: initial.boards[0].portDrift!.fingerprint, reason: 'Approved new surface' };
    const request = { file, id: 'welcome', rev: initial.rev, fingerprint: accept.fingerprint };
    fillWidth = 96;
    await expect(service.call('origin', { ...request, action: 'accept-drift', accept })).rejects.toThrow(/run checks again/i);
    await expect(service.call('drift', request)).rejects.toThrow(/run checks again/i);
    const small = await check();
    expect(small).toMatchObject({ ok: true, boards: [{ portDrift: { diffPct: 10 } }] });
    expect(JSON.stringify(small)).not.toContain('data:image');
    const advisory = { ...request, fingerprint: small.boards[0].portDrift!.fingerprint };
    renders.length = 0;
    const detail = await service.call('drift', advisory) as CodeMethods['code/drift']['result'];
    const decode = (data: string) => PNG.sync.read(Buffer.from(data.split(',')[1], 'base64'));
    expect(decode(detail.draft)).toMatchObject({ width: 960, height: 640 });
    expect(decode(detail.implementation).data[0]).toBe(0);
    expect(decode(detail.draftCrop)).toMatchObject({ width: 120, height: 360 });
    expect(decode(detail.draftCrop).data[0]).toBe(255);
    expect(decode(detail.implementationCrop).data[0]).toBe(0);
    const acceptSmall = { fingerprint: advisory.fingerprint, reason: 'Intentional inset' };
    await expect(service.call('origin', { ...advisory, action: 'accept-drift', accept: { ...acceptSmall, reason: '   ' } })).rejects.toThrow();
    await service.call('origin', { ...advisory, action: 'accept-drift', accept: acceptSmall });
    expect(renders).toEqual(['/__board/welcome@960', '/__board/welcome@960']);
    expect(await check()).toMatchObject({ ok: true, boards: [{ portDrift: { accepted: acceptSmall.reason } }] });
    fillWidth = 960;
    const blocking = await check();
    expect(blocking.ok).toBe(false);
    await expect(service.call('drift', request)).rejects.toThrow(/run checks again/i);
    const current = { ...request, rev: blocking.rev };
    expect(await service.call('drift', current)).toMatchObject({ draftCrop: expect.stringMatching(/^data:image/), implementationCrop: expect.stringMatching(/^data:image/) });
    await expect(service.call('origin', { file, id: 'welcome', rev: initial.rev, action: 'accept-drift', accept })).rejects.toThrow(/run checks again/i);
    await service.call('origin', { file, id: 'welcome', action: 'accept-drift', accept });
    expect(await check()).toMatchObject({ ok: true, boards: [{ portDrift: { accepted: accept.reason } }] });
    fillWidth = 900;
    expect((await check()).ok).toBe(false);
    fillWidth = 960;
    const full = await check({ final: true });
    expect(full.ok).toBe(false);
    expect(full.boards[0].portDrift?.accepted).toBe(accept.reason);
    expect(full.boards[0]).toMatchObject({ skippedStates: [], runs: [
      { width: 960, height: 640, reference: true, errors: 0 },
      { width: 390, height: 640, errors: 0 },
      { width: 960, height: 640, state: 'hover', errors: 1 },
      { width: 390, height: 640, state: 'hover', errors: 1 },
    ] });
    expect(full.boards[0].runs.filter(run => run.reference)).toHaveLength(1);
    expect(initial.boards[0].skippedStates).toEqual(['hover']);
    expect(full.boards[0].errors).toEqual(['[hover 960x640] broken hover', '[hover 390x640] broken hover']);
    await expect(check({ final: true, width: 320 })).rejects.toThrow(/final/i);
    await writeFile(ref, png(960, 640, { x: 0, y: 0, width: 80, height: 80 }));
    await expect(service.call('origin', { file, id: 'welcome', rev: full.rev, action: 'accept-drift', accept })).rejects.toThrow(/run checks again/i);
    expect((await check()).ok).toBe(false);
    await writeFile(ref, 'no image');
    expect((await check()).boards[0].errors.join()).toMatch(/reference/i);
    await rm(ref);
    expect((await check()).ok).toBe(false);
    const item = { name: 'CTA', export: 'Cta', module: 'ui/cta.tsx', origin: { ...manifest.boards[0].origin, seeded: false }, states: { hover: [{ hover: 'button' }] } };
    manifest.boards = [];
    manifest.system = { elements: [{ ...item, id: 'cta' }], components: [{ ...item, id: 'bar', widths: [640, 390] }] };
    await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest));
    await mkdir(join(dir, 'ui'), { recursive: true }); await writeFile(join(dir, 'ui/cta.tsx'), 'export const Cta = () => null;');
    await writeFile(ref, png(140, 44));
    const system = await check({ final: true });
    expect(system).toMatchObject({
      elements: [{ elementId: 'cta', errors: ['[hover 960x320] broken hover'], portDrift: { diffPct: 100 } }],
      components: [{ componentId: 'bar', errors: ['[hover 640x320] broken hover', '[hover 390x320] broken hover'], portDrift: { diffPct: 100 } }],
    });
    expect(await service.call('capture', { file, boardId: 'cta', reference: true, inline: true })).toMatchObject({
      viewport: { width: 140, height: 44 }, steps: [], data: expect.any(String),
    });
    renders.length = 0;
    const element = { file, id: 'cta', rev: system.rev, fingerprint: system.elements![0].portDrift!.fingerprint };
    await service.call('drift', element);
    changeDuringRender = true;
    await expect(service.call('origin', { ...element, action: 'accept-drift', accept: { fingerprint: element.fingerprint, reason: 'Updated CTA' } })).rejects.toThrow(/run checks again/i);
    expect(renders).toEqual(['/__element/cta@140', '/__element/cta@140']);
    expect(JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8')).system.elements[0].origin.acceptedDrift).toBeUndefined();
    changeDuringRender = true;
    await expect(check()).rejects.toThrow('Project changed');
  } finally { await service.close(); }
}, 60000);
