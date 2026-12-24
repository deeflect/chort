import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { gzipSync } from 'node:zlib';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { buildPortableRuntime, flattenShader, mergePortableRuntime, PORTABLE_RUNTIME_DTS, summarizeExportShaders } from '../src/core/shader-export.ts';
import { buildBatchHandoff, buildHandoff } from '../src/core/handoff.ts';
import { astroSource } from '../src/core/code/astro-source.ts';
import { getJsx } from '../src/shared/jsx.ts';
import { defaultLayer, makeShader, serializeShader } from '../src/shared/shader.ts';
import type { Doc, Shader, ShaderLayer } from '../src/shared/types.ts';

const tintLayer: ShaderLayer = {
  kind: 'custom',
  colors: ['#FF4400', '#0044FF'],
  speed: 0,
  scale: 1,
  controls: [
    { name: 'mix', label: 'Mix', type: 'float', min: 0, max: 1, step: 0.05, default: 0.5 },
    { name: 'tint', label: 'Tint', type: 'color', default: '#FFE066' },
  ],
  params: { mix: 0.35, tint: '#FFE066' },
  passes: [{
    fragment: `
vec4 shade(vec2 uv, vec2 q) {
  vec4 base = sampleTex(uv);
  return mix(base, u_tint, u_mix);
}`,
  }],
};

const vignetteLayer: ShaderLayer = {
  kind: 'custom',
  colors: ['#000000', '#FFFFFF'],
  speed: 0,
  scale: 1,
  controls: [{ name: 'strength', label: 'Strength', type: 'float', min: 0, max: 1, step: 0.05, default: 0.4 }],
  params: { strength: 0.45 },
  passes: [{
    fragment: `
vec4 shade(vec2 uv, vec2 q) {
  vec4 c = sampleTex(uv);
  float v = 1.0 - u_strength * dot(q, q);
  return vec4(c.rgb * clamp(v, 0.0, 1.0), c.a);
}`,
  }],
};

const warpLayer: ShaderLayer = {
  kind: 'custom',
  colors: ['#000000', '#FFFFFF'],
  speed: 0,
  scale: 1,
  passes: [{
    fragment: `
vec4 shade(vec2 uv, vec2 q) {
  vec2 w = uv + vec2(0.03 * sin(uv.y * 6.2831), 0.0);
  return sampleTex(w);
}`,
  }],
};

describe('Phase 3: Flatten compiler & MIT portable shader export', () => {
  it('flattens compatible sequential layers into a single GLSL pass and preserves unsafe FBO boundaries', () => {
    const stack3 = makeShader([defaultLayer('mesh'), tintLayer, vignetteLayer])!;
    const flat3 = flattenShader(stack3);
    expect(flat3.originalPasses).toBe(3);
    expect(flat3.flattenedPasses).toBe(1);
    expect(flat3.savedPasses).toBe(2);
    expect(flat3.passes[0].stages).toHaveLength(3);

    // Single-tap UV warp after a single-pass generator also flattens to 1 pass.
    const warpStack = makeShader([defaultLayer('liquid'), warpLayer])!;
    const flatWarp = flattenShader(warpStack);
    expect(flatWarp.originalPasses).toBe(2);
    expect(flatWarp.flattenedPasses).toBe(1);
    expect(flatWarp.savedPasses).toBe(1);

    // Multi-pass aurora (2p) + point tint (1p): pass 0 stays FBO, pass 1 + tint merge (3 -> 2).
    const auroraTint = makeShader([defaultLayer('aurora'), tintLayer])!;
    const flatAurora = flattenShader(auroraTint);
    expect(flatAurora.originalPasses).toBe(3);
    expect(flatAurora.flattenedPasses).toBe(2);
    expect(flatAurora.savedPasses).toBe(1);

    // Multi-tap blur / feedback / different downsample keep their FBO boundaries.
    const feedbackStack = makeShader([defaultLayer('mesh'), defaultLayer('ripple')])!;
    const flatFb = flattenShader(feedbackStack);
    expect(flatFb.flattenedPasses).toBe(flatFb.originalPasses);
    expect(flatFb.savedPasses).toBe(0);

    const bloomStack = makeShader([defaultLayer('mesh'), defaultLayer('bloom')])!;
    const flatBloom = flattenShader(bloomStack);
    expect(flatBloom.flattenedPasses).toBe(flatBloom.originalPasses);

    // The first pass samples nothing but a later one reads the layer below, so that layer must keep its own texture.
    for (const kind of ['window-light', 'depth-relight'] as const) {
      const flat = flattenShader(makeShader([{ ...defaultLayer('mesh'), downsample: 0.5 }, defaultLayer(kind)])!);
      expect(flat.passes[0].stages.map(s => s.layerIndex), kind).toEqual([0]);
    }

    // Mutated uv and helper sampleTex(uv) reject 'point' hoisting and fall back to call-site 'warp' evaluation.
    for (const fragment of [
      'vec4 shade(vec2 uv, vec2 q) { uv += 0.2; return sampleTex(uv); }',
      'vec4 helper(vec2 uv) { return sampleTex(uv); }\nvec4 shade(vec2 uv, vec2 q) { return helper(uv); }',
    ]) {
      const custom: ShaderLayer = { kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1, passes: [{ fragment }] };
      const flat = flattenShader(makeShader([defaultLayer('mesh'), custom])!);
      expect(flat.flattenedPasses, fragment).toBe(1);
      expect(flat.passes[0].body, fragment).not.toContain('s1_in');
      expect(flat.passes[0].body, fragment).toContain('s0_shade((uv)');
    }

    // Unsafe custom GLSL patterns (nested sampleTex, struct collision) keep FBO boundaries.
    const unsafeFragments = [
      'vec4 shade(vec2 uv, vec2 q) { return sampleTex(vec2(sampleTex(uv).r, uv.y)); }',
      'const float val = 1.0;\nstruct S { float val; };\nvec4 shade(vec2 uv, vec2 q) { S s = S(val); return sampleTex(uv) * s.val; }',
    ];
    for (const fragment of unsafeFragments) {
      const custom: ShaderLayer = { kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1, passes: [{ fragment }] };
      const stack = makeShader([defaultLayer('mesh'), custom])!;
      const flat = flattenShader(stack);
      expect(flat.flattenedPasses, fragment).toBe(2);
    }

    // u_-prefixed custom control emits uniform float u_mix (not u_u_mix) in portable runtime.
    const prefixed: ShaderLayer = {
      kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1,
      controls: [{ name: 'u_mix', type: 'float', min: 0, max: 1, default: 0.5 }],
      passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return mix(col(0), col(1), u_mix); }' }],
    };
    const prefRt = buildPortableRuntime([prefixed], { flatten: false });
    expect(prefRt.code).not.toContain('u_u_mix');
  });

  it('merges portable runtimes across boards without dropping prior presets or plans, and safely escapes quotes in JSX', () => {
    const rtA = buildPortableRuntime([makeShader([defaultLayer('mesh'), tintLayer])!]);
    const merged = mergePortableRuntime(rtA.code, [defaultLayer('aurora')]);
    expect(merged.code).toContain('"aurora"');
    // Flattened plan from Board A survives promoting Board B.
    const planKey = Object.keys(JSON.parse(rtA.code.match(/^const PLANS = (\{.*\});$/m)![1]))[0];
    const mergedPlans = Object.keys(JSON.parse(merged.code.match(/^const PLANS = (\{.*\});$/m)![1]));
    expect(mergedPlans).toContain(planKey);

    const quoted: ShaderLayer = {
      kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 0, scale: 1,
      passes: [{ fragment: "// hero's glow\nvec4 shade(vec2 uv, vec2 q) { return col(0); }" }],
    };
    const doc = {
      schema: 2, nextId: 3,
      pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
      dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      nodes: { a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [], shader: quoted } },
    } as Doc;
    const jsx = getJsx(doc, 'a', {});
    expect(jsx).toContain(`data-shader={${JSON.stringify(serializeShader(quoted))}}`);
    expect(jsx).not.toContain("data-shader='");
  });

  it('generates a tiny MIT-licensed zero-dependency tree-shaken runtime under 12 KB gzip', () => {
    const shaders: Shader[] = [
      defaultLayer('aurora'),
      makeShader([defaultLayer('mesh'), tintLayer, vignetteLayer])!,
    ];
    const { code, summary } = buildPortableRuntime(shaders);
    expect(code).toContain('MIT License');
    expect(code).not.toMatch(/^\s*import\s+/m); // zero external dependencies
    // Tree-shaken: only aurora & flattened plan are embedded, never unrelated presets like bokeh or guilloche.
    expect(code).toContain('"aurora"');
    expect(code).toContain('s0_shade');
    expect(code).not.toContain('"bokeh"');
    expect(code).not.toContain('"guilloche"');
    expect(summary.savedPasses).toBe(2);

    const gzipBytes = gzipSync(Buffer.from(code, 'utf8')).byteLength;
    expect(gzipBytes).toBeLessThan(12_000);
    expect(PORTABLE_RUNTIME_DTS).toContain('export function mountShaders');
  });

  it('rewrites var(--token) colors inside data-shader for Tailwind/shadcn JSX exports', () => {
    const tokenShader: ShaderLayer = {
      kind: 'custom',
      colors: ['var(--bg)', 'var(--accent)'],
      speed: 0,
      scale: 1,
      controls: [{ name: 'tint', type: 'color', default: 'var(--accent)' }],
      params: { tint: 'var(--accent)' },
      passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return mix(col(0), u_tint, uv.x); }' }],
    };
    const doc = {
      schema: 2, nextId: 3,
      pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
      dividers: {},
      tokens: { '--bg': '#0B0D14', '--accent': '#FF7A59' },
      tokenMeta: { '--bg': { type: 'color' }, '--accent': { type: 'color' } },
      comments: {},
      nodes: {
        a: { id: 'a', type: 'frame', name: 'Hero', parent: 'p', order: 'a', styles: [['width', '320px'], ['height', '200px']], shader: tokenShader },
      },
    } as Doc;
    const jsx = getJsx(doc, 'a', {}, { format: 'tailwind' });
    expect(jsx).toContain('var(--color-bg)');
    expect(jsx).toContain('var(--color-accent)');
    expect(jsx).not.toContain('var(--bg)');
    expect(jsx).not.toContain('var(--accent)');
  });

  it('emits chort-shaders.js in buildHandoff / buildBatchHandoff only when shaders exist, and wires Astro when shaders:true', async () => {
    const baseDoc = (withShader: boolean): Doc => ({
      schema: 2, nextId: 4,
      pages: { p: { id: 'p', name: 'Home', order: 'a', background: '#fff' } },
      dividers: {}, tokens: { '--accent': '#FF7A59' }, tokenMeta: {}, comments: {},
      nodes: {
        a: { id: 'a', type: 'frame', name: 'Hero', parent: 'p', order: 'a', styles: [['width', '400px'], ['height', '240px']] },
        b: {
          id: 'b', type: 'frame', name: 'Bg', parent: 'a', order: 'a', styles: [['width', '100%'], ['height', '100%']],
          ...(withShader ? { shader: makeShader([defaultLayer('mesh'), tintLayer])! } : {}),
        },
      },
    });

    const plain = await buildHandoff({
      doc: baseDoc(false), nodeId: 'a', file: 'Test.chort', fileId: 'f1', rev: 1,
      jsx: '<div />', exportedAt: '2026-12-23T00:00:00Z', readAsset: async () => undefined, screenshot: 'skipped',
    });
    expect(plain.files['chort-shaders.js']).toBeUndefined();

    const shaded = await buildHandoff({
      doc: baseDoc(true), nodeId: 'a', file: 'Test.chort', fileId: 'f1', rev: 1,
      jsx: '<div />', exportedAt: '2026-12-23T00:00:00Z', readAsset: async () => undefined, screenshot: 'skipped',
    });
    expect(typeof shaded.files['chort-shaders.js']).toBe('string');
    expect(typeof shaded.files['chort-shaders.d.ts']).toBe('string');
    expect(shaded.files['HANDOFF.md']).toContain('chort-shaders.js');
    const manifest = JSON.parse(shaded.files['manifest.json'] as string);
    expect(manifest.shaders).toEqual(summarizeExportShaders([baseDoc(true).nodes.b.shader!]));
    expect(manifest.shaders.savedPasses).toBe(1);

    const batch = await buildBatchHandoff({
      doc: baseDoc(true),
      boards: [{ nodeId: 'a', jsx: '<div />', screenshot: 'skipped' }],
      file: 'Test.chort', fileId: 'f1', rev: 1,
      exportedAt: '2026-12-23T00:00:00Z', readAsset: async () => undefined,
    });
    expect(typeof batch.files['chort-shaders.js']).toBe('string');
    expect(batch.files['HANDOFF.md']).toContain('mountShaders');

    // Astro: shaders: true emits data-shader + <script> import without static fallback warning.
    const astroLive = astroSource(baseDoc(true), 'a', 'hero', {}, '../styles/chort/hero.css', { shaders: true });
    expect(astroLive.warnings).not.toContain('Draft shaders export as static backgrounds.');
    expect(astroLive.page).toContain('mountShaders');
    expect(astroLive.page).toContain('../scripts/chort-shaders.js');
    expect(astroLive.files.some(([, src]) => src.includes('data-shader='))).toBe(true);
  });
});

describe('Phase 3: Portable WebGL2 runtime in real headless Chromium', () => {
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

  it('renders flattened stack pixel-identically to unflattened multi-pass in real WebGL2', async () => {
    const stack = makeShader([{ ...defaultLayer('mesh'), speed: 0 }, tintLayer, vignetteLayer])!;
    const flatRt = buildPortableRuntime([stack], { flatten: true });
    const rawRt = buildPortableRuntime([stack], { flatten: false });
    expect(flatRt.summary.flattenedPasses).toBe(1);
    expect(rawRt.summary.flattenedPasses).toBe(3);

    routes.set('/rt-flat.js', { type: 'text/javascript; charset=utf-8', body: flatRt.code });
    routes.set('/rt-raw.js', { type: 'text/javascript; charset=utf-8', body: rawRt.code });
    routes.set('/equiv.html', {
      type: 'text/html; charset=utf-8',
      body: `<!doctype html><html><body style="margin:0;display:flex;gap:8px">
        <div id="a" data-shader='${serializeShader(stack)}' style="width:120px;height:80px"></div>
        <div id="b" data-shader='${serializeShader(stack)}' style="width:120px;height:80px"></div>
      </body></html>`,
    });

    const page = await browser.newPage();
    try {
      await page.goto(`${baseUrl}/equiv.html`);
      const res = await page.evaluate(async () => {
        if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false, maxDiff: 0, nonZero: false };
        const load = new Function('p', 'return import(p)') as (p: string) => Promise<any>;
        const flatMod = await load('/rt-flat.js');
        const rawMod = await load('/rt-raw.js');
        const elA = document.getElementById('a')!;
        const elB = document.getElementById('b')!;
        const stopA = flatMod.mountShader(elA);
        const stopB = rawMod.mountShader(elB);
        const cA = elA.querySelector('canvas')!;
        const cB = elB.querySelector('canvas')!;
        const dA = cA.getContext('2d')!.getImageData(0, 0, cA.width, cA.height).data;
        const dB = cB.getContext('2d')!.getImageData(0, 0, cB.width, cB.height).data;
        let maxDiff = 0, nonZero = false;
        for (let i = 0; i < dA.length; i++) {
          if (i % 4 !== 3 && dA[i] > 10) nonZero = true;
          maxDiff = Math.max(maxDiff, Math.abs(dA[i] - dB[i]));
        }
        stopA();
        stopB();
        return { glOk: true, maxDiff, nonZero };
      });
      expect(res.glOk, 'WebGL2 required').toBe(true);
      expect(res.nonZero).toBe(true);
      // Allow up to 3/255 for sRGB dither hash difference between single-pass and FBO rounding.
      expect(res.maxDiff).toBeLessThanOrEqual(3);
    } finally {
      await page.close();
    }
  });

  it('reacts to live CSS theme token switches, setShaderParams, non-reparenting <img> shaders, and prefers-reduced-motion', async () => {
    const tokenShader: ShaderLayer = {
      kind: 'custom',
      colors: ['var(--accent)', 'var(--accent)'],
      speed: 0,
      scale: 1,
      controls: [{ name: 'boost', type: 'float', min: 0, max: 1, step: 0.1, default: 0 }],
      params: { boost: 0 },
      passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return mix(col(0), vec4(0.0, 1.0, 0.0, 1.0), u_boost); }' }],
    };
    const imgShader = defaultLayer('chromatic');
    const animShader: ShaderLayer = {
      kind: 'custom',
      colors: ['#000000', '#FFFFFF'],
      speed: 1,
      scale: 1,
      passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { float v = fract(u_time * 0.5); return vec4(v, 0.2, 0.8, 1.0); }' }],
    };

    const rt = buildPortableRuntime([tokenShader, imgShader, animShader]);
    // Tiny valid 2x2 PNG (red/blue checkerboard) as inline data URI for same-origin <img>.
    const svgImg = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="40" height="60" fill="#ff3366"/><rect x="40" width="40" height="60" fill="#22ccff"/></svg>')}`;
    routes.set('/rt-live.js', { type: 'text/javascript; charset=utf-8', body: rt.code });
    routes.set('/live.html', {
      type: 'text/html; charset=utf-8',
      body: `<!doctype html><html><head><style>
        :root { --accent: #1030E0; }
        :root[data-theme="dark"] { --accent: #F06010; }
      </style></head><body style="margin:0;display:flex;gap:12px">
        <div id="tok" data-shader='${serializeShader(tokenShader)}' style="width:80px;height:60px"></div>
        <div id="media-host"><img id="pic" alt="test" src="${svgImg}" data-shader='${serializeShader(imgShader)}' style="width:80px;height:60px;border-radius:8px;display:block" /></div>
        <div id="anim" data-shader='${serializeShader(animShader)}' style="width:80px;height:60px"></div>
      </body></html>`,
    });

    const page = await browser.newPage();
    try {
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.goto(`${baseUrl}/live.html`);
      const res = await page.evaluate(async () => {
        if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
        const img = document.getElementById('pic') as HTMLImageElement;
        if (!img.complete) await new Promise(r => img.addEventListener('load', r, { once: true }));
        const mod = await (new Function('p', 'return import(p)') as (p: string) => Promise<any>)('/rt-live.js');
        const hostBefore = img.parentElement;
        const stop = mod.mountShaders(document);

        const sampleCenter = (canvas: HTMLCanvasElement) => {
          const d = canvas.getContext('2d')!.getImageData(Math.floor(canvas.width / 2), Math.floor(canvas.height / 2), 1, 1).data;
          return [d[0], d[1], d[2], d[3]];
        };

        const tokCanvas = document.querySelector('#tok > canvas') as HTMLCanvasElement;
        const lightPx = sampleCenter(tokCanvas);

        // Flip theme attribute -> MutationObserver should re-render static shader immediately.
        document.documentElement.dataset.theme = 'dark';
        await new Promise(r => setTimeout(r, 40));
        const darkPx = sampleCenter(tokCanvas);

        // Update param programmatically -> should turn green.
        mod.setShaderParams(document.getElementById('tok')!, { boost: 1 });
        const paramPx = sampleCenter(tokCanvas);

        // Verify <img> was NOT reparented and sibling canvas painted non-zero pixels.
        const hostAfter = img.parentElement;
        const imgCanvas = img.nextElementSibling as HTMLCanvasElement;
        const imgPx = sampleCenter(imgCanvas);
        const imgRadius = imgCanvas.style.borderRadius;

        // Reduced motion: animated shader stays frozen at t=0 (r ~ 0) even after waiting.
        const animCanvas = document.querySelector('#anim > canvas') as HTMLCanvasElement;
        const animT0 = sampleCenter(animCanvas);
        await new Promise(r => setTimeout(r, 120));
        const animT1 = sampleCenter(animCanvas);

        stop();
        const cleanedUp = !document.querySelector('canvas') && img.style.opacity === '';
        return {
          glOk: true, lightPx, darkPx, paramPx,
          sameParent: hostBefore === hostAfter,
          imgPx, imgRadius, animT0, animT1, cleanedUp,
        };
      });
      expect(res.glOk, 'WebGL2 required').toBe(true);
      // Light theme: blue (#1030E0) -> B >> R
      expect(res.lightPx![2]).toBeGreaterThan(res.lightPx![0] + 100);
      // Dark theme: orange (#F06010) -> R >> B
      expect(res.darkPx![0]).toBeGreaterThan(res.darkPx![2] + 100);
      // setShaderParams({ boost: 1 }) -> green
      expect(res.paramPx![1]).toBeGreaterThan(200);
      // <img> never reparented, overlay rendered, radius preserved
      expect(res.sameParent).toBe(true);
      expect(res.imgPx![3]).toBeGreaterThan(200);
      expect(res.imgRadius).toBe('8px');
      // prefers-reduced-motion froze animation cleanly at t=0
      expect(res.animT0![0]).toBeLessThanOrEqual(5);
      expect(res.animT1![0]).toBe(res.animT0![0]);
      // Cleanup removed all canvases and restored img opacity
      expect(res.cleanedUp).toBe(true);
    } finally {
      await page.close();
    }
  });

  it('mergePortableRuntime preserves $-replacement tokens in PLANS without corrupting output', async () => {
    const { mergePortableRuntime } = await import('../src/core/shader-export.ts');
    const first: Shader = {
      kind: 'stack',
      layers: [
        { ...defaultLayer('mesh'), speed: 0 },
        { ...defaultLayer('grain'), speed: 0 },
      ],
    };
    const second: Shader = {
      kind: 'stack',
      layers: [
        { ...defaultLayer('aurora'), speed: 0 },
        { ...defaultLayer('grain'), speed: 0 },
      ],
    };
    const rt1 = buildPortableRuntime([first]);
    const plansMatch1 = /^const PLANS = (\{.*\});$/m.exec(rt1.code);
    expect(plansMatch1).not.toBeNull();
    const injected = JSON.parse(plansMatch1![1]) as Record<string, unknown>;
    injected['dollar_key'] = [{ s: "marker $& $1 $' $` $$", d: 1, f: 0, st: [] }];
    const withDollars = rt1.code.replace(plansMatch1![0], () => `const PLANS = ${JSON.stringify(injected)};`);

    const merged = mergePortableRuntime(withDollars, [second]);
    const plansMatch = /^const PLANS = (\{.*\});$/m.exec(merged.code);
    const presetsMatch = /^const PRESETS = (\{.*\});$/m.exec(merged.code);
    expect(plansMatch).not.toBeNull();
    expect(presetsMatch).not.toBeNull();
    const plans = JSON.parse(plansMatch![1]) as Record<string, Array<{ s?: string }>>;
    expect(plans['dollar_key']?.[0]?.s).toBe("marker $& $1 $' $` $$");
    expect(Object.keys(plans).length).toBeGreaterThanOrEqual(3);
    expect(() => JSON.parse(presetsMatch![1])).not.toThrow();
  });
});
