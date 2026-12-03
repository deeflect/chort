import { generateKeyBetween } from 'fractional-indexing';
import type { Doc, Node } from '../../shared/types.ts';
export const compareOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function childrenIndex(doc: Doc): Map<string, Node[]> {
  const index = new Map<string, Node[]>();
  for (const node of Object.values(doc.nodes)) {
    let list = index.get(node.parent);
    if (!list) { list = []; index.set(node.parent, list); }
    list.push(node);
  }
  return index;
}

export function orderBetween(doc: Doc, parent: string, before?: string, exclude = new Set<string>(), index?: Map<string, Node[]>): string {
  const source = index ? (index.get(parent) ?? []) : Object.values(doc.nodes).filter(n => n.parent === parent);
  const siblings = (exclude.size ? source.filter(n => !exclude.has(n.id)) : [...source]).sort((a, b) => compareOrder(a.order, b.order));
  const at = before === undefined ? siblings.length : siblings.findIndex(n => n.id === before);
  if (at < 0) throw new Error(`Not a sibling: ${before}`);
  return generateKeyBetween(at ? siblings[at - 1].order : null, at < siblings.length ? siblings[at].order : null);
}

export function orderAfter(order: string | null): string { return generateKeyBetween(order, null); }
export function orderBetweenKeys(lower: string, upper: string | null): string { return generateKeyBetween(lower, upper); }

export function pageOrder(doc: Doc): string {
  const last = [...Object.values(doc.pages), ...Object.values(doc.dividers)].sort((a, b) => compareOrder(a.order, b.order)).at(-1);
  return orderAfter(last?.order ?? null);
}
