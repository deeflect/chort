import type { Actor, Attachment, Doc, Node, NodeId, Notice, Style } from '../../shared/types.ts';
import { authoredPx, BOARD_GAP_X, BOARD_GAP_Y, FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard } from '../../shared/layout.ts';
import { mainAt, mainOf, shownState } from '../../shared/states.ts';
import { canHaveShader, cloneShader, mapShaderColors } from '../../shared/shader.ts';
import { canMove, cloneMotion, isMotionList } from '../../shared/motion.ts';
import { isSafeTokenValue, themeName, TOKEN_NAME } from '../../shared/tokens.ts';
import type { NewNode, Operation } from '../../shared/ops.ts';
import { childrenIndex, compareOrder, orderAfter, orderBetween, orderBetweenKeys, pageOrder } from './order.ts';
import { cloneTree, noteReanchored, reanchor, unlink, type Boxes } from './components.ts';

export type OpResult = { touched: Record<NodeId, string[] | '*'>; created: NodeId[]; copies?: [NodeId, NodeId][][]; notices?: Notice[] };
const own = (o: object, key: string) => Object.hasOwn(o, key);
const safe = (id: string) => id !== '__proto__' && id !== 'constructor' && id !== 'prototype';
const GENERIC_MEDIA_NAMES = new Set(['Image', 'Video', 'SVG']);
const message = ({ author, text, at, attachments }: { author: Actor; text: string; at: string; attachments?: Attachment[] }) => ({ author, text, at, ...(attachments && { attachments }) });
export const unknownNode = (id: string) => `Unknown node ${id}. Ids change after a delete or a replace; find the node with find_nodes or get_tree_summary.`;
export const unknownComment = (id: string) => `Unknown comment thread: ${id}. A thread stays when its node is deleted or replaced, and goes only with its page or when it is deleted; call list_comment_threads to see open threads.`;
export const foreignId = (id: string) => `Id ${id} is outside the replaced node: a replace may reuse only the ids of its target and the target's descendants, and other writes take no ids.`;
const need = <T>(map: Record<string, T>, id: string, missing = (id: string) => `Unknown id: ${id}`): T => {
  if (!safe(id) || !own(map, id)) throw new Error(missing(id));
  return map[id];
};
const copyStates = (states: NonNullable<Node['states']>) => Object.fromEntries(Object.entries(states).map(([name, pairs]) => [name, pairs.map(([p, v]) => [p, v] as Style)]));
// Editor-owned fields a replaced node keeps from its retained id unless the input sets them; one rule for the replace root and its descendants.
const retained = (input: NewNode, before: Node | undefined): Partial<Node> => {
  const layoutSet = input.layoutSet ?? before?.layoutSet;
  const off = input.off ?? before?.off, exports = input.exports ?? before?.exports;
  const states = input.states ?? before?.states, state = input.state ?? before?.state, theme = input.theme ?? before?.theme;
  const note = input.note ?? before?.note, locked = input.locked ?? before?.locked, guides = input.guides ?? before?.guides, grids = input.grids ?? before?.grids;
  const component = input.component ?? before?.component, source = input.source ?? before?.source, over = input.over ?? before?.over;
  const motion = input.motion ?? before?.motion?.filter(item => canMove(input.type, item.effect));
  const depthSrc = input.depthSrc ?? (input.type === 'image' && before?.type === 'image' && input.src === before.src ? before.depthSrc : undefined);
  return { ...(before?.propertyName && before.type === input.type ? { propertyName: before.propertyName } : {}), ...(depthSrc ? { depthSrc } : {}), ...(motion?.length ? { motion: cloneMotion(motion) } : {}), ...(layoutSet ? { layoutSet } : {}), ...(off ? { off: off.map(pair => [...pair] as typeof pair) } : {}), ...(exports ? { exports: exports.map(item => ({ ...item })) } : {}), ...(states ? { states: copyStates(states) } : {}), ...(state ? { state } : {}), ...(theme ? { theme } : {}), ...(note ? { note } : {}), ...(locked ? { locked } : {}), ...(guides ? { guides: guides.map(guide => ({ ...guide })) } : {}), ...(grids ? { grids: grids.map(grid => ({ ...grid })) } : {}), ...(component ? { component } : {}), ...(source ? { source } : {}), ...(over ? { over: [...over] } : {}) };
};
const alloc = (doc: Doc, kind: 'n' | 'p' | 'c' | 'd') => `${kind}${(doc.nextId++).toString(36)}`;
const descendants = (doc: Doc, id: string, index = childrenIndex(doc)): string[] => {
  const found = [id];
  for (let i = 0; i < found.length; i++) for (const child of index.get(found[i]) ?? []) found.push(child.id);
  return found;
};
const isAncestor = (doc: Doc, ancestor: string, at: string): boolean => {
  let cur: string | undefined = at;
  while (cur && own(doc.nodes, cur)) {
    if (cur === ancestor) return true;
    cur = doc.nodes[cur].parent;
  }
  return false;
};
const sameValue = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => sameValue(item, b[i]));
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => own(b, key) && sameValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
};
// The nodes a main's states apply to: its subtree without nested mains and instances (they keep their own states).
const scoped = (doc: Doc, main: Node, index = childrenIndex(doc)) => descendants(doc, main.id, index).filter(id => { let at = doc.nodes[id]; if (at.source !== undefined) return false; while (!at.component) at = doc.nodes[at.parent]; return at === main; });
const mark = (result: OpResult, id: string, property?: string) => {
  if (!property) result.touched[id] = '*';
  else if (result.touched[id] !== '*') result.touched[id] = [...new Set([...(result.touched[id] ?? []), property])];
};

// The nodes to measure before an operation, so the threads it moves keep their place: every commented node it may remove (instance copies
// of a removed or moved main layer too) with all its ancestors.
export function commentAnchors(doc: Doc, op: Operation): NodeId[] {
  const anchors = [...new Set(Object.values(doc.comments).map(comment => comment.nodeId))].filter(id => own(doc.nodes, id));
  const steps = (op.name === 'batch' ? op.args.operations : [op]).flatMap(step => step.name === 'replaceNodes' ? [step.args.target] : step.name === 'removeNodes' || step.name === 'moveNodes' ? step.args.ids : []);
  if (!anchors.length || !steps.length) return [];
  const from = new Set(steps);
  const reached = (id: NodeId, seen = new Set<NodeId>()): boolean => {
    for (let node: Node | undefined = doc.nodes[id]; node && !seen.has(node.id); node = doc.nodes[node.parent]) {
      seen.add(node.id);
      if (from.has(node.id) || node.source !== undefined && reached(node.source, seen)) return true;
    }
    return false;
  };
  const found = new Set<NodeId>();
  for (const id of anchors) if (reached(id)) for (let node: Node | undefined = doc.nodes[id]; node; node = doc.nodes[node.parent]) found.add(node.id);
  return [...found];
}

export function applyOperation(doc: Doc, op: Operation, measured?: Boxes): OpResult {
  const result: OpResult = { touched: Object.create(null), created: [] };
  let kidsIndex: Map<string, Node[]> | undefined;
  const getIndex = () => (kidsIndex ??= childrenIndex(doc));
  const addToIndex = (node: Node) => {
    if (!kidsIndex) return;
    let list = kidsIndex.get(node.parent);
    if (!list) { list = []; kidsIndex.set(node.parent, list); }
    list.push(node);
  };
  const insert = (parent: string, input: NewNode, before?: string, fixedOrder?: string): string => {
    if (!own(doc.pages, parent) && !own(doc.nodes, parent)) throw new Error(`Unknown parent: ${parent}`);
    if (input.tag === 'x-clone' && input.id) {
      need(doc.nodes, input.id, unknownNode);
      const spec = cloneTree(doc, input.id, false, false, getIndex());
      for (const [property, value] of input.styles) { spec.styles = spec.styles.filter(([name]) => name !== property); spec.styles.push([property, value]); }
      return insert(parent, spec, before, fixedOrder);
    }
    if (input.id !== undefined) throw new Error('New nodes cannot supply ids');
    const id = alloc(doc, 'n');
    const { children, ...data } = input;
    const order = fixedOrder ?? orderBetween(doc, parent, before, undefined, getIndex());
    const node: Node = { ...data, id, parent, order, styles: input.styles.map(pair => [...pair]), ...(input.off ? { off: input.off.map(pair => [...pair]) } : {}), ...(input.states ? { states: copyStates(input.states) } : {}), ...(input.shader ? { shader: cloneShader(input.shader) } : {}), ...(input.motion ? { motion: cloneMotion(input.motion) } : {}) };
    doc.nodes[id] = node;
    addToIndex(node);
    result.created.push(id); mark(result, id); mark(result, parent);
    let previous: string | null = null;
    for (const child of children ?? []) {
      const childOrder = orderAfter(previous); previous = childOrder;
      insert(id, child, undefined, childOrder);
    }
    return id;
  };
  const merge = (next: OpResult) => {
    for (const [id, fields] of Object.entries(next.touched)) {
      const prior = result.touched[id];
      result.touched[id] = prior === '*' || fields === '*' ? '*' : [...new Set([...(prior ?? []), ...fields])];
    }
    result.created.push(...next.created);
    if (next.copies) (result.copies ??= []).push(...next.copies);
    for (const notice of next.notices ?? []) if (notice.kind === 'commentsReanchored') for (const { id, nodeId } of notice.comments) noteReanchored(result, id, nodeId);
  };
  switch (op.name) {
    case 'batch': {
      for (const item of op.args.operations) {
        if (item.name === 'batch') throw Error('Nested batch');
        merge(applyOperation(doc, item, measured));
      }
      break;
    }
    case 'insertNodes': {
      if (!op.args.nodes.length) break;
      if (!own(doc.pages, op.args.parent) && !own(doc.nodes, op.args.parent)) throw new Error(`Unknown parent: ${op.args.parent}`);
      let order = orderBetween(doc, op.args.parent, op.args.before, undefined, getIndex());
      const upper = op.args.before === undefined ? null : doc.nodes[op.args.before].order;
      for (const n of op.args.nodes) { insert(op.args.parent, n, undefined, order); order = orderBetweenKeys(order, upper); }
      break;
    }
    case 'replaceNodes': {
      const target = need(doc.nodes, op.args.target, unknownNode);
      const inPlace = target.type !== 'frame' && op.args.nodes.length === 1 && !op.args.nodes[0].id;
      const root = op.args.nodes.length === 1 && (op.args.nodes[0].id === target.id || inPlace) ? op.args.nodes[0] : null;
      if (!root && target.type !== 'frame') throw Error('Replace target must be a frame (or pass a single root element to replace a non-frame node in place)');
      const old = new Set(descendants(doc, target.id, getIndex()).slice(1));
      const planned = new Map<string, { input: NewNode; parent: string; order: string }>();
      const seenInput = new Set<string>([target.id]);
      const walk = (inputs: NewNode[], parent: string) => {
        let previous: string | null = null;
        for (const input of inputs) {
          if (input.id && seenInput.has(input.id)) throw Error('Duplicate incoming id');
          if (input.id) seenInput.add(input.id);
          if (input.id && own(doc.nodes, input.id) && !old.has(input.id)) throw Error(foreignId(input.id));
          const id = input.id && old.has(input.id) ? input.id : alloc(doc, 'n');
          const order = orderAfter(previous); previous = order;
          planned.set(id, { input, parent, order });
          if (!old.has(id)) result.created.push(id);
          walk(input.children ?? [], id);
        }
      };
      walk(root ? root.children ?? [] : op.args.nodes, target.id);
      if (root) {
        const { children: _children, id: _id, parent: _parent, order: _order, ...fields } = root;
        const styles = inPlace && !root.styles.length ? target.styles : root.styles;
        const name = inPlace && GENERIC_MEDIA_NAMES.has(root.name) && target.name && !GENERIC_MEDIA_NAMES.has(target.name) ? target.name : root.name;
        doc.nodes[target.id] = { ...fields, ...(fields.shader ? { shader: cloneShader(fields.shader) } : {}), name, id: target.id, parent: target.parent, order: target.order, styles: styles.map(pair => [...pair]), ...retained(root, target) };
      }
      const dropped = new Set([...old].filter(id => !planned.has(id)));
      reanchor(doc, dropped, result, measured);
      for (const id of dropped) { mark(result, id); delete doc.nodes[id]; }
      for (const [id, item] of planned) {
        const { input, parent, order } = item;
        const { children: _children, id: _id, parent: _parent, order: _order, ...fields } = input;
        doc.nodes[id] = { ...fields, ...(fields.shader ? { shader: cloneShader(fields.shader) } : {}), id, parent, order, styles: input.styles.map(pair => [...pair]), ...retained(input, doc.nodes[id]) };
        mark(result, id);
      }
      mark(result, target.id);
      break;
    }
    case 'removeNodes': {
      for (const id of op.args.ids) need(doc.nodes, id, unknownNode);
      const index = getIndex();
      const removed = new Set(op.args.ids.flatMap(id => descendants(doc, id, index)));
      reanchor(doc, removed, result, measured);
      for (const id of removed) { mark(result, doc.nodes[id].parent); mark(result, id); delete doc.nodes[id]; }
      break;
    }
    case 'moveNodes': {
      if (!own(doc.pages, op.args.parent) && !own(doc.nodes, op.args.parent)) throw new Error(`Unknown parent: ${op.args.parent}`);
      const ids = new Set(op.args.ids);
      if (ids.size !== op.args.ids.length) throw new Error('Duplicate move id');
      for (const id of ids) {
        const node = need(doc.nodes, id, unknownNode);
        if (isAncestor(doc, id, op.args.parent)) throw new Error('Cannot move into descendant');
        mark(result, node.parent);
      }
      let order = orderBetween(doc, op.args.parent, op.args.before, ids, getIndex());
      const upper = op.args.before === undefined ? null : doc.nodes[op.args.before].order;
      for (const id of ids) {
        const node = doc.nodes[id]; node.parent = op.args.parent; node.order = order; mark(result, id); mark(result, op.args.parent);
        order = orderBetweenKeys(order, upper);
      }
      break;
    }
    case 'duplicateNodes': {
      for (const id of op.args.ids) need(doc.nodes, id, unknownNode);
      if (op.args.parent) for (const id of op.args.ids) if (isAncestor(doc, id, op.args.parent)) throw new Error('Cannot duplicate into source subtree');
      const styles = op.args.styles;
      if (styles && styles.length !== op.args.ids.length) throw new Error('Duplicate styles must match ids');
      const copies = op.args.ids.map(id => {
        const from: NodeId[] = [];
        const tree = cloneTree(doc, id, true, false, getIndex(), from);
        const start = result.created.length;
        const root = insert(op.args.parent ?? doc.nodes[id].parent, tree, op.args.before);
        (result.copies ??= []).push(from.map((source, i) => [source, result.created[start + i]]));
        return root;
      });
      if (styles) merge(applyOperation(doc, { name: 'setStyles', args: { updates: copies.map((id, i) => ({ id, ...styles[i] })) } }));
      break;
    }
    case 'lockNodes': for (const id of op.args.ids) { const node = need(doc.nodes, id, unknownNode); if (op.args.locked) node.locked = true; else delete node.locked; mark(result, id, 'locked'); } break;
    case 'groupNodes': {
      const nodes = op.args.ids.map(id => need(doc.nodes, id, unknownNode));
      const parent = nodes[0].parent;
      if (nodes.some(node => node.parent !== parent)) throw new Error('Group nodes must share a parent');
      if (own(doc.pages, parent)) throw new Error('Cannot group artboards');
      const first = [...nodes].sort((a, b) => compareOrder(a.order, b.order))[0];
      const frame = insert(parent, { type: 'frame', name: op.args.name, styles: op.args.styles }, first.id);
      merge(applyOperation(doc, { name: 'moveNodes', args: { ids: op.args.ids, parent: frame } }));
      if (op.args.updates?.length) merge(applyOperation(doc, { name: 'setStyles', args: { updates: op.args.updates } }));
      break;
    }
    case 'setStyles': {
      const updates = op.args.updates ?? (op.args.ids ?? []).map(id => ({ id, set: op.args.set, remove: op.args.remove, off: op.args.off }));
      if (!updates.length || new Set(updates.map(update => update.id)).size !== updates.length) throw new Error('Invalid style targets');
      const state = op.args.state;
      for (const { id, set, remove, off } of updates) {
        const n = need(doc.nodes, id, unknownNode);
        if (state !== undefined) {
          if (n.source !== undefined) {
            let from = n; while (from.source && doc.nodes[from.source]) from = doc.nodes[from.source];
            let owner: Node | undefined = from; while (owner && !owner.component) owner = doc.nodes[owner.parent];
            throw Error(owner ? `${id} belongs to an instance. States are edited on the main component ${owner.id} ${JSON.stringify(owner.name)} (${from.id}).` : `${id} belongs to an instance. States are edited on the main component.`);
          }
          let main = n; while (main && !main.component) main = doc.nodes[main.parent];
          if (!main) throw Error('States live on components. Make this a component first.');
          if (!Object.hasOwn(main.states ?? {}, state)) { main.states = { ...main.states, [state]: [] }; mark(result, main.id, 'states'); }
          const states = n.states ?? {}, declared = Object.hasOwn(states, state);
          let pairs = declared ? states[state] : [];
          for (const p of [...remove ?? [], ...(set ?? []).map(([p]) => p)]) pairs = pairs.filter(([name]) => name !== p);
          for (const [p, v] of set ?? []) if (v.trim()) pairs.push([p, v]);
          if (pairs.length || declared && n.component) states[state] = pairs; else delete states[state];
          if (Object.keys(states).length) n.states = states; else delete n.states;
          mark(result, id, 'states');
          continue;
        }
        for (const p of remove ?? []) { n.styles = n.styles.filter(([name]) => name !== p); if (n.off) n.off = n.off.filter(([name]) => name !== p); mark(result, id, p); }
        // An empty value clears the declaration, as style.setProperty(name, '') does.
        for (const [p, v] of set ?? []) { n.styles = n.styles.filter(([name]) => name !== p); if (n.off) n.off = n.off.filter(([name]) => name !== p); if (v.trim()) n.styles.push([p, v]); mark(result, id, p); }
        if (off !== undefined) { n.off = off.map(pair => [...pair]); mark(result, id, 'off'); }
      }
      if (op.screenPins) {
        const { board, image, sx, sy } = op.screenPins;
        for (const pin of Object.values(doc.comments)) {
          if (pin.nodeId !== board && pin.nodeId !== image) continue;
          pin.offset = { x: pin.offset.x * sx, y: pin.offset.y * sy };
          const r = pin.region;
          if (r) pin.region = { x: r.x * sx, y: r.y * sy, width: r.width * sx, height: r.height * sy };
        }
      }
      break;
    }
    case 'setText': {
      const node = need(doc.nodes, op.args.id, unknownNode);
      if (node.type !== 'text') throw new Error('Not a text node');
      node.text = op.args.text; mark(result, op.args.id); break;
    }
    // Markup is stored as sent and sanitised on render/read (safeSvg), the same as inserted svg nodes.
    case 'setSvg': {
      const node = need(doc.nodes, op.args.id, unknownNode);
      if (node.type !== 'svg') throw new Error('Not an svg node');
      node.svg = op.args.svg; mark(result, op.args.id); break;
    }
    case 'setImage': {
      if (!op.args.updates.length || new Set(op.args.updates.map(update => update.id)).size !== op.args.updates.length) throw new Error('Invalid image targets');
      for (const { id, src, alt } of op.args.updates) {
        const node = need(doc.nodes, id, unknownNode);
        if (node.type !== 'image' && node.type !== 'video') throw new Error('Not an image or video node');
        if (node.type === 'video' && alt !== undefined) throw new Error('Video nodes do not accept alt text');
        if (node.type === 'image' && node.src !== src) delete node.depthSrc;
        node.src = src;
        if (alt !== undefined) node.alt = alt;
        mark(result, id);
      }
      break;
    }
    case 'setDepth': {
      const node = need(doc.nodes, op.args.id, unknownNode);
      if (node.type !== 'image') throw new Error('Not an image node');
      if (op.args.depthSrc) node.depthSrc = op.args.depthSrc; else delete node.depthSrc;
      mark(result, op.args.id);
      break;
    }
    case 'setVideo': {
      for (const id of op.args.ids) {
        const node = need(doc.nodes, id, unknownNode);
        if (node.type !== 'video') throw new Error('Not a video node');
        node.video = { ...node.video, ...op.args.video }; mark(result, id);
      }
      break;
    }
    case 'setShader': {
      for (const id of op.args.ids) {
        const node = need(doc.nodes, id, unknownNode);
        if (!canHaveShader(node.type)) throw new Error('Not a frame, image, or video node');
        if (op.args.shader) node.shader = cloneShader(op.args.shader); else delete node.shader;
        mark(result, id);
      }
      break;
    }
    case 'setMotion': {
      for (const id of op.args.ids) {
        const node = need(doc.nodes, id, unknownNode);
        if (op.args.motion) {
          if (!isMotionList(node.type, op.args.motion)) throw new Error(`Invalid motion for ${id}, a ${node.type} node`);
          node.motion = cloneMotion(op.args.motion);
        } else delete node.motion;
        mark(result, id);
      }
      break;
    }
    case 'setComponentProperty': {
      const { id, name } = op.args;
      const node = need(doc.nodes, id, unknownNode);
      const main = mainAt(doc.nodes, id);
      if (!main || (node.type !== 'text' && node.type !== 'svg')) throw Error('Select text or an icon inside a main component');
      if (name === null) delete node.propertyName;
      else {
        if (!name.trim() || name.length > 100) throw Error('Invalid property name');
        if (scoped(doc, main).some(key => key !== id && doc.nodes[key].propertyName?.toLowerCase() === name.trim().toLowerCase())) throw Error('Property name already in use');
        node.propertyName = name.trim();
      }
      mark(result, id, 'propertyName');
      break;
    }
    case 'createComponent': {
      const node = need(doc.nodes, op.args.id, unknownNode);
      if (node.type !== 'frame') throw Error(`Only a frame can be a component: ${node.id}`);
      node.component = true; mark(result, node.id, 'component');
      break;
    }
    case 'insertInstance': {
      const main = need(doc.nodes, op.args.component, unknownNode);
      if (!main.component) throw Error(`Not a component: ${main.id}`);
      const tree = cloneTree(doc, main.id, false, false, getIndex());
      // A page-level component main carries canvas coordinates; strip them when instantiating into a flow frame unless explicitly positioned.
      if (own(doc.pages, main.parent) && !own(doc.pages, op.args.parent) && !op.args.styles?.set?.some(([k]) => k === 'left' || k === 'top' || k === 'position')) {
        tree.styles = tree.styles.filter(([k]) => k !== 'position' && k !== 'left' && k !== 'top');
      }
      const id = insert(op.args.parent, tree, op.args.before);
      if (op.args.styles) merge(applyOperation(doc, { name: 'setStyles', args: { updates: [{ id, ...op.args.styles }] } }));
      break;
    }
    case 'detachInstance': {
      const index = getIndex();
      for (const id of op.args.ids) {
        const root = need(doc.nodes, id, unknownNode);
        if (!root.source || !doc.nodes[root.source]?.component) throw Error(`Not an instance root: ${id}`);
        // Each layer's shown state is baked in, so the detached layers look the same.
        const shown = new Map(descendants(doc, id, index).map(node => [node, shownState(doc.nodes, node)]));
        for (const [node, name] of shown) { unlink(doc.nodes[node], name); mark(result, node); }
      }
      break;
    }
    case 'editStates': {
      const main = need(doc.nodes, op.args.id, unknownNode);
      if (!main.component) throw Error(`Not a component: ${main.id}`);
      for (const name of op.args.add ?? []) if (!Object.hasOwn(main.states ?? {}, name)) { main.states = { ...main.states, [name]: [] }; mark(result, main.id, 'states'); }
      const gone = new Set(op.args.remove);
      if (gone.size) {
        for (const node of scoped(doc, main, getIndex())) {
          const n = doc.nodes[node];
          if (!n.states || !Object.keys(n.states).some(name => gone.has(name))) continue;
          for (const name of gone) delete n.states[name];
          if (!Object.keys(n.states).length) delete n.states;
          mark(result, node, 'states');
        }
        for (const n of Object.values(doc.nodes)) if (n.state !== undefined && gone.has(n.state) && mainOf(doc.nodes, n)?.id === main.id) { delete n.state; mark(result, n.id, 'state'); }
      }
      break;
    }
    case 'pickState': {
      const index = getIndex();
      for (const id of op.args.ids) {
        const node = need(doc.nodes, id, unknownNode);
        const main = mainOf(doc.nodes, node);
        if (!main) throw Error('Only an instance can pick a state.');
        const names = new Set(scoped(doc, main, index).flatMap(at => Object.keys(doc.nodes[at].states ?? {})));
        if (op.args.state !== null && !names.has(op.args.state)) throw Error(`Component ${main.id} ${JSON.stringify(main.name)} has no state ${JSON.stringify(op.args.state)}. Its states: ${[...names].sort().join(', ') || 'none (add one with editStates)'}.`);
        if (op.args.state === null) delete node.state; else node.state = op.args.state;
        mark(result, id, 'state');
      }
      break;
    }
    case 'resetOverrides': {
      if (!need(doc.nodes, op.args.id, unknownNode).source) throw Error(`Not part of an instance: ${op.args.id}`);
      const drop = op.args.keys ? new Set(op.args.keys) : null;
      if (drop && (drop.has('@src') || drop.has('@depthSrc'))) { drop.add('@src'); drop.add('@depthSrc'); }
      for (const id of op.args.deep ? descendants(doc, op.args.id, getIndex()) : [op.args.id]) {
        const node = doc.nodes[id];
        if (!node.over) continue;
        const left = drop ? node.over.filter(key => !drop.has(key)) : [];
        if (left.length) node.over = left; else delete node.over;
        mark(result, id);
      }
      break;
    }
    case 'renameNodes': for (const id of op.args.ids) { need(doc.nodes, id, unknownNode).name = op.args.name; mark(result, id); } break;
    case 'setTokens': {
      for (const [oldName, newName] of Object.entries(op.args.rename ?? {})) {
        if (!safe(oldName) || !safe(newName) || !TOKEN_NAME.test(newName) || !own(doc.tokens, oldName) || own(doc.tokens, newName)) throw new Error('Invalid token rename');
        doc.tokens[newName] = doc.tokens[oldName]; delete doc.tokens[oldName];
        if (doc.tokenMeta[oldName]) { doc.tokenMeta[newName] = doc.tokenMeta[oldName]; delete doc.tokenMeta[oldName]; }
        const replaceBinding = (value: string) => value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)(?=\s*[,)]|$)/g, (match, name: string) => name === oldName ? match.replace(name, () => newName) : match);
        const replaceMarkupStyles = (markup: string) => markup
          .replace(/<[^>]+>/g, tag => tag.replace(/\b(style|fill|stroke|color|filter|clip-path|mask|font-family)\s*=\s*(["'])(.*?)\2/gi, (attribute, _name: string, _quote: string, value: string) => {
            const next = replaceBinding(value);
            return next === value ? attribute : attribute.replace(value, () => next);
          }))
          .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (_full, start: string, css: string, end: string) => `${start}${replaceBinding(css)}${end}`);
        for (const node of Object.values(doc.nodes)) {
          for (const style of [...node.styles, ...(node.off ?? [])]) {
            const next = replaceBinding(style[1]);
            if (next !== style[1]) { style[1] = next; mark(result, node.id, style[0]); }
          }
          for (const style of Object.values(node.states ?? {}).flat()) {
            const next = replaceBinding(style[1]);
            if (next !== style[1]) { style[1] = next; mark(result, node.id, 'states'); }
          }
          for (const field of ['text', 'svg'] as const) if (node[field]) {
            const next = replaceMarkupStyles(node[field]!);
            if (next !== node[field]) { node[field] = next; mark(result, node.id); }
          }
          if (node.shader) {
            const next = mapShaderColors(node.shader, replaceBinding);
            if (!sameValue(next, node.shader)) { node.shader = next; mark(result, node.id, 'shader'); }
          }
        }
        for (const token of Object.keys(doc.tokens)) doc.tokens[token] = replaceBinding(doc.tokens[token]);
        if (doc.themes) for (const overrides of Object.values(doc.themes)) {
          if (own(overrides, oldName)) { overrides[newName] = overrides[oldName]; delete overrides[oldName]; }
          for (const token of Object.keys(overrides)) overrides[token] = replaceBinding(overrides[token]);
        }
        for (const page of Object.values(doc.pages)) page.background = replaceBinding(page.background);
      }
      for (const name of op.args.remove ?? []) {
        if (!safe(name)) throw new Error('Invalid token');
        delete doc.tokens[name]; delete doc.tokenMeta[name];
        if (doc.themes) for (const overrides of Object.values(doc.themes)) delete overrides[name];
      }
      for (const [name, value] of Object.entries(op.args.set ?? {})) {
        if (!safe(name) || !TOKEN_NAME.test(name) || !isSafeTokenValue(value)) throw new Error('Invalid token');
        if (op.args.createOnly && own(doc.tokens, name)) throw new Error(`Token already exists: ${name}`);
        doc.tokens[name] = value;
      }
      for (const [name, meta] of Object.entries(op.args.meta ?? {})) { if (!own(doc.tokens, name)) throw Error(`Unknown token: ${name}`); doc.tokenMeta[name] = meta; }
      if (op.args.themes) {
        for (const [theme, overrides] of Object.entries(op.args.themes)) {
          if (!safe(theme) || !themeName(theme)) throw new Error(`Invalid theme: ${theme}`);
          if (overrides === null) {
            if (doc.themes) delete doc.themes[theme];
            for (const node of Object.values(doc.nodes)) if (node.theme === theme) { delete node.theme; mark(result, node.id); }
            continue;
          }
          doc.themes ??= {};
          const bucket = doc.themes[theme] ??= {};
          for (const [name, value] of Object.entries(overrides)) {
            if (!safe(name) || !TOKEN_NAME.test(name)) throw new Error(`Invalid token: ${name}`);
            if (value === null) { delete bucket[name]; continue; }
            if (!isSafeTokenValue(value)) throw new Error(`Invalid token: ${name}`);
            if (!own(doc.tokens, name)) throw new Error(`Unknown token: ${name}`);
            bucket[name] = value;
          }
        }
        if (doc.themes && !Object.keys(doc.themes).length) delete doc.themes;
      }
      break;
    }
    case 'setTheme': {
      const theme = op.args.theme;
      if (theme !== null && (!safe(theme) || !themeName(theme))) throw new Error(`Invalid theme: ${theme}`);
      for (const id of op.args.ids) {
        const node = need(doc.nodes, id, unknownNode);
        if (node.type !== 'frame') throw new Error(`Only frames can carry a theme: ${id}`);
        if (theme === null) delete node.theme;
        else node.theme = theme;
        mark(result, id);
      }
      break;
    }
    case 'addPage': {
      const id = alloc(doc, 'p');
      doc.pages[id] = { id, name: op.args.name, background: op.args.background ?? '#0A0A0A', order: pageOrder(doc), ...(op.args.icon ? { icon: op.args.icon } : {}) };
      break;
    }
    case 'updatePage': {
      const page = need(doc.pages, op.args.id);
      if (op.args.name !== undefined && page.archive) throw Error('The Archive page cannot be renamed');
      if (op.args.name !== undefined) page.name = op.args.name;
      if (op.args.background !== undefined) page.background = op.args.background;
      if (op.args.icon === null) delete page.icon;
      else if (op.args.icon !== undefined) page.icon = op.args.icon;
      break;
    }
    case 'removePage': {
      const page = need(doc.pages, op.args.id);
      if (!page.archive && Object.values(doc.pages).filter(item => !item.archive).length === 1) throw new Error('Cannot delete the last page');
      const index = getIndex();
      const removed = new Set((index.get(op.args.id) ?? []).flatMap(node => descendants(doc, node.id, index)));
      for (const id of removed) { mark(result, id); delete doc.nodes[id]; }
      for (const [id, c] of Object.entries(doc.comments)) if (c.nodeId === op.args.id || removed.has(c.nodeId)) delete doc.comments[id];
      delete doc.pages[op.args.id];
      break;
    }
    case 'duplicatePage': {
      const source = need(doc.pages, op.args.id);
      const next = [...Object.values(doc.pages), ...Object.values(doc.dividers)].sort((a, b) => compareOrder(a.order, b.order)).find(item => compareOrder(item.order, source.order) > 0);
      const id = alloc(doc, 'p');
      doc.pages[id] = { id, name: `${source.name} copy`, background: source.background, order: orderBetweenKeys(source.order, next?.order ?? null), ...(source.icon ? { icon: source.icon } : {}), ...(source.note ? { note: source.note } : {}), ...(source.guides ? { guides: source.guides.map(guide => ({ ...guide })) } : {}) };
      const boards = [...(getIndex().get(source.id) ?? [])].sort((a, b) => compareOrder(a.order, b.order));
      let previous: string | null = null;
      for (const node of boards) { const order = orderAfter(previous); previous = order; insert(id, cloneTree(doc, node.id, true, false, getIndex()), undefined, order); }
      break;
    }
    case 'arrangePages': {
      const removed = new Set(op.args.removeDividerIds ?? []);
      if (removed.size !== (op.args.removeDividerIds ?? []).length || [...removed].some(id => !own(doc.dividers, id))) throw Error('Unknown or repeated divider');
      const existing = [...Object.keys(doc.pages), ...Object.keys(doc.dividers).filter(id => !removed.has(id))];
      const ids = op.args.order.filter((item): item is string => typeof item === 'string');
      if (ids.length !== existing.length || new Set(ids).size !== ids.length || ids.some(id => !existing.includes(id))) throw Error('Order must include each page and remaining divider once');
      for (const id of removed) delete doc.dividers[id];
      let prior: string | null = null;
      for (const item of op.args.order) {
        const id = typeof item === 'string' ? item : alloc(doc, 'd');
        const order = orderAfter(prior); prior = order;
        if (doc.pages[id]) doc.pages[id].order = order;
        else doc.dividers[id] = { id, order };
      }
      break;
    }
    case 'moveToPage': {
      if (new Set(op.args.ids).size !== op.args.ids.length) throw Error('Duplicate move id');
      const boards = op.args.ids.map(id => { const node = need(doc.nodes, id, unknownNode); if (!own(doc.pages, node.parent)) throw Error(`Not a board (only top-level frames move between pages): ${id}`); return node; });
      let page = op.args.page === 'archive' ? Object.values(doc.pages).find(item => item.archive)?.id : need(doc.pages, op.args.page).id;
      if (!page) { page = alloc(doc, 'p'); doc.pages[page] = { id: page, name: 'Archive', background: '#0A0A0A', order: pageOrder(doc), archive: true }; }
      const rectOf = (node: Node) => {
        const bounds = measured?.[node.id];
        const size = (axis: 'width' | 'height') => {
          if (bounds) return bounds[axis];
          const value = authoredPx(node.styles, axis);
          const min = authoredPx(node.styles, `min-${axis}`), max = authoredPx(node.styles, `max-${axis}`);
          return value === null ? null : Math.max(min ?? 0, Math.min(value, max ?? Infinity));
        };
        const start = (axis: 'left' | 'top') => node.styles.some(([name]) => name === axis) ? authoredPx(node.styles, axis) : 0;
        return { x: bounds?.x ?? start('left'), y: bounds?.y ?? start('top'), width: size('width'), height: size('height') };
      };
      const index = getIndex();
      const existing = (index.get(page) ?? []).map(rectOf);
      let order = orderBetween(doc, page, undefined, undefined, index);
      for (const node of boards) {
        if (node.parent === page) continue;
        mark(result, node.parent);
        const size = rectOf(node);
        const rects = existing.map(({ x, y, width, height }) => ({ x: x ?? 0, y: y ?? 0, width: width ?? FALLBACK_BOARD_WIDTH, height: height ?? FALLBACK_BOARD_HEIGHT }));
        const rightKnown = existing.every(rect => rect.x !== null && rect.width !== null);
        const bottomKnown = existing.every(rect => rect.y !== null && rect.height !== null);
        let position;
        if (rightKnown && bottomKnown) {
          position = placeNextBoard(rects, { width: size.width ?? FALLBACK_BOARD_WIDTH, height: size.height ?? FALLBACK_BOARD_HEIGHT });
        } else {
          const left = Math.min(...rects.map(rect => rect.x)), top = Math.min(...rects.map(rect => rect.y));
          const beside = () => ({ x: Math.ceil(Math.max(...rects.map(rect => rect.x + rect.width)) + BOARD_GAP_X), y: Math.round(top) });
          if (bottomKnown) position = { x: Math.round(left), y: Math.ceil(Math.max(...rects.map(rect => rect.y + rect.height)) + BOARD_GAP_Y) };
          else if (rightKnown) position = beside();
          else if (size.width !== null && existing.every(rect => rect.x !== null)) position = { x: Math.floor(left - size.width - BOARD_GAP_X), y: Math.round(top) };
          else if (size.height !== null && existing.every(rect => rect.y !== null)) position = { x: Math.round(left), y: Math.floor(top - size.height - BOARD_GAP_Y) };
          // shortcut: when all sides depend on unresolved CSS, use the estimated right edge until rendered bounds are available.
          else position = beside();
        }
        const { x, y } = position;
        node.order = order; order = orderAfter(order); node.parent = page;
        node.styles = [...node.styles.filter(([name]) => name !== 'left' && name !== 'top'), ['left', `${x}px`], ['top', `${y}px`]];
        existing.push({ x, y, width: size.width, height: size.height });
        mark(result, node.id); mark(result, page);
      }
      break;
    }
    case 'setNote': {
      const target = safe(op.args.id) && own(doc.pages, op.args.id) ? doc.pages[op.args.id] : need(doc.nodes, op.args.id, unknownNode);
      if (op.args.note) target.note = op.args.note; else delete target.note;
      if (own(doc.nodes, op.args.id)) mark(result, op.args.id, 'note');
      break;
    }
    case 'setGuides': {
      const page = safe(op.args.id) && own(doc.pages, op.args.id), target = page ? doc.pages[op.args.id] : need(doc.nodes, op.args.id, unknownNode);
      if (!page && !own(doc.pages, (target as Node).parent)) throw Error('Guides go on a page or an artboard');
      if (op.args.guides.length) target.guides = op.args.guides.map(guide => ({ ...guide })); else delete target.guides;
      if (!page) mark(result, op.args.id, 'guides');
      break;
    }
    case 'setGrids': {
      const target = need(doc.nodes, op.args.id, unknownNode);
      if (!own(doc.pages, target.parent)) throw Error('Layout grids go on an artboard');
      if (op.args.grids.length) target.grids = op.args.grids.map(grid => ({ ...grid })); else delete target.grids;
      mark(result, op.args.id, 'grids');
      break;
    }
    case 'setBrief': {
      const brief = op.args.brief.trim();
      if (brief) doc.brief = brief; else delete doc.brief;
      break;
    }
    case 'setThumbnail': if (op.args.nodeId) { need(doc.nodes, op.args.nodeId, unknownNode); doc.thumbnail = op.args.nodeId; } else delete doc.thumbnail; break;
    case 'setExports': need(doc.nodes, op.args.id, unknownNode).exports = structuredClone(op.args.exports); mark(result, op.args.id, 'exports'); break;
    case 'addComment': {
      const onPage = safe(op.args.nodeId) && own(doc.pages, op.args.nodeId);
      if (!onPage) need(doc.nodes, op.args.nodeId, unknownNode);
      const id = alloc(doc, 'c');
      doc.comments[id] = { id, nodeId: op.args.nodeId, offset: op.args.offset, ...(op.args.region && { region: op.args.region }), status: 'open', messages: [message(op.args)] };
      if (!onPage) mark(result, op.args.nodeId);
      break;
    }
    case 'replyComment': need(doc.comments, op.args.id, unknownComment).messages.push(message(op.args)); break;
    case 'setCommentStatus': {
      const comment = need(doc.comments, op.args.id, unknownComment);
      comment.status = op.args.status; comment.resolvedBy = op.args.status === 'resolved' ? op.args.actor : undefined;
      break;
    }
    case 'deleteComment': need(doc.comments, op.args.id, unknownComment); delete doc.comments[op.args.id]; break;
    case 'restoreCheckpoint': {
      const target = op.args.doc;
      for (const field of ['pages', 'dividers', 'nodes', 'tokens', 'tokenMeta', 'comments'] as const) {
        const current = doc[field] as Record<string, unknown>;
        const next = target[field] as Record<string, unknown>;
        for (const key of Object.keys(current)) {
          if (!own(next, key)) {
            if (field === 'nodes') mark(result, key);
            delete current[key];
          }
        }
        for (const key of Object.keys(next)) {
          if (!own(current, key) || !sameValue(current[key], next[key])) {
            current[key] = structuredClone(next[key]);
            if (field === 'nodes') mark(result, key);
          }
        }
      }
      if (!sameValue(target.themes, doc.themes)) {
        if (target.themes === undefined) delete doc.themes; else doc.themes = structuredClone(target.themes);
      }
      if (target.brief !== doc.brief) {
        if (target.brief === undefined) delete doc.brief; else doc.brief = target.brief;
      }
      if (target.thumbnail !== doc.thumbnail) {
        if (target.thumbnail === undefined) delete doc.thumbnail; else doc.thumbnail = target.thumbnail;
      }
      doc.nextId = Math.max(doc.nextId, target.nextId);
      break;
    }
  }
  return result;
}
