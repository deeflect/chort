import type { Shader } from '../../shared/types.ts';
import { backingSize, clampShader, hexToLinear } from '../../shared/shader.ts';

// Shared prelude: uniforms, hashing, value noise, the colour ramp (linear light, premultiplied) and sRGB output with dither.
const PRELUDE = `precision highp float;
uniform float u_time;
uniform vec2 u_resolution;
uniform vec4 u_colors[4];
uniform int u_count;
uniform float u_scale;
float hash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float v = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { v += a * noise(p); p = p * 2.03 + 17.1; a *= 0.5; } return v / 0.9375; }
vec4 col(int i) { if (i <= 0) return u_colors[0]; if (i == 1) return u_colors[1]; if (i == 2) return u_colors[2]; return u_colors[3]; }
vec4 ramp(float t, int first) {
  float n = float(u_count - 1 - first);
  if (n < 0.5) return col(first);
  float x = clamp(t, 0.0, 1.0) * n, i = min(floor(x), n - 1.0);
  return mix(col(first + int(i)), col(first + int(i) + 1), x - i);
}
vec3 srgb(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
vec4 shade(vec2 uv, vec2 q);
void main() {
  vec2 px = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
  vec2 uv = px / u_resolution;
  vec2 q = (px - 0.5 * u_resolution) / min(u_resolution.x, u_resolution.y);
  vec4 c = shade(uv, q);
  vec3 rgb = c.a > 0.0 ? srgb(c.rgb / c.a) : vec3(0.0);
  rgb += (hash(gl_FragCoord.xy + fract(u_time) * 61.0) - 0.5) / 255.0;
  gl_FragColor = vec4(clamp(rgb, 0.0, 1.0) * c.a, c.a);
}
`;

// q: centred, short side = 1. Each kind defines shade(); time already carries the speed.
const KINDS: Record<Shader['kind'], string> = {
  // Each colour is a soft weighted blob drifting on its own slow orbit; a low noise warp keeps the edges organic.
  mesh: `vec4 shade(vec2 uv, vec2 q) {
  vec2 ext = 0.5 * u_resolution / min(u_resolution.x, u_resolution.y);
  float t = u_time * 0.35;
  vec2 p = q / u_scale;
  p += 0.22 * (vec2(fbm(p * 1.3 + vec2(t * 0.4, -t * 0.3)), fbm(p * 1.3 + vec2(5.2 - t * 0.3, 1.7 + t * 0.4))) - 0.5);
  vec4 acc = vec4(0.0); float total = 0.0;
  for (int i = 0; i < 4; i++) {
    if (i >= u_count) break;
    float k = float(i);
    vec2 c = ext * 0.85 / u_scale * vec2(sin(t * (0.9 + 0.23 * k) + k * 2.4), cos(t * (0.7 + 0.31 * k) + k * 1.9 + 0.6));
    vec2 d = p - c;
    float w = 1.0 / pow(dot(d, d) + 0.04, 1.6);
    acc += col(i) * w; total += w;
  }
  return acc / total;
}`,
  // A diagonal ramp, gently bent by noise and swaying, with per-frame film grain.
  grain: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.25;
  vec2 p = q / u_scale;
  float g = dot(uv - 0.5, normalize(vec2(1.0, 1.0))) * 1.1 + 0.5;
  g += 0.22 * (fbm(p * 1.1 + vec2(t, -t * 0.7)) - 0.5) + 0.05 * sin(t * 2.0);
  vec4 c = ramp(g, 0);
  float grain = hash(floor(gl_FragCoord.xy) + floor(u_time * 24.0) * vec2(37.0, 91.0)) - 0.5;
  return vec4(max(c.rgb * (1.0 + grain * 0.22), 0.0), c.a);
}`,
  // Stacked soft-edged sine layers drifting sideways; each layer reaches one step further along the colours.
  waves: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.5;
  float x = q.x / u_scale;
  vec4 c = col(0);
  for (int k = 1; k < 6; k++) {
    float f = float(k);
    float edge = f / 6.0 + 0.07 * sin(x * (2.1 + 0.5 * f) + t * (0.8 + 0.15 * f) + f * 1.3) + 0.035 * sin(x * (4.3 - 0.4 * f) - t * (1.1 - 0.1 * f) + f * 2.7);
    float soft = 0.035 + 0.01 * f;
    vec4 band = ramp(f / 5.0, 0);
    band.rgb *= 0.88 + 0.12 * smoothstep(0.0, 0.1, uv.y - edge);
    c = mix(c, band, smoothstep(edge - soft, edge + soft, uv.y));
  }
  return c;
}`,
  // Halftone on a rotated grid: dot radius follows a travelling wave plus noise; colour 1 is the ground, the rest are dots.
  dots: `vec4 shade(vec2 uv, vec2 q) {
  float t = u_time * 0.6;
  float cell = 0.055 * u_scale;
  mat2 r = mat2(0.8660, 0.5, -0.5, 0.8660);
  vec2 g = r * q / cell;
  vec2 id = floor(g), local = fract(g) - 0.5;
  vec2 centre = (id + 0.5) * cell;
  float wave = 0.5 + 0.5 * sin(dot(centre, vec2(3.1, 2.2)) * 2.2 - t * 1.6);
  float f = clamp(0.65 * wave + 0.55 * (fbm(centre * 2.2 + vec2(t * 0.25, -t * 0.2)) - 0.25), 0.0, 1.0);
  float radius = mix(0.06, 0.47, f);
  float aa = 1.0 / (cell * min(u_resolution.x, u_resolution.y));
  float m = 1.0 - smoothstep(radius - aa, radius + aa, length(local));
  vec4 ink = ramp(noise(centre * 1.7 + 3.0 + t * 0.1), 1);
  return mix(col(0), ink, m);
}`,
};

const VERTEX = 'attribute vec2 a; void main() { gl_Position = vec4(a, 0.0, 1.0); }';

type Entry = {
  el: HTMLElement;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  shader: Shader;
  colors: Float32Array;
  opaque: boolean;
  width: number;
  height: number;
  observer: ResizeObserver;
  phase: number;
};

function packColors(colors: string[], out: Float32Array): boolean {
  out.fill(0);
  let opaque = true;
  for (let i = 0; i < colors.length; i++) {
    const [r, g, b, a] = hexToLinear(colors[i]);
    const at = i * 4;
    out[at] = r * a; out[at + 1] = g * a; out[at + 2] = b * a; out[at + 3] = a;
    if (a < 1) opaque = false;
  }
  return opaque;
}

// One WebGL context per Renderer draws every shader node; each node blits into its own 2D canvas.
export class ShaderPainter {
  editor = false;
  private entries = new Map<string, Entry>();
  private gl: WebGLRenderingContext | null = null;
  private contextCanvas: HTMLCanvasElement | null = null;
  private failed = false; // no usable context at all
  private broken = new Set<Shader['kind']>(); // kinds whose program failed; they fall back alone
  private programs = new Map<Shader['kind'], { program: WebGLProgram; uniforms: Record<string, WebGLUniformLocation | null> }>();
  private activeProgram: WebGLProgram | null = null;
  private maxRenderbuffer = 8192;
  private frozen: number | null = null;
  private ratio: number | null = null;
  private zoom = 1;
  private paused = false;
  private frame = 0;
  private last = 0;
  private listening = false;
  private visible = () => { if (!document.hidden) this.loop(); };
  private onContextLost = (event: Event) => { event.preventDefault(); this.gl = null; this.activeProgram = null; this.failed = true; this.programs.clear(); this.drawAll(); };
  private onContextRestored = () => { this.failed = false; this.gl = null; this.activeProgram = null; this.programs.clear(); this.broken.clear(); this.drawAll(); this.loop(); };
  private offscreen = new Set<Element>();
  private viewport = new IntersectionObserver(records => {
    for (const record of records) if (record.isIntersecting) this.offscreen.delete(record.target); else this.offscreen.add(record.target);
    this.loop();
  });

  constructor() { this.listen(); }

  private listen(): void {
    if (this.listening) return;
    document.addEventListener('visibilitychange', this.visible);
    this.listening = true;
  }

  has(id: string): boolean { return this.entries.has(id); }

  // Called after the node's styles are set: adds, updates or drops its canvas and the host styles it needs.
  sync(id: string, el: HTMLElement, value: Shader | undefined): void {
    if (!value) { this.drop(id); return; }
    this.listen();
    let entry = this.entries.get(id);
    if (!entry || entry.el !== el) {
      this.drop(id);
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;z-index:-1;border-radius:inherit;pointer-events:none;display:block';
      const colors = new Float32Array(16);
      const shader = clampShader(value);
      const observer = new ResizeObserver(() => {
        const current = this.entries.get(id);
        if (!current) return;
        current.width = el.clientWidth;
        current.height = el.clientHeight;
        this.draw(id);
      });
      observer.observe(el);
      this.viewport.observe(el);
      entry = { el, canvas, ctx: canvas.getContext('2d'), shader, colors, opaque: true, width: 0, height: 0, observer, phase: 0 };
      this.entries.set(id, entry);
    }
    entry.shader = clampShader(value);
    entry.opaque = packColors(entry.shader.colors, entry.colors);
    // Renderer-internal: a stacking context so z-index:-1 stays above the frame's own background, and a containing block for inset:0.
    el.style.isolation = 'isolate';
    if (!el.style.position || el.style.position === 'static') el.style.position = 'relative';
    if (el.firstChild !== entry.canvas) el.prepend(entry.canvas);
    if (el.isConnected) {
      entry.width = el.clientWidth;
      entry.height = el.clientHeight;
      this.draw(id);
    }
    this.loop();
  }

  drop(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.observer.disconnect();
    this.viewport.unobserve(entry.el);
    this.offscreen.delete(entry.el);
    entry.canvas.remove();
    this.entries.delete(id);
    if (!this.entries.size && this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
  }

  clear(): void { for (const id of [...this.entries.keys()]) this.drop(id); if (this.frame) cancelAnimationFrame(this.frame); this.frame = 0; this.failed = false; this.broken.clear(); }

  destroy(): void {
    this.clear();
    this.viewport.disconnect();
    this.offscreen.clear();
    if (this.listening) {
      document.removeEventListener('visibilitychange', this.visible);
      this.listening = false;
    }
    if (this.contextCanvas) {
      this.contextCanvas.removeEventListener('webglcontextlost', this.onContextLost);
      this.contextCanvas.removeEventListener('webglcontextrestored', this.onContextRestored);
      this.gl?.getExtension?.('WEBGL_lose_context')?.loseContext();
      this.contextCanvas.width = 0;
      this.contextCanvas.height = 0;
      this.contextCanvas = null;
    }
    this.gl = null;
    this.activeProgram = null;
    this.programs.clear();
  }

  setTime(seconds: number | null): void {
    this.frozen = seconds === null || !Number.isFinite(seconds) ? null : seconds;
    this.drawAll();
    this.loop();
  }

  // Editor camera hint: pauses animation ticks while panning/zooming and adapts backing resolution to zoom on settle.
  setCamera(zoom: number, moving: boolean): void {
    if (!this.editor) return;
    if (Number.isFinite(zoom) && zoom > 0) this.zoom = zoom;
    const wasPaused = this.paused;
    this.paused = moving;
    if (moving) {
      if (this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
      return;
    }
    const dpr = this.effectiveRatio();
    for (const [id, entry] of this.entries) {
      if (this.offscreen.has(entry.el) || !entry.width || !entry.height) continue;
      const [w, h] = backingSize(entry.width, entry.height, dpr, 1024);
      if (entry.canvas.width !== w || entry.canvas.height !== h) this.draw(id);
    }
    if (wasPaused) this.loop();
  }

  // Synchronous redraw of every node (exports); `ratio` overrides devicePixelRatio for the backing size.
  // Returns the kinds drawn as the gradient fallback among shaders that paint into `within` (inside it or behind it).
  drawAll(ratio?: number, within?: Element): Shader['kind'][] {
    if (ratio !== undefined) this.ratio = Number.isFinite(ratio) && ratio > 0 ? Math.min(ratio, 8) : null;
    const fallback = new Set<Shader['kind']>();
    for (const [id, entry] of this.entries) if (this.draw(id, true) && within && (within.contains(entry.el) || entry.el.contains(within))) fallback.add(entry.shader.kind);
    return [...fallback];
  }

  private effectiveRatio(): number {
    if (this.ratio !== null) return this.ratio;
    const dpr = window.devicePixelRatio ?? 1;
    return this.editor ? Math.min(dpr, Math.max(0.25, dpr * this.zoom)) : dpr;
  }

  private loop(): void {
    if (!this.editor || this.frame || this.failed || this.paused || this.frozen !== null || document.hidden || ![...this.entries.values()].some(entry => this.animates(entry))) return;
    this.last = performance.now();
    const tick = (now: number) => {
      this.frame = 0;
      if (!this.editor || this.failed || this.paused || this.frozen !== null || document.hidden) return;
      const dt = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      let moving = false;
      for (const [id, entry] of this.entries) if (this.animates(entry)) { entry.phase += dt * entry.shader.speed; moving = true; this.draw(id); }
      if (moving) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  // Offscreen entries wait; the viewport observer restarts the loop when one comes back into view.
  private animates(entry: Entry): boolean { return entry.shader.speed > 0 && !this.broken.has(entry.shader.kind) && !this.offscreen.has(entry.el); }

  // True when it drew the gradient fallback.
  private draw(id: string, measure = false): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    const { el, canvas, shader } = entry;
    if (measure || !entry.width || !entry.height) {
      entry.width = el.clientWidth;
      entry.height = el.clientHeight;
    }
    const width = entry.width, height = entry.height;
    if (!width || !height) return false;
    const gl = this.context();
    // The canvas CSS stretches the clamped backing store over the node, so a capped capture still covers it.
    const [w, h] = backingSize(width, height, this.effectiveRatio(), this.editor ? 1024 : this.maxRenderbuffer);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = entry.ctx ?? (entry.ctx = canvas.getContext('2d'));
    if (!ctx) return false;
    const time = this.frozen !== null ? this.frozen * shader.speed : this.editor ? entry.phase : 0;
    if (!gl || !this.render(gl, entry, w, h, time)) { this.fallback(ctx, shader, w, h); return true; }
    if (entry.opaque) {
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(gl.canvas as HTMLCanvasElement, 0, gl.drawingBufferHeight - h, w, h, 0, 0, w, h);
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(gl.canvas as HTMLCanvasElement, 0, gl.drawingBufferHeight - h, w, h, 0, 0, w, h);
    }
    return false;
  }

  private fallback(ctx: CanvasRenderingContext2D, shader: Shader, w: number, h: number): void {
    const gradient = ctx.createLinearGradient(0, 0, w, h);
    shader.colors.forEach((color, i) => gradient.addColorStop(i / (shader.colors.length - 1), color));
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  private context(): WebGLRenderingContext | null {
    if (this.gl || this.failed) return this.gl;
    try {
      if (!this.contextCanvas) {
        // Registered once: a mount may clear `failed` and come back here while the context is still lost.
        this.contextCanvas = document.createElement('canvas');
        this.contextCanvas.addEventListener('webglcontextlost', this.onContextLost);
        this.contextCanvas.addEventListener('webglcontextrestored', this.onContextRestored);
      }
      const gl = this.contextCanvas.getContext('webgl', { premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      // Still lost after a remount cleared `failed`: stay failed until webglcontextrestored, or the loop spins on the fallback.
      if (!gl || gl.isContextLost()) { this.failed = true; return null; }
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.maxRenderbuffer = Math.min(8192, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192);
      this.activeProgram = null;
      this.gl = gl;
    } catch { this.failed = true; }
    return this.gl;
  }

  private program(gl: WebGLRenderingContext, kind: Shader['kind']) {
    const cached = this.programs.get(kind);
    if (cached || this.broken.has(kind)) return cached ?? null;
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(shader)); return null; }
      return shader;
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX), fs = compile(gl.FRAGMENT_SHADER, PRELUDE + KINDS[kind]);
    if (!vs || !fs) { if (!gl.isContextLost()) this.broken.add(kind); return null; }
    const program = gl.createProgram()!;
    gl.attachShader(program, vs); gl.attachShader(program, fs);
    gl.bindAttribLocation(program, 0, 'a');
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { console.warn(gl.getProgramInfoLog(program)); if (!gl.isContextLost()) this.broken.add(kind); return null; }
    const uniforms = Object.fromEntries(['u_time', 'u_resolution', 'u_colors', 'u_count', 'u_scale'].map(name => [name, gl.getUniformLocation(program, name)]));
    const entry = { program, uniforms };
    this.programs.set(kind, entry);
    return entry;
  }

  private render(gl: WebGLRenderingContext, entry: Entry, w: number, h: number, time: number): boolean {
    if (gl.isContextLost()) return false;
    const { shader } = entry;
    const program = this.program(gl, shader.kind);
    if (!program) return false;
    const canvas = gl.canvas as HTMLCanvasElement;
    // Grow-only so many sizes share one backing store; each draw uses the bottom-left w×h.
    if (canvas.width < w || canvas.height < h) { canvas.width = Math.max(canvas.width, w); canvas.height = Math.max(canvas.height, h); }
    gl.viewport(0, 0, w, h);
    if (this.activeProgram !== program.program) {
      gl.useProgram(program.program);
      this.activeProgram = program.program;
    }
    gl.uniform4fv(program.uniforms.u_colors, entry.colors);
    gl.uniform1i(program.uniforms.u_count, shader.colors.length);
    gl.uniform1f(program.uniforms.u_time, time);
    gl.uniform2f(program.uniforms.u_resolution, w, h);
    gl.uniform1f(program.uniforms.u_scale, shader.scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }
}
