import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { createDepthModels, DEPTH_MODEL_ARTIFACTS } from '../src/core/depth.ts';
import { syncComponents } from '../src/core/doc/components.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { validate } from '../src/core/doc/validate.ts';
import { buildHandoff } from '../src/core/handoff.ts';
import { buildPortableRuntime } from '../src/core/shader-export.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { getJsx } from '../src/shared/jsx.ts';
import { defaultLayer, serializeShader } from '../src/shared/shader.ts';
import type { Actor, Doc, ShaderLayer } from '../src/shared/types.ts';

const actor: Actor = { kind: 'human', id: 'local', name: 'Test' };

function makeSphereDepthPng(size = 96): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / (size - 1)) * 2 - 1;
      const ny = (y / (size - 1)) * 2 - 1;
      const r2 = nx * nx + ny * ny;
      const z = r2 < 0.72 ? Math.sqrt(Math.max(0, 0.72 - r2)) / Math.sqrt(0.72) : 0;
      const byte = Math.round(z * 255);
      const i = (y * size + x) * 4;
      png.data[i] = byte;
      png.data[i + 1] = byte;
      png.data[i + 2] = byte;
      png.data[i + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

function makeSolidGrayPng(size = 96, val = 180): Buffer {
  const png = new PNG({ width: size, height: size });
  for (let i = 0; i < size * size * 4; i += 4) {
    png.data[i] = val;
    png.data[i + 1] = val;
    png.data[i + 2] = val;
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

describe('Phase 4: Local 2.5D depth model cache & doc schema', () => {
  it('downloads, validates WASM magic, caches idempotently, and refuses unknown or symlinked paths', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-depth-cache-'));
    try {
      let fetches = 0;
      const mockFetch: typeof fetch = async (input) => {
        fetches++;
        const url = String(input);
        const bytes = url.endsWith('.wasm')
          ? new Uint8Array([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00])
          : new TextEncoder().encode(`// mock ${url}`);
        return new Response(bytes, { status: 200, headers: { 'content-length': String(bytes.byteLength) } });
      };
      const models = createDepthModels({ cacheDir: dir, fetch: mockFetch, verifyHash: false, verifyPublicUrl: false });
      expect((await models.status()).ready).toBe(false);

      const first = await models.ensure();
      expect(first.ready).toBe(true);
      expect(fetches).toBe(DEPTH_MODEL_ARTIFACTS.length);

      // Second ensure hits local disk cache with zero network requests.
      const second = await models.ensure();
      expect(second.ready).toBe(true);
      expect(fetches).toBe(DEPTH_MODEL_ARTIFACTS.length);

      const resolved = await models.resolve('ort-wasm-simd-threaded.jsep.wasm');
      expect(resolved.mime).toBe('application/wasm');
      await expect(models.resolve('../etc/passwd')).rejects.toThrow(/Unknown depth model file/);

      // Reject corrupt WASM magic bytes.
      const badDir = await mkdtemp(join(tmpdir(), 'chort-depth-bad-'));
      try {
        const bad = createDepthModels({
          cacheDir: badDir,
          verifyHash: false,
          verifyPublicUrl: false,
          fetch: async () => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200 }),
        });
        await expect(bad.ensure()).rejects.toThrow(/Invalid WebAssembly/);
      } finally {
        await rm(badDir, { recursive: true, force: true });
      }

      // Reject SHA-256 mismatch when verifyHash is enabled (the default).
      const hashDir = await mkdtemp(join(tmpdir(), 'chort-depth-hash-'));
      try {
        const badHash = createDepthModels({
          cacheDir: hashDir,
          verifyHash: true,
          verifyPublicUrl: false,
          fetch: mockFetch,
        });
        await expect(badHash.ensure()).rejects.toThrow(/SHA-256 mismatch/);
      } finally {
        await rm(hashDir, { recursive: true, force: true });
      }

      // Concurrent caller abort must not cancel another caller's shared download.
      const isoDir = await mkdtemp(join(tmpdir(), 'chort-depth-iso-'));
      try {
        let release!: () => void;
        const gate = new Promise<void>(r => { release = r; });
        const slowFetch: typeof fetch = async (input) => {
          await gate;
          return mockFetch(input);
        };
        const iso = createDepthModels({ cacheDir: isoDir, fetch: slowFetch, verifyHash: false, verifyPublicUrl: false });
        const acA = new AbortController();
        const pA = iso.ensure(acA.signal);
        const pB = iso.ensure();
        acA.abort();
        await expect(pA).rejects.toThrow();
        release();
        expect((await pB).ready).toBe(true);
      } finally {
        await rm(isoDir, { recursive: true, force: true });
      }

      // Reject symlinked cache directory.
      const linkParent = join(dir, 'sym');
      await symlink(dir, linkParent);
      const linked = createDepthModels({ cacheDir: linkParent, fetch: mockFetch, verifyHash: false, verifyPublicUrl: false });
      await expect(linked.ensure()).rejects.toThrow(/symlink/);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('stores depthSrc via setDepth, clears it when setImage swaps src, and bundles it in JSX and handoff', async () => {
    const photoHash = 'a'.repeat(64);
    const depthHash = 'b'.repeat(64);
    const otherHash = 'c'.repeat(64);
    const doc: Doc = {
      schema: 2, nextId: 4,
      pages: { p1: { id: 'p1', name: 'Home', order: 'a', background: '#fff' } },
      dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      nodes: {
        n1: { id: 'n1', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [['width', '400px'], ['height', '300px']] },
        n2: { id: 'n2', type: 'image', name: 'Hero', parent: 'n1', order: 'a', src: `assets/${photoHash}.png`, styles: [['width', '400px'], ['height', '300px']], shader: defaultLayer('depth-relight') },
      },
    };
    const next = structuredClone(doc);
    applyOperation(next, parseOperation('setDepth', { id: 'n2', depthSrc: `assets/${depthHash}.png` }, actor));
    expect(next.nodes.n2.depthSrc).toBe(`assets/${depthHash}.png`);
    expect(() => validate(next)).not.toThrow();

    // JSX emits data-depth-src and buildHandoff bundles the depth PNG asset alongside the photo.
    const jsx = getJsx(next, 'n1', {});
    expect(jsx).toContain(`data-depth-src={"assets/${depthHash}.png"}`);

    const fakePng = makeSphereDepthPng(16);
    const handoff = await buildHandoff({
      doc: next, nodeId: 'n1', file: 'Depth.chort', fileId: 'f1', rev: 1,
      jsx, exportedAt: '2026-12-23T00:00:00Z',
      readAsset: async () => fakePng,
      screenshot: 'skipped',
    });
    expect(handoff.files[`assets/${depthHash}.png`]).toBeDefined();
    expect(handoff.files['chort-shaders.js']).toBeDefined();

    // Replacing the image src automatically clears stale depthSrc.
    const replaced = structuredClone(next);
    applyOperation(replaced, parseOperation('setImage', { updates: [{ id: 'n2', src: `assets/${otherHash}.png` }] }, actor));
    expect(replaced.nodes.n2.depthSrc).toBeUndefined();

    // Non-image node refuses setDepth.
    expect(() => applyOperation(doc, parseOperation('setDepth', { id: 'n1', depthSrc: `assets/${depthHash}.png` }, actor))).toThrow(/Not an image node/);

    // Component instance with overridden @src must not inherit main's unrelated depthSrc.
    const compDoc: Doc = {
      schema: 2, nextId: 10,
      pages: { p1: { id: 'p1', name: 'Home', order: 'a', background: '#fff' } },
      dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      nodes: {
        m1: { id: 'm1', type: 'frame', name: 'Card', parent: 'p1', order: 'a', styles: [], component: true },
        m2: { id: 'm2', type: 'image', name: 'Photo', parent: 'm1', order: 'a', src: `assets/${photoHash}.png`, styles: [] },
        i1: { id: 'i1', type: 'frame', name: 'Card Copy', parent: 'p1', order: 'b', styles: [], source: 'm1' },
        i2: { id: 'i2', type: 'image', name: 'Photo', parent: 'i1', order: 'a', src: `assets/${otherHash}.png`, styles: [], source: 'm2', over: ['@src'] },
      },
    };
    const compAfter = structuredClone(compDoc);
    const setDepthOp = parseOperation('setDepth', { id: 'm2', depthSrc: `assets/${depthHash}.png` }, actor);
    const res = applyOperation(compAfter, setDepthOp);
    syncComponents(compDoc, compAfter, setDepthOp, res);
    expect(compAfter.nodes.m2.depthSrc).toBe(`assets/${depthHash}.png`);
    expect(compAfter.nodes.i2.depthSrc).toBeUndefined();
  });
});

describe('Phase 4: GPU depth/normal relighting in headless Chromium WebGL2', () => {
  let server: Server;
  let baseUrl: string;
  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  const routes = new Map<string, { type: string; body: string | Buffer }>();

  beforeAll(async () => {
    server = createServer((req, res) => {
      const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
      const hit = routes.get(path);
      if (!hit) { res.statusCode = 404; res.end('Not found'); return; }
      res.setHeader('Content-Type', hit.type);
      res.end(hit.body);
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    const port = (server.address() as { port: number }).port;
    baseUrl = `http://127.0.0.1:${port}`;
    browser = await launchBrowser(undefined, process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []);
  }, 30_000);

  afterAll(async () => {
    await browser?.close();
    await new Promise<void>(done => server?.close(() => done()));
  });

  it('relights a 3D depth map dynamically with pointer position and exposes sampleDepth/sampleNormal to custom GLSL', async () => {
    const relight: ShaderLayer = {
      ...defaultLayer('depth-relight'),
      speed: 0,
      params: { ...defaultLayer('depth-relight').params, parallax: 0, light: 1.8, ambient: 0.15, shadow: 0.6 },
    };
    const customNormal: ShaderLayer = {
      kind: 'custom',
      colors: ['#000000', '#FFFFFF'],
      speed: 0,
      scale: 1,
      passes: [{
        fragment: `
vec4 shade(vec2 uv, vec2 q) {
  vec3 n = sampleNormal(uv, 8.0);
  return vec4(n * 0.5 + 0.5, 1.0);
}`,
      }],
    };
    const rt = buildPortableRuntime([relight, customNormal]);
    routes.set('/depth.png', { type: 'image/png', body: makeSphereDepthPng(128) });
    routes.set('/gray.png', { type: 'image/png', body: makeSolidGrayPng(128, 180) });
    routes.set('/rt-depth.js', { type: 'text/javascript; charset=utf-8', body: rt.code });
    routes.set('/depth.html', {
      type: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;display:flex;gap:12px">
        <div style="position:relative"><img id="relight" alt="sphere" src="/gray.png" data-depth-src="/depth.png" data-shader='${serializeShader(relight)}' style="width:128px;height:128px;display:block" /></div>
        <div style="position:relative"><img id="normals" alt="normals" src="/gray.png" data-depth-src="/depth.png" data-shader='${serializeShader(customNormal)}' style="width:128px;height:128px;display:block" /></div>
      </body></html>`,
    });

    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/depth.html`);
      const result = await page.evaluate(async () => {
        if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
        const imgA = document.getElementById('relight') as HTMLImageElement;
        const imgB = document.getElementById('normals') as HTMLImageElement;
        await Promise.all([imgA, imgB].map(i => i.complete ? Promise.resolve() : new Promise(r => i.addEventListener('load', r, { once: true }))));
        const mod = await (new Function('p', 'return import(p)') as (p: string) => Promise<any>)('/rt-depth.js');
        const stop = mod.mountShaders(document);
        // Wait for depth image texture load + redraw.
        await new Promise(r => setTimeout(r, 120));

        const readSideLuma = (canvas: HTMLCanvasElement) => {
          const ctx = canvas.getContext('2d')!;
          const y = Math.floor(canvas.height * 0.5);
          const l = ctx.getImageData(Math.floor(canvas.width * 0.30), y, 1, 1).data;
          const r = ctx.getImageData(Math.floor(canvas.width * 0.70), y, 1, 1).data;
          return { left: (l[0] + l[1] + l[2]) / 3, right: (r[0] + r[1] + r[2]) / 3 };
        };

        const cRelight = imgA.nextElementSibling as HTMLCanvasElement;
        const rect = imgA.getBoundingClientRect();
        // Move pointer to far left of the sphere -> left hemisphere should be brighter than right.
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + rect.width * 0.1, clientY: rect.top + rect.height * 0.5 }));
        const litLeft = readSideLuma(cRelight);
        // Move pointer to far right of the sphere -> right hemisphere should be brighter than left.
        window.dispatchEvent(new PointerEvent('pointermove', { clientX: rect.left + rect.width * 0.9, clientY: rect.top + rect.height * 0.5 }));
        const litRight = readSideLuma(cRelight);

        // Custom shader reading sampleNormal(uv, 8.0): left side has Nx < 0 (low R), right side has Nx > 0 (high R).
        const cNormals = imgB.nextElementSibling as HTMLCanvasElement;
        const nCtx = cNormals.getContext('2d')!;
        const ny = Math.floor(cNormals.height * 0.5);
        const nLeftR = nCtx.getImageData(Math.floor(cNormals.width * 0.30), ny, 1, 1).data[0];
        const nRightR = nCtx.getImageData(Math.floor(cNormals.width * 0.70), ny, 1, 1).data[0];

        stop();
        return { glOk: true, litLeft, litRight, nLeftR, nRightR };
      });
      expect(result.glOk, 'WebGL2 required').toBe(true);
      // Moving light left vs right flips which hemisphere is illuminated!
      expect(result.litLeft!.left).toBeGreaterThan(result.litLeft!.right + 15);
      expect(result.litRight!.right).toBeGreaterThan(result.litRight!.left + 15);
      // Derived Scharr normals point left on the left side (linear < 0.5 -> sRGB < 187) and right on the right side (sRGB > 187).
      expect(result.nLeftR!).toBeLessThan(184);
      expect(result.nRightR!).toBeGreaterThan(190);
      expect(result.nRightR!).toBeGreaterThan(result.nLeftR! + 15);
    } finally {
      await page.close();
    }
  });
});
