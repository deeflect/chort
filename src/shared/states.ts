import type { Node, Style } from './types.ts';

// Interactive states on components: a state's pairs are a delta over `styles`. hover, pressed, focus and disabled have CSS meaning; other names are custom.
export const STATE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const stateName = (name: string) => STATE_NAME.test(name) && name !== 'default';

// The main a node is an instance of: an instance root, or a copy of one inside another instance (its source chain reaches a main). Otherwise undefined.
export function mainOf(nodes: Record<string, Node>, node: Node): Node | undefined {
  let at = node.source ? nodes[node.source] : undefined;
  for (let hops = 0; at && hops < 64; hops++, at = at.source ? nodes[at.source] : undefined) if (at.component) return at;
}
export const isBoundary = (nodes: Record<string, Node>, node: Node) => node.component === true || !!mainOf(nodes, node);

// The state a node shows: the pick of its own component boundary (nearest main or instance root up from it), never one passed through a nested instance.
// A preview on a boundary wins over its pick.
export function shownState(nodes: Record<string, Node>, id: string, preview?: { root: string; name?: string } | null): string | undefined {
  for (let at: Node | undefined = nodes[id]; at; at = nodes[at.parent]) if (isBoundary(nodes, at)) return preview?.root === at.id ? preview.name : at.state;
}

// The pairs a node shows in a state: base without the delta's properties, then the delta (it wins over every base pair, as an exported state rule does).
export function stateStyles(styles: Style[], states: Record<string, Style[]> | undefined, name: string | undefined): Style[] {
  const delta = name && Object.hasOwn(states ?? {}, name) ? states![name] : undefined;
  if (!delta?.length) return styles;
  const names = new Set(delta.map(([property]) => property));
  return [...styles.filter(([property]) => !names.has(property)), ...delta];
}

export const BUILT_IN_STATES = ['hover', 'pressed', 'focus', 'disabled'];

// The main whose states a node is edited in: the nearest main up from it; none for a copy inside an instance.
export function mainAt(nodes: Record<string, Node>, id: string): Node | undefined {
  for (let at: Node | undefined = nodes[id]; at; at = nodes[at.parent]) { if (at.source !== undefined) return; if (at.component) return at; }
}
const layersOf = (nodes: Record<string, Node>, main: string) => Object.values(nodes).filter(node => node.states && mainAt(nodes, node.id)?.id === main);

// A main's states: declared on its root or written on any of its own layers. Built-ins first in their order, then custom names A–Z.
export function statesOf(nodes: Record<string, Node>, main: string): string[] {
  const names = new Set(layersOf(nodes, main).flatMap(node => Object.keys(node.states!)));
  return [...BUILT_IN_STATES.filter(name => names.has(name)), ...[...names].filter(name => !BUILT_IN_STATES.includes(name)).sort()];
}
// Style pairs a state changes across the main's own layers.
export const stateCount = (nodes: Record<string, Node>, main: string, name: string) =>
  layersOf(nodes, main).reduce((sum, node) => sum + (Object.hasOwn(node.states!, name) ? node.states![name].length : 0), 0);
