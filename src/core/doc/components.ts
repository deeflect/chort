// Local components. A main is a frame with `component`; every node of an instance has `source`: the main node it mirrors.
// A link is valid when the source exists and either has `component` (an instance root) or is the child of the parent's source.
// `over` lists keys changed on an instance node: a style property, or @text @svg @src @depthSrc @video @shader @motion @tag @off @name @state @theme.
// `states` always mirrors and is never an override key. `state` (a pick) stays local on the instance root; on a copy of a nested instance root it mirrors, overridable as @state.
// `states` and `state` follow `source`: removing a link (detach, a deleted main) bakes the shown state into `styles` and drops both (unlink).
// Never synced: locked, note, exports, the instance root's name, parent, order and ROOT_LOCAL styles (the instance owns them).
// Structure inside an instance is fixed: edit the main or detach the instance. Copying a main makes an instance (cloneTree).
// syncComponents runs once per commit on the same draft, after the operation: guard, mark overrides, strip invalid links,
// mirror the affected instances (cascading through nested mains), then report touched nodes and notices.
import type { ComponentNotice, DisabledStyle, Doc, Node, NodeId, Style } from '../../shared/types.ts';
import type { Box } from '../../shared/worker.ts';
import { authoredPx } from '../../shared/layout.ts';
import { canHaveShader, cloneShader } from '../../shared/shader.ts';
import { canMove, cloneMotion } from '../../shared/motion.ts';
import type { NewNode, Operation } from '../../shared/ops.ts';
import type { OpResult } from './ops.ts';
import { mainOf, shownState, stateStyles } from '../../shared/states.ts';
import { childrenIndex } from './order.ts';

export const ROOT_LOCAL = new Set(['position', 'left', 'top', 'right', 'bottom', 'width', 'height', 'min-width', 'max-width', 'min-height', 'max-height', 'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'justify-self', 'grid-column', 'grid-row', 'grid-area', 'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left', 'z-index', 'rotate', 'translate']);
const FIELDS = ['tag', 'text', 'svg', 'src', 'depthSrc', 'alt', 'inputType', 'placeholder', 'video', 'shader', 'motion', 'off', 'theme'] as const;
const MAX_ROUNDS = 64;
export type Boxes = Record<NodeId, Box | null>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const field = (value: unknown) => Array.isArray(value) && !value.length ? undefined : value; // an empty off list is no off list
const plain = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
const byOrder = (a: Node, b: Node) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0;
const isRoot = (doc: Doc, node: Node) => node.source !== undefined && doc.nodes[node.source]?.component === true;
function linked(doc: Doc, node: Node | undefined, memo?: Map<string, boolean>): boolean {
  if (!node?.source) return false;
  const known = memo?.get(node.id);
  if (known !== undefined) return known;
  const source = doc.nodes[node.source], parent = doc.nodes[node.parent];
  const ok = !!source && (source.component === true || !!parent?.source && source.parent === parent.source && linked(doc, parent, memo));
  memo?.set(node.id, ok);
  return ok;
}
function refuse(doc: Doc, id: NodeId): never {
  const node = doc.nodes[id];
  let root: Node | undefined = node;
  while (root && !isRoot(doc, root)) root = doc.nodes[root.parent];
  const main = root && doc.nodes[root.source!];
  throw Error(main ? `${id} belongs to an instance of component ${main.id} ${JSON.stringify(main.name)}. Edit the component (${node.source}) or detach the instance (${root!.id}).` : `${id} belongs to an instance.`);
}
const subtree = (kids: Map<string, Set<string>>, id: string) => { const found = [id]; for (let i = 0; i < found.length; i++) found.push(...kids.get(found[i]) ?? []); return found; };

// Removes a node's component link with the state it showed (computed before any node of the commit was unlinked) baked into its styles.
export function unlink(node: Node, shown: string | undefined): void {
  node.styles = stateStyles(node.styles, node.states, shown).map(pair => [...pair] as Style);
  delete node.source; delete node.over; delete node.states; delete node.state;
}

// The one clone rule (duplicateNodes, x-clone, HTML import): a copy of a main is an instance of it; any other copy keeps its links.
export function cloneTree(doc: Doc, id: NodeId, meta = false, ofMain = false, index = childrenIndex(doc), sources?: NodeId[]): NewNode {
  sources?.push(id);
  const node = doc.nodes[id];
  const main = ofMain || node.component === true;
  return { type: node.type, name: node.name, styles: node.styles.map(pair => [...pair] as Style), off: node.off?.map(pair => [...pair] as DisabledStyle), tag: node.tag, text: node.text, svg: node.svg, src: node.src, ...(node.depthSrc ? { depthSrc: node.depthSrc } : {}), alt: node.alt, inputType: node.inputType, placeholder: node.placeholder, ...(node.video ? { video: { ...node.video } } : {}), ...(node.shader ? { shader: cloneShader(node.shader) } : {}), ...(node.motion ? { motion: cloneMotion(node.motion) } : {}), exports: node.exports,
    ...(node.states ? { states: plain(node.states) } : {}), ...(node.state ? { state: node.state } : {}), ...(node.theme ? { theme: node.theme } : {}),
    ...(meta && node.locked ? { locked: true } : {}), ...(meta && node.note ? { note: node.note } : {}), ...(meta && node.guides ? { guides: plain(node.guides) } : {}), ...(meta && node.grids ? { grids: plain(node.grids) } : {}),
    ...(main ? { source: id } : node.source ? { source: node.source, ...(node.over ? { over: [...node.over] } : {}) } : {}),
    children: [...(index.get(id) ?? [])].sort(byOrder).map(child => cloneTree(doc, child.id, meta, main, index, sources)) };
}

// Moves the threads of nodes about to be removed to the nearest layer that stays, or to the page, so a redraw never drops them.
// Call it before the nodes are deleted. Measured boxes keep the pin where it was drawn; without them the authored left / top have to do.
export function reanchor(doc: Doc, removed: ReadonlySet<NodeId>, result: OpResult, measured?: Boxes): void {
  for (const comment of Object.values(doc.comments)) {
    if (!removed.has(comment.nodeId)) continue;
    let at = comment.nodeId, x = 0, y = 0;
    while (removed.has(at)) {
      const { styles, parent } = doc.nodes[at];
      x += authoredPx(styles, 'left') ?? 0; y += authoredPx(styles, 'top') ?? 0;
      at = parent;
    }
    const from = measured?.[comment.nodeId], box = Object.hasOwn(doc.pages, at) ? { x: 0, y: 0 } : measured?.[at];
    if (from && box) { x = from.x - box.x; y = from.y - box.y; }
    const shift = <T extends { x: number; y: number }>(point: T): T => ({ ...point, x: Math.round(point.x + x), y: Math.round(point.y + y) });
    comment.nodeId = at;
    comment.offset = shift(comment.offset);
    if (comment.region) comment.region = shift(comment.region);
    noteReanchored(result, comment.id, at);
  }
}
export function noteReanchored(result: OpResult, id: string, nodeId: NodeId): void {
  let notice = result.notices?.find(item => item.kind === 'commentsReanchored');
  if (!notice) (result.notices ??= []).push(notice = { kind: 'commentsReanchored', comments: [] });
  const known = notice.comments.find(item => item.id === id);
  if (known) known.nodeId = nodeId; else notice.comments.push({ id, nodeId });
}

// Makes the instance under rootId match its main. Idempotent; writes only what differs. Returns the removed instance layers whose removal deleted overrides.
export function mirror(doc: Doc, rootId: NodeId, kids: Map<string, Set<string>>, changed: Set<string>, overridden = new Set<string>(), result: OpResult = { touched: {}, created: [] }, measured?: Boxes): NodeId[] {
  const root = doc.nodes[rootId], main = doc.nodes[root.source!];
  const instance = subtree(kids, rootId);
  const bySource = new Map<string, string>();
  for (const id of instance.slice(1)) { const source = doc.nodes[id].source; if (source && !bySource.has(source)) bySource.set(source, id); }
  const move = (node: Node, parent: string) => { kids.get(node.parent)?.delete(node.id); (kids.get(parent) ?? kids.set(parent, new Set()).get(parent)!).add(node.id); node.parent = parent; };
  const keep = new Set([rootId]);
  sync(root, main, true);
  for (const id of subtree(kids, main.id).slice(1)) {
    const from = doc.nodes[id];
    const parent = from.parent === main.id ? rootId : bySource.get(from.parent)!;
    let copy = bySource.has(id) ? doc.nodes[bySource.get(id)!] : undefined;
    if (!copy) {
      const next = `n${(doc.nextId++).toString(36)}`;
      doc.nodes[next] = { id: next, type: from.type, name: from.name, parent: '', order: from.order, styles: [], source: id };
      copy = doc.nodes[next]; move(copy, parent); bySource.set(id, next); changed.add(next);
    } else {
      if (copy.parent !== parent) { changed.add(copy.parent); move(copy, parent); changed.add(copy.id); }
      if (copy.order !== from.order) { copy.order = from.order; changed.add(copy.id); }
    }
    keep.add(copy.id);
    sync(copy, from, false);
  }
  const lost: NodeId[] = [];
  for (const id of instance) if (!keep.has(id) && doc.nodes[id]) {
    changed.add(doc.nodes[id].parent);
    const removed = subtree(kids, id);
    reanchor(doc, new Set(removed), result, measured);
    for (const gone of removed) {
      if ((doc.nodes[gone].over?.length || overridden.has(gone)) && !lost.includes(id)) lost.push(id);
      kids.get(doc.nodes[gone].parent)?.delete(gone); kids.delete(gone);
      delete doc.nodes[gone]; changed.add(gone);
    }
  }
  return lost;

  function sync(node: Node, from: Node, top: boolean) {
    const over = new Set(node.over);
    const set = <K extends keyof Node>(key: K, value: Node[K]) => {
      if (same(node[key], value)) return;
      if (value === undefined) delete node[key]; else node[key] = plain(value);
      changed.add(node.id);
    };
    set('type', from.type);
    // Incompatible type-specific overrides on an instance must be dropped when the main changes type, or validation would reject the edit.
    let overChanged = false;
    const moves = over.has('@motion') ? node.motion?.filter(item => canMove(from.type, item.effect)) : undefined;
    if (moves && moves.length < node.motion!.length) {
      set('motion', moves.length ? moves : undefined);
      if (same(node.motion, from.motion)) overChanged = over.delete('@motion') || overChanged;
    }
    if (!canHaveShader(from.type) && over.delete('@shader')) overChanged = true;
    if (from.type !== 'video' && over.delete('@video')) overChanged = true;
    if (from.type !== 'frame' && over.delete('@theme')) overChanged = true;
    if (from.type !== 'image' && over.delete('@depthSrc')) overChanged = true;
    if (overChanged) {
      if (over.size) node.over = [...over]; else delete node.over;
      changed.add(node.id);
    }
    if (!top && !over.has('@name')) set('name', from.name);
    for (const field of FIELDS) {
      if (over.has(`@${field}`)) continue;
      // An instance with an overridden image must not inherit the main's unrelated depth map.
      if (field === 'depthSrc' && over.has('@src')) { set('depthSrc', undefined); continue; }
      set(field, from[field]);
    }
    set('states', from.states); // never an override: states are written on the main only (setStyles refuses copies)
    if (!top && !from.component && !over.has('@state')) set('state', from.state); // a nested instance's pick; the outermost root's own pick, and a copy of a main nested in this main (an instance root itself), stay local
    // Main's order and values; an overridden property keeps the instance's value in place, or is appended if the main lacks it.
    const mine = new Map(node.styles.map(([name, value]) => [name, value]));
    const inMain = new Set(from.styles.map(([name]) => name));
    const local = (name: string) => top && ROOT_LOCAL.has(name);
    const styles: Style[] = [];
    for (const [name, value] of from.styles) if (!local(name)) { if (!over.has(name)) styles.push([name, value]); else if (mine.has(name)) styles.push([name, mine.get(name)!]); }
    for (const [name, value] of node.styles) if (local(name) || over.has(name) && !inMain.has(name)) styles.push([name, value]);
    if (!same(styles, node.styles)) { node.styles = styles; changed.add(node.id); }
  }
}

export function syncComponents(base: Doc, draft: Doc, op: Operation, result: OpResult, measured?: Boxes): void {
  const linkedAt = (node?: Node) => !!node && (node.component === true || node.source !== undefined || node.states !== undefined || node.state !== undefined || node.propertyName !== undefined);
  const ids = [...new Set([...Object.keys(result.touched), ...result.created])];
  if (!Object.values(base.nodes).some(linkedAt) && !ids.some(id => linkedAt(draft.nodes[id]))) return;
  const restore = op.name === 'restoreCheckpoint';
  // Relevant only when a touched node or one of its ancestors (before or after) is linked; deletions mark every removed node.
  const near = (nodes: Doc['nodes'], id: string) => { for (let node = nodes[id]; node; node = nodes[node.parent]) if (linkedAt(node)) return true; return false; };
  if (!restore && !ids.some(id => near(base.nodes, id) || near(draft.nodes, id))) return;
  const mark = (id: string) => { if (draft.nodes[id] || base.nodes[id]) result.touched[id] = '*'; };
  const name = (id: string) => draft.nodes[id]?.name ?? base.nodes[id]?.name ?? id;

  // 1. Guard: structure inside an instance is fixed, instance nodes cannot become mains, and no main contains itself.
  if (!restore) {
    for (const id of ids) {
      const before = base.nodes[id], after = draft.nodes[id];
      if (after && (!before || before.parent !== after.parent) && linked(base, base.nodes[after.parent])) refuse(base, after.parent);
      if (before && !isRoot(base, before) && linked(base, before) && (after ? after.parent !== before.parent || after.order !== before.order : draft.nodes[before.parent])) refuse(base, id);
      if (after?.component && !before?.component) for (let node: Node | undefined = after; node; node = draft.nodes[node.parent]) if (node.source !== undefined) refuse(draft, node.id);
    }
    const uses = new Map<string, Map<string, string>>(); // main -> main used inside it -> one instance root showing it
    for (const node of Object.values(draft.nodes)) if (isRoot(draft, node)) {
      for (let at = draft.nodes[node.parent]; at; at = draft.nodes[at.parent]) if (at.component) (uses.get(at.id) ?? uses.set(at.id, new Map()).get(at.id)!).set(node.source!, node.id);
    }
    const state = new Map<string, 'open' | 'done'>();
    const visit = (main: string) => {
      state.set(main, 'open');
      for (const [used, instance] of uses.get(main) ?? []) {
        if (state.get(used) === 'open') throw Error(`${instance} is an instance of component ${draft.nodes[instance].source} ${JSON.stringify(name(draft.nodes[instance].source!))} placed inside component ${used} ${JSON.stringify(name(used))} itself (directly or through nested instances). Move or detach the instance (${instance}).`);
        if (!state.has(used)) visit(used);
      }
      state.set(main, 'done');
    };
    for (const main of uses.keys()) if (!state.has(main)) visit(main);
  }

  // 2. Mark overrides on instance nodes this operation changed: a key equal to the source's current value is not an override.
  if (!restore) for (const id of ids) {
    const before = base.nodes[id], after = draft.nodes[id];
    if (!before || !after?.source || !linked(base, before)) continue;
    const from = draft.nodes[after.source];
    if (!from) continue;
    const top = isRoot(base, before);
    const over = new Set(after.over);
    const decide = (key: string, value: unknown, main: unknown) => { if (same(value, main)) over.delete(key); else over.add(key); };
    const was = new Map(before.styles), now = new Map(after.styles.map(([p, v]) => [p, v])), main = new Map(from.styles.map(([p, v]) => [p, v]));
    for (const property of new Set([...was.keys(), ...now.keys()])) if (was.get(property) !== now.get(property) && !(top && ROOT_LOCAL.has(property))) decide(property, now.get(property), main.get(property));
    for (const key of FIELDS) if (!same(field(before[key]), field(after[key]))) decide(`@${key}`, field(after[key]), field(from[key]));
    if (!top && before.name !== after.name) decide('@name', after.name, from.name);
    if (!top && before.state !== after.state) decide('@state', after.state, from.state);
    const next = [...over];
    if (!same(next, after.over ?? [])) { if (next.length) after.over = next; else delete after.over; mark(id); }
  }

  // 3. Normalise: strip links that no longer hold, top-down (a stripped parent strips its children), baking the state each layer showed.
  // Then drop a pick on a node that is no longer an instance, and states outside any main or copy. One walk over the nodes; each stray state adds an ancestor and a source-chain walk.
  const notices: ComponentNotice[] = [];
  const count = (kind: ComponentNotice['kind'], main: string, roots: string[], layers?: string[]) => { if (roots.length) notices.push({ kind, component: main, name: name(main), instances: roots.length, roots, ...(layers ? { layers } : {}) }); };
  const memo = new Map<string, boolean>(), detached = new Map<string, string[]>();
  const all = Object.values(draft.nodes);
  const overridden = new Set(all.filter(node => node.over?.length).map(node => node.id)); // before normalising strips the copies of deleted main layers
  const strip: Node[] = [], stray: Node[] = [];
  for (const node of all) {
    if (node.state !== undefined || node.states !== undefined || node.propertyName !== undefined) stray.push(node);
    if (node.source !== undefined || node.over !== undefined) if (!linked(draft, node, memo)) strip.push(node);
  }
  const shown = new Map(strip.map(node => [node.id, shownState(base.nodes[node.id] ? base.nodes : draft.nodes, node.id)])); // the main may be gone from the draft
  for (const node of strip) {
    const before = base.nodes[node.id];
    if (before && isRoot(base, before) && !draft.nodes[before.source!]?.component) (detached.get(before.source!) ?? detached.set(before.source!, []).get(before.source!)!).push(node.id);
    unlink(node, shown.get(node.id)); mark(node.id);
  }
  // A layer that arrives in a main already using its property name takes the next free one; the layer that was there keeps it.
  const named: { node: Node; main: string; stays: boolean }[] = [];
  const stayed = (node: Node, main: string) => { let at: Node | undefined = base.nodes[node.id]; if (at?.propertyName !== node.propertyName) return false; while (at && !at.component) at = base.nodes[at.parent]; return at?.id === main; };
  for (const node of stray) {
    if (node.state !== undefined && !mainOf(draft.nodes, node)) { delete node.state; const over = node.over?.filter(key => key !== '@state'); if (over?.length) node.over = over; else delete node.over; mark(node.id); }
    let main: Node | undefined = node; while (main && !main.component) main = draft.nodes[main.parent];
    if (node.propertyName && (!main || node.source || (node.type !== 'text' && node.type !== 'svg'))) { delete node.propertyName; mark(node.id); }
    else if (node.propertyName) named.push({ node, main: main!.id, stays: stayed(node, main!.id) });
    if (node.states !== undefined && node.source === undefined && !main) { delete node.states; mark(node.id); }
  }
  const taken = new Map<string, Set<string>>();
  for (const { node, main } of named.sort((a, b) => Number(b.stays) - Number(a.stays))) {
    const names = taken.get(main) ?? taken.set(main, new Set()).get(main)!;
    let name = node.propertyName!;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${node.propertyName!.slice(0, 90)} ${n}`;
    if (name !== node.propertyName) { node.propertyName = name; mark(node.id); }
    names.add(name.toLowerCase());
  }
  for (const [main, roots] of detached) count('instancesDetached', main, roots);

  // 4. Mirror the instances of every main the operation reached, and every instance it reached, until nothing changes.
  const kids = new Map<string, Set<string>>();
  for (const node of all) (kids.get(node.parent) ?? kids.set(node.parent, new Set()).get(node.parent)!).add(node.id);
  const instancesOf = () => { const found = new Map<string, string[]>(); for (const node of Object.values(draft.nodes)) if (isRoot(draft, node)) (found.get(node.source!) ?? found.set(node.source!, []).get(node.source!)!).push(node.id); return found; };
  const reach = (from: Iterable<string>, withRoots: boolean) => {
    const roots = new Set<string>(), mains = new Set<string>();
    for (const id of from) for (let node: Node | undefined = draft.nodes[id] ?? base.nodes[id]; node; node = draft.nodes[node.parent] ?? base.nodes[node.parent]) {
      const live = draft.nodes[node.id];
      if (live?.component) mains.add(live.id);
      if (withRoots && live && isRoot(draft, live)) roots.add(live.id);
    }
    if (mains.size) {
      const instances = instancesOf();
      for (const main of mains) for (const root of instances.get(main) ?? []) roots.add(root);
    }
    return roots;
  };
  let queue = restore ? new Set([...instancesOf().values()].flat()) : reach([...ids, ...strip.map(node => node.id)], true); // a baked layer inside a main reaches that main's instances
  const updated = new Map<string, Set<string>>(), lost = new Map<string, Set<string>>(), layers = new Map<string, Set<string>>();
  const changed = new Set<string>();
  for (let round = 0; queue.size; round++) {
    if (round >= MAX_ROUNDS) throw Error('Components did not settle; check for nested instances that contain each other');
    const step = new Set<string>();
    for (const root of queue) {
      const node = draft.nodes[root];
      if (!node || !isRoot(draft, node)) continue;
      const before = step.size, main = node.source!;
      const gone = mirror(draft, root, kids, step, overridden, result, measured);
      if (gone.length) { (lost.get(main) ?? lost.set(main, new Set()).get(main)!).add(root); for (const copy of gone) (layers.get(main) ?? layers.set(main, new Set()).get(main)!).add(name(base.nodes[copy]?.source ?? copy)); } // normalising stripped the copy's source
      if (step.size > before && base.nodes[root]) (updated.get(main) ?? updated.set(main, new Set()).get(main)!).add(root);
    }
    for (const id of step) changed.add(id);
    queue = reach(step, false);
  }

  // 5. Report.
  const created = new Set(result.created);
  for (const id of changed) mark(id);
  for (const id of changed) if (draft.nodes[id] && !base.nodes[id] && !created.has(id)) { created.add(id); result.created.push(id); }
  result.created = result.created.filter(id => draft.nodes[id]);
  for (const [main, roots] of updated) count('instancesUpdated', main, [...roots]);
  for (const [main, roots] of lost) count('overridesLost', main, [...roots], [...layers.get(main)!].slice(0, 3));
  if (notices.length) result.notices = [...result.notices ?? [], ...notices];
}
