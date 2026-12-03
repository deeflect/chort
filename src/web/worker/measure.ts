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
