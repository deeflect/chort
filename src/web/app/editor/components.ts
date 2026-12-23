// Local components in the editor (the rules live in src/core/doc/components.ts): a main has `component`,
// an instance root's `source` is a main, and `over` on an instance node lists the keys changed there.
import type { Operation } from '../../../shared/ops.ts';
import { BUILT_IN_STATES, shownState, stateStyles } from '../../../shared/states.ts';
import type { Doc, Node, Notice, Style } from '../../../shared/types.ts';
import { childMap, childrenOf } from './logic.ts';

export const isMain = (node?: Node) => node?.component === true;
export const isInstance = (doc: Doc, node?: Node) => !!node?.source && doc.nodes[node.source]?.component === true;
export const styleOf = (doc: Doc, id: string, property: string) => [...doc.nodes[id].styles].reverse().find(([name]) => name === property)?.[1];

// The instance root holding id (itself included), or null.
export function instanceOf(doc: Doc, id: string): Node | null {
  for (let node: Node | undefined = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (isInstance(doc, node)) return node;
  return null;
}

// Instance roots of a main, in document order (page, then tree).
export function instancesOf(doc: Doc, main: string): string[] {
  const kids = childMap(doc);
  const found: string[] = [];
  const walk = (parent: string) => { for (const node of kids.get(parent) ?? []) { if (node.source === main && isInstance(doc, node)) found.push(node.id); walk(node.id); } };
  for (const page of Object.values(doc.pages).sort((a, b) => a.order < b.order ? -1 : 1)) walk(page.id);
  return found;
}

// A frame that is not a main and not inside an instance can become one.
export function canCreate(doc: Doc, ids: string[]): boolean {
  const node = ids.length === 1 ? doc.nodes[ids[0]] : undefined;
  if (!node || node.type !== 'frame' || node.component) return false;
  for (let at: Node | undefined = node; at; at = doc.nodes[at.parent]) if (at.source !== undefined) return false;
  return true;
}

// The word a change shows as: background → fill, @text → text, display: none → hidden.
export function changeLabel(node: Node, key: string): string {
  if (key.startsWith('background')) return 'fill';
  if (key === 'display') return [...node.styles].reverse().find(([name]) => name === 'display')?.[1].trim() === 'none' ? 'hidden' : 'display';
  return { '@svg': 'shape', '@src': 'image', '@off': 'disabled' }[key] ?? key.replace(/^@/, '');
}

// The changed keys an inspector field for `property` stands for (a prefix, as the agent dot reads it: background → background-color).
export const overKeys = (node: Node | null | undefined, property: string) => node?.over?.filter(key => key.startsWith(property)) ?? [];

export type Change = { id: string; name: string; label: string; keys: string[] };
// One row per changed node and label, top-down through the instance.
export function changesOf(doc: Doc, root: string): Change[] {
  const rows: Change[] = [];
  if (!doc.nodes[root]) return rows;
  const kids = childMap(doc);
  const visit = (node: Node) => {
    const byLabel = new Map<string, string[]>();
    for (const key of node.over ?? []) { const label = changeLabel(node, key); byLabel.set(label, [...byLabel.get(label) ?? [], key]); }
    for (const [label, keys] of byLabel) rows.push({ id: node.id, name: node.name, label, keys });
    kids.get(node.id)?.forEach(visit);
  };
  visit(doc.nodes[root]);
  return rows;
}

type ComponentRow = { id: string; name: string; count: number };
type ComponentIndex = { counts: Map<string, number>; rows: ComponentRow[] };
const componentIndexes = new WeakMap<Doc, { rev: number; index: ComponentIndex }>();

// A document is patched in place. Share the counts and sorted names for its current revision.
export function componentIndex(doc: Doc, rev: number | undefined): ComponentIndex {
  const cached = componentIndexes.get(doc);
  if (cached && cached.rev === rev) return cached.index;
  const counts = new Map<string, number>(), mains: Node[] = [];
  for (const node of Object.values(doc.nodes)) {
    if (node.component) mains.push(node);
    if (node.source && isInstance(doc, node)) counts.set(node.source, (counts.get(node.source) ?? 0) + 1);
  }
  const rows = mains.map(({ id, name }) => ({ id, name, count: counts.get(id) ?? 0 })).sort((a, b) => a.name.localeCompare(b.name));
  const index = { counts, rows };
  if (rev !== undefined) componentIndexes.set(doc, { rev, index });
  return index;
}

export function componentList(index: ComponentIndex, query: string): ComponentRow[] {
  const q = query.trim().toLowerCase();
  return q ? index.rows.filter(row => row.name.toLowerCase().includes(q)) : index.rows;
}

// Where a new instance of a placed main (left set) goes in parent: 40px right of the main in its own parent, else the main's
// left/top (or `start`, a page drop); then 40px further right while a sibling sits at the same spot. An in-flow main without `start` gets none (the copy keeps its styles).
export function placement(doc: Doc, main: string, parent: string, width: number, start?: { x: number; y: number }): Style[] | undefined {
  const left = styleOf(doc, main, 'left');
  if (left === undefined && !start) return undefined;
  const top = start ? `${start.y}px` : styleOf(doc, main, 'top') ?? '0px', y = Number.parseFloat(top) || 0;
  let x = start ? start.x : (Number.parseFloat(left!) || 0) + (doc.nodes[main].parent === parent ? width + 40 : 0);
  const taken = (at: number) => childrenOf(doc, parent).some(node => { const l = styleOf(doc, node.id, 'left'); return l !== undefined && (Number.parseFloat(l) || 0) === at && (Number.parseFloat(styleOf(doc, node.id, 'top') ?? '0px') || 0) === y; });
  while (taken(x)) x += 40;
  return [['left', `${x}px`], ['top', top]];
}

// A state's row and option label: Default for the base, built-ins in sentence case, custom names as typed.
// The pairs the inspector reads for a node: what the canvas draws, in its boundary's pick or the state being edited (the renderer's preview).
export const shownStyles = (doc: Doc, node: Node, editing: { main: string; state: string } | null) =>
  stateStyles(node.styles, node.states, shownState(doc.nodes, node.id, editing && { root: editing.main, name: editing.state }));
export const stateLabel = (name: string | null) => name === null ? 'Default' : BUILT_IN_STATES.includes(name) ? name[0].toUpperCase() + name.slice(1) : name;

const plural = (n: number) => `${n} instance${n === 1 ? '' : 's'}`;
export type Message = { text: string; ids: string[]; undo?: false };
// The message for the person's own op, or null (instancesUpdated and commentsReanchored say nothing). `before` is the doc the op ran on:
// ids are what Show selects (none for a detach); for a lost change the layer is the notice's one layer, else the first removed node inside the main.
export function messageFor(before: Doc, operation: Operation, notice: Notice): Message | null {
  if (notice.kind === 'instancesDetached') return { text: `${notice.name} deleted, ${plural(notice.instances)} detached`, ids: [] }; // board 35: Undo only
  if (notice.kind !== 'overridesLost') return null;
  const removed = operation.name === 'removeNodes' ? operation.args.ids : [];
  const inside = (id: string) => { for (let node: Node | undefined = before.nodes[id]; node; node = before.nodes[node.parent]) if (node.id === notice.component) return true; return false; };
  const layer = removed.map(id => before.nodes[id]).find(node => node && node.id !== notice.component && inside(node.id));
  return { text: `${plural(notice.instances)} lost a change to ${notice.layers?.length === 1 ? notice.layers[0] : layer?.name ?? notice.name}`, ids: notice.roots };
}
