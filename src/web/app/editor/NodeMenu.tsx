import { Archive, ArchiveRestore, ArrowDown, ArrowUp, BringToFront, Brush, ChevronsDownUp, ClipboardList, ClipboardPaste, ClipboardPlus, Code, Code2, Columns2, Copy, CopyPlus, CornerDownRight, CornerLeftUp, Eye, EyeOff, Frame, Group, Image, Layers, Lock, LockOpen, PaintBucket, Pencil, SendToBack, Spline, SquareSplitHorizontal, Trash2, Ungroup, type LucideIcon } from 'lucide-react';
import type { NewNode, Operation } from '../../../shared/ops.ts';
import { FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard, type LayoutRect } from '../../../shared/layout.ts';
import type { Doc, Node, Style } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { copyJsx } from '../../client/jsx.ts';
import { authored, toggleDeclaration } from '../../inspect/model.ts';
import { editablePath } from '../../inspect/pathedit.ts';
import { client } from '../store.ts';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { componentItems } from './Components.tsx';
import { icon } from './Layers.tsx';
import { childrenOf, copyableStyles, createdRoots, pageItems, groupPlan, isHidden, isLocked, pasteStylesUpdate, pasteTarget, replaceOps, roundPlacement, styleObject, ungroupPlan, zOrder, type ZOrder } from './logic.ts';
import { apply } from './right/styles/context.ts';
import { FLEX } from './right/styles/Layout.tsx';
import { boardRects, removeLayers, reveal, run, select } from './state.ts';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
export const mod = MAC ? '⌘' : 'Ctrl ';
const current = (): Doc | undefined => client.documents.get(client.current ?? '')?.doc;
const layerChildren = (doc: Doc, id: string) =>
  client.mirror.file === client.current && current() === doc ? client.mirror.renderer.childNodes(id) : childrenOf(doc, id);
// Cmd+C / Cmd+V: copied node ids per file; paste duplicates them (same file only). Each copy also keeps a snapshot
// of the subtrees, so a paste after Cmd+X (sources removed) inserts them back into their old parents.
const clipboard = new Map<string, { ids: string[]; trees: { parent: string; node: NewNode }[] }>();
// The node model minus what insertNodes does not take over the wire (identity, lock, note, exports). A copied main pastes as its instance (its states stay on the main); other links are kept.
const tree = (doc: Doc, id: string, ofMain = false): NewNode => {
  const { id: _id, parent: _parent, order: _order, locked: _locked, note: _note, exports: _exports, component, source, over, states, ...fields } = doc.nodes[id];
  const main = ofMain || !!component;
  return { ...fields, ...(main ? { source: id } : { source, over, states }), children: childrenOf(doc, id).map(child => tree(doc, child.id, main)) };
};

// Rename reveals the Layers panel so the canvas and the layer list share one rename field.
export const requestRename = (id: string) => window.dispatchEvent(new CustomEvent('chort:rename', { detail: id }));
export function duplicate(ids: string[]) {
  const doc = current();
  if (!doc || !ids.length) return;
  const placed = new Map<string, (LayoutRect & { id?: string })[]>();
  let hasBoard = false;
  const styles = ids.map(id => {
    const node = doc.nodes[id];
    if (!node || !doc.pages[node.parent]) return {};
    hasBoard = true;
    let rects = placed.get(node.parent);
    if (!rects) { rects = [...boardRects(doc, node.parent)]; placed.set(node.parent, rects); }
    const mine = rects.find(rect => rect.id === id);
    const width = mine?.width ?? FALLBACK_BOARD_WIDTH, height = mine?.height ?? FALLBACK_BOARD_HEIGHT;
    const { x, y } = placeNextBoard(rects, { width, height });
    rects.push({ x, y, width, height });
    return { set: [['left', `${x}px`], ['top', `${y}px`]] as Style[] };
  });
  void run({ name: 'duplicateNodes', args: { ids, ...(hasBoard ? { styles } : {}) } }).then(createdIds => {
    if (!createdIds?.length) return;
    const now = current();
    const roots = now ? createdRoots(now, createdIds) : createdIds;
    select(roots);
    if (hasBoard && roots[0]) reveal(roots[0]);
  });
}
export const copyAsJsx = (id: string, format?: 'tailwind') => { const doc = current(); if (doc) void copyJsx(doc, id, format).catch(failure => console.warn(failure)); };
export const copy = (ids: string[]) => { const doc = current(); if (client.current && doc && ids.length) clipboard.set(client.current, { ids, trees: ids.flatMap(id => doc.nodes[id] ? [{ parent: doc.nodes[id].parent, node: tree(doc, id) }] : []) }); };
export const cut = (ids: string[]) => { copy(ids); if (ids.length) void removeLayers(ids); };
const copied = () => (clipboard.get(client.current ?? '')?.ids ?? []).filter(id => current()?.nodes[id]);
const restorable = () => (clipboard.get(client.current ?? '')?.trees ?? []).filter(item => current()?.nodes[item.parent] || current()?.pages[item.parent]);
// The clipboard as insertable trees on whole pixels: live sources while they exist, else the snapshot.
const items = () => { const doc = current(), ids = copied(); return (ids.length && doc ? ids.map(id => ({ parent: doc.nodes[id].parent, node: tree(doc, id) })) : restorable()).map(item => ({ ...item, node: { ...item.node, styles: roundPlacement(item.node.styles) } })); };
export const canPaste = () => !!copied().length || !!restorable().length;
// A system-clipboard paste carrying our marker is ours when the in-memory copy is still that copy and still pasteable.
export const isCopied = (mark: { file: string; ids: string[] }) => mark.file === client.current && clipboard.get(mark.file)?.ids.join() === mark.ids.join() && canPaste();
// Selects the top-level nodes a paste created.
export const created = (ids: string[] | null) => { const doc = current(); if (doc && ids?.length) select(createdRoots(doc, ids)); };
export function paste() {
  const ids = copied(), list = items(), doc = current();
  // Duplicate keeps lock and exports (insertNodes does not take them); used when no placement needs rounding.
  if (ids.length && doc && ids.every(id => roundPlacement(doc.nodes[id].styles).every(([, value], i) => value === doc.nodes[id].styles[i][1]))) return duplicate(ids);
  const parents = [...new Set(list.map(item => item.parent))];
  const inserts: Operation[] = parents.map(parent => ({ name: 'insertNodes', args: { parent, nodes: list.filter(item => item.parent === parent).map(item => item.node) } }));
  if (inserts.length) void run(inserts.length === 1 ? inserts[0] : { name: 'batch', args: { operations: inserts } }).then(created);
}
// Paste on top (⇧⌘V): right above the last selected node; with no target it is a plain paste.
export function pasteOnTop(selection: string[]) {
  const doc = current(), target = doc && pasteTarget(doc, selection), nodes = items().map(item => item.node);
  if (!target) return paste();
  if (nodes.length) void run({ name: 'insertNodes', args: { ...target, nodes } }).then(created);
}
// Paste to replace (⇧⌘R): one batch, so one undo step.
export function pasteReplace(selection: string[]) {
  const doc = current(), operations = doc && replaceOps(doc, selection, items().map(item => item.node));
  if (operations) void run({ name: 'batch', args: { operations } }).then(created);
}
// Copy as PNG: the server's 1x export, written to the system clipboard (the promise keeps the user gesture).
export function copyAsPng(id: string) {
  const file = client.current;
  if (!file) return;
  const png = api('export', { file, nodeId: id, format: 'png', scale: 1 }).then(bytes => new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
  void navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]).catch(failure => console.warn(failure));
}
export const copyAsStyle = (id: string) => { const node = current()?.nodes[id]; if (node) void navigator.clipboard.writeText(styleObject(node.styles)).catch(failure => console.warn(failure)); };

// Copy / paste styles (⌥⌘C / ⌥⌘V): one in-memory set of the node's styles without placement and size.
let copiedStyles: Style[] | null = null;
export const copyStyles = (id: string) => { const node = current()?.nodes[id]; if (node) copiedStyles = copyableStyles(node.styles); };
export function pasteStyles(ids: string[]) {
  const doc = current();
  const updates = copiedStyles && doc ? ids.flatMap(id => doc.nodes[id] ? [pasteStylesUpdate(doc.nodes[id], copiedStyles!)] : []) : [];
  if (updates.length) void run({ name: 'setStyles', args: { updates } });
}

// Hide writes `display: none` and stashes an authored display in `off`; show restores it.
export function hideUpdate(node: Node, hide: boolean) {
  const display = [...node.styles].reverse().find(([name]) => name === 'display');
  // toggleDeclaration is typed for its inspector rows; it handles any single property the same way.
  const toggle = (target: Node) => toggleDeclaration(target, 'display' as 'color').updates![0];
  if (hide) return display ? { ...toggle(node), set: [['display', 'none']] as [string, string][] } : { id: node.id, set: [['display', 'none']] as [string, string][] };
  const stashed = (node.off ?? []).some(([name]) => name === 'display');
  return stashed ? toggle({ ...node, styles: node.styles.filter(([name]) => name !== 'display') }) : { id: node.id, remove: ['display'] };
}
export function toggleHidden(ids: string[]) {
  const doc = current();
  const nodes = ids.flatMap(id => doc?.nodes[id] ?? []);
  if (!nodes.length) return;
  const hide = !nodes.every(isHidden);
  void run({ name: 'setStyles', args: { updates: nodes.filter(node => isHidden(node) !== hide).map(node => hideUpdate(node, hide)) } });
}
export function toggleLocked(ids: string[]) {
  const doc = current();
  if (ids.length) void run({ name: 'lockNodes', args: { ids, locked: !ids.every(id => doc?.nodes[id]?.locked) } });
}

// Group (⌘G) and Wrap in flex (⇧A): siblings only, not artboards. One groupNodes op, so one undo step.
export const canGroup = (doc: Doc | undefined, ids: string[]) => !!doc && ids.length > 0 && ids.every(id => doc.nodes[id]?.parent === doc.nodes[ids[0]]?.parent) && !doc.pages[doc.nodes[ids[0]]?.parent];
export function group(ids: string[], flex: boolean, name = flex ? 'Frame' : 'Group') {
  const doc = current();
  if (!doc || !canGroup(doc, ids)) return;
  const items = childrenOf(doc, doc.nodes[ids[0]].parent).filter(node => ids.includes(node.id)).flatMap(node => {
    const el = client.mirror.renderer.element(node.id);
    return el ? [{ id: node.id, rect: { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight }, absolute: getComputedStyle(el).position === 'absolute' }] : [];
  });
  if (items.length !== ids.length) return;
  const plan = groupPlan(items, flex);
  void run({ name: 'groupNodes', args: { ids: plan.ids, name, styles: plan.styles, updates: plan.updates } }).then(created => { if (created?.length) select([created[0]]); });
}

// Ungroup (⇧⌘G): each container's children move to its parent at its place, then it is removed; one batch, so one undo step.
export const canUngroup = (doc: Doc | undefined, ids: string[]) =>
  !!doc && ids.some(id => doc.nodes[id] && !doc.pages[doc.nodes[id].parent] && layerChildren(doc, id).length > 0);

export function ungroup(ids: string[]) {
  const doc = current();
  if (!doc) return;
  const box = (el: HTMLElement) => ({ x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight });
  const moves: Operation[] = [], updates: { id: string; set: Style[] }[] = [], freed: string[] = [], groups: string[] = [];
  for (const id of ids) {
    const node = doc.nodes[id], el = client.mirror.renderer.element(id), children = childrenOf(doc, id);
    if (!node || !el || doc.pages[node.parent] || !children.length) continue;
    const items = children.flatMap(child => { const c = client.mirror.renderer.element(child.id); return c ? [{ id: child.id, rect: box(c), absolute: getComputedStyle(c).position === 'absolute' }] : []; });
    if (items.length !== children.length) continue;
    // Absolute children were placed inside the group's padding box; a static group was not their containing block.
    const positioned = getComputedStyle(el).position !== 'static';
    const plan = ungroupPlan(positioned ? { x: el.offsetLeft + el.clientLeft, y: el.offsetTop + el.clientTop } : { x: 0, y: 0 }, positioned ? items : []);
    moves.push({ name: 'moveNodes', args: { ids: items.map(item => item.id), parent: node.parent, before: id } });
    updates.push(...plan.updates);
    freed.push(...items.map(item => item.id));
    groups.push(id);
  }
  if (!moves.length) return;
  const styles: Operation[] = updates.length ? [{ name: 'setStyles', args: { updates } }] : [];
  void run({ name: 'batch', args: { operations: [...moves, ...styles, { name: 'removeNodes', args: { ids: groups } }] } }).then(ok => { if (ok) select(freed); });
}

// Selection moves shared by the canvas keys and the context menu. Parent stops at the artboard.
const parents = (doc: Doc, ids: string[]) => [...new Set(ids.map(id => doc.nodes[id]?.parent))].filter(id => doc.nodes[id]);
export const selectParent = (ids: string[]) => { const doc = current(); if (doc) select(parents(doc, ids)); };
// Visible, unlocked children of every selected node.
const children = (doc: Doc, ids: string[]) => ids.flatMap(id => childrenOf(doc, id).filter(item => !item.locked && !isHidden(item)).map(item => item.id));
export const selectChildren = (ids: string[]) => { const doc = current(); const next = doc ? children(doc, ids) : []; if (next.length) select(next); };

// Z-order (] [ ⌘] ⌘[): unlocked siblings inside one parent, not artboards.
function arrangePlan(doc: Doc | undefined, ids: string[], to: ZOrder) {
  const free = doc ? ids.filter(id => !isLocked(doc, id)) : [];
  if (!doc || !free.length) return null;
  const parent = doc.nodes[free[0]].parent;
  const plan = doc.pages[parent] || free.some(id => doc.nodes[id].parent !== parent) ? null : zOrder(layerChildren(doc, parent).map(node => node.id), free, to);
  return plan && { parent, ...plan };
}
export const arrange = (ids: string[], to: ZOrder) => { const args = arrangePlan(current(), ids, to); if (args) void run({ name: 'moveNodes', args }); };
export const canArrange = (doc: Doc | undefined, ids: string[], to: ZOrder) => !!arrangePlan(doc, ids, to);
// Remove flex (⌥⇧A): drops the flex declarations from unlocked flex nodes.
const flexIds = (doc: Doc | undefined, ids: string[]) => doc ? ids.filter(id => doc.nodes[id] && !isLocked(doc, id) && authored(doc.nodes[id], 'display') === 'flex') : [];
export const removeFlex = (ids: string[]) => { const flex = flexIds(current(), ids); if (flex.length) apply(() => ({ ids: flex, remove: FLEX })); };
// Frame selection (⇧F): a plain Frame around the selection; nothing when any of it is locked.
const canFrame = (doc: Doc | undefined, ids: string[]) => !!doc && ids.every(id => !isLocked(doc, id)) && canGroup(doc, ids);
export const frameSelection = (ids: string[]) => { if (canFrame(current(), ids)) group(ids, false, 'Frame'); };

// Archive / Restore: only when every selected node is a board (a frame on a page) and all sit on normal pages, or all on the Archive.
// The view stays on the current page; the moved boards leave the selection.
function archiveItems(doc: Doc | undefined, ids: string[]): MenuItem[] {
  const pages = doc && ids.length ? ids.map(id => doc.nodes[id]?.type === 'frame' ? doc.pages[doc.nodes[id].parent] : undefined) : [];
  if (!doc || !pages.length || pages.some(page => !page)) return [];
  const move = (page: string) => () => { void run({ name: 'moveToPage', args: { ids, page } }); select([]); };
  if (pages.every(page => !page!.archive)) return [{ label: 'Archive', icon: Archive, onSelect: move('archive') }, 'separator'];
  if (!pages.every(page => page!.archive)) return [];
  const normal = pageItems(doc).flatMap(item => item.kind === 'page' && !item.page.archive ? [item.page] : []);
  if (normal.length === 1) return [{ label: 'Restore', icon: ArchiveRestore, onSelect: move(normal[0].id) }, 'separator'];
  return [{ label: 'Restore to', icon: ArchiveRestore, submenu: normal.map(page => ({ label: page.name, onSelect: move(page.id) })) }, 'separator'];
}

// Context menu for canvas right-click (kind 'canvas', with the layers under the cursor) and layer rows.
export function NodeMenu({ anchor, ids, onClose, kind = 'layer', stack = [] }: { anchor: DOMRect; ids: string[]; onClose: () => void; kind?: 'canvas' | 'layer'; stack?: string[] }) {
  const single = ids.length === 1;
  const doc = current();
  const hidden = !!doc && ids.every(id => doc.nodes[id] && isHidden(doc.nodes[id]));
  const locked = !!doc && ids.every(id => doc.nodes[id]?.locked);
  const pasteable = canPaste();
  const ungroupable = canUngroup(doc, ids);
  const rename: MenuItem = { label: 'Rename', icon: Pencil, keycap: 'F2', disabled: !single, onSelect: () => requestRename(ids[0]) };
  const duplicateItem: MenuItem = { label: 'Duplicate', icon: CopyPlus, keycap: `${mod}D`, onSelect: () => duplicate(ids) };
  const copyItem: MenuItem = { label: 'Copy', icon: Copy, keycap: `${mod}C`, onSelect: () => copy(ids) };
  const pasteItem: MenuItem = { label: 'Paste', icon: ClipboardPaste, keycap: `${mod}V`, disabled: !pasteable, onSelect: paste };
  const groupItem: MenuItem = { label: 'Group', icon: Group, keycap: `${mod}G`, disabled: !canGroup(doc, ids), onSelect: () => group(ids, false) };
  const ungroupItem: MenuItem = { label: 'Ungroup', icon: Ungroup, keycap: `⇧${mod}G`, disabled: !ungroupable, onSelect: () => ungroup(ids) };
  const hide: MenuItem = { label: hidden ? 'Show' : 'Hide', icon: hidden ? Eye : EyeOff, keycap: `⇧${mod}H`, onSelect: () => toggleHidden(ids) };
  const lock: MenuItem = { label: locked ? 'Unlock' : 'Lock', icon: locked ? LockOpen : Lock, keycap: `⇧${mod}L`, onSelect: () => toggleLocked(ids) };
  const del: MenuItem = { label: 'Delete', icon: Trash2, keycap: '⌫', onSelect: () => void removeLayers(ids) };
  const sendToCode: MenuItem = {
    label: 'Send to Code…',
    icon: Code2,
    disabled: !ids.length,
    onSelect: () => window.dispatchEvent(new CustomEvent('chort:send-to-code', { detail: ids })),
  };
  if (kind === 'layer') return <Menu anchor={anchor} label="Layer" className="menu-wide" onClose={onClose} items={[
    rename, duplicateItem, 'separator', copyItem, pasteItem, 'separator', groupItem, ungroupItem, 'separator', ...componentItems(doc, ids), sendToCode, hide, lock,
    { label: 'Collapse all', icon: ChevronsDownUp, keycap: '⌥L', onSelect: () => window.dispatchEvent(new Event('chort:collapse-layers')) },
    'separator', ...archiveItems(doc, ids), del,
  ]} />;
  const z = (label: string, Icon: LucideIcon, keycap: string, to: ZOrder): MenuItem => ({ label, icon: Icon, keycap, disabled: !canArrange(doc, ids, to), onSelect: () => arrange(ids, to) });
  return <Menu anchor={anchor} label="Layer" className="menu-wide" onClose={onClose} items={[
    { label: 'Select layer', icon: Layers, disabled: !doc || !stack.length, submenu: doc ? stack.map(id => ({ label: doc.nodes[id].name, icon: icon(doc, doc.nodes[id]), checked: ids.includes(id), onSelect: () => select([id]) })) : [] },
    { label: 'Select parent', icon: CornerLeftUp, keycap: 'Esc', disabled: !doc || !parents(doc, ids).length, onSelect: () => selectParent(ids) },
    { label: 'Select children', icon: CornerDownRight, keycap: '⏎', disabled: !doc || !children(doc, ids).length, onSelect: () => selectChildren(ids) },
    'separator',
    copyItem,
    { label: 'Copy as', icon: Code, disabled: !single, submenu: [
      { label: 'JSX', keycap: `⇧${mod}C`, onSelect: () => copyAsJsx(ids[0]) },
      { label: 'Tailwind', keycap: '⌥T', onSelect: () => copyAsJsx(ids[0], 'tailwind') },
      { label: 'React style', keycap: '⌥R', onSelect: () => copyAsStyle(ids[0]) },
      'separator',
      { label: 'PNG', onSelect: () => copyAsPng(ids[0]) },
    ] },
    'separator',
    pasteItem,
    { label: 'Paste on top', icon: ClipboardPlus, keycap: `⇧${mod}V`, disabled: !pasteable, onSelect: () => pasteOnTop(ids) },
    { label: 'Paste to replace', icon: ClipboardList, keycap: `⇧${mod}R`, disabled: !pasteable, onSelect: () => pasteReplace(ids.filter(id => doc && !isLocked(doc, id))) },
    duplicateItem,
    'separator',
    { label: 'Copy styles', icon: Brush, keycap: `⌥${mod}C`, disabled: !single || !!doc && isLocked(doc, ids[0]), onSelect: () => copyStyles(ids[0]) },
    { label: 'Paste styles', icon: PaintBucket, keycap: `⌥${mod}V`, disabled: !copiedStyles, onSelect: () => pasteStyles(ids.filter(id => doc && !isLocked(doc, id))) },
    'separator',
    rename,
    { label: 'Edit points', icon: Spline, keycap: '⏎', disabled: !single || !doc || !doc.nodes[ids[0]]?.svg || isLocked(doc, ids[0]) || !editablePath(doc.nodes[ids[0]].svg!),
      onSelect: () => window.dispatchEvent(new CustomEvent('chort:edit-points', { detail: ids[0] })) },
    { label: 'Frame selection', icon: Frame, keycap: '⇧F', disabled: !canFrame(doc, ids), onSelect: () => frameSelection(ids) },
    { label: 'Wrap in flex', icon: Columns2, keycap: '⇧A', disabled: !canGroup(doc, ids), onSelect: () => group(ids, true) },
    { label: 'Remove flex', icon: SquareSplitHorizontal, keycap: '⌥⇧A', disabled: !flexIds(doc, ids).length, onSelect: () => removeFlex(ids) },
    groupItem, ungroupItem,
    'separator',
    z('Bring to front', BringToFront, ']', 'front'), z('Send to back', SendToBack, '[', 'back'),
    z('Move forward', ArrowUp, `${mod}]`, 'forward'), z('Move backward', ArrowDown, `${mod}[`, 'backward'),
    'separator',
    ...componentItems(doc, ids),
    hide, lock,
    'separator',
    sendToCode,
    { label: 'Set as thumbnail', icon: Image, disabled: !single, checked: single && doc?.thumbnail === ids[0],
      onSelect: () => void run({ name: 'setThumbnail', args: { nodeId: doc?.thumbnail === ids[0] ? null : ids[0] } }) },
    'separator',
    ...archiveItems(doc, ids),
    del,
  ]} />;
}
