import type { Shader, ShaderControl, ShaderLayer } from '../../shared/types.ts';
import type { ShaderCompileError, ShaderPointer } from '../../shared/worker.ts';
import { backingSize, controlUniformName, hexToLinear, hexToSrgb, SHADER_TOKEN, shaderLayers } from '../../shared/shader.ts';
import { compiledSpecs, formatGlslLog, VERTEX_SOURCE } from './shader-programs.ts';

type ProgramEntry = {
  program: WebGLProgram;
  uniforms: Map<string, WebGLUniformLocation | null>;
  raw: boolean;
};

type FboTarget = {
  fb: WebGLFramebuffer;
  tex: WebGLTexture;
  width: number;
  height: number;
};

type FeedbackPair = {
  a: FboTarget;
  b: FboTarget;
  flip: boolean;
  initialized: boolean;
};

type Entry = {
  el: HTMLElement;
  media: HTMLImageElement | HTMLVideoElement | null;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D | null;
  shader: Shader;
  layers: ShaderLayer[];
  layerSpecs: ReturnType<typeof compiledSpecs>[];
  hasFeedback: boolean;
  usesMouse: boolean;
  usesScroll: boolean;
  colorCache: Map<string, string>;
  objectFit: string | null;
  width: number;
  height: number;
  observer: ResizeObserver;
  phase: number;
  frameCount: number;
  mediaTex: WebGLTexture | null;
  mediaWidth: number;
  mediaHeight: number;
  mediaUploadedSrc: string;
  depthUrl: string;
  depthImg: HTMLImageElement | null;
  depthTex: WebGLTexture | null;
  depthUploadedUrl: string;
  feedback: Map<string, FeedbackPair>;
  mouse: [number, number, number, number]; // x, y, down, clickAt (performance.now()/1000 or -1)
  scroll: [number, number]; // progress, velocity
  lastScrollY: number;
  onMediaLoad?: () => void;
  stale?: boolean; // its controls changed while it was out of view
};

const MAX_PROGRAMS = 128;
const MAX_COLOR_CACHE = 512;
const EDITOR_BUFFER_CAP = 1024;

function fragmentUsesMouse(fragment: string): boolean {
  const stripped = fragment
    .replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '')
    .replace(/\buniform\s+(?:(?:highp|mediump|lowp)\s+)?\w+\s+u_mouse\s*;/g, '');
  return /\bu_mouse\b/.test(stripped);
}

// Resolve '#RRGGBB[AA]' or 'var(--token)' (including nested var aliases) against the element's computed styles.
function resolveColorCss(raw: string, el: HTMLElement, cache?: Map<string, string>): string {
  if (!SHADER_TOKEN.test(raw)) return raw;
  const cached = cache?.get(raw);
  if (cached !== undefined) return cached;
  const computed = getComputedStyle(el);
  const token = raw.slice(4, -1);
  let value = computed.getPropertyValue(token).trim();
  let hops = 0;
  while (SHADER_TOKEN.test(value) && hops++ < 6) {
    value = computed.getPropertyValue(value.slice(4, -1)).trim();
  }
  const resolved = value || '#000000';
  cache?.set(raw, resolved);
  return resolved;
}

let colorProbeCtx: CanvasRenderingContext2D | null | undefined;
const srgbCache = new Map<string, [number, number, number, number]>();
function cssToSrgb(css: string): [number, number, number, number] {
  if (/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(css)) return hexToSrgb(css);
  const cached = srgbCache.get(css);
  if (cached) return cached;
  if (colorProbeCtx === undefined) {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    colorProbeCtx = c.getContext('2d', { willReadFrequently: true });
  }
  if (!colorProbeCtx) return [0, 0, 0, 1];
  colorProbeCtx.clearRect(0, 0, 1, 1);
  colorProbeCtx.fillStyle = '#010203';
  const sentinel = colorProbeCtx.fillStyle;
  colorProbeCtx.fillStyle = css;
  if (colorProbeCtx.fillStyle === sentinel && css !== '#010203') return [0, 0, 0, 1];
  colorProbeCtx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = colorProbeCtx.getImageData(0, 0, 1, 1).data;
  const result: [number, number, number, number] = [r / 255, g / 255, b / 255, a / 255];
  if (srgbCache.size >= MAX_COLOR_CACHE) srgbCache.clear();
  srgbCache.set(css, result);
  return result;
}

const srgbToLin = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
function cssToLinearPremul(css: string): [number, number, number, number] {
  if (/^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/.test(css)) {
    const [r, g, b, a] = hexToLinear(css);
    return [r * a, g * a, b * a, a];
  }
  const [r, g, b, a] = cssToSrgb(css);
  return [srgbToLin(r) * a, srgbToLin(g) * a, srgbToLin(b) * a, a];
}

function packLayerColors(colors: string[], el: HTMLElement, out: Float32Array, cache?: Map<string, string>): boolean {
  out.fill(0);
  let opaque = true;
  for (let i = 0; i < Math.min(colors.length, 4); i++) {
    const [r, g, b, a] = cssToLinearPremul(resolveColorCss(colors[i], el, cache));
    const at = i * 4;
    out[at] = r; out[at + 1] = g; out[at + 2] = b; out[at + 3] = a;
    if (a < 1) opaque = false;
  }
  return opaque;
}

// Computes normalized [offsetX, offsetY, scaleX, scaleY] matching CSS object-fit on an image/video element.
function objectFitRect(fit: string, boxW: number, boxH: number, natW: number, natH: number): [number, number, number, number] {
  if (!boxW || !boxH || !natW || !natH || fit === 'fill') return [0, 0, 1, 1];
  const boxAspect = boxW / boxH, natAspect = natW / natH;
  if (fit === 'none') {
    const sx = natW / boxW, sy = natH / boxH;
    return [(1 - sx) * 0.5, (1 - sy) * 0.5, sx, sy];
  }
  if (fit === 'scale-down') {
    if (natW <= boxW && natH <= boxH) return objectFitRect('none', boxW, boxH, natW, natH);
    return objectFitRect('contain', boxW, boxH, natW, natH);
  }
  if (fit === 'contain') {
    if (natAspect > boxAspect) {
      const sy = boxAspect / natAspect;
      return [0, (1 - sy) * 0.5, 1, sy];
    }
    const sx = natAspect / boxAspect;
    return [(1 - sx) * 0.5, 0, sx, 1];
  }
  // 'cover'
  if (natAspect > boxAspect) {
    const sx = natAspect / boxAspect;
    return [(1 - sx) * 0.5, 0, sx, 1];
  }
  const sy = boxAspect / natAspect;
  return [0, (1 - sy) * 0.5, 1, sy];
}

// One shared WebGL2 context per Renderer draws every shader node (frames, images, videos) via multi-pass FBOs and blits into each node's 2D canvas.
export class ShaderPainter {
  editor = false;
  private entries = new Map<string, Entry>();
  private gl: WebGL2RenderingContext | null = null;
  private contextCanvas: HTMLCanvasElement | null = null;
  private failed = false; // no usable WebGL2 context at all
  private broken = new Set<string>(); // program source keys that failed compilation
  private programs = new Map<string, ProgramEntry>();
  private activeProgram: WebGLProgram | null = null;
  private dummyTex: WebGLTexture | null = null;
  private scratch: FboTarget[] = [];
  private floatFbo = false;
  private maxRenderbuffer = 8192;
  private frozen: number | null = null;
  private held = false; // frozen without drawing: only drawAll draws, so feedback steps once per frame
  private pointerOverride: ShaderPointer | null = null;
  private ratio: number | null = null;
  private zoom = 1;
  private paused = false;
  private frame = 0;
  private pointerFrame = 0;
  private pendingPointer: { clientX: number; clientY: number; down: boolean; clicked: boolean } | null = null;
  private last = 0;
  private colorScratch = new Float32Array(16);
  private listening = false;
  private pointerListening = false;
  private visible = () => { if (!document.hidden) this.loop(); };
  private onContextLost = (event: Event) => {
    event.preventDefault();
    this.releaseGlResources(false);
    this.gl = null;
    this.activeProgram = null;
    this.failed = true;
    this.drawAll();
  };
  private onContextRestored = () => {
    this.failed = false;
    this.gl = null;
    this.activeProgram = null;
    this.programs.clear();
    this.broken.clear();
    for (const entry of this.entries.values()) entry.frameCount = 0;
    this.drawAll();
    this.loop();
  };
  private onPointerMove = (e: PointerEvent) => {
    this.pendingPointer = {
      clientX: e.clientX,
      clientY: e.clientY,
      down: e.buttons > 0,
      clicked: this.pendingPointer?.clicked ?? false,
    };
    if (!this.pointerFrame) {
      this.pointerFrame = requestAnimationFrame(() => {
        this.pointerFrame = 0;
        const next = this.pendingPointer;
        this.pendingPointer = null;
        if (next) this.updatePointer(next.clientX, next.clientY, next.down, next.clicked);
      });
    }
  };
  private onPointerDown = (e: PointerEvent) => {
    this.cancelPendingPointer();
    this.updatePointer(e.clientX, e.clientY, true, true);
  };
  private onPointerUp = (e: PointerEvent) => {
    this.cancelPendingPointer();
    this.updatePointer(e.clientX, e.clientY, false, false);
  };
  private offscreen = new Set<Element>();
  private viewport = new IntersectionObserver(records => {
    for (const record of records) if (record.isIntersecting) this.offscreen.delete(record.target); else this.offscreen.add(record.target);
    if (this.frozen === null) for (const [id, entry] of this.entries) if (entry.stale && !this.offscreen.has(entry.el)) this.draw(id);
    this.loop();
  });

  constructor() { this.listen(); }

  private listen(): void {
    if (!this.listening) {
      document.addEventListener('visibilitychange', this.visible);
      this.listening = true;
    }
    this.syncPointerListener();
  }

  private anyUsesMouse(): boolean {
    for (const entry of this.entries.values()) if (entry.usesMouse) return true;
    return false;
  }

  private syncPointerListener(): void {
    if (this.editor && this.anyUsesMouse()) {
      if (!this.pointerListening && typeof window !== 'undefined') {
        window.addEventListener('pointermove', this.onPointerMove, { passive: true });
        window.addEventListener('pointerdown', this.onPointerDown, { passive: true });
        window.addEventListener('pointerup', this.onPointerUp, { passive: true });
        this.pointerListening = true;
      }
    } else {
      this.unlistenPointer();
    }
  }

  private cancelPendingPointer(): void {
    if (this.pointerFrame) { cancelAnimationFrame(this.pointerFrame); this.pointerFrame = 0; }
    this.pendingPointer = null;
  }

  private unlistenPointer(): void {
    this.cancelPendingPointer();
    if (!this.pointerListening || typeof window === 'undefined') return;
    window.removeEventListener('pointermove', this.onPointerMove);
    window.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    this.pointerListening = false;
  }

  private updatePointer(clientX: number, clientY: number, down: boolean, clicked: boolean): void {
    if (!this.entries.size) return;
    const nowSec = performance.now() / 1000;
    const toDraw: string[] = [];
    for (const [id, entry] of this.entries) {
      if (!entry.usesMouse || this.offscreen.has(entry.el) || !entry.el.isConnected) continue;
      const r = entry.el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      const nx = (clientX - r.left) / r.width;
      const ny = (clientY - r.top) / r.height;
      const inside = nx >= 0 && nx <= 1 && ny >= 0 && ny <= 1;
      if (inside) {
        const d = down ? 1 : 0;
        const changed = entry.mouse[0] !== nx || entry.mouse[1] !== ny || entry.mouse[2] !== d || clicked;
        entry.mouse[0] = nx;
        entry.mouse[1] = ny;
        entry.mouse[2] = d;
        if (clicked) entry.mouse[3] = nowSec;
        if (changed && !this.animates(entry)) toDraw.push(id);
      } else if (entry.mouse[2] > 0 && !down) {
        entry.mouse[2] = 0;
        if (!this.animates(entry)) toDraw.push(id);
      }
    }
    if (toDraw.length) {
      for (const id of toDraw) this.draw(id);
      this.loop();
    }
  }

  has(id: string): boolean { return this.entries.has(id); }

  // Called after the node's styles are set: adds, updates or drops its canvas and the host styles it needs.
  sync(id: string, el: HTMLElement, value: Shader | undefined, media: HTMLImageElement | HTMLVideoElement | null = null, depthUrl: string | null = null): void {
    if (!value) { this.drop(id); return; }
    this.listen();
    const layers = shaderLayers(value);
    let entry = this.entries.get(id);
    if (!entry || entry.el !== el) {
      this.drop(id);
      const canvas = document.createElement('canvas');
      canvas.setAttribute('aria-hidden', 'true');
      // Not the 300×150 default, which would show for the frame before the first draw.
      if (el.clientWidth && el.clientHeight) { canvas.width = el.clientWidth; canvas.height = el.clientHeight; }
      canvas.style.cssText = media
        ? 'position:absolute;inset:0;width:100%;height:100%;z-index:0;border-radius:inherit;pointer-events:none;display:block'
        : 'position:absolute;inset:0;width:100%;height:100%;z-index:-1;border-radius:inherit;pointer-events:none;display:block';
      const observer = new ResizeObserver(() => {
        const current = this.entries.get(id);
        if (!current) return;
        current.width = el.clientWidth;
        current.height = el.clientHeight;
        this.draw(id);
      });
      observer.observe(el);
      this.viewport.observe(el);
      entry = {
        el, media, canvas, ctx: canvas.getContext('2d'), shader: value, layers,
        layerSpecs: [], hasFeedback: false, usesMouse: false, usesScroll: false,
        colorCache: new Map(), objectFit: null,
        width: 0, height: 0, observer, phase: 0, frameCount: 0,
        mediaTex: null, mediaWidth: 0, mediaHeight: 0, mediaUploadedSrc: '',
        depthUrl: '', depthImg: null, depthTex: null, depthUploadedUrl: '',
        feedback: new Map(), mouse: [0.5, 0.5, 0, -1], scroll: [0.5, 0], lastScrollY: 0,
      };
      this.entries.set(id, entry);
    } else if (entry.media !== media) {
      this.detachMediaListeners(entry);
      entry.media = media;
      entry.mediaUploadedSrc = '';
      entry.canvas.style.zIndex = media ? '0' : '-1';
    }
    entry.shader = value;
    entry.layers = layers;
    entry.layerSpecs = layers.map(l => l.enabled === false ? [] : compiledSpecs(l));
    entry.hasFeedback = entry.layerSpecs.some(specs => specs.some(s => s.pass.feedback));
    entry.usesMouse = entry.layerSpecs.some(specs => specs.some(s => fragmentUsesMouse(s.pass.fragment)));
    entry.usesScroll = entry.layerSpecs.some(specs => specs.some(s => /\bu_scroll\b/.test(s.pass.fragment)));
    this.syncPointerListener();
    entry.colorCache.clear();
    entry.objectFit = null;
    this.syncDepth(id, entry, depthUrl ?? '');
    this.attachMediaListeners(id, entry);
    // Renderer-internal: a stacking context so z-index:-1 stays above the frame's own background, and a containing block for inset:0.
    el.style.isolation = 'isolate';
    if (!el.style.position || el.style.position === 'static') el.style.position = 'relative';
    if (media) {
      if (entry.canvas.parentElement !== el) el.append(entry.canvas);
    } else if (el.firstChild !== entry.canvas) {
      el.prepend(entry.canvas);
    }
    if (el.isConnected) {
      entry.width = el.clientWidth;
      entry.height = el.clientHeight;
      this.draw(id);
    }
    this.loop();
  }

  private syncDepth(id: string, entry: Entry, url: string): void {
    if (entry.depthUrl === url) return;
    if (entry.depthImg) {
      entry.depthImg.onload = null;
      entry.depthImg.onerror = null;
      entry.depthImg = null;
    }
    entry.depthUrl = url;
    entry.depthUploadedUrl = '';
    if (!url) {
      if (entry.depthTex && this.gl && !this.gl.isContextLost()) this.gl.deleteTexture(entry.depthTex);
      entry.depthTex = null;
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      const current = this.entries.get(id);
      if (!current || current.depthImg !== img) return;
      current.depthUploadedUrl = '';
      if (!this.held) this.draw(id);
      this.loop();
    };
    img.onerror = () => {
      const current = this.entries.get(id);
      if (current && current.depthImg === img) current.depthImg = null;
    };
    img.src = url;
    entry.depthImg = img;
  }

  private attachMediaListeners(id: string, entry: Entry): void {
    const media = entry.media;
    if (!media || entry.onMediaLoad) return;
    const redraw = () => {
      const current = this.entries.get(id);
      if (!current) return;
      current.mediaUploadedSrc = '';
      if (!this.held) this.draw(id);
      this.loop();
    };
    entry.onMediaLoad = redraw;
    if (media instanceof HTMLImageElement) media.addEventListener('load', redraw);
    else {
      media.addEventListener('loadeddata', redraw);
      media.addEventListener('seeked', redraw);
      media.addEventListener('play', redraw);
    }
  }

  private detachMediaListeners(entry: Entry): void {
    const media = entry.media;
    if (!media || !entry.onMediaLoad) return;
    if (media instanceof HTMLImageElement) media.removeEventListener('load', entry.onMediaLoad);
    else {
      media.removeEventListener('loadeddata', entry.onMediaLoad);
      media.removeEventListener('seeked', entry.onMediaLoad);
      media.removeEventListener('play', entry.onMediaLoad);
    }
    entry.onMediaLoad = undefined;
  }

  private releaseEntryGl(entry: Entry): void {
    const gl = this.gl;
    if (gl && !gl.isContextLost()) {
      if (entry.mediaTex) gl.deleteTexture(entry.mediaTex);
      if (entry.depthTex) gl.deleteTexture(entry.depthTex);
      for (const pair of entry.feedback.values()) {
        this.deleteFbo(gl, pair.a);
        this.deleteFbo(gl, pair.b);
      }
    }
    entry.mediaTex = null;
    entry.mediaUploadedSrc = '';
    entry.depthTex = null;
    entry.depthUploadedUrl = '';
    entry.feedback.clear();
  }

  drop(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.depthImg) {
      entry.depthImg.onload = null;
      entry.depthImg.onerror = null;
      entry.depthImg = null;
    }
    this.detachMediaListeners(entry);
    this.releaseEntryGl(entry);
    entry.observer.disconnect();
    this.viewport.unobserve(entry.el);
    this.offscreen.delete(entry.el);
    entry.canvas.remove();
    this.entries.delete(id);
    this.syncPointerListener();
    if (!this.entries.size && this.frame) { cancelAnimationFrame(this.frame); this.frame = 0; }
  }

  // Shows the same shader with other control values (motion). A shader that already animates picks them up on its next frame, a frozen one on drawAll, one out of view when it comes back.
  play(id: string, value: Shader): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.shader = value;
    entry.layers = shaderLayers(value);
    if (this.frozen !== null) return;
    if (this.offscreen.has(entry.el)) entry.stale = true;
    else if (!this.entryBroken(entry) && (this.paused || !this.animates(entry))) this.draw(id);
  }

  invalidateStyles(): void {
    for (const entry of this.entries.values()) {
      entry.colorCache.clear();
      entry.objectFit = null;
    }
  }

  private shrinkContextBuffer(): void {
    const gl = this.gl;
    if (!gl || gl.isContextLost()) return;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width > EDITOR_BUFFER_CAP || canvas.height > EDITOR_BUFFER_CAP) {
      canvas.width = 1;
      canvas.height = 1;
    }
    if (this.scratch.some(target => target.width > EDITOR_BUFFER_CAP || target.height > EDITOR_BUFFER_CAP)) {
      const kept: FboTarget[] = [];
      for (const target of this.scratch) {
        if (target.width > EDITOR_BUFFER_CAP || target.height > EDITOR_BUFFER_CAP) this.deleteFbo(gl, target);
        else kept.push(target);
      }
      this.scratch = kept;
    }
  }

  clear(): void {
    for (const id of [...this.entries.keys()]) this.drop(id);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.unlistenPointer();
    this.shrinkContextBuffer();
    this.failed = false;
    this.broken.clear();
    this.pointerOverride = null;
  }

  private releaseGlResources(deletePrograms = true): void {
    const gl = this.gl;
    for (const entry of this.entries.values()) {
      entry.mediaTex = null;
      entry.mediaUploadedSrc = '';
      entry.depthTex = null;
      entry.depthUploadedUrl = '';
      entry.feedback.clear();
    }
    if (gl && !gl.isContextLost()) {
      for (const s of this.scratch) this.deleteFbo(gl, s);
      if (this.dummyTex) gl.deleteTexture(this.dummyTex);
      if (deletePrograms) for (const p of this.programs.values()) gl.deleteProgram(p.program);
    }
    this.scratch = [];
    this.dummyTex = null;
    if (deletePrograms) this.programs.clear();
  }

  destroy(): void {
    this.clear();
    this.viewport.disconnect();
    this.offscreen.clear();
    if (this.listening) {
      document.removeEventListener('visibilitychange', this.visible);
      this.listening = false;
    }
    this.unlistenPointer();
    this.releaseGlResources(true);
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
  }

  setTime(seconds: number | null, draw = true): void {
    const resetting = seconds === null || this.frozen === null || seconds === 0;
    this.frozen = seconds === null || !Number.isFinite(seconds) ? null : seconds;
    if (resetting) {
      for (const entry of this.entries.values()) {
        entry.frameCount = 0;
        for (const pair of entry.feedback.values()) pair.initialized = false;
      }
    }
    this.held = this.frozen !== null && !draw;
    if (!this.held) this.drawAll();
    this.loop();
  }

  setPointer(pointer: ShaderPointer | null): void {
    this.pointerOverride = pointer;
    if (this.entries.size) this.drawAll();
  }

  private programKey(layer: ShaderLayer, passIndex: number, passCount: number, source: string): string {
    if (layer.kind === 'custom') return source;
    return passCount === 1 ? layer.kind : `${layer.kind}:${passIndex}`;
  }

  // Validates and compiles every pass of a shader in the real WebGL2 context without mutating any rendered node.
  compile(shader: Shader): { ok: true } | { ok: false; errors: ShaderCompileError[] } {
    const gl = this.context();
    if (!gl) return { ok: false, errors: [{ layer: 0, pass: 0, message: 'WebGL2 context unavailable' }] };
    const errors: ShaderCompileError[] = [];
    const layers = shaderLayers(shader);
    layers.forEach((layer, layerIndex) => {
      if (layer.enabled === false) return;
      const specs = compiledSpecs(layer);
      specs.forEach((spec, passIndex) => {
        const key = this.programKey(layer, passIndex, specs.length, spec.source);
        const cached = this.programs.get(key);
        if (cached) {
          this.programs.delete(key);
          this.programs.set(key, cached);
          return;
        }
        const result = this.compileProgram(gl, spec.source, spec.preludeLines, spec.raw);
        if (!result.ok) {
          errors.push({ layer: layerIndex, pass: passIndex, message: result.error });
        } else {
          this.cacheProgram(gl, key, result.entry);
        }
      });
    });
    return errors.length ? { ok: false, errors } : { ok: true };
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
  // Returns the kinds drawn as the fallback among shaders that paint into `within` (inside it or behind it).
  drawAll(ratio?: number, within?: Element): string[] {
    if (ratio !== undefined) this.ratio = Number.isFinite(ratio) && ratio > 0 ? Math.min(ratio, 8) : null;
    this.invalidateStyles();
    const fallback = new Set<string>();
    for (const [id, entry] of this.entries) {
      if (this.draw(id, true) && within && (within.contains(entry.el) || entry.el.contains(within))) {
        fallback.add(entry.shader.kind);
      }
    }
    this.shrinkContextBuffer();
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
      for (const [id, entry] of this.entries) {
        if (this.animates(entry)) {
          entry.phase += dt;
          moving = true;
          this.draw(id, false, dt);
        }
      }
      if (moving) this.frame = requestAnimationFrame(tick);
    };
    this.frame = requestAnimationFrame(tick);
  }

  private entryBroken(entry: Entry): boolean {
    for (let li = 0; li < entry.layers.length; li++) {
      const layer = entry.layers[li];
      if (layer.enabled === false) continue;
      const specs = entry.layerSpecs[li] ?? [];
      if (specs.some((spec, i) => this.broken.has(this.programKey(layer, i, specs.length, spec.source)))) return true;
    }
    return false;
  }

  private entrySpeed(entry: Entry): number {
    return entry.layers.reduce((max, l) => l.enabled === false ? max : Math.max(max, l.speed), 0);
  }

  private animates(entry: Entry): boolean {
    if (this.offscreen.has(entry.el) || this.entryBroken(entry)) return false;
    if (entry.media instanceof HTMLVideoElement && !entry.media.paused && !entry.media.ended) return true;
    return this.entrySpeed(entry) > 0 || entry.hasFeedback;
  }

  // True when it drew the fallback instead of WebGL2.
  private draw(id: string, measure = false, dt = 1 / 60): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;
    entry.stale = false;
    const { el, canvas } = entry;
    if (measure || !entry.width || !entry.height) {
      entry.width = el.clientWidth;
      entry.height = el.clientHeight;
    }
    const width = entry.width, height = entry.height;
    if (!width || !height) return false;
    const gl = this.context();
    const [w, h] = backingSize(width, height, this.effectiveRatio(), this.editor ? 1024 : this.maxRenderbuffer);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = entry.ctx ?? (entry.ctx = canvas.getContext('2d'));
    if (!ctx) return false;

    const activeLayers = entry.layers.filter(l => l.enabled !== false);
    if (!activeLayers.length) {
      ctx.clearRect(0, 0, w, h);
      if (entry.media) this.drawMediaFallback(ctx, entry, w, h);
      return false;
    }

    const baseTime = this.frozen !== null ? this.frozen : this.editor ? entry.phase : 0;
    if (this.editor && entry.usesScroll && el.isConnected) {
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight || 1;
      const progress = Math.min(1, Math.max(0, (vh - rect.top) / (vh + rect.height)));
      entry.scroll[1] = (progress - entry.scroll[0]) / Math.max(dt, 0.004);
      entry.scroll[0] = progress;
    }

    const rendered = gl ? this.render(gl, entry, w, h, baseTime, dt) : null;
    if (!rendered) {
      this.fallback(ctx, entry, w, h);
      return true;
    }
    const { opaque, pw, ph } = rendered;
    if (opaque) {
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(gl!.canvas as HTMLCanvasElement, 0, gl!.drawingBufferHeight - ph, pw, ph, 0, 0, w, h);
    } else {
      ctx.globalCompositeOperation = 'source-over';
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(gl!.canvas as HTMLCanvasElement, 0, gl!.drawingBufferHeight - ph, pw, ph, 0, 0, w, h);
    }
    entry.frameCount++;
    return false;
  }

  private drawMediaFallback(ctx: CanvasRenderingContext2D, entry: Entry, w: number, h: number): void {
    const media = entry.media;
    if (!media) return;
    const natW = media instanceof HTMLImageElement ? media.naturalWidth : media.videoWidth;
    const natH = media instanceof HTMLImageElement ? media.naturalHeight : media.videoHeight;
    if (!natW || !natH) return;
    const fit = (entry.objectFit ??= getComputedStyle(entry.el).objectFit || 'fill');
    const [ox, oy, sx, sy] = objectFitRect(fit, w, h, natW, natH);
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(media, ox * w, oy * h, sx * w, sy * h);
  }

  private fallback(ctx: CanvasRenderingContext2D, entry: Entry, w: number, h: number): void {
    if (entry.media) {
      this.drawMediaFallback(ctx, entry, w, h);
      return;
    }
    const first = entry.layers[0];
    const colors = first?.colors?.length ? first.colors : ['#000000', '#000000'];
    const resolved = colors.map(c => resolveColorCss(c, entry.el, entry.colorCache));
    const gradient = ctx.createLinearGradient(0, 0, w, h);
    resolved.forEach((color, i) => gradient.addColorStop(i / Math.max(1, resolved.length - 1), color));
    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, w, h);
  }

  private context(): WebGL2RenderingContext | null {
    if (this.gl || this.failed) return this.gl;
    try {
      if (!this.contextCanvas) {
        this.contextCanvas = document.createElement('canvas');
        this.contextCanvas.addEventListener('webglcontextlost', this.onContextLost);
        this.contextCanvas.addEventListener('webglcontextrestored', this.onContextRestored);
      }
      const gl = this.contextCanvas.getContext('webgl2', { premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
      if (!gl || gl.isContextLost()) { this.failed = true; return null; }
      const buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      this.maxRenderbuffer = Math.min(8192, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192);
      // WebGL2 core guarantees linear filtering on RGBA16F; OES_texture_float_linear is only for RGBA32F.
      this.floatFbo = Boolean(gl.getExtension('EXT_color_buffer_float'));
      this.dummyTex = this.createTexture(gl, 1, 1, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
      if (!this.dummyTex) { this.failed = true; return null; }
      this.activeProgram = null;
      this.gl = gl;
    } catch { this.failed = true; }
    return this.gl;
  }

  private createTexture(gl: WebGL2RenderingContext, w: number, h: number, internalFormat: number, format: number, type: number, data: ArrayBufferView | null = null): WebGLTexture | null {
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, w, h, 0, format, type, data);
    return tex;
  }

  private ensureFbo(gl: WebGL2RenderingContext, current: FboTarget | null, w: number, h: number): FboTarget | null {
    if (current && current.width === w && current.height === h) return current;
    if (current) this.deleteFbo(gl, current);
    if (gl.isContextLost()) return null;
    const make = (useFloat: boolean): FboTarget | null => {
      const tex = this.createTexture(gl, w, h, useFloat ? gl.RGBA16F : gl.RGBA8, gl.RGBA, useFloat ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
      const fb = tex ? gl.createFramebuffer() : null;
      if (!tex || !fb) { if (tex) gl.deleteTexture(tex); return null; }
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (!ok) { gl.deleteFramebuffer(fb); gl.deleteTexture(tex); return null; }
      return { fb, tex, width: w, height: h };
    };
    let built = this.floatFbo ? make(true) : null;
    if (!built && !gl.isContextLost()) {
      this.floatFbo = false;
      built = make(false);
    }
    return built;
  }

  private deleteFbo(gl: WebGL2RenderingContext, target: FboTarget): void {
    gl.deleteFramebuffer(target.fb);
    gl.deleteTexture(target.tex);
  }

  private ensureFeedback(gl: WebGL2RenderingContext, entry: Entry, key: string, w: number, h: number): FeedbackPair | null {
    const existing = entry.feedback.get(key);
    if (existing && existing.a.width === w && existing.a.height === h) return existing;
    if (existing) {
      this.deleteFbo(gl, existing.a);
      this.deleteFbo(gl, existing.b);
      entry.feedback.delete(key);
    }
    const a = this.ensureFbo(gl, null, w, h);
    const b = a ? this.ensureFbo(gl, null, w, h) : null;
    if (!a || !b) { if (a) this.deleteFbo(gl, a); return null; }
    const pair: FeedbackPair = { a, b, flip: false, initialized: false };
    // Clear both targets and reset entry.frameCount so resized feedback presets initialize cleanly without flashing.
    for (const target of [pair.a, pair.b]) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target.fb);
      gl.viewport(0, 0, w, h);
      gl.clearColor(0.5, 0.5, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    entry.frameCount = 0;
    entry.feedback.set(key, pair);
    return pair;
  }

  private uploadMedia(gl: WebGL2RenderingContext, entry: Entry): { tex: WebGLTexture; width: number; height: number } | null {
    const media = entry.media;
    if (!media) return null;
    const isVideo = media instanceof HTMLVideoElement;
    if (isVideo) {
      if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) return null;
    } else {
      if (!media.complete || !media.naturalWidth || !media.naturalHeight) return null;
    }
    const natW = isVideo ? media.videoWidth : media.naturalWidth;
    const natH = isVideo ? media.videoHeight : media.naturalHeight;
    const key = isVideo ? '' : `${media.currentSrc || media.src}:${natW}x${natH}`;
    if (!entry.mediaTex) {
      const tex = gl.createTexture();
      if (!tex) return null;
      entry.mediaTex = tex;
      gl.bindTexture(gl.TEXTURE_2D, entry.mediaTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (isVideo || entry.mediaUploadedSrc !== key) {
      gl.bindTexture(gl.TEXTURE_2D, entry.mediaTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, media);
        if (!isVideo) {
          // Large photos shrink onto small nodes; mips keep glyph, dot and lens sampling free of shimmer.
          gl.generateMipmap(gl.TEXTURE_2D);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
        }
      } catch {
        return null;
      } finally {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      }
      entry.mediaWidth = natW;
      entry.mediaHeight = natH;
      entry.mediaUploadedSrc = key;
    }
    return { tex: entry.mediaTex, width: entry.mediaWidth, height: entry.mediaHeight };
  }

  private uploadDepth(gl: WebGL2RenderingContext, entry: Entry): WebGLTexture | null {
    const img = entry.depthImg;
    if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
    const key = `${img.currentSrc || img.src}:${img.naturalWidth}x${img.naturalHeight}`;
    if (!entry.depthTex) {
      const tex = gl.createTexture();
      if (!tex) return null;
      entry.depthTex = tex;
      gl.bindTexture(gl.TEXTURE_2D, entry.depthTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    if (entry.depthUploadedUrl !== key) {
      gl.bindTexture(gl.TEXTURE_2D, entry.depthTex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);
      try {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
      } catch {
        return null;
      } finally {
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
      }
      entry.depthUploadedUrl = key;
    }
    return entry.depthTex;
  }

  private compileProgram(gl: WebGL2RenderingContext, source: string, preludeLines: number, raw: boolean): { ok: true; entry: ProgramEntry } | { ok: false; error: string } {
    const compile = (type: number, code: string) => {
      const shader = gl.createShader(type);
      if (!shader) return { shader: null, error: 'Failed to allocate WebGL shader' };
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const error = formatGlslLog(gl.getShaderInfoLog(shader) ?? '', type === gl.FRAGMENT_SHADER ? preludeLines : 0);
        gl.deleteShader(shader);
        return { shader: null, error };
      }
      return { shader, error: '' };
    };
    const vs = compile(gl.VERTEX_SHADER, VERTEX_SOURCE);
    if (!vs.shader) return { ok: false, error: vs.error };
    const fs = compile(gl.FRAGMENT_SHADER, source);
    if (!fs.shader) { gl.deleteShader(vs.shader); return { ok: false, error: fs.error }; }
    const program = gl.createProgram()!;
    gl.attachShader(program, vs.shader);
    gl.attachShader(program, fs.shader);
    gl.bindAttribLocation(program, 0, 'a');
    gl.linkProgram(program);
    gl.deleteShader(vs.shader);
    gl.deleteShader(fs.shader);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const error = formatGlslLog(gl.getProgramInfoLog(program) ?? 'Program link failed', preludeLines);
      gl.deleteProgram(program);
      return { ok: false, error };
    }
    const uniforms = new Map<string, WebGLUniformLocation | null>();
    const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
    for (let i = 0; i < count; i++) {
      const info = gl.getActiveUniform(program, i);
      if (!info) continue;
      const baseName = info.name.replace(/\[0\]$/, '');
      uniforms.set(baseName, gl.getUniformLocation(program, baseName));
    }
    return { ok: true, entry: { program, uniforms, raw } };
  }

  private cacheProgram(gl: WebGL2RenderingContext, key: string, entry: ProgramEntry): void {
    const prev = this.programs.get(key);
    if (prev) {
      if (prev.program !== entry.program) {
        if (this.activeProgram === prev.program) this.activeProgram = null;
        gl.deleteProgram(prev.program);
      }
      this.programs.delete(key);
    } else if (this.programs.size >= MAX_PROGRAMS) {
      const oldest = this.programs.keys().next().value;
      if (oldest !== undefined) {
        const stale = this.programs.get(oldest)!;
        if (this.activeProgram === stale.program) this.activeProgram = null;
        gl.deleteProgram(stale.program);
        this.programs.delete(oldest);
      }
    }
    this.programs.set(key, entry);
  }

  private program(gl: WebGL2RenderingContext, key: string, source: string, preludeLines: number, raw: boolean): ProgramEntry | null {
    const cached = this.programs.get(key);
    if (cached) {
      this.programs.delete(key);
      this.programs.set(key, cached);
      return cached;
    }
    if (this.broken.has(key)) return null;
    const compiled = this.compileProgram(gl, source, preludeLines, raw);
    if (!compiled.ok) {
      console.warn(compiled.error);
      if (!gl.isContextLost()) this.broken.add(key);
      return null;
    }
    this.cacheProgram(gl, key, compiled.entry);
    return compiled.entry;
  }

  private bindControlUniforms(gl: WebGL2RenderingContext, prog: ProgramEntry, layer: ShaderLayer, entry: Entry, controls: ShaderControl[]): void {
    const params = layer.params ?? {};
    for (const control of controls) {
      const loc = prog.uniforms.get(controlUniformName(control.name));
      if (!loc) continue;
      const raw = Object.hasOwn(params, control.name) ? params[control.name] : control.default;
      if (control.type === 'float') {
        const val = typeof raw === 'number' && Number.isFinite(raw) ? Math.min(control.max, Math.max(control.min, raw)) : control.default;
        gl.uniform1f(loc, val);
      } else if (control.type === 'bool') {
        gl.uniform1i(loc, (typeof raw === 'boolean' ? raw : control.default) ? 1 : 0);
      } else if (control.type === 'vec2') {
        const pair = Array.isArray(raw) && raw.length === 2 ? raw : control.default;
        const clamp = (v: unknown, fb: number) => {
          let n = typeof v === 'number' && Number.isFinite(v) ? v : fb;
          if (control.min !== undefined) n = Math.max(control.min, n);
          if (control.max !== undefined) n = Math.min(control.max, n);
          return n;
        };
        gl.uniform2f(loc, clamp(pair[0], control.default[0]), clamp(pair[1], control.default[1]));
      } else if (control.type === 'color') {
        const css = resolveColorCss(typeof raw === 'string' ? raw : control.default, entry.el, entry.colorCache);
        const [r, g, b, a] = prog.raw ? cssToSrgb(css) : cssToLinearPremul(css);
        gl.uniform4f(loc, r, g, b, a);
      }
    }
  }

  private render(gl: WebGL2RenderingContext, entry: Entry, w: number, h: number, baseTime: number, dt: number): { opaque: boolean; pw: number; ph: number } | null {
    if (gl.isContextLost()) return null;
    const canvas = gl.canvas as HTMLCanvasElement;
    if (canvas.width < w || canvas.height < h) {
      canvas.width = Math.max(canvas.width, w);
      canvas.height = Math.max(canvas.height, h);
    }

    const media = this.uploadMedia(gl, entry);
    const depthTex = this.uploadDepth(gl, entry);
    const fit = media ? (entry.objectFit ??= getComputedStyle(entry.el).objectFit || 'fill') : 'fill';
    const mediaFit = media ? objectFitRect(fit, w, h, media.width, media.height) : [0, 0, 1, 1] as [number, number, number, number];

    // Flatten all active layer passes into an execution plan so intermediate FBOs chain across both passes and layers.
    type Step = {
      layerIndex: number;
      passIndex: number;
      layer: ShaderLayer;
      program: ProgramEntry;
      downsample: number;
      feedback: boolean;
      controls: ShaderControl[];
      layerStart: boolean;
    };
    const steps: Step[] = [];
    for (let li = 0; li < entry.layers.length; li++) {
      const layer = entry.layers[li];
      if (layer.enabled === false) continue;
      const specs = entry.layerSpecs[li] ?? compiledSpecs(layer);
      for (let pi = 0; pi < specs.length; pi++) {
        const spec = specs[pi];
        const key = this.programKey(layer, pi, specs.length, spec.source);
        const prog = this.program(gl, key, spec.source, spec.preludeLines, spec.raw);
        if (!prog) return null;
        steps.push({
          layerIndex: li,
          passIndex: pi,
          layer,
          program: prog,
          downsample: spec.pass.downsample ?? layer.downsample ?? 1,
          feedback: Boolean(spec.pass.feedback),
          controls: spec.controls,
          layerStart: pi === 0,
        });
      }
    }
    if (!steps.length) return null;
    const usedFeedbackKeys = new Set<string>();

    let currentTex: WebGLTexture | null = media?.tex ?? null;
    let currentWidth = media?.width ?? w;
    let currentHeight = media?.height ?? h;
    let currentIsMedia = Boolean(media);
    let currentRect: [number, number, number, number] = media ? mediaFit : [0, 0, 1, 1];

    let origTex = currentTex;
    let origIsMedia = currentIsMedia;
    let origRect = currentRect;
    let opaque = !entry.media;
    let finalW = w;
    let finalH = h;

    const nowSec = performance.now() / 1000;
    const mouseX = this.pointerOverride ? this.pointerOverride.x : entry.mouse[0];
    const mouseY = this.pointerOverride ? this.pointerOverride.y : entry.mouse[1];
    const mouseDown = this.pointerOverride ? (this.pointerOverride.down ? 1 : 0) : entry.mouse[2];
    const mouseClick = this.pointerOverride
      ? (this.pointerOverride.clickTime ?? (this.pointerOverride.down ? 0 : -1))
      : (entry.mouse[3] >= 0 ? Math.max(0, nowSec - entry.mouse[3]) : -1);

    for (let s = 0; s < steps.length; s++) {
      const step = steps[s];
      const isFinal = s === steps.length - 1;
      if (step.layerStart) {
        origTex = currentTex;
        origIsMedia = currentIsMedia;
        origRect = currentRect;
      }

      const pw = Math.max(1, Math.round(w * step.downsample));
      const ph = Math.max(1, Math.round(h * step.downsample));
      if (isFinal) { finalW = pw; finalH = ph; }

      let fbTarget: FboTarget | null = null;
      let feedbackPair: FeedbackPair | null = null;
      let prevTex = this.dummyTex!;

      if (step.feedback) {
        const fbKey = `${step.layerIndex}:${step.layer.kind}:${step.passIndex}`;
        usedFeedbackKeys.add(fbKey);
        feedbackPair = this.ensureFeedback(gl, entry, fbKey, pw, ph);
        if (!feedbackPair) return null;
        const readTarget = feedbackPair.flip ? feedbackPair.b : feedbackPair.a;
        const writeTarget = feedbackPair.flip ? feedbackPair.a : feedbackPair.b;
        prevTex = readTarget.tex;
        if (!isFinal) {
          fbTarget = writeTarget;
        }
      } else if (!isFinal) {
        // Keep up to 8 size-keyed scratch FBOs in both editor and export/worker modes to avoid thrashing on mixed-downsample stacks.
        const free = (target: FboTarget) => target.tex !== currentTex && target.tex !== origTex;
        let slot = this.scratch.findIndex(target => free(target) && target.width === pw && target.height === ph);
        if (slot < 0) slot = this.scratch.length < 8 ? this.scratch.length : this.scratch.findIndex(free);
        const nextFbo = this.ensureFbo(gl, this.scratch[slot] ?? null, pw, ph);
        if (!nextFbo) return null;
        this.scratch[slot] = nextFbo;
        fbTarget = nextFbo;
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, fbTarget ? fbTarget.fb : null);
      gl.viewport(0, 0, pw, ph);

      const prog = step.program;
      if (this.activeProgram !== prog.program) {
        gl.useProgram(prog.program);
        this.activeProgram = prog.program;
      }

      const layerOpaque = packLayerColors(step.layer.colors, entry.el, this.colorScratch, entry.colorCache);
      if (isFinal && !entry.media) opaque = layerOpaque;
      const u = prog.uniforms;
      const set1f = (name: string, v: number) => { const loc = u.get(name); if (loc) gl.uniform1f(loc, v); };
      const set1i = (name: string, v: number) => { const loc = u.get(name); if (loc) gl.uniform1i(loc, v); };
      const set2f = (name: string, x: number, y: number) => { const loc = u.get(name); if (loc) gl.uniform2f(loc, x, y); };
      const set4f = (name: string, x: number, y: number, z: number, ww: number) => { const loc = u.get(name); if (loc) gl.uniform4f(loc, x, y, z, ww); };

      const colLoc = u.get('u_colors');
      if (colLoc) gl.uniform4fv(colLoc, this.colorScratch);
      set1i('u_count', step.layer.colors.length);
      set1f('u_time', baseTime * step.layer.speed);
      set1f('u_delta', dt);
      set1i('u_frame', entry.frameCount);
      set2f('u_resolution', pw, ph);
      set1f('u_dpr', pw / (entry.width || pw));
      set1f('u_scale', step.layer.scale);
      set4f('u_mouse', mouseX, mouseY, mouseDown, mouseClick);
      set2f('u_scroll', entry.scroll[0], entry.scroll[1]);
      set1i('u_pass', step.passIndex);
      set1i('u_output_srgb', isFinal ? 1 : 0);
      set1i('u_has_tex', currentTex ? 1 : 0);
      set1i('u_tex_media', currentIsMedia ? 1 : 0);
      set2f('u_tex_size', currentWidth, currentHeight);
      set4f('u_tex_rect', currentRect[0], currentRect[1], currentRect[2], currentRect[3]);
      set1i('u_has_orig', origTex ? 1 : 0);
      set1i('u_orig_media', origIsMedia ? 1 : 0);
      set4f('u_orig_rect', origRect[0], origRect[1], origRect[2], origRect[3]);
      set4f('u_media_rect', mediaFit[0], mediaFit[1], mediaFit[2], mediaFit[3]);

      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, currentTex ?? this.dummyTex!);
      set1i('u_tex', 0);

      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, origTex ?? this.dummyTex!);
      set1i('u_orig', 1);

      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      set1i('u_prev', 2);

      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, depthTex ?? this.dummyTex!);
      set1i('u_depth_map', 3);
      set1i('u_has_depth_map', depthTex ? 1 : 0);

      this.bindControlUniforms(gl, prog, step.layer, entry, step.controls);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // If the final pass itself has feedback:true, copy into its write target as well so u_prev updates next frame.
      if (isFinal && feedbackPair) {
        const writeTarget = feedbackPair.flip ? feedbackPair.a : feedbackPair.b;
        gl.bindFramebuffer(gl.FRAMEBUFFER, writeTarget.fb);
        gl.viewport(0, 0, pw, ph);
        set1i('u_output_srgb', 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        feedbackPair.flip = !feedbackPair.flip;
        feedbackPair.initialized = true;
      } else if (feedbackPair && fbTarget) {
        feedbackPair.flip = !feedbackPair.flip;
        feedbackPair.initialized = true;
        currentTex = fbTarget.tex;
        currentWidth = pw;
        currentHeight = ph;
        currentIsMedia = false;
        currentRect = [0, 0, 1, 1];
      } else if (fbTarget) {
        currentTex = fbTarget.tex;
        currentWidth = pw;
        currentHeight = ph;
        currentIsMedia = false;
        currentRect = [0, 0, 1, 1];
      }
    }

    // Prune stale feedback buffers after layer removal, reorder, or preset swap.
    for (const [key, pair] of entry.feedback) {
      if (!usedFeedbackKeys.has(key)) {
        this.deleteFbo(gl, pair.a);
        this.deleteFbo(gl, pair.b);
        entry.feedback.delete(key);
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { opaque, pw: finalW, ph: finalH };
  }
}
