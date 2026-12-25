import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import { findFfmpeg } from '../src/core/export.ts';
import { importHtml } from '../src/core/import.ts';
import { createAssets } from '../src/core/assets.ts';
import { buildBatchHandoff, buildHandoff } from '../src/core/handoff.ts';
import { webpSize } from '../src/core/code/webp.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import type { Doc } from '../src/shared/types.ts';

const ffmpeg = await findFfmpeg();
const human = { kind: 'human' as const, id: 'local', name: 'You' };

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  return port;
}

function makeMp4(out: string, args: string[]) {
  const res = spawnSync(ffmpeg!, ['-y', ...args, '-movflags', '+faststart', out], { encoding: 'utf8' });
  if (res.status !== 0) throw Error(`ffmpeg failed: ${res.stderr}`);
}

function pixelAt(bytes: Uint8Array, x: number, y: number): number[] {
  const png = PNG.sync.read(Buffer.from(bytes));
  const i = (y * png.width + x) * 4;
  return [...png.data.subarray(i, i + 4)];
}

it.skipIf(!ffmpeg)('9-3: paints an offscreen video on the very first 1x PNG export in a fresh app, and reports unpaintable videos as missingMedia', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-qa-export-9-3-')));
  const greenMp4 = join(root, 'green.mp4');
  const audioMp4 = join(root, 'audio.mp4');
  const corruptMp4 = join(root, 'corrupt.mp4');
  makeMp4(greenMp4, ['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=160x120:d=1:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  makeMp4(audioMp4, ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'aac']);
  await writeFile(corruptMp4, Uint8Array.from([0, 0, 0, 20, ...Buffer.from('ftypisom'), 0, 0, 2, 0, 0, 0, 0, 0, 1, 2, 3, 4]));

  const app = await createApplication({ workspace: root, port: await freePort(), dev: false });
  try {
    const file = ((await app.api('files.create', { name: 'Video First Export' })).body as { file: string }).file;
    const entry = await app.open.get(file);
    const pageId = Object.keys(entry.store.snapshot().pages)[0];
    const [offBoard] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: '09 Media', styles: [['position', 'absolute'], ['left', '2000px'], ['top', '420px'], ['width', '400px'], ['height', '300px'], ['background-color', '#111111']] }] },
    })).created;
    await app.registry.call('write_html', {
      fileId: file,
      targetNodeId: offBoard,
      html: `<video layer-name="Clip" src="${greenMp4}" loop muted autoplay style="position:absolute;left:40px;top:40px;width:160px;height:120px;object-fit:cover"></video>`,
    }, 'Codex');

    // First export ever in this fresh app — must paint the green frame without a warm-up capture.
    const first = await app.workers.capture(file, offBoard, 'png', 1, { transparent: true });
    expect(first.missingMedia).toBeUndefined();
    const [r, g, b, a] = pixelAt(first.bytes, 120, 100);
    expect([a, g > 200, r < 100, b < 50]).toEqual([255, true, true, true]);

    // Tall board at origin with video below the 600px viewport fold.
    const [tallBoard] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: 'Tall Media', styles: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['width', '400px'], ['height', '3400px'], ['background-color', '#111111']] }] },
    })).created;
    await app.registry.call('write_html', {
      fileId: file,
      targetNodeId: tallBoard,
      html: `<video layer-name="DeepClip" src="${greenMp4}" style="position:absolute;left:40px;top:3000px;width:160px;height:120px;object-fit:cover"></video>`,
    }, 'Codex');
    const tallShot = await app.workers.capture(file, tallBoard, 'png', 1, { transparent: true });
    expect(tallShot.missingMedia).toBeUndefined();
    const [tr, tg, tb] = pixelAt(tallShot.bytes, 120, 3060);
    expect([tg > 200, tr < 100, tb < 50]).toEqual([true, true, true]);

    // Unpaintable videos (audio-only MP4 with readyState 4 + corrupt MP4) must report missingMedia.
    const [brokenBoard] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: 'Broken Media', styles: [['position', 'absolute'], ['left', '2600px'], ['top', '420px'], ['width', '400px'], ['height', '300px'], ['background-color', '#111111']] }] },
    })).created;
    await app.registry.call('write_html', {
      fileId: file,
      targetNodeId: brokenBoard,
      html: `<video layer-name="AudioOnly" src="${audioMp4}" style="position:absolute;left:20px;top:20px;width:120px;height:100px"></video><video layer-name="Corrupt" src="${corruptMp4}" style="position:absolute;left:160px;top:20px;width:120px;height:100px"></video>`,
    }, 'Codex');
    const nodes = Object.values(entry.store.snapshot().nodes);
    const audioId = nodes.find(n => n.name === 'AudioOnly')!.id;
    const corruptId = nodes.find(n => n.name === 'Corrupt')!.id;
    const brokenShot = await app.workers.capture(file, brokenBoard, 'png', 1, { transparent: true });
    expect(brokenShot.missingMedia?.sort()).toEqual([audioId, corruptId].sort());
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

describeShared();
function describeShared() {
  let root: string, app: Awaited<ReturnType<typeof createApplication>>, file: string, pageId: string;
  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'chort-qa-export-')));
    app = await createApplication({ workspace: root, port: await freePort(), dev: false });
    file = ((await app.api('files.create', { name: 'Export QA' })).body as { file: string }).file;
    const entry = await app.open.get(file);
    pageId = Object.keys(entry.store.snapshot().pages)[0];
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    if (root) await rm(root, { recursive: true, force: true });
  });

  it.skipIf(!ffmpeg)('9-10: write_html does not warn asset unresolved when workspace media is ingested', async () => {
    const mp4Path = join(root, 'workspace-clip.mp4');
    makeMp4(mp4Path, ['-f', 'lavfi', '-i', 'color=c=0x00ff00:s=80x60:d=1:r=30', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
    const pngPath = join(root, 'workspace-img.png');
    const img = new PNG({ width: 8, height: 8 });
    img.data.fill(255);
    await writeFile(pngPath, PNG.sync.write(img));

    const entry = await app.open.get(file);
    const [board] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: 'Media Import', styles: [['width', '300px'], ['height', '200px'], ['background-color', '#111111']] }] },
    })).created;
    const res = await app.registry.call('write_html', {
      fileId: file,
      targetNodeId: board,
      html: `<video layer-name="Clip" src="${mp4Path}" loop muted autoplay style="width:80px;height:60px"></video><img layer-name="Pic" src="${pngPath}" style="width:8px;height:8px">`,
    }, 'Codex');
    const payload = JSON.parse(res.text.split('\n').slice(1).join('\n')) as { warnings?: string[] };
    expect(payload.warnings ?? []).not.toEqual(expect.arrayContaining([expect.stringMatching(/^asset unresolved:/)]));

    // Lenient importHtml should emit only the specific unavailability warning, not a duplicate asset unresolved warning.
    const doc = entry.store.snapshot() as Doc;
    const assets = createAssets({ root, fetch: (async () => { throw Error('offline'); }) as typeof fetch });
    const lenient = await importHtml(
      doc,
      '<video layer-name="Bad" src="https://example.invalid/clip.mp4" style="width:80px;height:60px"></video>',
      { parent: board, mode: 'insert-children' },
      { normalize: app.workers.get(file)!.normalize, assets, fileDir: app.files.path(file), lenient: true },
    );
    expect(lenient.warnings.some(w => w.startsWith('asset unresolved:'))).toBe(false);
    expect(lenient.warnings.some(w => w.startsWith('video unavailable: Bad'))).toBe(true);
  }, 30_000);

  it('9-11: unclipped user exports include painted spill at negative coordinates while keeping clipped, non-spilling and reference captures at board size', async () => {
    const entry = await app.open.get(file);
    const spillingChildren = [
      {
        type: 'frame' as const,
        name: 'Shadow Card',
        styles: [['position', 'absolute'], ['left', '260px'], ['top', '180px'], ['width', '120px'], ['height', '100px'], ['background-color', '#ef4444'], ['box-shadow', '24px 28px 36px 8px rgba(239, 68, 68, 0.9)']] as [string, string][],
      },
      {
        type: 'frame' as const,
        name: 'Blur Orb',
        styles: [['position', 'absolute'], ['left', '-20px'], ['top', '-15px'], ['width', '80px'], ['height', '80px'], ['border-radius', '9999px'], ['background-color', '#22d3ee'], ['filter', 'blur(18px)']] as [string, string][],
      },
      {
        type: 'frame' as const,
        name: 'Right Badge',
        styles: [['position', 'absolute'], ['left', '370px'], ['top', '20px'], ['width', '70px'], ['height', '32px'], ['background-color', '#facc15']] as [string, string][],
      },
    ];
    await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: {
        parent: pageId,
        nodes: [
          { type: 'frame', name: 'Neg Unclipped', styles: [['position', 'absolute'], ['left', '-500px'], ['top', '-400px'], ['width', '400px'], ['height', '300px'], ['overflow', 'visible'], ['background-color', '#18181b']], children: spillingChildren },
          { type: 'frame', name: 'Neg Clipped', styles: [['position', 'absolute'], ['left', '-500px'], ['top', '100px'], ['width', '400px'], ['height', '300px'], ['overflow', 'hidden'], ['background-color', '#18181b']], children: spillingChildren },
          { type: 'frame', name: 'Quiet Unclipped', styles: [['position', 'absolute'], ['left', '-500px'], ['top', '600px'], ['width', '400px'], ['height', '300px'], ['overflow', 'visible'], ['background-color', '#18181b']], children: [
            { type: 'frame', name: 'Ghost', styles: [['position', 'absolute'], ['left', '420px'], ['top', '20px'], ['width', '60px'], ['height', '40px'], ['background-color', 'transparent']] },
          ] },
        ],
      },
    });
    const byName = (name: string) => Object.values(entry.store.snapshot().nodes).find(n => n.name === name)!.id;
    const unclipped = byName('Neg Unclipped'), clipped = byName('Neg Clipped'), quiet = byName('Quiet Unclipped');

    // UI Export API (PNG, WebP, JPG, PDF) on unclipped negative-coord board grows by real painted spill.
    const pngBytes = (await app.api('export', { file, nodeId: unclipped, format: 'png', scale: 1 })).body as Uint8Array;
    const png = PNG.sync.read(Buffer.from(pngBytes));
    expect(png.width).toBeGreaterThan(440);
    expect(png.height).toBeGreaterThan(330);
    // Transparent spill corners outside painted area.
    expect(pixelAt(pngBytes, png.width - 2, 2)[3]).toBe(0);
    expect(pixelAt(pngBytes, 2, png.height - 2)[3]).toBe(0);

    const webpBytes = (await app.api('export', { file, nodeId: unclipped, format: 'webp', scale: 1 })).body as Uint8Array;
    expect(webpSize(Buffer.from(webpBytes))).toEqual({ width: png.width, height: png.height });

    // MCP export tool matches UI export for PNG, JPG, WebP and PDF.
    const mcpExport = await app.registry.call('export', {
      fileId: file,
      nodes: { [unclipped]: [{ format: 'png', scale: '1x' }, { format: 'jpg', scale: '1x' }, { format: 'webp', scale: '1x' }, { format: 'pdf', scale: '1x' }] },
    }, 'Codex');
    const items = JSON.parse(mcpExport.text.split('\n').slice(1).join('\n')) as { mime: string; path: string }[];
    const mcpPng = PNG.sync.read(await readFile(items.find(i => i.mime === 'image/png')!.path));
    expect([mcpPng.width, mcpPng.height]).toEqual([png.width, png.height]);
    const mcpWebp = webpSize(await readFile(items.find(i => i.mime === 'image/webp')!.path));
    expect(mcpWebp).toEqual({ width: png.width, height: png.height });

    // JPG spill corners are white (decoded via headless browser or jpeg check) and dimensions match.
    const jpgPath = items.find(i => i.mime === 'image/jpeg')!.path;
    const jpgB64 = (await readFile(jpgPath)).toString('base64');
    const pdfPath = items.find(i => i.mime === 'application/pdf')!.path;
    const pdfInfo = spawnSync('pdfinfo', [pdfPath], { encoding: 'utf8' });
    if (pdfInfo.status === 0) {
      const m = /Page size:\s*([\d.]+)\s*x\s*([\d.]+)\s*pts/.exec(pdfInfo.stdout);
      expect(m).toBeTruthy();
      expect(Math.abs(Number(m![1]) / 0.75 - png.width)).toBeLessThanOrEqual(2);
      expect(Math.abs(Number(m![2]) / 0.75 - png.height)).toBeLessThanOrEqual(2);
    }
    const browser = await launchBrowser();
    try {
      const p = await browser.newPage();
      const jpgCheck = await p.evaluate(async b64 => {
        const img = new Image();
        img.src = `data:image/jpeg;base64,${b64}`;
        await img.decode();
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const ctx = c.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const corner = [...ctx.getImageData(c.width - 2, 2, 1, 1).data];
        return { width: c.width, height: c.height, corner };
      }, jpgB64);
      expect([jpgCheck.width, jpgCheck.height]).toEqual([png.width, png.height]);
      expect(jpgCheck.corner.slice(0, 3).every(v => v >= 250)).toBe(true);
    } finally { await browser.close(); }

    // Clipped board and unclipped board with no visible spill stay strictly at 400x300.
    const clippedPng = PNG.sync.read(Buffer.from((await app.api('export', { file, nodeId: clipped, format: 'png', scale: 1 })).body as Uint8Array));
    expect([clippedPng.width, clippedPng.height]).toEqual([400, 300]);
    const quietPng = PNG.sync.read(Buffer.from((await app.api('export', { file, nodeId: quiet, format: 'png', scale: 1 })).body as Uint8Array));
    expect([quietPng.width, quietPng.height]).toEqual([400, 300]);

    // Non-export captures (get_screenshot, export_handoff) stay at exact board size even when unclipped.
    const shotRes = await app.registry.call('get_screenshot', { fileId: file, nodeId: unclipped, format: 'png', scale: 1 }, 'Codex');
    const shotImg = shotRes.images?.[0];
    expect(shotImg).toBeTruthy();
    const shotPng = PNG.sync.read(Buffer.from(shotImg!.data, 'base64'));
    expect([shotPng.width, shotPng.height]).toEqual([400, 300]);

    const handoffRes = await app.registry.call('export_handoff', { fileId: file, nodeId: unclipped }, 'Codex');
    const handoffDir = (JSON.parse(handoffRes.text.split('\n').slice(1).join('\n')) as { path: string }).path;
    const handoffShot = PNG.sync.read(await readFile(join(handoffDir, 'screenshot.png')));
    expect([handoffShot.width, handoffShot.height]).toEqual([400, 300]);
  }, 60_000);

  it('9-7: standalone HTML exports shaders as still embedded images with a note, no scripts/canvas/names, and neutral title', async () => {
    const entry = await app.open.get(file);
    const [shaderBoard] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: {
        parent: pageId,
        nodes: [{
          type: 'frame',
          name: 'Confidential Board 9-7',
          styles: [['position', 'absolute'], ['left', '1200px'], ['top', '0px'], ['width', '320px'], ['height', '200px'], ['border-radius', '12px'], ['overflow', 'hidden'], ['display', 'flex'], ['align-items', 'center'], ['justify-content', 'center']],
          shader: { kind: 'aurora', colors: ['#070B16', '#2CE6B8', '#5B8CFF'], speed: 0.5, scale: 1 },
          children: [{ type: 'text', name: 'Confidential Layer Name', styles: [['color', '#ffffff'], ['font-size', '20px']], text: 'Visible Copy' }],
        }],
      },
    })).created;

    const res = await app.registry.call('export', { fileId: file, htmlBoard: shaderBoard }, 'Codex');
    const payload = JSON.parse(res.text.split('\n').slice(1).join('\n')) as { path: string; note?: string; warning?: string };
    expect(payload.note).toMatch(/still/i);
    expect(payload.warning).toMatch(/still/i);
    const html = await readFile(payload.path, 'utf8');
    expect(html).toContain('<title>Draft board</title>');
    expect(html).toContain('data:image/png;base64,');
    expect(html).not.toMatch(/<script\b|<canvas\b/i);
    expect(html).not.toContain('Confidential Board 9-7');
    expect(html).not.toContain('Confidential Layer Name');
    expect(html).toContain('Visible Copy');
  }, 30_000);

  it('8-7: seeds full-board webp previews for tall Draft boards within a sensible cap', async () => {
    const entry = await app.open.get(file);
    const [tall, ultraTall] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: {
        parent: pageId,
        nodes: [
          { type: 'frame', name: 'Tall 2400', styles: [['position', 'absolute'], ['left', '0px'], ['top', '1200px'], ['width', '1280px'], ['height', '2400px'], ['background-color', '#1d4ed8']] },
          { type: 'frame', name: 'Tall 6000', styles: [['position', 'absolute'], ['left', '1400px'], ['top', '1200px'], ['width', '1280px'], ['height', '6000px'], ['background-color', '#047857']] },
        ],
      },
    })).created;

    const promoted = (await app.api('code/promote', { sourceFile: file, nodeIds: [tall, ultraTall], framework: 'react', name: 'Tall Seed QA', fromMcp: true })).body as { file: string; items: { id: string }[] };
    const cardDims = webpSize(await readFile(join(root, promoted.file, '.cache', 'thumb.webp')));
    const tallDims = webpSize(await readFile(join(root, promoted.file, '.cache', `board-${promoted.items[0].id}.webp`)));
    const ultraDims = webpSize(await readFile(join(root, promoted.file, '.cache', `board-${promoted.items[1].id}.webp`)));
    expect(cardDims).toEqual({ width: 480, height: 300 });
    expect(tallDims).toEqual({ width: 1280, height: 2400 });
    expect(ultraDims).toEqual({ width: 512, height: 2400 });
  }, 45_000);

  it('handoff uses American "color" spelling in generated HANDOFF.md', async () => {
    const entry = await app.open.get(file);
    const [board] = (await entry.store.commit(human, crypto.randomUUID(), {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: 'Spelling', styles: [['width', '200px'], ['height', '100px']] }] },
    })).created;
    const doc = entry.store.snapshot() as Doc;
    const single = await buildHandoff({ doc, nodeId: board, file: 'QA', fileId: file, rev: 1, jsx: '<div />', exportedAt: '2026-12-24T00:00:00Z', screenshot: 'skipped', readAsset: async () => undefined });
    const batch = await buildBatchHandoff({ doc, boards: [{ nodeId: board, jsx: '<div />', screenshot: 'skipped' }], file: 'QA', fileId: file, rev: 1, exportedAt: '2026-12-24T00:00:00Z', readAsset: async () => undefined });
    for (const md of [single.files['HANDOFF.md'] as string, batch.files['HANDOFF.md'] as string]) {
      expect(md).toContain('color');
      expect(md).not.toMatch(/\bcolour\b/i);
    }
  });
}
