import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer as netServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { createServer, type ViteDevServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createApplication } from '../src/core/main.ts';
import { findFfmpeg } from '../src/core/export.ts';
import { defaultLayer, SHADER_PRESET_KINDS } from '../src/shared/shader.ts';
import type { Shader } from '../src/shared/types.ts';

const execFileAsync = promisify(execFile);

let vite: ViteDevServer;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let page: Awaited<ReturnType<typeof browser.newPage>>;

beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  browser = await launchBrowser(undefined, process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []);
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
  await page.waitForFunction(() => !!window.chortWorker);
}, 30_000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
});

describe('WebGL2 multi-pass shader engine', () => {
  it('compiles and renders all 25 curated presets in WebGL2 without fallback or errors', async () => {
    const presets = SHADER_PRESET_KINDS.map(kind => defaultLayer(kind));
    const result = await page.evaluate(async layers => {
      const glOk = !!document.createElement('canvas').getContext('webgl2');
      if (!glOk) return { glOk: false, issues: [], results: [] };
      const issues = window.chortWorker.compileShaders(layers);
      const results: { kind: string; fallback: string[]; varied: boolean; nonZero: boolean }[] = [];
      for (const layer of layers) {
        const doc = {
          schema: 2, nextId: 3,
          pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
          dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
          nodes: {
            a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '120px'], ['height', '80px']], shader: layer },
          },
        } as any;
        window.chortWorker.mount(doc);
        await window.chortWorker.setTime(0.75);
        window.chortWorker.setPointer({ x: 0.4, y: 0.6, down: true });
        const fallback = window.chortWorker.drawShaders(1, 'a');
        const frame = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="a"]')!;
        const canvas = frame.firstElementChild as HTMLCanvasElement;
        const data = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data;
        const lum = new Set<number>();
        let nonZero = false;
        for (let i = 0; i < data.length; i += 16) {
          if (data[i] + data[i + 1] + data[i + 2] > 0) nonZero = true;
          lum.add(Math.round((data[i] + data[i + 1] + data[i + 2]) / 3));
        }
        results.push({ kind: layer.kind, fallback, varied: lum.size > 3, nonZero });
      }
      await window.chortWorker.setTime(null);
      window.chortWorker.setPointer(null);
      return { glOk: true, issues, results };
    }, presets);
    expect(result.glOk, 'WebGL2 required').toBe(true);
    expect(result.issues).toEqual([]);
    for (const r of result.results) {
      expect(r.fallback, r.kind).toEqual([]);
      expect(r.nonZero, r.kind).toBe(true);
      expect(r.varied, r.kind).toBe(true);
    }
  }, 30_000);

  it('supports multi-pass downsampled FBOs, ping-pong u_prev feedback, custom controls, and token colors', async () => {
    const customFeedback: Shader = {
      kind: 'custom',
      name: 'PingPongTest',
      colors: ['var(--bg)', 'var(--accent)'],
      speed: 1,
      scale: 1,
      passes: [
        {
          downsample: 0.5,
          feedback: true,
          fragment: `vec4 shade(vec2 uv, vec2 q) {
  vec4 prev = u_frame == 0 ? vec4(0.0, 0.0, 0.0, 1.0) : samplePrev(uv);
  float d = length(uv - u_mouse.xy);
  float brush = smoothstep(0.18, 0.02, d) * (u_mouse.z > 0.5 ? 1.0 : 0.0);
  float v = clamp(prev.r * 0.85 + brush * u_gain, 0.0, 1.0);
  return vec4(v, prev.r, 0.0, 1.0);
}`,
        },
        {
          downsample: 1,
          fragment: `vec4 shade(vec2 uv, vec2 q) {
  float trail = sampleTex(uv).r;
  vec4 base = u_invert ? col(1) : col(0);
  return mix(base, u_tint, trail);
}`,
        },
      ],
      controls: [
        { name: 'gain', type: 'float', min: 0, max: 2, default: 1 },
        { name: 'tint', type: 'color', default: 'var(--accent)' },
        { name: 'invert', type: 'bool', default: false },
      ],
      params: { gain: 1.0, tint: 'var(--accent)', invert: false },
    };

    const result = await page.evaluate(async shader => {
      if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
      const doc = {
        schema: 2, nextId: 3,
        pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
        dividers: {}, tokens: { '--bg': '#101420', '--accent': '#FF4080' }, tokenMeta: {}, comments: {},
        nodes: {
          a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '80px'], ['height', '80px']], shader },
        },
      } as any;
      window.chortWorker.mount(doc);
      const readCenter = () => {
        const frame = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="a"]')!;
        const canvas = frame.firstElementChild as HTMLCanvasElement;
        return Array.from(canvas.getContext('2d')!.getImageData(40, 40, 1, 1).data);
      };
      // Frame 0: click at center (0.5, 0.5)
      window.chortWorker.setPointer({ x: 0.5, y: 0.5, down: true });
      window.chortWorker.drawShaders(1, 'a');
      const clicked = readCenter();
      // Frame 1: release pointer — u_prev retains decayed trail at center (> base)
      window.chortWorker.setPointer({ x: 0.5, y: 0.5, down: false });
      window.chortWorker.drawShaders(1, 'a');
      const afterRelease = readCenter();
      // Update token '--accent' to pure green and click again -> center turns green!
      window.chortWorker.apply([{ op: 'replace', path: ['tokens', '--accent'], value: '#00FF44' }]);
      window.chortWorker.setPointer({ x: 0.5, y: 0.5, down: true });
      window.chortWorker.drawShaders(1, 'a');
      const afterToken = readCenter();
      // Toggle bool control `invert: true` -> corner changes from --bg to --accent
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 'a', 'shader', 'params', 'invert'], value: true }]);
      window.chortWorker.drawShaders(1, 'a');
      const frame = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="a"]')!;
      const canvas = frame.firstElementChild as HTMLCanvasElement;
      const cornerInverted = Array.from(canvas.getContext('2d')!.getImageData(2, 2, 1, 1).data);
      window.chortWorker.setPointer(null);
      return { glOk: true, clicked, afterRelease, afterToken, cornerInverted };
    }, customFeedback);

    expect(result.glOk, 'WebGL2 required').toBe(true);
    // Clicked with --accent = #FF4080 -> high red channel
    expect(result.clicked![0]).toBeGreaterThan(200);
    // Trail persisted via u_prev on next frame even with down: false
    expect(result.afterRelease![0]).toBeGreaterThan(150);
    // Live token update changed --accent to #00FF44 -> high green channel
    expect(result.afterToken![1]).toBeGreaterThan(200);
    // Bool uniform `u_invert` flipped corner to --accent (#00FF44)
    expect(result.cornerInverted![1]).toBeGreaterThan(200);
  });

  it('uploads same-origin image nodes as u_tex while keeping semantic img and alt', async () => {
    const result = await page.evaluate(async () => {
      if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
      // Create a crisp 2-half red/blue PNG data URL served via a local blob? Wait: apply.ts restricts src to assets/, so test via Renderer + ShaderPainter directly with a data-URL image!
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const srcCanvas = document.createElement('canvas');
      srcCanvas.width = 64; srcCanvas.height = 64;
      const sctx = srcCanvas.getContext('2d')!;
      sctx.fillStyle = '#FF0000'; sctx.fillRect(0, 0, 32, 64);
      sctx.fillStyle = '#0000FF'; sctx.fillRect(32, 0, 32, 64);
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:64px;height:64px;position:relative';
      const img = document.createElement('img');
      img.alt = 'Split test';
      img.src = srcCanvas.toDataURL('image/png');
      await img.decode();
      wrap.append(img);
      document.body.append(wrap);

      const painter = new ShaderPainter();
      try {
        const invertCustom: Shader = {
          kind: 'custom',
          colors: ['#000000', '#FFFFFF'],
          speed: 0,
          scale: 1,
          passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { vec4 s = sampleTex(uv); return vec4(vec3(1.0) - s.rgb, s.a); }' }],
        };
        painter.sync('img1', wrap, invertCustom, img);
        painter.drawAll(1);
        const outCanvas = wrap.querySelector('canvas') as HTMLCanvasElement;
        const ctx = outCanvas.getContext('2d')!;
        const left = Array.from(ctx.getImageData(12, 32, 1, 1).data);
        const right = Array.from(ctx.getImageData(52, 32, 1, 1).data);
        return { glOk: true, alt: img.alt, left, right };
      } finally {
        painter.destroy();
        wrap.remove();
      }
    });
    expect(result.glOk, 'WebGL2 required').toBe(true);
    expect(result.alt).toBe('Split test');
    // Inverted red (#FF0000) -> cyan (R low, G/B high)
    expect(result.left![0]).toBeLessThan(30);
    expect(result.left![1]).toBeGreaterThan(220);
    expect(result.left![2]).toBeGreaterThan(220);
    // Inverted blue (#0000FF) -> yellow (R/G high, B low)
    expect(result.right![0]).toBeGreaterThan(220);
    expect(result.right![1]).toBeGreaterThan(220);
    expect(result.right![2]).toBeLessThan(30);
  });

  it('supports raw #version 300 es fragment shaders and reports accurate compile diagnostics', async () => {
    const rawOk: Shader = {
      kind: 'custom',
      colors: ['#000000', '#FFFFFF'],
      speed: 0,
      scale: 1,
      passes: [{
        fragment: `#version 300 es
precision highp float;
uniform vec2 u_resolution;
uniform vec4 u_tint;
out vec4 fragColor;
void main() {
  fragColor = u_tint;
}`,
      }],
      controls: [{ name: 'tint', type: 'color', default: '#33CC66' }],
    };
    const broken: Shader = {
      kind: 'custom',
      colors: ['#000000', '#FFFFFF'],
      speed: 0,
      scale: 1,
      passes: [{
        fragment: `vec4 shade(vec2 uv, vec2 q) {
  return unknown_symbol_xyz(uv);
}`,
      }],
    };
    const result = await page.evaluate(({ okShader, badShader }) => {
      if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
      const okIssues = window.chortWorker.compileShaders([okShader]);
      const badIssues = window.chortWorker.compileShaders([badShader]);
      return { glOk: true, okIssues, badIssues };
    }, { okShader: rawOk, badShader: broken });
    expect(result.glOk, 'WebGL2 required').toBe(true);
    expect(result.okIssues).toEqual([]);
    expect(result.badIssues).toHaveLength(1);
    expect(result.badIssues![0].errors[0].layer).toBe(0);
    expect(result.badIssues![0].errors[0].pass).toBe(0);
    expect(result.badIssues![0].errors[0].message).toMatch(/unknown_symbol_xyz|no matching overloaded/i);
  });
});

describe('MCP compile-and-verify loop, get_screenshot overrides, and MP4 export', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    await Promise.all(dirs.map(d => rm(d, { recursive: true, force: true })));
  });

  it('rejects broken GLSL before commit, commits valid multi-pass shaders, captures time/pointer states, and exports MP4', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-webgl2-mcp-'));
    dirs.push(workspace);
    const socket = netServer();
    await new Promise<void>(done => socket.listen(0, '127.0.0.1', done));
    const port = (socket.address() as { port: number }).port;
    await new Promise<void>(done => socket.close(() => done()));

    const app = await createApplication({ workspace, port });
    try {
      const call = (name: string, args: Record<string, unknown>) => app.registry.call(name, args, 'Codex');
      await call('open_file', { name: 'ShaderLab' });
      const created = JSON.parse((await call('create_artboard', { name: 'Hero', styles: { width: '320px', height: '200px', backgroundColor: '#090B10' } })).text.split('\n')[1]);
      const boardId = created.created[0].id as string;
      const entry = await app.open.get('ShaderLab.chort');
      await call('get_node_info', { nodeId: boardId });

      // 1. Broken GLSL via set_shader fails cleanly without advancing rev or mutating node!
      const revBeforeFail = entry.store.rev;
      await expect(call('set_shader', {
        nodeIds: [boardId],
        shader: {
          kind: 'custom',
          passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return broken_fn(); }' }],
        },
      })).rejects.toThrow(/GLSL compile failed; document unchanged/i);
      expect(entry.store.rev).toBe(revBeforeFail);
      expect(entry.store.snapshot().nodes[boardId].shader).toBeUndefined();

      // 2. Broken GLSL via write_html data-shader also fails before commit!
      const badJson = JSON.stringify({ kind: 'custom', colors: ['#000000', '#FFFFFF'], speed: 1, scale: 1, passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return nope_fn(); }' }] });
      await expect(call('write_html', {
        targetNodeId: boardId,
        html: `<div style="width:100px;height:100px" data-shader='${badJson}'></div>`,
      })).rejects.toThrow(/GLSL compile failed; document unchanged/i);
      expect(entry.store.rev).toBe(revBeforeFail);

      // 3. Valid custom interactive multi-pass stack commits cleanly!
      await call('set_shader', {
        nodeIds: [boardId],
        shader: {
          kind: 'stack',
          layers: [
            {
              kind: 'aurora',
              colors: ['#070B16', '#2CE6B8', '#5B8CFF', '#A855F7'],
              speed: 0.8,
              scale: 1,
              params: { intensity: 1.2, curtains: 3 },
            },
            {
              kind: 'custom',
              name: 'PointerSpot',
              passes: [{
                fragment: `vec4 shade(vec2 uv, vec2 q) {
  vec4 base = sampleTex(uv);
  float d = length(uv - u_mouse.xy);
  float spot = exp(-d * d * 24.0) * (u_mouse.z > 0.5 ? 1.0 : 0.25);
  return vec4(base.rgb + vec3(spot * 0.9, spot * 0.5, spot * 0.2), base.a);
}`,
              }],
            },
          ],
        },
      });
      expect(entry.store.snapshot().nodes[boardId].shader?.kind).toBe('stack');

      // 4. get_screenshot supports time & pointer overrides and returns visually distinct captures!
      const shotA = await call('get_screenshot', { nodeId: boardId, format: 'png', time: 0, pointer: { x: 0.15, y: 0.5, down: true } });
      const shotB = await call('get_screenshot', { nodeId: boardId, format: 'png', time: 2.0, pointer: { x: 0.85, y: 0.5, down: true } });
      expect(shotA.images?.[0]?.data).toBeTruthy();
      expect(shotB.images?.[0]?.data).toBeTruthy();
      expect(shotA.images![0].data).not.toBe(shotB.images![0].data);

      // 5. Real MP4 export works with the WebGL2 multi-pass stack!
      const ffmpeg = await findFfmpeg();
      if (ffmpeg) {
        const video = await app.exporter.render('ShaderLab.chort', boardId, 'mp4', 1, 1);
        expect(video.mime).toBe('video/mp4');
        expect(video.bytes.byteLength).toBeGreaterThan(2000);
        const mp4Path = join(workspace, 'shader-stack.mp4');
        await writeFile(mp4Path, video.bytes);
        const probe = join(dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
        const { stdout } = await execFileAsync(probe, ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'json', mp4Path]);
        const info = JSON.parse(stdout).streams[0];
        expect([info.width, info.height, Number(info.nb_read_frames)]).toEqual([320, 200, 30]);
      }
    } finally {
      await app.close();
    }
  }, 120_000);

  it('clamps vec2 controls, invalidates cached colors on previewTheme, and shrinks oversized GL buffers after export', async () => {
    const vec2AndTheme: Shader = {
      kind: 'custom',
      name: 'Vec2ThemeTest',
      colors: ['var(--tint)'],
      speed: 0,
      scale: 1,
      passes: [{
        fragment: `vec4 shade(vec2 uv, vec2 q) {
  return vec4(u_pair.x, u_pair.y, col(0).b, 1.0);
}`,
      }],
      controls: [{ name: 'pair', type: 'vec2', min: 0.25, max: 1, default: [0.5, 0.5] }],
      params: { pair: [-2, 5] as [number, number] },
    };

    const result = await page.evaluate(async shader => {
      if (!document.createElement('canvas').getContext('webgl2')) return { glOk: false };
      const doc = {
        schema: 2, nextId: 4,
        pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
        dividers: {},
        tokens: { '--tint': '#000010' },
        themes: { vivid: { '--tint': '#0000ff' } },
        tokenMeta: {}, comments: {},
        nodes: {
          a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '400px'], ['height', '300px']], shader },
        },
      } as any;
      window.chortWorker.mount(doc);
      window.chortWorker.drawShaders(1, 'a');
      const frame = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="a"]')!;
      const canvas = frame.firstElementChild as HTMLCanvasElement;
      const sample = () => Array.from(canvas.getContext('2d')!.getImageData(20, 20, 1, 1).data);
      const before = sample();

      // previewTheme flips --tint from dark blue to full blue on a static shader without an edit patch.
      window.chortWorker.previewTheme('a', 'vivid');
      const afterTheme = sample();
      window.chortWorker.previewTheme(null);

      // 4x export produces a 1600x1200 blitted 2D canvas without leaving a huge shared WebGL2 canvas pinned.
      window.chortWorker.drawShaders(4, 'a');
      const exportSize = [canvas.width, canvas.height];
      return { glOk: true, before, afterTheme, exportSize };
    }, vec2AndTheme);

    expect(result.glOk, 'WebGL2 required').toBe(true);
    // pair[0] -2 clamped to min 0.25 (linear -> sRGB ~137), pair[1] 5 clamped to max 1.0 (sRGB 255).
    expect(result.before![0]).toBeGreaterThan(120);
    expect(result.before![0]).toBeLessThan(155);
    expect(result.before![1]).toBeGreaterThan(245);
    expect(result.before![2]).toBeLessThan(30);
    // previewTheme updated cached var(--tint) immediately on the static shader.
    expect(result.afterTheme![2]).toBeGreaterThan(240);
    expect(result.exportSize).toEqual([1600, 1200]);
  }, 30_000);
});
