import { useSyncExternalStore } from 'react';
import type { Doc, Node } from '../../../shared/types.ts';
import { childMap, type LayerRow } from './logic.ts';

export type LayerFilterResult = { rows: LayerRow[]; matches: string[] };

// The page's tree cut down to the layers that match (a name containing the query, or a predicate), each under its ancestors (shown open). Matches are in row order.
export function filterLayers(doc: Doc, page: string, query: string | ((node: Node) => boolean), kids = childMap(doc)): LayerFilterResult {
  const needle = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const rows: LayerRow[] = [], matches: string[] = [];
  if (typeof query === 'string' && !needle) return { rows, matches };
  const test = typeof query === 'string' ? (node: Node) => node.name.toLowerCase().includes(needle) : query;
  const walk = (parent: string, depth: number): boolean => {
    let found = false;
    for (const node of kids.get(parent) ?? []) {
      const at = rows.length, hit = test(node);
      rows.push({ node, depth, parent, hasChildren: false, expanded: false });
      if (hit) matches.push(node.id);
      const below = node.type === 'frame' && walk(node.id, depth + 1);
      if (below) rows[at] = { ...rows[at], hasChildren: true, expanded: true };
      if (hit || below) found = true;
      else rows.length = at;
    }
    return found;
  };
  walk(page, 0);
  return { rows, matches };
}

// A layer is bound to a token when one of its declarations, or a state's, reads var(--name); custom property definitions (--x: …) are not uses.
function tokenMatcher(token: string) {
  const ref = new RegExp(`var\\(\\s*${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[,)]`);
  const reads = (styles: Node['styles']) => styles.some(([name, value]) => !name.startsWith('--') && ref.test(value));
  return (node: Node) => reads(node.styles) || !!node.states && Object.values(node.states).some(reads);
}
export const usesToken = (node: Node, token: string) => tokenMatcher(token)(node);
export const tokenUses = (doc: Doc, page: string, token: string, kids?: Map<string, Node[]>) => filterLayers(doc, page, tokenMatcher(token), kids);

// Token editor → Layers: show one token's uses on one page of one document. Layers drops it when its document or page is no longer the one shown.
export type TokenFilter = { doc: Doc; page: string; token: string };
let current: TokenFilter | null = null;
const listeners = new Set<() => void>();
export function setTokenFilter(next: TokenFilter | null) {
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTokenFilter = () => useSyncExternalStore(subscribe, () => current, () => null);
