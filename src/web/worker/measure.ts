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
