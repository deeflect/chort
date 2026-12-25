import type { Box, Computed } from '../../shared/worker.ts';
import type { Renderer } from '../render/apply.ts';

export function rect(renderer: Renderer, id: string): Box | null {
  const element = renderer.element(id);
  if (!element) return null;
  const box = element.getBoundingClientRect();
  return { x: box.x, y: box.y, width: box.width, height: box.height };
}

export function measure(renderer: Renderer, ids: string[]): Record<string, Box | null> {
  return Object.fromEntries(ids.map(id => [id, rect(renderer, id)]));
}

const SHORTHANDS = ['margin', 'padding', 'gap', 'overflow', 'border', 'border-radius'];

export function computed(renderer: Renderer, ids: string[], properties?: string[]): Record<string, Computed | null> {
  return Object.fromEntries(ids.map(id => {
    const element = renderer.element(id), box = rect(renderer, id);
    if (!element || !box) return [id, null];
    const styles = getComputedStyle(element);
    if (properties?.length) {
      return [id, { box, styles: Object.fromEntries(properties.map(name => [name, styles.getPropertyValue(name)])) }];
    }
    const out: Record<string, string> = Object.fromEntries(Array.from(styles).map(name => [name, styles.getPropertyValue(name)]));
    // getComputedStyle iteration omits CSS shorthands; fill the design shorthands explicitly.
    for (const name of SHORTHANDS) {
      if (!Object.hasOwn(out, name)) {
        const value = styles.getPropertyValue(name);
        if (value) out[name] = value;
      }
    }
    return [id, { box, styles: out }];
  }));
}

const FIT_MAX = 16_000;
const clampFit = (n: number) => Math.max(1, Math.min(FIT_MAX, Math.ceil(n)));

// Measures content-fitted CSS width/height for a frame/artboard (respecting box-sizing) without mutating persisted styles.
export function measureContent(renderer: Renderer, id: string, axes: 'height' | 'width' | 'both'): { width: number; height: number } | null {
  const el = renderer.element(id);
  if (!el) return null;
  const saved = {
    width: el.style.width, height: el.style.height,
    minWidth: el.style.minWidth, maxWidth: el.style.maxWidth,
    minHeight: el.style.minHeight, maxHeight: el.style.maxHeight,
  };
  const clipParent = (node: Element): boolean => {
    for (let at = node.parentElement; at && at !== el; at = at.parentElement) {
      const ov = getComputedStyle(at);
      if (/hidden|clip|scroll|auto/.test(`${ov.overflowX} ${ov.overflowY}`)) return true;
    }
    return false;
  };
  const boxInsets = () => {
    const cs = getComputedStyle(el);
    const borderBox = cs.boxSizing === 'border-box';
    const padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    const padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    const bL = parseFloat(cs.borderLeftWidth) || 0, bR = parseFloat(cs.borderRightWidth) || 0;
    const bT = parseFloat(cs.borderTopWidth) || 0, bB = parseFloat(cs.borderBottomWidth) || 0;
    return { borderBox, padR, padB, bR, bB, hChrome: borderBox ? 0 : padL + padR + bL + bR, vChrome: borderBox ? 0 : padT + padB + bT + bB };
  };
  try {
    const initial = el.getBoundingClientRect();
    const initInsets = boxInsets();
    let width = clampFit(initial.width - initInsets.hChrome);
    let height = clampFit(initial.height - initInsets.vChrome);
    if (axes === 'width' || axes === 'both') {
      el.style.width = 'fit-content';
      el.style.minWidth = '0px';
      el.style.maxWidth = 'none';
      void el.offsetWidth;
      const box = el.getBoundingClientRect();
      const { padR, bR, hChrome } = boxInsets();
      let maxW = Math.max(box.width, el.scrollWidth + bR * 2);
      for (const child of el.querySelectorAll('[data-node-id]')) {
        if (clipParent(child)) continue;
        const cbox = child.getBoundingClientRect();
        if (cbox.width > 0 || cbox.height > 0) maxW = Math.max(maxW, cbox.right - box.left + padR + bR);
      }
      width = clampFit(maxW - hChrome);
      if (axes === 'both') el.style.width = `${width}px`;
    }
    if (axes === 'height' || axes === 'both') {
      el.style.height = 'auto';
      el.style.minHeight = '0px';
      el.style.maxHeight = 'none';
      void el.offsetHeight;
      const box = el.getBoundingClientRect();
      const { padB, bB, vChrome } = boxInsets();
      let maxH = Math.max(box.height, el.scrollHeight + bB * 2);
      for (const child of el.querySelectorAll('[data-node-id]')) {
        if (clipParent(child)) continue;
        const cbox = child.getBoundingClientRect();
        if (cbox.width > 0 || cbox.height > 0) maxH = Math.max(maxH, cbox.bottom - box.top + padB + bB);
      }
      height = clampFit(maxH - vChrome);
    }
    return { width, height };
  } finally {
    el.style.width = saved.width;
    el.style.height = saved.height;
    el.style.minWidth = saved.minWidth;
    el.style.maxWidth = saved.maxWidth;
    el.style.minHeight = saved.minHeight;
    el.style.maxHeight = saved.maxHeight;
  }
}

type Pad = { l: number; t: number; r: number; b: number };
const ZERO_PAD: Pad = { l: 0, t: 0, r: 0, b: 0 };
const MAX_SPILL = 2048;

function stripParens(value: string): string {
  let out = '', depth = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0) out += ch;
  }
  return out;
}

function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let start = 0, depth = 0;
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (ch === ',' && depth === 0) { parts.push(value.slice(start, i)); start = i + 1; }
  }
  parts.push(value.slice(start));
  return parts;
}

function pxValues(value: string): number[] {
  return [...stripParens(value).matchAll(/-?\d+(?:\.\d+)?px\b/gi)].map(m => parseFloat(m[0]));
}

function shadowPad(value: string): Pad {
  if (!value || value === 'none') return ZERO_PAD;
  let l = 0, t = 0, r = 0, b = 0;
  for (const part of splitTopLevel(value)) {
    if (/\binset\b/i.test(part)) continue;
    const [ox = 0, oy = 0, blur = 0, spread = 0] = pxValues(part);
    const reach = Math.ceil(Math.max(0, blur) * 2) + Math.max(0, spread);
    l = Math.max(l, Math.ceil(Math.max(0, reach - ox)));
    r = Math.max(r, Math.ceil(Math.max(0, reach + ox)));
    t = Math.max(t, Math.ceil(Math.max(0, reach - oy)));
    b = Math.max(b, Math.ceil(Math.max(0, reach + oy)));
  }
  return { l, t, r, b };
}

function filterPad(value: string): Pad {
  if (!value || value === 'none') return ZERO_PAD;
  let l = 0, t = 0, r = 0, b = 0;
  for (let i = 0; i < value.length; i++) {
    const m = /([a-z-]+)\(/iy;
    m.lastIndex = i;
    const match = m.exec(value);
    if (!match) continue;
    const name = match[1].toLowerCase();
    let depth = 1, j = m.lastIndex;
    while (j < value.length && depth > 0) {
      if (value[j] === '(') depth++;
      else if (value[j] === ')') depth--;
      j++;
    }
    const args = value.slice(m.lastIndex, j - 1);
    i = j - 1;
    if (name === 'blur') {
      const px = parseFloat(args) || 0;
      const reach = Math.ceil(Math.max(0, px) * 3.5);
      l += reach; t += reach; r += reach; b += reach;
    } else if (name === 'drop-shadow') {
      const [ox = 0, oy = 0, blur = 0] = pxValues(args);
      const reach = Math.ceil(Math.max(0, blur) * 3.5);
      l += Math.ceil(Math.max(0, reach - ox));
      r += Math.ceil(Math.max(0, reach + ox));
      t += Math.ceil(Math.max(0, reach - oy));
      b += Math.ceil(Math.max(0, reach + oy));
    }
  }
  return { l, t, r, b };
}

function transformScale(value: string): number {
  if (!value || value === 'none') return 1;
  try {
    const m = new DOMMatrix(value);
    const scale = Math.max(1, Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
    return Number.isFinite(scale) ? Math.min(scale, 16) : 1;
  } catch { return 1; }
}

// Conservative upper bound of painted overflow outside an unclipped board; trimmed to real pixels by the caller.
export function paintBounds(renderer: Renderer, id: string): Box | null {
  const el = renderer.element(id);
  if (!el) return null;
  const root = el.getBoundingClientRect();
  if (root.width <= 0 || root.height <= 0) return null;
  const rootStyle = getComputedStyle(el);
  const spillX = rootStyle.overflowX === 'visible';
  const spillY = rootStyle.overflowY === 'visible';
  if (!spillX && !spillY) return null;

  let minX = root.x, minY = root.y, maxX = root.x + root.width, maxY = root.y + root.height;
  const walk = (node: Element, clip: Pad, inheritedFilter: Pad) => {
    const s = getComputedStyle(node);
    if (s.display === 'none' || parseFloat(s.opacity) === 0) return;
    const r = node.getBoundingClientRect();
    const scale = transformScale(s.transform);
    const bs = shadowPad(s.boxShadow), ts = shadowPad(s.textShadow), fl = filterPad(s.filter);
    const out = s.outlineStyle !== 'none' ? (parseFloat(s.outlineWidth) || 0) + Math.max(0, parseFloat(s.outlineOffset) || 0) : 0;
    const flL = Math.ceil(fl.l * scale), flT = Math.ceil(fl.t * scale), flR = Math.ceil(fl.r * scale), flB = Math.ceil(fl.b * scale);
    const padL = Math.ceil(Math.max(bs.l, ts.l, out) * scale) + flL + inheritedFilter.l;
    const padT = Math.ceil(Math.max(bs.t, ts.t, out) * scale) + flT + inheritedFilter.t;
    const padR = Math.ceil(Math.max(bs.r, ts.r, out) * scale) + flR + inheritedFilter.r;
    const padB = Math.ceil(Math.max(bs.b, ts.b, out) * scale) + flB + inheritedFilter.b;
    const contentR = node instanceof HTMLElement && s.overflowX === 'visible' ? Math.max(r.right, r.left + node.scrollWidth) : r.right;
    const contentB = node instanceof HTMLElement && s.overflowY === 'visible' ? Math.max(r.bottom, r.top + node.scrollHeight) : r.bottom;
    if (s.visibility !== 'hidden' && (r.width > 0 || r.height > 0 || contentR > r.left || contentB > r.top || padL || padT || padR || padB)) {
      const cl = Math.max(clip.l, r.left - padL);
      const ct = Math.max(clip.t, r.top - padT);
      const cr = Math.min(clip.r, contentR + padR);
      const cb = Math.min(clip.b, contentB + padB);
      if (cr > cl && cb > ct) {
        if (spillX) { minX = Math.min(minX, cl); maxX = Math.max(maxX, cr); }
        if (spillY) { minY = Math.min(minY, ct); maxY = Math.max(maxY, cb); }
      }
    }
    const nextClip: Pad = node === el ? clip : {
      l: s.overflowX !== 'visible' ? Math.max(clip.l, r.left) : clip.l,
      t: s.overflowY !== 'visible' ? Math.max(clip.t, r.top) : clip.t,
      r: s.overflowX !== 'visible' ? Math.min(clip.r, r.right) : clip.r,
      b: s.overflowY !== 'visible' ? Math.min(clip.b, r.bottom) : clip.b,
    };
    const nextFilter: Pad = { l: inheritedFilter.l + flL, t: inheritedFilter.t + flT, r: inheritedFilter.r + flR, b: inheritedFilter.b + flB };
    for (const child of node.children) {
      if (child.localName === 'canvas' && child.getAttribute('aria-hidden') === 'true') continue;
      walk(child, nextClip, nextFilter);
    }
  };
  walk(el, { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity }, ZERO_PAD);

  const padL = spillX ? Math.min(MAX_SPILL, Math.ceil(Math.max(0, root.x - minX))) : 0;
  const padT = spillY ? Math.min(MAX_SPILL, Math.ceil(Math.max(0, root.y - minY))) : 0;
  const padR = spillX ? Math.min(MAX_SPILL, Math.ceil(Math.max(0, maxX - (root.x + root.width)))) : 0;
  const padB = spillY ? Math.min(MAX_SPILL, Math.ceil(Math.max(0, maxY - (root.y + root.height)))) : 0;
  if (!padL && !padT && !padR && !padB) return null;
  return { x: root.x - padL, y: root.y - padT, width: root.width + padL + padR, height: root.height + padT + padB };
}
