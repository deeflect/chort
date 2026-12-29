import type { DesignIssue, DesignReport } from '../../shared/worker.ts';
import type { Node } from '../../shared/types.ts';
import type { Renderer } from '../render/apply.ts';
import { rect } from './measure.ts';
import { systemIssues, tokenKind } from '../../shared/system.ts';
import { isSystemFontFamily } from '../../shared/font-family.ts';
import { describeCrowd, findTextCrowding } from '../../shared/text-crowding.ts';
import { shaderStats } from '../../shared/shader.ts';

let paint: CanvasRenderingContext2D | null | undefined;
const resolved = new Map<string, [number, number, number, number] | null>(); // canvas readback is slow; computed colors repeat across nodes
function color(value: string): [number, number, number, number] | null {
  const match = value.match(/^rgba?\((\d+)[, ]+(\d+)[, ]+(\d+)(?:[, /]+([\d.]+))?\)$/);
  if (match) return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])];
  if (resolved.has(value)) return resolved.get(value)!;
  const out = readback(value);
  if (resolved.size > 512) resolved.clear();
  resolved.set(value, out);
  return out;
}
function readback(value: string): [number, number, number, number] | null {
  // Chromium keeps oklch(), lab(), color() and friends in computed styles; one sRGB canvas pixel resolves them.
  if (paint === undefined) { const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; paint = canvas.getContext('2d', { willReadFrequently: true }); }
  if (!paint) return null;
  paint.fillStyle = '#010203';
  const sentinel = paint.fillStyle;
  paint.fillStyle = value;
  if (paint.fillStyle === sentinel) return null;
  paint.clearRect(0, 0, 1, 1);
  paint.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
  return [r, g, b, a / 255];
}
function luminance(rgb: number[]): number {
  const [r, g, b] = rgb.map(n => { const v = n / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; });
  return .2126 * r + .7152 * g + .0722 * b;
}
// elementsFromPoint only sees the viewport, so scroll into view only when the element's center is outside the viewport; an unreachable board falls back to its ancestors.
function background(element: HTMLElement, foreground: number[] | null): { rgb?: number[]; ink?: number[]; unchecked?: boolean; scrolled?: boolean } {
  let box = element.getBoundingClientRect();
  let scrolled = false;
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  if (cx < 0 || cy < 0 || cx >= window.innerWidth || cy >= window.innerHeight) {
    element.scrollIntoView({ block: 'center', inline: 'center' });
    box = element.getBoundingClientRect();
    scrolled = true;
  }
  const root = element.getRootNode();
  const stack = (root instanceof ShadowRoot ? root : document).elementsFromPoint(box.x + box.width / 2, box.y + box.height / 2);
  const from = stack.indexOf(element);
  const behind: Element[] = from >= 0 ? stack.slice(from) : [];
  if (from < 0) for (let layer: Element | null = element; layer; layer = layer.parentElement) behind.push(layer);
  // Paint the text and a neighbouring background pixel together. Group opacity fades both onto the next backdrop.
  const ink = foreground ? foreground.slice(0, 3).map(c => c * foreground[3]) : [0, 0, 0];
  ink.push(foreground?.[3] ?? 0);
  const paper = [0, 0, 0, 0];
  for (const layer of behind) {
    const css = getComputedStyle(layer);
    const opacity = Number(css.opacity || 1), group = opacity < 1 && layer.contains(element);
    if (paper[3] < 1 && (css.backgroundImage !== 'none' || layer.querySelector(':scope > canvas'))) return { unchecked: true, scrolled };
    const bg = color(css.backgroundColor) ?? [0, 0, 0, 0];
    for (const pixel of [ink, paper]) {
      const weight = (1 - pixel[3]) * bg[3] * (group ? 1 : opacity);
      for (let i = 0; i < 3; i++) pixel[i] = (pixel[i] + weight * bg[i]) * (group ? opacity : 1);
      pixel[3] = (pixel[3] + weight) * (group ? opacity : 1);
    }
  }
  const onWhite = (pixel: number[]) => pixel.slice(0, 3).map(c => c + 255 * (1 - pixel[3]));
  return { rgb: onWhite(paper), ink: onWhite(ink), scrolled };
}

const COLOR_TOKEN = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|oklch|color)\(.+\))$/i;
const RAW_COLOR_LITERAL = /(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|\b(?:rgba?|hsla?|oklch|color)\([^)]*\))/gi;
const COLOR_STYLE_PROP = /^(?:color|background|background-color|border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?(?:-color)?|outline(?:-color)?|fill|stroke)$/;

// Removes balanced function calls (var(...), url(...), color-mix(...)) and relative-color functions referencing var()
// so SVG paint servers (`fill: url(#abc)`), var fallbacks, and token-derived relative colors never false-positive as raw colors.
function stripNonRawColorCalls(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; ) {
    const rest = value.slice(i);
    const fn = /^(?:var|url|color-mix|rgba?|hsla?|oklch|color)\(/i.exec(rest);
    if (!fn) { out += value[i++]; continue; }
    const name = fn[0].slice(0, -1).toLowerCase();
    let depth = 1, end = i + fn[0].length;
    while (end < value.length && depth > 0) {
      if (value[end] === '(') depth++;
      else if (value[end] === ')') depth--;
      end++;
    }
    const call = value.slice(i, end);
    const skip = name === 'var' || name === 'url' || name === 'color-mix' || /\bvar\(/i.test(call);
    out += skip ? ' ' : call;
    i = end;
  }
  return out;
}

function canvasContext(): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null {
  try {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(1, 1).getContext('2d');
    if (typeof document !== 'undefined') return document.createElement('canvas').getContext('2d');
  } catch { /* fallback to pure-JS normalizer */ }
  return null;
}

function normalizeColorPure(raw: string): string {
  const v = raw.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    const full = hex[1].length <= 4 ? [...hex[1]].map(c => c + c).join('') : hex[1];
    const [r, g, b, a = 255] = (full.match(/../g) ?? []).map(x => parseInt(x, 16));
    return a === 255 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+(a / 255).toFixed(4)})`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)(%?)[,\s]+([\d.]+)(%?)[,\s]+([\d.]+)(%?)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(v);
  if (rgb) {
    const ch = (n: string, pct: string) => Math.max(0, Math.min(255, Math.round(pct ? Number(n) * 2.55 : Number(n))));
    const r = ch(rgb[1], rgb[2]), g = ch(rgb[3], rgb[4]), b = ch(rgb[5], rgb[6]);
    const a = rgb[7] === undefined ? 1 : Math.max(0, Math.min(1, Number(rgb[7]) / (rgb[8] ? 100 : 1)));
    return a === 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+a.toFixed(4)})`;
  }
  const hsl = /^hsla?\(\s*(-?[\d.]+)(deg|rad|grad|turn)?[,\s]+([\d.]+)%[,\s]+([\d.]+)%(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(v);
  if (hsl) {
    let h = Number(hsl[1]);
    if (hsl[2] === 'rad') h = h * 180 / Math.PI;
    else if (hsl[2] === 'grad') h = h * 0.9;
    else if (hsl[2] === 'turn') h = h * 360;
    h = ((h % 360) + 360) % 360;
    const s = Math.max(0, Math.min(100, Number(hsl[3]))) / 100;
    const l = Math.max(0, Math.min(100, Number(hsl[4]))) / 100;
    const c = (1 - Math.abs(2 * l - 1)) * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = l - c / 2;
    const [r1, g1, b1] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
    const r = Math.round((r1 + m) * 255), g = Math.round((g1 + m) * 255), b = Math.round((b1 + m) * 255);
    const a = hsl[5] === undefined ? 1 : Math.max(0, Math.min(1, Number(hsl[5]) / (hsl[6] ? 100 : 1)));
    return a === 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${+a.toFixed(4)})`;
  }
  if (/^(?:oklch|color)\(.+\)$/.test(v)) return v.replace(/\s+/g, ' ');
  return '';
}

export function createColorNormalizer(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = canvasContext()) {
  const cache = new Map<string, string>();
  return (value: string): string => {
    const key = value.trim();
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    let normalized = '';
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillStyle = key;
      const a = String(ctx.fillStyle);
      ctx.fillStyle = '#ffffff';
      ctx.fillStyle = key;
      const b = String(ctx.fillStyle);
      normalized = a === b ? a : '';
    } else {
      normalized = normalizeColorPure(key);
    }
    cache.set(key, normalized);
    return normalized;
  };
}

function parseRgba(normalized: string): [number, number, number, number] | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(normalized);
  if (hex) return [parseInt(hex[1].slice(0, 2), 16), parseInt(hex[1].slice(2, 4), 16), parseInt(hex[1].slice(4, 6), 16), 1];
  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i.exec(normalized);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), rgb[4] === undefined ? 1 : Number(rgb[4])];
  return null;
}

function resolveColorTokenValue(tokens: Record<string, string>, name: string): string {
  const seen = new Set<string>();
  let current = name;
  while (!seen.has(current)) {
    seen.add(current);
    const value = tokens[current]?.trim() ?? '';
    const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
    if (!ref || !Object.hasOwn(tokens, ref[1])) return value;
    current = ref[1];
  }
  return '';
}

const WILL_CHANGE_FIXED = new Set([
  'transform', 'perspective', 'filter', 'backdrop-filter', '-webkit-backdrop-filter',
  'transform-style', 'contain', 'translate', 'rotate', 'scale', 'zoom',
]);

export type FixedContainingStyle = Partial<Pick<CSSStyleDeclaration,
  'display' | 'transform' | 'translate' | 'rotate' | 'scale' | 'perspective' |
  'filter' | 'backdropFilter' | 'contain' | 'willChange' | 'transformStyle' | 'zoom'
>> & {
  webkitBackdropFilter?: string;
  'backdrop-filter'?: string;
  '-webkit-backdrop-filter'?: string;
  'transform-style'?: string;
  'will-change'?: string;
  getPropertyValue?: (property: string) => string;
};

export function containsFixed(style: FixedContainingStyle): boolean {
  const read = (camel: keyof FixedContainingStyle, kebab?: string): string => {
    const direct = style[camel] ?? (kebab ? style[kebab as keyof FixedContainingStyle] : undefined);
    if (typeof direct === 'string' || typeof direct === 'number') return String(direct).trim().toLowerCase();
    return style.getPropertyValue?.(kebab ?? String(camel)).trim().toLowerCase() ?? '';
  };
  if (read('display') === 'contents') return false;
  for (const prop of ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter'] as const) {
    const val = read(prop);
    if (val && val !== 'none') return true;
  }
  const backdrop = read('backdropFilter', 'backdrop-filter') || read('webkitBackdropFilter', '-webkit-backdrop-filter');
  if (backdrop && backdrop !== 'none') return true;
  if (read('transformStyle', 'transform-style') === 'preserve-3d') return true;
  const contain = read('contain');
  if (contain && contain !== 'none' && contain.split(/\s+/).some(token => token === 'paint' || token === 'layout' || token === 'strict' || token === 'content')) return true;
  const willChange = read('willChange', 'will-change');
  if (willChange && willChange !== 'auto' && willChange.split(',').some(token => WILL_CHANGE_FIXED.has(token.trim()))) return true;
  const zoom = read('zoom');
  if (zoom && zoom !== 'normal') {
    const factor = zoom.endsWith('%') ? Number(zoom.slice(0, -1)) / 100 : Number(zoom);
    if (Number.isFinite(factor) && factor > 0 && factor !== 1) return true;
  }
  return false;
}

function checkOnce(renderer: Renderer, rootId: string, platformFonts?: Record<string, string[]>, only?: string[]): DesignReport {
  const onlySet = only ? new Set(only) : null;
  const issues: DesignIssue[] = [];
  const root = renderer.doc.nodes[rootId];
  if (!root) return { issues: [{ rule: 'overflow', nodeId: rootId, message: 'Node not found' }] };
  // Hidden layers (display:none on self or ancestor, visibility:hidden) are skipped by every check.
  const members = Object.values(renderer.doc.nodes).filter(node => {
    let parent: Node | undefined = node;
    while (parent) { if (parent.id === rootId) return true; parent = renderer.doc.nodes[parent.parent]; }
    return false;
  }).filter(node => renderer.element(node.id)?.checkVisibility?.({ visibilityProperty: true }) !== false);
  const hasColorTokens = Object.keys(renderer.doc.tokens).some(name => tokenKind(renderer.doc, name) === 'color');
  const normalizeColor = hasColorTokens ? createColorNormalizer() : null;
  type ColorPalette = { byNorm: Map<string, string>; entries: { name: string; raw: string; rgba: [number, number, number, number] | null }[] };
  const palettes = new Map<string, ColorPalette>();
  const paletteFor = (theme?: string): ColorPalette => {
    const key = theme && renderer.doc.themes?.[theme] ? theme : '';
    let palette = palettes.get(key);
    if (palette) return palette;
    const byNorm = new Map<string, string>();
    const entries: ColorPalette['entries'] = [];
    if (normalizeColor) {
      const merged = key ? { ...renderer.doc.tokens, ...renderer.doc.themes![key] } : renderer.doc.tokens;
      for (const name of Object.keys(merged)) {
        const resolved = resolveColorTokenValue(merged, name);
        if (!COLOR_TOKEN.test(resolved)) continue;
        const normalized = normalizeColor(resolved);
        if (!normalized) continue;
        if (!byNorm.has(normalized)) byNorm.set(normalized, name);
        entries.push({ name, raw: resolved, rgba: parseRgba(normalized) });
      }
    }
    palette = { byNorm, entries };
    palettes.set(key, palette);
    return palette;
  };
  const nearestColorToken = (palette: ColorPalette, normalized: string) => {
    const target = parseRgba(normalized);
    if (!target) return undefined;
    let best: { name: string; raw: string } | undefined;
    let bestDist = Infinity;
    for (const entry of palette.entries) {
      if (!entry.rgba) continue;
      const dist = (entry.rgba[0] - target[0]) ** 2 + (entry.rgba[1] - target[1]) ** 2 + (entry.rgba[2] - target[2]) ** 2 + ((entry.rgba[3] - target[3]) * 255) ** 2;
      if (dist < bestDist) { bestDist = dist; best = entry; }
    }
    return best;
  };
  const themeOf = (node: Node) => {
    let at: Node | undefined = node;
    while (at) { if (at.theme) return at.theme; at = renderer.doc.nodes[at.parent]; }
    return undefined;
  };
  let scrolled = false;
  const artboard = (node: Node) => { let current = node; while (renderer.doc.nodes[current.parent]) current = renderer.doc.nodes[current.parent]; return current; };
  for (const node of members) {
    if (onlySet && !onlySet.has(node.id)) continue;
    const element = renderer.element(node.id), box = rect(renderer, node.id);
    if (!element || !box) continue;
    const css = getComputedStyle(element);
    const board = artboard(node);
    const isMedia = node.type === 'image' || node.type === 'video' || node.type === 'svg';
    let fixed = css.position === 'fixed' && css.display !== 'contents';
    const ancestors: Node[] = [];
    let current = renderer.doc.nodes[node.parent];
    while (current) {
      const currentEl = renderer.element(current.id);
      const currentCss = currentEl ? getComputedStyle(currentEl) : null;
      if (fixed && currentCss && containsFixed(currentCss)) fixed = false;
      const overflow = currentCss?.overflow ?? '';
      if (!fixed) {
        // Media cropped inside a clipping ancestor is intentional; stop walking since the clip also prevents artboard escape.
        if (isMedia && current.id !== board.id && /hidden|clip/.test(overflow)) break;
        // A scroller brings its content into view, so nothing from it outward bounds the node.
        if (current.id !== board.id && /scroll|auto/.test(overflow)) break;
        if (current.id === board.id || /hidden|clip/.test(overflow)) ancestors.push(current);
      } else if (current.id === board.id) {
        ancestors.push(current);
      }
      if (currentCss?.position === 'fixed' && currentCss.display !== 'contents') fixed = true;
      current = renderer.doc.nodes[current.parent];
    }
    for (const boundary of ancestors) {
      const outer = rect(renderer, boundary.id);
      if (outer && (box.x < outer.x - .5 || box.y < outer.y - .5 || box.x + box.width > outer.x + outer.width + .5 || box.y + box.height > outer.y + outer.height + .5)) { issues.push({ rule: 'overflow', nodeId: node.id, message: `${node.name} leaves ${boundary.name}; resize or wrap it, or let ${boundary.name} grow` }); break; }
    }
    const mediaEl = element.tagName === 'IMG' || element.tagName === 'VIDEO' ? element : element.querySelector(':scope > img[data-shader-source], :scope > video[data-shader-source]');
    if (mediaEl && (mediaEl.tagName === 'IMG' && (mediaEl as HTMLImageElement).complete && !(mediaEl as HTMLImageElement).naturalWidth ||
        mediaEl.tagName === 'VIDEO' && (!mediaEl.getAttribute('src') || (mediaEl as HTMLVideoElement).error))) {
      issues.push({ rule: 'missing-media', nodeId: node.id, message: `${node.name} has no available ${node.type} source` });
    }
    if (node.shader) {
      const stats = shaderStats(node.shader);
      const fullResPx = stats.fullResPasses * box.width * box.height;
      if (stats.passes > 6 || fullResPx > 8_000_000) {
        issues.push({ rule: 'shader-budget', nodeId: node.id, message: `${node.name} shader uses ${stats.passes} passes (${Math.round(fullResPx / 1e6 * 10) / 10} MP full-res); downsample soft passes to 0.5× or 0.25×` });
      }
    }
    if (node.type === 'text') {
      if (['clip', 'hidden'].includes(css.overflowY) && !(parseInt(css.webkitLineClamp) > 0) && element.scrollHeight > element.clientHeight + 1) issues.push({ rule: 'overflow', nodeId: node.id, message: `${node.name} text is clipped vertically; let its height grow` });
      if (css.textOverflow !== 'ellipsis' && element.scrollWidth > element.clientWidth + 1) issues.push({ rule: 'overflow', nodeId: node.id, message: `${node.name} text exceeds its box; widen it or let it wrap` });
      const size = Number.parseFloat(css.fontSize);
      if (size < 12) issues.push({ rule: 'tiny-text', nodeId: node.id, message: `${node.name} is ${size}px; use 12px or more` });
      const fg = color(css.color), bg = background(element, fg);
      if (bg.scrolled) scrolled = true;
      if (bg.unchecked) issues.push({ rule: 'contrast', nodeId: node.id, message: `${node.name} is over an image or gradient`, status: 'unchecked' });
      else if (bg.rgb && bg.ink && fg) {
        const a = luminance(bg.ink), b = luminance(bg.rgb), ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        const threshold = size >= 24 || (size >= 18.66 && Number(css.fontWeight) >= 700) ? 3 : 4.5;
        if (ratio < threshold) issues.push({ rule: 'contrast', nodeId: node.id, message: `${node.name} contrast is ${ratio.toFixed(1)}:1, needs ${threshold}:1` });
      }
      // Verify the families that paint text: a span can set its own family, so the node's may paint nothing.
      const painted = new Set<string>();
      const collect = (at: Element) => {
        if ([...at.childNodes].some(child => child.nodeType === 3 && child.textContent?.trim())) painted.add(getComputedStyle(at).fontFamily.split(',')[0]?.replace(/["']/g, '').trim());
        for (const child of at.children) if (!child.hasAttribute('data-node-id')) collect(child);
      };
      collect(element);
      const fonts = platformFonts?.[node.id];
      for (const family of painted) {
        if (!family || isSystemFontFamily(family)) continue;
        // Chromium reports no fonts for text it has not laid out; that is unknown, not a substitution.
        if (!fonts?.length) issues.push({ rule: 'missing-font', nodeId: node.id, message: `${family} is unverified: the browser reported no rendered font for this text`, status: 'unchecked' });
        // Static faces report their face name ("Geist SemiBold" for the family Geist).
        else if (!fonts.some(name => name.toLowerCase().startsWith(family.toLowerCase()))) issues.push({ rule: 'missing-font', nodeId: node.id, message: `${family} fell back to ${fonts.join(', ')}; pick a family from get_font_family_info` });
      }
    }
    if (node.id === board.id && node.styles.some(([name, value]) => name === 'height' && /px$/.test(value)) && element.scrollHeight > element.clientHeight + 1) issues.push({ rule: 'artboard-fit', nodeId: node.id, message: `${node.name} content exceeds fixed height; set height to fit-content` });
    const styleEntries: [string, string, string?][] = [
      ...node.styles.map(([p, v]): [string, string, string?] => [p, v]),
      ...Object.entries(node.states ?? {}).flatMap(([state, pairs]) =>
        pairs.map(([p, v]): [string, string, string?] => [p, v, state])),
    ];
    const palette = normalizeColor ? paletteFor(themeOf(node)) : null;
    if (normalizeColor && palette) for (const [property, value, state] of styleEntries) {
      if (!COLOR_STYLE_PROP.test(property)) continue;
      if (property === 'background' && /gradient\(/i.test(value)) continue;
      const stripped = stripNonRawColorCalls(value);
      const label = state ? `${state}:${property}` : property;
      for (const match of stripped.matchAll(RAW_COLOR_LITERAL)) {
        const raw = match[0].trim();
        const normalized = normalizeColor(raw);
        if (!normalized) continue;
        const exact = palette.byNorm.get(normalized);
        if (exact) {
          issues.push({ rule: 'off-token', nodeId: node.id, message: `${label} ${raw} → write var(${exact})` });
        } else {
          const near = nearestColorToken(palette, normalized);
          const hint = near ? `nearest var(${near.name}) is ${near.raw}, use it or add the token` : 'use var(--name) or add the token';
          issues.push({ rule: 'off-token', nodeId: node.id, message: `${label} ${raw} matches no token; ${hint}` });
        }
      }
    }
    for (const [property, value, state] of styleEntries) for (const match of value.matchAll(/var\(\s*(--[\w-]+)/g)) {
      const rest = value.slice(match.index! + match[0].length, value.indexOf(')', match.index!));
      if (!css.getPropertyValue(match[1]).trim() && !rest.includes(',')) {
        issues.push({ rule: 'off-token', nodeId: node.id, message: `${state ? `${state}:${property}` : property} references undefined ${match[1]}` });
      }
    }
  }
  issues.push(...systemIssues(renderer.doc, rootId, members));
  const parents = new Set(members.map(node => node.parent));
  for (const id of parents) {
    const rows = members.filter(node => node.parent === id && node.type === 'frame').sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
    if (rows.length < 3) continue;
    const children = rows.map(row => members.filter(node => node.parent === row.id).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
    if (onlySet && !children.some(row => row.some(cell => onlySet.has(cell.id)))) continue; // lanes only flag cells
    // Lanes need like rows stacked top to bottom: the same cell count, with the same cell type in each column.
    const boxes = rows.map(row => rect(renderer, row.id));
    if (boxes.some((box, index) => !box || index > 0 && box.y < boxes[index - 1]!.y + boxes[index - 1]!.height - 1)) continue;
    if (children[0].length < 2 || children.some(row => row.length !== children[0].length || row.some((cell, index) => cell.type !== children[0][index].type))) continue;
    for (let index = 0; index < children[0].length; index++) {
      const maybeColumn = children.map(row => rect(renderer, row[index].id));
      if (maybeColumn.some(b => !b)) continue;
      const column = maybeColumn as NonNullable<typeof maybeColumn[number]>[];
      const pinned = (coords: number[]) => Math.max(...coords) - Math.min(...coords) < 1.5;
      for (const edge of ['x', 'right'] as const) {
        // A column pinned on one edge is aligned there; the other edge follows its content.
        if (pinned(edge === 'x' ? column.map(box => box.x + box.width) : column.map(box => box.x))) continue;
        // Left-aligned text ends wherever its last glyph does, so its right edge is no lane.
        const cells = children.map(row => row[index]).filter(node => { const el = edge === 'right' && node.type === 'text' ? renderer.element(node.id) : null; return !el || !/^(?:start|left)$/.test(getComputedStyle(el).textAlign); });
        const coords = cells.map(cell => { const b = rect(renderer, cell.id)!; return edge === 'x' ? b.x : b.x + b.width; });
        const expected = coords.slice().sort((a, b) => a - b)[Math.floor(coords.length / 2)];
        cells.forEach((cell, cellIndex) => { const delta = Math.abs(coords[cellIndex] - expected); if (delta >= 1 && delta <= 8) issues.push({ rule: 'lanes', nodeId: cell.id, message: `${cell.name} misses ${edge} lane by ${delta.toFixed(1)}px` }); });
      }
    }
  }
  const rootEl = renderer.element(rootId);
  if (rootEl) for (const c of findTextCrowding(rootEl).items) {
    const aId = c.a.node, bId = c.b.node;
    const nodeId = onlySet && bId && onlySet.has(bId) && (!aId || !onlySet.has(aId)) ? bId : (aId ?? bId ?? rootId);
    if (renderer.doc.nodes[nodeId]) issues.push({ rule: 'crowding', nodeId, message: describeCrowd({ ...c, a: { ...c.a, src: c.a.node }, b: { ...c.b, src: c.b.node } }) });
  }
  if (scrolled && typeof window !== 'undefined') window.scrollTo(0, 0);
  return { issues: onlySet ? issues.filter(issue => onlySet.has(issue.nodeId)) : issues };
}

export function previewWidth(renderer: Renderer, rootId: string, width: number) {
  const host = renderer.hosts?.get(rootId) ?? (typeof document !== 'undefined' ? document.querySelector<HTMLElement>(`[data-artboard-id="${CSS.escape(rootId)}"]`) : null);
  const inner = renderer.element(rootId) ?? host?.shadowRoot?.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(rootId)}"]`) ?? null;
  const prevHost = host ? [host.style.getPropertyValue('width'), host.style.getPropertyPriority('width')] as const : null;
  const prevInner = inner ? [inner.style.getPropertyValue('width'), inner.style.getPropertyPriority('width')] as const : null;
  const restore = (el: HTMLElement | null, prev: readonly [string, string] | null) => {
    if (!el || !prev) return;
    if (prev[0]) el.style.setProperty('width', prev[0], prev[1]);
    else el.style.removeProperty('width');
  };
  if (host) host.style.width = `${width}px`;
  if (inner) inner.style.width = `${width}px`;
  return () => {
    restore(host, prevHost);
    restore(inner, prevInner);
  };
}

export function check(renderer: Renderer, rootId: string, platformFonts?: Record<string, string[]>, widths?: number[], only?: string[]): DesignReport {
  if (!widths?.length) return checkOnce(renderer, rootId, platformFonts, only);
  if (!renderer.doc.nodes[rootId]) return { issues: [{ rule: 'overflow', nodeId: rootId, message: 'Node not found' }] };
  const issues: DesignIssue[] = [];
  for (const width of widths) {
    if (!Number.isFinite(width) || width <= 0) continue;
    const restore = previewWidth(renderer, rootId, width);
    try {
      for (const issue of checkOnce(renderer, rootId, platformFonts, only).issues) {
        issues.push({ ...issue, width, message: `[${width}px] ${issue.message}` });
      }
    } finally { restore(); }
  }
  return { issues };
}
