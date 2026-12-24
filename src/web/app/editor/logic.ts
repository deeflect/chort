import { projectPages } from '../../../shared/project-nav.ts';
// Pure editor maths: camera, fit, layer rows, drop targets, resize. No DOM, so tests import it directly.
import { BOARD_BACKGROUND, type NewNode, type Operation } from '../../../shared/ops.ts';
import { isShadcnColorToken, isShadcnRadiusToken } from '../../../shared/tokens.ts';
import type { Actor, Comment, Doc, LayoutGrid, Node, Page, Style, Turn } from '../../../shared/types.ts';
import type { GlyphState } from '../ui/glyph/Glyph.tsx';

export type Camera = { x: number; y: number; zoom: number };
export type Rect = { x: number; y: number; width: number; height: number };
// The area between two points of a comment drag, in whole px; a side never collapses below 1px.
export function areaBetween(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  const x = Math.round(Math.min(a.x, b.x)), y = Math.round(Math.min(a.y, b.y));
  return { x, y, width: Math.max(1, Math.round(Math.max(a.x, b.x)) - x), height: Math.max(1, Math.round(Math.max(a.y, b.y)) - y) };
}

export const MIN_ZOOM = 0.02, MAX_ZOOM = 64;
const STEPS = [0.02, 0.05, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8, 16, 32, 64];
export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

// Screen point (relative to the viewport) stays over the same canvas point.
export function zoomAt(camera: Camera, point: { x: number; y: number }, zoom: number): Camera {
  const next = clampZoom(zoom);
  const ratio = next / camera.zoom;
  return { x: point.x - (point.x - camera.x) * ratio, y: point.y - (point.y - camera.y) * ratio, zoom: next };
}

export function stepZoom(zoom: number, direction: 1 | -1): number {
  const next = direction > 0 ? STEPS.find(step => step > zoom + 1e-9) : [...STEPS].reverse().find(step => step < zoom - 1e-9);
  return next ?? zoom;
}

// Canvas dot grid: 16px world spacing, doubled or halved in powers of two so the on-screen gap stays in [16, 32).
// Offset puts a dot (drawn at the tile's top-left) on every world multiple of the spacing, kept within one gap.
export function dotGrid(camera: Camera): { gap: number; x: number; y: number } {
  const gap = 16 * camera.zoom * 2 ** -Math.floor(Math.log2(camera.zoom));
  const wrap = (value: number) => ((value % gap) + gap) % gap;
  return { gap, x: wrap(camera.x), y: wrap(camera.y) };
}

// Fits the bounds inside the viewport minus insets, centred, never above 100%.
export function fit(bounds: Rect | null, viewport: { width: number; height: number }, inset: { top: number; right: number; bottom: number; left: number }): Camera {
  const room = { width: Math.max(1, viewport.width - inset.left - inset.right), height: Math.max(1, viewport.height - inset.top - inset.bottom) };
  // A fit-content board is 0 tall when it arrives empty: fit its width.
  if (!bounds || (bounds.width <= 0 && bounds.height <= 0)) return { x: inset.left + room.width / 2, y: inset.top + room.height / 2, zoom: 1 };
  const zoom = clampZoom(Math.min(1, room.width / bounds.width, room.height / bounds.height));
  return {
    x: inset.left + (room.width - bounds.width * zoom) / 2 - bounds.x * zoom,
    y: inset.top + (room.height - bounds.height * zoom) / 2 - bounds.y * zoom,
    zoom,
  };
}

// Initial landing camera: fits normally unless a single very tall board would shrink below 35% height-fit, in which case fit its width and top-align.
export function landCamera(bounds: Rect | null, count: number, viewport: { width: number; height: number }, inset: { top: number; right: number; bottom: number; left: number }): Camera {
  if (bounds && count === 1 && bounds.width > 0 && bounds.height > bounds.width * 1.5) {
    const room = { width: Math.max(1, viewport.width - inset.left - inset.right), height: Math.max(1, viewport.height - inset.top - inset.bottom) };
    if (room.height / bounds.height < 0.35) {
      const zoom = clampZoom(Math.min(0.75, room.width / bounds.width));
      return { x: inset.left + (room.width - bounds.width * zoom) / 2 - bounds.x * zoom, y: inset.top - bounds.y * zoom, zoom };
    }
  }
  return fit(bounds, viewport, inset);
}

export function union(rects: Rect[]): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map(rect => rect.x)), y = Math.min(...rects.map(rect => rect.y));
  return { x, y, width: Math.max(...rects.map(rect => rect.x + rect.width)) - x, height: Math.max(...rects.map(rect => rect.y + rect.height)) - y };
}

// Roots of the subtrees one commit created.
export function createdRoots(doc: Doc, created: string[]): string[] {
  const ids = new Set(created);
  return created.filter(id => doc.nodes[id] && !ids.has(doc.nodes[id].parent));
}

// Live marks (a call's target outlines, a turn's board outlines). Each id: when it was first shown, and when the last
// call naming it ended (null while one runs). A mark stays at least `hold` ms, fades for MARK_FADE, then is dropped;
// an id named again before it is dropped keeps its `since`, so it stays up with no out-and-in.
export type Marks = Record<string, { since: number; ended: number | null }>;
export const MARK_HOLD = 600, MARK_FADE = 300;
export function stepMarks(marks: Marks, ids: readonly string[], now: number, hold = MARK_HOLD): { marks: Marks; leaving: string[]; wake: number | null } {
  const next: Marks = {}, leaving: string[] = [];
  let wake: number | null = null;
  for (const id of ids) next[id] = { since: marks[id]?.since ?? now, ended: null };
  for (const [id, mark] of Object.entries(marks)) {
    if (next[id]) continue;
    const ended = mark.ended ?? now, off = Math.max(ended, mark.since + hold);
    if (now >= off + MARK_FADE) continue;
    next[id] = { since: mark.since, ended };
    if (now >= off) leaving.push(id);
    const at = now < off ? off : off + MARK_FADE;
    wake = wake === null ? at : Math.min(wake, at);
  }
  return { marks: next, leaving, wake };
}

// Follow a growing board: re-fit after an agent commit only while the camera is where the last automatic fit left it
// and the person has kept out of the way (no input this turn, no selection, text edit or drag, the board on this page).
export function shouldFollow(input: { label: string; board: Rect | null; view: Rect; camera: Camera; fitted: Camera | null; touched: boolean; selected: boolean; editing: boolean; dragging: boolean; onPage: boolean }): boolean {
  const { board, view, camera, fitted } = input;
  if (!board || !fitted || input.touched || input.selected || input.editing || input.dragging || !input.onPage || /^(Undo|Redo|Restored) /.test(input.label)) return false;
  if (camera.x !== fitted.x || camera.y !== fitted.y || camera.zoom !== fitted.zoom) return false;
  return board.x < view.x || board.y < view.y || board.x + board.width > view.x + view.width || board.y + board.height > view.y + view.height;
}

const docRevs = new WeakMap<Doc, number>();
const childCaches = new WeakMap<Doc, { rev: number; map: Map<string, Node[]> }>();

// WorkspaceClient stamps each in-place patched doc's revision so child lookups share one index per revision.
export function setDocRev(doc: Doc, rev: number): void { docRevs.set(doc, rev); }

export function childrenOf(doc: Doc, parent: string, rev?: number): Node[] {
  const r = rev ?? docRevs.get(doc);
  if (r !== undefined) {
    const list = childMap(doc, r).get(parent);
    return list ? [...list] : [];
  }
  return Object.values(doc.nodes).filter(node => node.parent === parent).sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
}

// These layers in the order the layers list shows them, whatever order they were picked in.
export function inLayerOrder(doc: Doc, page: string, ids: readonly string[]): string[] {
  const rows = flattenLayers(doc, page, new Set(Object.keys(doc.nodes))).map(row => row.node.id);
  return [...ids].sort((a, b) => rows.indexOf(a) - rows.indexOf(b));
}

// Every parent's children in childrenOf order, built in one pass (cached per revision when rev is known).
export function childMap(doc: Doc, rev?: number): Map<string, Node[]> {
  const r = rev ?? docRevs.get(doc);
  if (r !== undefined) {
    const hit = childCaches.get(doc);
    if (hit && hit.rev === r) return hit.map;
  }
  const kids = new Map<string, Node[]>();
  for (const node of Object.values(doc.nodes)) (kids.get(node.parent) ?? kids.set(node.parent, []).get(node.parent)!).push(node);
  for (const list of kids.values()) list.sort((a, b) => a.order < b.order ? -1 : a.order > b.order ? 1 : 0);
  if (r !== undefined) childCaches.set(doc, { rev: r, map: kids });
  return kids;
}

export type LayerRow = { node: Node; depth: number; parent: string; hasChildren: boolean; expanded: boolean };

// Depth-first rows for the layers tree; children show only under expanded rows.
export function flattenLayers(doc: Doc, page: string, expanded: ReadonlySet<string>, kids = childMap(doc)): LayerRow[] {
  const rows: LayerRow[] = [];
  const walk = (parent: string, depth: number) => {
    for (const node of kids.get(parent) ?? []) {
      const hasChildren = node.type === 'frame' && !!kids.get(node.id)?.length;
      const open = hasChildren && expanded.has(node.id);
      rows.push({ node, depth, parent, hasChildren, expanded: open });
      if (open) walk(node.id, depth + 1);
    }
  };
  walk(page, 0);
  return rows;
}

// Shift+click range: ids of the visible rows from `anchor` to `id`, inclusive, in row order. Just [id] when the anchor is not visible.
export function layerRange(rows: LayerRow[], anchor: string | null, id: string): string[] {
  const a = rows.findIndex(row => row.node.id === anchor), b = rows.findIndex(row => row.node.id === id);
  if (a < 0 || b < 0) return [id];
  return rows.slice(Math.min(a, b), Math.max(a, b) + 1).map(row => row.node.id);
}

export type Drop = { parent: string; before?: string; index: number; inside: boolean };

// Where a drag over rows[index] at `fraction` (0 top .. 1 bottom) lands. Null when it would drop into itself.
export function dropTarget(doc: Doc, rows: LayerRow[], index: number, fraction: number, dragged: string[]): Drop | null {
  const row = rows[index];
  if (!row) return null;
  const inside = row.node.type === 'frame' && fraction > 0.25 && fraction < 0.75;
  let drop: Drop;
  if (inside) drop = { parent: row.node.id, index, inside: true };
  else if (fraction <= 0.25) drop = { parent: row.parent, before: row.node.id, index, inside: false };
  else if (row.expanded) drop = { parent: row.node.id, before: childrenOf(doc, row.node.id)[0]?.id, index: index + 1, inside: false };
  else {
    const siblings = childrenOf(doc, row.parent);
    drop = { parent: row.parent, before: siblings[siblings.findIndex(node => node.id === row.node.id) + 1]?.id, index: index + 1, inside: false };
  }
  // A node cannot move into itself or its own subtree.
  for (let id: string | undefined = drop.parent; id && doc.nodes[id]; id = doc.nodes[id].parent) if (dragged.includes(id)) return null;
  if (drop.before && dragged.includes(drop.before)) return null;
  return drop;
}

export type Handle = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

// New rect after dragging `handle` by (dx, dy) in canvas px; keepRatio holds the start aspect.
// snap rounds to whole px (Snap to pixel); off keeps two decimals. center (⌥) resizes from the centre.
export function resize(start: Rect, handle: Handle, dx: number, dy: number, keepRatio: boolean, snap = true, center = false): Rect {
  let { x, y, width, height } = start;
  const k = center ? 2 : 1;
  if (handle.includes('e')) width = start.width + dx * k;
  if (handle.includes('w')) width = start.width - dx * k;
  if (handle.includes('s')) height = start.height + dy * k;
  if (handle.includes('n')) height = start.height - dy * k;
  width = Math.max(1, width); height = Math.max(1, height);
  if (keepRatio && start.width > 0 && start.height > 0) {
    const ratio = start.width / start.height;
    const horizontal = handle === 'e' || handle === 'w', vertical = handle === 'n' || handle === 's';
    if (horizontal || (!vertical && Math.abs(width - start.width) / start.width >= Math.abs(height - start.height) / start.height)) height = Math.max(1, width / ratio);
    else width = Math.max(1, height * ratio);
  }
  if (handle.includes('w') && !center) x = start.x + start.width - width;
  else if (center || !handle.includes('e')) x = start.x + (start.width - width) / 2;
  if (handle.includes('n') && !center) y = start.y + start.height - height;
  else if (center || !handle.includes('s')) y = start.y + (start.height - height) / 2;
  const r = snap ? Math.round : (value: number) => Math.round(value * 100) / 100;
  return { x: r(x), y: r(y), width: r(width), height: r(height) };
}

// Several selected: a member's rect when the union box goes from `from` to `to` (scaled in proportion).
export function scaleRect(rect: Rect, from: Rect, to: Rect): Rect {
  const sx = from.width ? to.width / from.width : 1, sy = from.height ? to.height / from.height : 1;
  return { x: to.x + (rect.x - from.x) * sx, y: to.y + (rect.y - from.y) * sy, width: rect.width * sx, height: rect.height * sy };
}

export type Line = { x1: number; y1: number; x2: number; y2: number };
export type SpacingGuide = Line & { value: number };
export const edges = (rect: Rect, axis: 'x' | 'y') => axis === 'x' ? [rect.x, rect.x + rect.width / 2, rect.x + rect.width] : [rect.y, rect.y + rect.height / 2, rect.y + rect.height];
export const SNAP_DISTANCE = 6; // screen px

// The candidate list contains sorted whole-pixel guide positions in the owner's coordinate space.
export function snapGuide(at: number, positions: readonly number[], zoom: number): number {
  let lo = 0, hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid] < at) lo = mid + 1;
    else hi = mid;
  }
  const before = positions[lo - 1] ?? -Infinity, after = positions[lo] ?? Infinity;
  const nearest = at - before <= after - at ? before : after;
  return Math.abs(nearest - at) <= SNAP_DISTANCE / zoom ? nearest : Math.round(at);
}
// Equal-spacing magnetic snap along one axis for moves: centers between two siblings or matches an adjacent pair's gap.
function snapSpacing(moving: Rect, others: Rect[], axis: 'x' | 'y', threshold: number): { delta: number; guides: SpacingGuide[] } {
  const start = (r: Rect) => axis === 'x' ? r.x : r.y;
  const size = (r: Rect) => axis === 'x' ? r.width : r.height;
  const end = (r: Rect) => start(r) + size(r);
  const crossStart = (r: Rect) => axis === 'x' ? r.y : r.x;
  const crossEnd = (r: Rect) => crossStart(r) + (axis === 'x' ? r.height : r.width);
  const seg = (a: number, b: number, c: number): SpacingGuide => axis === 'x'
    ? { x1: a, y1: c, x2: b, y2: c, value: Math.abs(b - a) }
    : { x1: c, y1: a, x2: c, y2: b, value: Math.abs(b - a) };
  const aligned = others.filter(o => crossStart(o) < crossEnd(moving) && crossEnd(o) > crossStart(moving)).sort((a, b) => start(a) - start(b));
  if (aligned.length < 2) return { delta: 0, guides: [] };
  let bestDelta: number | null = null;
  let bestGuides: SpacingGuide[] = [];
  const consider = (targetStart: number, build: (moved: Rect) => SpacingGuide[]) => {
    const delta = targetStart - start(moving);
    if (Math.abs(delta) > threshold) return;
    if (bestDelta === null || Math.abs(delta) < Math.abs(bestDelta)) {
      bestDelta = delta;
      const moved = axis === 'x' ? { ...moving, x: targetStart } : { ...moving, y: targetStart };
      bestGuides = build(moved);
    }
  };
  for (let i = 0; i < aligned.length - 1; i++) {
    const a = aligned[i], b = aligned[i + 1];
    const span = start(b) - end(a);
    // Centered between a and b.
    if (span > size(moving) + 2) {
      const gap = (span - size(moving)) / 2;
      consider(end(a) + gap, (m) => {
        const c = (Math.max(crossStart(a), crossStart(b), crossStart(m)) + Math.min(crossEnd(a), crossEnd(b), crossEnd(m))) / 2;
        return [seg(end(a), start(m), c), seg(end(m), start(b), c)];
      });
    }
    // Equal gap extending right/below b or left/above a.
    if (span >= 2) {
      consider(end(b) + span, (m) => {
        const c1 = (Math.max(crossStart(a), crossStart(b)) + Math.min(crossEnd(a), crossEnd(b))) / 2;
        const c2 = (Math.max(crossStart(b), crossStart(m)) + Math.min(crossEnd(b), crossEnd(m))) / 2;
        return [seg(end(a), start(b), c1), seg(end(b), start(m), c2)];
      });
      consider(start(a) - span - size(moving), (m) => {
        const c1 = (Math.max(crossStart(m), crossStart(a)) + Math.min(crossEnd(m), crossEnd(a))) / 2;
        const c2 = (Math.max(crossStart(a), crossStart(b)) + Math.min(crossEnd(a), crossEnd(b))) / 2;
        return [seg(end(m), start(a), c1), seg(end(a), start(b), c2)];
      });
    }
  }
  return { delta: bestDelta ?? 0, guides: bestGuides };
}
// Snapping: the chosen lines of `moving` (0 start, 1 centre, 2 end per axis) move onto the same lines of `others`
// when within `threshold`; guides run through every line that matches after the snap, spanning both boxes.
// `lines` are single positions per axis (ruler guides, layout grid edges): x lines snap only horizontally, y lines vertically.
export type Lines = { x: number[]; y: number[] };
export function snapMove(moving: Rect, others: Rect[], threshold: number, use: { x: number[]; y: number[] } = { x: [0, 1, 2], y: [0, 1, 2] }, lines: Lines = { x: [], y: [] }): { dx: number; dy: number; guides: Line[]; spacings?: SpacingGuide[] } {
  const offset = (axis: 'x' | 'y') => {
    let best: number | null = null;
    for (const target of [...others.flatMap(other => edges(other, axis)), ...lines[axis]]) for (const i of use[axis]) {
      const d = target - edges(moving, axis)[i];
      if (Math.abs(d) <= threshold && (best === null || Math.abs(d) < Math.abs(best))) best = d;
    }
    return best;
  };
  let dxHit = offset('x'), dyHit = offset('y');
  const spacings: SpacingGuide[] = [];
  if (dxHit === null && threshold > 0 && use.x.includes(0) && use.x.includes(2)) {
    const sp = snapSpacing(moving, others, 'x', threshold);
    if (sp.guides.length) { dxHit = sp.delta; spacings.push(...sp.guides); }
  }
  if (dyHit === null && threshold > 0 && use.y.includes(0) && use.y.includes(2)) {
    const sp = snapSpacing(moving, others, 'y', threshold);
    if (sp.guides.length) { dyHit = sp.delta; spacings.push(...sp.guides); }
  }
  const dx = dxHit ?? 0, dy = dyHit ?? 0;
  const moved = { ...moving, x: moving.x + dx, y: moving.y + dy };
  const guides: Line[] = [];
  for (const other of others) {
    for (const t of edges(other, 'x')) if (use.x.some(i => Math.abs(edges(moved, 'x')[i] - t) < 1)) guides.push({ x1: t, y1: Math.min(moved.y, other.y), x2: t, y2: Math.max(moved.y + moved.height, other.y + other.height) });
    for (const t of edges(other, 'y')) if (use.y.some(i => Math.abs(edges(moved, 'y')[i] - t) < 1)) guides.push({ x1: Math.min(moved.x, other.x), y1: t, x2: Math.max(moved.x + moved.width, other.x + other.width), y2: t });
  }
  for (const t of lines.x) if (use.x.some(i => Math.abs(edges(moved, 'x')[i] - t) < 1)) guides.push({ x1: t, y1: moved.y, x2: t, y2: moved.y + moved.height });
  for (const t of lines.y) if (use.y.some(i => Math.abs(edges(moved, 'y')[i] - t) < 1)) guides.push({ x1: moved.x, y1: t, x2: moved.x + moved.width, y2: t });
  return spacings.length ? { dx, dy, guides, spacings } : { dx, dy, guides };
}

// Rulers: the label step in CSS px, the smallest 1, 2 or 5 × 10ⁿ at least `gap` screen px apart, so labels never collide.
export function rulerStep(zoom: number, gap = 56): number {
  for (let power = 10 ** Math.floor(Math.log10(gap / zoom)) / 10; ; power *= 10) for (const m of [1, 2, 5]) if (m * power * zoom >= gap) return m * power;
}
// Ruler zero: the top-left of the board holding the selection, else the first board, else world zero. Boards in page order, world px.
export function rulerOrigin(doc: Doc, selection: string[], boards: { id: string; x: number; y: number }[]): { x: number; y: number } {
  let node: Node | undefined = doc.nodes[selection[0]];
  while (node && doc.nodes[node.parent]) node = doc.nodes[node.parent];
  const board = boards.find(item => item.id === node?.id) ?? boards[0];
  return board ? { x: board.x, y: board.y } : { x: 0, y: 0 };
}
// A layout grid's lines in board px: column (x) and row (y) edges; a square grid gives none (its cells are not snap targets).
export function gridLines(grids: LayoutGrid[], width: number, height: number): Lines {
  const lines: Lines = { x: [], y: [] };
  for (const grid of grids) {
    if (grid.kind === 'grid') continue;
    const length = grid.kind === 'columns' ? width : height, size = (length - 2 * grid.margin - grid.gutter * (grid.count - 1)) / grid.count;
    if (size <= 0) continue; // margins and gutters wider than the board: nothing to draw
    for (let i = 0; i < grid.count; i++) { const start = grid.margin + i * (size + grid.gutter); lines[grid.kind === 'columns' ? 'x' : 'y'].push(start, start + size); }
  }
  return lines;
}
// Snap lines in world px for the page: page guides, and each board's guides and layout grid edges offset by the board.
export function worldLines(doc: Doc, page: string, boards: (Rect & { id: string })[], show: { guides: boolean; grids: boolean }): Lines {
  const lines: Lines = { x: [], y: [] };
  if (show.guides) for (const guide of doc.pages[page]?.guides ?? []) lines[guide.axis].push(guide.at);
  for (const board of boards) {
    const node = doc.nodes[board.id];
    if (show.guides) for (const guide of node?.guides ?? []) lines[guide.axis].push(guide.at + board[guide.axis]);
    if (show.grids && node?.grids) { const own = gridLines(node.grids, board.width, board.height); lines.x.push(...own.x.map(x => x + board.x)); lines.y.push(...own.y.map(y => y + board.y)); }
  }
  return lines;
}
// Delete and Backspace remove the selection only when the canvas (or the layers list) owns the key, not after a field blurred to body.
export const deleteKey = (event: { key: string }, owned: boolean) => owned && (event.key === 'Delete' || event.key === 'Backspace');

// Reorder drag: where a pointer drops among a flow container's in-flow children (document order, screen rects).
// before = the child the dragged nodes go in front of (none = at the end); at = the main-axis coordinate of the
// insertion line (null for an empty container); noop = the order would not change.
export type Flow = 'row' | 'column' | 'row-reverse' | 'column-reverse';
export function dropSlot(children: { id: string; rect: Rect }[], point: { x: number; y: number }, flow: Flow, dragged: string[]): { before?: string; at: number | null; noop: boolean } {
  const row = flow.startsWith('row'), reverse = flow.endsWith('reverse');
  const start = (rect: Rect) => row ? rect.x : rect.y, end = (rect: Rect) => row ? rect.x + rect.width : rect.y + rect.height;
  const p = row ? point.x : point.y;
  const index = children.filter(child => { const mid = (start(child.rect) + end(child.rect)) / 2; return reverse ? mid > p : mid < p; }).length;
  const a = children[reverse ? index : index - 1], b = children[reverse ? index - 1 : index]; // a before the line on screen, b after
  const at = a && b ? (end(a.rect) + start(b.rect)) / 2 : b ? start(b.rect) : a ? end(a.rect) : null;
  const before = children.slice(index).find(child => !dragged.includes(child.id))?.id;
  const ids = children.map(child => child.id), others = ids.filter(id => !dragged.includes(id)), moving = ids.filter(id => dragged.includes(id));
  const slot = before ? others.indexOf(before) : others.length;
  const next = [...others.slice(0, slot), ...moving, ...others.slice(slot)];
  return { before, at, noop: moving.length === dragged.length && next.every((id, i) => id === ids[i]) };
}

// ⌥ measure from the selection box `a` to the hovered box `b`. Apart: the gaps between facing edges.
// Overlapping or nested: each edge to the same edge of the other box. Lines run through a's centre (or the shared span).
export function measure(a: Rect, b: Rect): (Line & { value: number })[] {
  const ar = a.x + a.width, ab = a.y + a.height, br = b.x + b.width, bb = b.y + b.height;
  const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, value: Math.abs(x2 - x1) + Math.abs(y2 - y1) });
  const overlapX = a.x < br && b.x < ar, overlapY = a.y < bb && b.y < ab;
  const cx = overlapX && !overlapY ? (Math.max(a.x, b.x) + Math.min(ar, br)) / 2 : a.x + a.width / 2;
  const cy = overlapY && !overlapX ? (Math.max(a.y, b.y) + Math.min(ab, bb)) / 2 : a.y + a.height / 2;
  const out = overlapX && overlapY
    ? [seg(Math.min(a.x, b.x), cy, Math.max(a.x, b.x), cy), seg(Math.min(ar, br), cy, Math.max(ar, br), cy), seg(cx, Math.min(a.y, b.y), cx, Math.max(a.y, b.y)), seg(cx, Math.min(ab, bb), cx, Math.max(ab, bb))]
    : [b.x >= ar ? seg(ar, cy, b.x, cy) : br <= a.x ? seg(br, cy, a.x, cy) : null, b.y >= ab ? seg(cx, ab, cx, b.y) : bb <= a.y ? seg(cx, bb, cx, a.y) : null];
  return out.filter((line): line is Line & { value: number } => !!line && line.value > 0);
}

// Comment threads: open and resolved, each newest first (by the first message).
export function threads(doc: Doc): { open: Comment[]; resolved: Comment[] } {
  const all = Object.values(doc.comments).sort((a, b) => (b.messages[0]?.at ?? '').localeCompare(a.messages[0]?.at ?? '') || b.id.localeCompare(a.id));
  return { open: all.filter(comment => comment.status === 'open'), resolved: all.filter(comment => comment.status === 'resolved') };
}
// Open threads on one page, or on every page when page is undefined.
export const openCount = (doc: Doc | null, page?: string | null) => doc ? Object.values(doc.comments).filter(comment => comment.status === 'open' && (page === undefined || pageOfNode(doc, comment.nodeId) === page)).length : 0;
// "3 replies" under a pin's preview; '' when the thread has only its first message.
export function replyLabel(comment: Comment): string {
  const count = Math.max(comment.messages.length - 1, 0);
  return count === 0 ? '' : count === 1 ? '1 reply' : `${count} replies`;
}

// "Parent / Node" reference for a thread; just the name for an artboard or page, '' when gone.
export function nodeLabel(doc: Doc, id: string): string {
  const node = doc.nodes[id];
  if (!node) return doc.pages[id]?.name ?? '';
  const parent = doc.nodes[node.parent];
  return parent ? `${parent.name} / ${node.name}` : node.name;
}

// Page that holds a node (or the page id itself), or undefined when gone.
export function pageOfNode(doc: Doc, id: string): string | undefined {
  if (doc.pages[id]) return id;
  let node = doc.nodes[id];
  while (node && !doc.pages[node.parent]) node = doc.nodes[node.parent];
  return node?.parent;
}

// Smallest pan (no zoom change) that brings a viewport-space rect inside the viewport with a margin.
// A rect larger than the room aligns its top-left edge.
export function panIntoView(camera: Camera, rect: Rect, viewport: { width: number; height: number }, margin = 48): Camera {
  const axis = (start: number, size: number, room: number) => {
    if (size > room - 2 * margin || start < margin) return margin - start;
    if (start + size > room - margin) return room - margin - (start + size);
    return 0;
  };
  const dx = axis(rect.x, rect.width, viewport.width), dy = axis(rect.y, rect.height, viewport.height);
  return dx || dy ? { ...camera, x: camera.x + dx, y: camera.y + dy } : camera;
}

// Hidden = authored `display: none` (the layer eye); locked = the editor-only flag.
export const isHidden = (node: Node) => [...node.styles].reverse().find(([name]) => name === 'display')?.[1].trim() === 'none';
// A locked or hidden node, or one inside such a node, is skipped by canvas hit tests and drags.
export function blocked(doc: Doc, id: string): boolean {
  for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (node.locked || isHidden(node)) return true;
  return false;
}

// Canvas hit test: `stack` is the node ids under the pointer, topmost first (elementsFromPoint order).
// Returns the first one that is not blocked with its ancestors up to the artboard, so clicks fall through locked nodes.
export function hitPath(doc: Doc, stack: string[]): string[] {
  const id = stack.find(id => doc.nodes[id] && !blocked(doc, id));
  const path: string[] = [];
  for (let node = id ? doc.nodes[id] : undefined; node; node = doc.nodes[node.parent]) path.push(node.id);
  return path;
}

export type GroupItem = { id: string; rect: Rect; absolute: boolean };
// Frame styles and child updates for Group (⌘G) and Wrap in flex (⇧A). rect is each node's box in its parent's space.
// All absolute: the frame takes the union box and children are rebased to it. Wrap in flex drops the children's
// absolute placement so they flow, and picks row when no two boxes overlap horizontally, else column.
export function groupPlan(items: GroupItem[], flex: boolean): { ids: string[]; styles: [string, string][]; updates: { id: string; set?: [string, string][]; remove?: string[] }[] } {
  const box = union(items.map(item => item.rect))!;
  const absolute = items.every(item => item.absolute);
  const byX = [...items].sort((a, b) => a.rect.x - b.rect.x);
  const row = byX.every((item, i) => i === 0 || item.rect.x >= byX[i - 1].rect.x + byX[i - 1].rect.width - 0.5);
  const px = (value: number) => `${Math.round(value)}px`;
  const styles: [string, string][] = absolute ? [['position', 'absolute'], ['left', px(box.x)], ['top', px(box.y)]] : [];
  if (absolute && !flex) styles.push(['width', px(box.width)], ['height', px(box.height)]);
  if (flex) styles.push(['display', 'flex'], ['flex-direction', row ? 'row' : 'column']);
  const ordered = flex ? [...items].sort((a, b) => row ? a.rect.x - b.rect.x : a.rect.y - b.rect.y) : items;
  const updates = !absolute ? [] : flex
    ? items.map(item => ({ id: item.id, remove: ['position', 'left', 'top'] }))
    : items.map(item => ({ id: item.id, set: [['left', px(item.rect.x - box.x)], ['top', px(item.rect.y - box.y)]] as [string, string][] }));
  return { ids: ordered.map(item => item.id), styles, updates };
}

// Ungroup (⇧⌘G), the inverse of groupPlan: absolute children get the group's offset back. rect is each child's box in the group's space.
export function ungroupPlan(offset: { x: number; y: number }, items: GroupItem[]): { ids: string[]; updates: { id: string; set: [string, string][] }[] } {
  const px = (value: number) => `${Math.round(value)}px`;
  return { ids: items.map(item => item.id), updates: items.filter(item => item.absolute).map(item => ({ id: item.id, set: [['left', px(item.rect.x + offset.x)], ['top', px(item.rect.y + offset.y)]] })) };
}

export type ZOrder = 'forward' | 'backward' | 'front' | 'back';
// Z-order among siblings (later = on top): the moveNodes target for the selected ids, in sibling order. Null when nothing moves.
export function zOrder(siblings: string[], selected: string[], to: ZOrder): { ids: string[]; before?: string } | null {
  const set = new Set(selected);
  const ids = siblings.filter(id => set.has(id));
  if (!ids.length) return null;
  const first = siblings.indexOf(ids[0]), last = siblings.indexOf(ids.at(-1)!);
  const top = siblings.slice(-ids.length).every(id => set.has(id)), bottom = siblings.slice(0, ids.length).every(id => set.has(id));
  if (to === 'front' || to === 'forward') return top ? null : { ids, ...(to === 'front' || last + 2 >= siblings.length ? {} : { before: siblings[last + 2] }) };
  return bottom ? null : { ids, before: to === 'back' || first === 0 ? siblings.find(id => !set.has(id)) : siblings[first - 1] };
}

// Z-order keys: ] to front, [ to back, ⌘] forward one step, ⌘[ back one step.
export const zKey = (key: string, mod: boolean): ZOrder | null => key === ']' ? (mod ? 'forward' : 'front') : key === '[' ? (mod ? 'backward' : 'back') : null;

// Opacity digits: 1-9 = 10-90%, 0 = 100%; a second digit within 500 ms makes an exact two-digit value ("05" = 5%).
export type Digit = { digit: string; at: number } | null;
// owned: the canvas has the keyboard (the last press or focus was on it), so digits typed after a field commits never reach a layer.
export const opacityKey = (event: { key: string; shiftKey: boolean }, owned: boolean) => owned && /^\d$/.test(event.key) && !event.shiftKey;
export function opacityDigit(digit: string, last: Digit, now: number): { percent: number; last: Digit } {
  if (last && now - last.at <= 500) return { percent: Number(last.digit + digit), last: null };
  return { percent: digit === '0' ? 100 : Number(digit) * 10, last: { digit, at: now } };
}

// Copy / paste styles: everything except placement and size.
const PLACEMENT = /^(?:position|left|top|right|bottom|width|height|min-.*|max-.*|flex|flex-grow|flex-shrink|flex-basis|align-self|rotate|transform|translate|scale)$/;
export const copyableStyles = (styles: [string, string][]) => styles.filter(([name]) => !PLACEMENT.test(name));
export const pasteStylesUpdate = (node: Node, styles: [string, string][]) => ({ id: node.id, remove: copyableStyles(node.styles).map(([name]) => name), set: styles });

// ⌘ arrows: an authored px size plus delta, never below 1px; null when the size is not a px value.
export function sizeStep(value: string, delta: number): string | null {
  const match = /^(\d*\.?\d+)px$/.exec(value.trim());
  return match ? `${Math.max(1, Math.round(Number(match[1]) + delta))}px` : null;
}

// Pasted nodes land on whole pixels: px left / top are rounded.
export const roundPlacement = (styles: Style[]): Style[] => styles.map(([name, value]) => (name === 'left' || name === 'top') && /^-?\d*\.\d+px$/.test(value.trim()) ? [name, `${Math.round(parseFloat(value))}px`] : [name, value]);

// Paste on top (⇧⌘V): right after the last selected node, so directly above it. Null for none or an artboard.
export function pasteTarget(doc: Doc, selection: string[]): { parent: string; before?: string } | null {
  const node = doc.nodes[selection.at(-1) ?? ''];
  if (!node || doc.pages[node.parent]) return null;
  const siblings = childrenOf(doc, node.parent);
  return { parent: node.parent, before: siblings[siblings.indexOf(node) + 1]?.id };
}

// System clipboard. Our own copy's HTML starts with a marker naming the file and node ids; read anywhere near the
// head, since browsers prepend a <meta charset> when they hand the HTML back.
export type ClipMark = { file: string; ids: string[] };
export const clipMarker = (mark: ClipMark) => `<!--chort-clip:${encodeURIComponent(JSON.stringify(mark))}-->`;
export function readClipMarker(html: string): ClipMark | null {
  const match = /<!--(?:chort|aiui)-clip:([^>]*?)-->/.exec(html.slice(0, 4096));
  try {
    const mark = match && JSON.parse(decodeURIComponent(match[1]));
    return mark && typeof mark.file === 'string' && Array.isArray(mark.ids) && mark.ids.every((id: unknown) => typeof id === 'string') ? { file: mark.file, ids: mark.ids } : null;
  } catch { return null; }
}
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/x-icon', 'image/vnd.microsoft.icon'];
export const VIDEO_TYPES = ['video/mp4', 'video/webm', 'video/quicktime'];
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,.svg,.ico';
const EXT_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon', mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime' };
export function uploadMime(file: { name: string; type: string }): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return EXT_MIME[ext] ?? 'application/octet-stream';
}
const COMMENT_IMAGE_MIMES: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'image/svg+xml': 'svg', 'image/x-icon': 'ico',
  'image/vnd.microsoft.icon': 'ico', 'image/ico': 'ico', 'image/icon': 'ico',
};
export function isCommentImage(file: { name: string; type: string }): boolean {
  const mime = uploadMime(file).split(';')[0].trim().toLowerCase();
  return Object.hasOwn(COMMENT_IMAGE_MIMES, mime);
}
export function attachmentName(file: { name: string; type: string }): string {
  const trimmed = file.name.trim();
  if (trimmed) return trimmed.slice(0, 200);
  const mime = uploadMime(file).split(';')[0].trim().toLowerCase();
  return `pasted-image.${COMMENT_IMAGE_MIMES[mime] ?? 'png'}`;
}
// Clipboard image files from a paste event: prefer `items` (handles screenshots without duplicating `files`), fall back to `files`.
export function clipboardImages<F extends { name: string; type: string }>(data: { items?: Iterable<{ kind: string; getAsFile: () => F | null }> | null; files?: Iterable<F> | null } | null): F[] {
  if (!data) return [];
  const fromItems = data.items ? [...data.items].flatMap(item => { if (item.kind !== 'file') return []; const file = item.getAsFile(); return file ? [file] : []; }) : [];
  const all = fromItems.length ? fromItems : data.files ? [...data.files] : [];
  return all.filter(isCommentImage);
}
const SVG_XML_DECL = /^\s*(?:<\?xml[^>]*\?>\s*)?/i;
const SVG_TAIL = /^(?:<!doctype svg[^>]*>\s*)?<svg[\s>][\s\S]*<\/svg>\s*$/i;
function isSvgText(text: string): boolean {
  let i = SVG_XML_DECL.exec(text)?.[0].length ?? 0;
  while (text.startsWith('<!--', i)) {
    const end = text.indexOf('-->', i + 4);
    if (end < 0) return false;
    i = end + 3;
    while (i < text.length && /\s/.test(text[i]!)) i++;
  }
  return SVG_TAIL.test(i === 0 ? text : text.slice(i));
}
export type PastePlan<F> = { kind: 'internal' } | { kind: 'images'; files: F[] } | { kind: 'svg'; file?: F; svg?: string } | { kind: 'html'; html: string } | { kind: 'text'; text: string } | { kind: 'unsupported'; reason: string };
// What a paste or drop brings, first match wins: our own live copy, image (and video) files, SVG, HTML, plain text.
export function classifyPaste<F extends { name: string; type: string }>(data: { html: string; text: string; files: F[] }, internal: (mark: ClipMark) => boolean): PastePlan<F> | null {
  const mark = readClipMarker(data.html);
  if (mark && internal(mark)) return { kind: 'internal' };
  const images = data.files.filter(file => IMAGE_TYPES.includes(file.type) || VIDEO_TYPES.includes(file.type) || /\.ico$/i.test(file.name));
  if (images.length) return { kind: 'images', files: images };
  const svg = data.files.find(file => file.type === 'image/svg+xml' || /\.svg$/i.test(file.name));
  if (svg) return { kind: 'svg', file: svg };
  if (isSvgText(data.text)) return { kind: 'svg', svg: data.text };
  // Figma's own clipboard is a private binary inside HTML comments; only its Copy as SVG is readable.
  if (/data-(?:buffer|metadata)="<!--\(figma/.test(data.html)) return { kind: 'unsupported', reason: 'Figma layers paste as SVG: use Copy as SVG in Figma' };
  if (data.html.replace(/<!--[\s\S]*?-->|<meta[^>]*>/gi, '').trim()) return { kind: 'html', html: data.html };
  if (data.text.trim()) return { kind: 'text', text: data.text };
  return null;
}
// Natural size scaled down (never up) to fit inside the room.
export function fitSize(size: { width: number; height: number }, room?: { width: number; height: number }) {
  const scale = room ? Math.min(1, room.width / size.width, room.height / size.height) : 1;
  return { width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)) };
}
export const textNode = (text: string): NewNode => ({ type: 'text', name: text.trim().slice(0, 40) || 'Text', text: text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>'), styles: [] });
export type ImportWhere = { parent: string; before?: string; page: boolean; point?: { x: number; y: number }; center?: boolean };
// Imported nodes at their target. In a node: after the selection in flow, or absolute at a drop point. On the page they
// become one artboard (artboards are frames): a lone frame as it is, else a frame around them.
export function placeImport(nodes: NewNode[], where: ImportWhere): { parent: string; before?: string; nodes: NewNode[] } {
  const size = (node: NewNode, name: string) => { const value = [...node.styles].reverse().find(style => style[0] === name)?.[1]; return value && /^\d*\.?\d+px$/.test(value) ? parseFloat(value) : null; };
  const at = where.point && { x: Math.round(where.point.x), y: Math.round(where.point.y) };
  if (!where.page) return { parent: where.parent, before: where.before, nodes: at ? nodes.map(node => ({ ...node, styles: [...node.styles, ['position', 'absolute'], ['left', `${at.x}px`], ['top', `${at.y}px`]] })) : nodes };
  const lone = nodes.length === 1 ? nodes[0] : null, w = lone && size(lone, 'width'), h = lone && size(lone, 'height');
  const board: NewNode = lone?.type === 'frame' ? lone
    : { type: 'frame', name: lone?.name ?? 'Pasted', styles: [['width', w !== null ? `${w}px` : 'fit-content'], ['height', h !== null ? `${h}px` : 'fit-content']], children: nodes };
  const bw = size(board, 'width'), bh = size(board, 'height');
  const point = at ? where.center && bw !== null && bh !== null ? { x: Math.round(at.x - bw / 2), y: Math.round(at.y - bh / 2) } : at : { x: 0, y: 0 };
  // An artboard would inherit the editor's text color; black is what the copied content had in a plain page.
  const ink: Style[] = board.styles.some(([name]) => name === 'color') ? [] : [['color', '#000000']];
  return { parent: where.parent, nodes: [{ ...board, styles: [...board.styles, ...ink, ['left', `${point.x}px`], ['top', `${point.y}px`]] }] };
}

// Paste to replace (⇧⌘R): the clipboard nodes go in at each selected node's place, then the selected nodes go; one batch. Artboards are skipped.
export function replaceOps(doc: Doc, selection: string[], nodes: NewNode[]): Operation[] | null {
  const ids = selection.filter(id => doc.nodes[id] && !doc.pages[doc.nodes[id].parent]);
  if (!ids.length || !nodes.length) return null;
  return [...ids.map(id => ({ name: 'insertNodes' as const, args: { parent: doc.nodes[id].parent, nodes, before: id } })), { name: 'removeNodes', args: { ids } }];
}

// Copy as React style (⌥R): authored styles as a style object, camelCase keys and string values.
export const styleObject = (styles: Style[]) => JSON.stringify(Object.fromEntries(styles.map(([name, value]) => [name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase()), value])), null, 2);

// The text style a new text node takes: the last authored value of each of these.
const TEXT_STYLE = ['font-family', 'font-size', 'font-weight', 'color', 'line-height', 'letter-spacing'];
export const textStyleOf = (styles: Style[]): Style[] => TEXT_STYLE.flatMap(name => { const value = [...styles].reverse().find(([key]) => key === name)?.[1]; return value ? [[name, value] as Style] : []; });

// Locked = the node or an ancestor carries the editor-only lock flag.
export function isLocked(doc: Doc, id: string): boolean {
  for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (node.locked) return true;
  return false;
}

// Per-user view settings from the zoom menu, stored in localStorage; anything malformed falls back to the default.
export type Wheel = 'pan' | 'zoom';
export type Background = 'dots' | 'grid' | 'none';
export type Prefs = { pixelGrid: boolean; snap: boolean; deep: boolean; wheel: Wheel; nudge: [number, number]; comments: boolean; threads: ThreadFilter; background: Background; boardColor: string; rulers: boolean; guides: boolean; layoutGrids: boolean };
export const DEFAULT_PREFS: Prefs = { pixelGrid: false, snap: true, deep: false, wheel: 'pan', nudge: [1, 10], comments: true, threads: { sort: 'newest', hidden: [], scope: 'page', resolved: false }, background: 'dots', boardColor: BOARD_BACKGROUND, rulers: false, guides: true, layoutGrids: true };
// A board colour is a 6-digit hex; returns it uppercased with '#', or null.
export const hexColor = (text: string) => { const hex = text.trim().replace(/^#/, ''); return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toUpperCase()}` : null; };
export function readPrefs(raw: unknown): Prefs {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const flag = (key: 'pixelGrid' | 'snap' | 'deep' | 'comments' | 'rulers' | 'guides' | 'layoutGrids') => typeof value[key] === 'boolean' ? value[key] as boolean : DEFAULT_PREFS[key];
  const nudge = Array.isArray(value.nudge) ? value.nudge : [];
  const threads = (value.threads && typeof value.threads === 'object' ? value.threads : {}) as Record<string, unknown>, base = DEFAULT_PREFS.threads;
  return {
    pixelGrid: flag('pixelGrid'), snap: flag('snap'), deep: flag('deep'), comments: flag('comments'), rulers: flag('rulers'), guides: flag('guides'), layoutGrids: flag('layoutGrids'),
    wheel: value.wheel === 'zoom' ? 'zoom' : 'pan',
    background: value.background === 'grid' || value.background === 'none' ? value.background : 'dots',
    boardColor: typeof value.boardColor === 'string' && hexColor(value.boardColor) || DEFAULT_PREFS.boardColor,
    nudge: [nudgeValue(String(nudge[0]), DEFAULT_PREFS.nudge[0]), nudgeValue(String(nudge[1]), DEFAULT_PREFS.nudge[1])],
    threads: {
      sort: threads.sort === 'oldest' || threads.sort === 'unresolved' ? threads.sort : base.sort,
      hidden: Array.isArray(threads.hidden) ? threads.hidden.filter((key): key is string => typeof key === 'string') : base.hidden,
      // The old allPages key is ignored: true was a default saved with every view setting, not a choice.
      scope: threads.scope === 'all' ? 'all' : base.scope,
      resolved: typeof threads.resolved === 'boolean' ? threads.resolved : base.resolved,
    },
  };
}
// Nudge fields take whole numbers >= 1; anything else keeps the previous value.
export const nudgeValue = (text: string, previous: number) => { const n = Number(text.trim()); return text.trim() && Number.isInteger(n) && n >= 1 ? n : previous; };
export const nudgeStep = (nudge: [number, number], shift: boolean) => nudge[shift ? 1 : 0];
// Scroll wheel: Pan mode zooms with ctrl/cmd (trackpad pinch arrives as ctrl); Zoom mode pans with the platform modifier.
export const wheelZooms = (mode: Wheel, event: { ctrlKey: boolean; metaKey: boolean }, mac: boolean) =>
  mode === 'pan' ? event.ctrlKey || event.metaKey : !(mac ? event.metaKey : event.ctrlKey);

// Every key Canvas binds, for the shortcuts dialog. '⌘' shows as Ctrl off a Mac.
export type ShortcutGroup = { group: string; items: { label: string; keys: string[] }[] };
export const SHORTCUTS: ShortcutGroup[] = [
  { group: 'Tools', items: [
    { label: 'Move', keys: ['V'] }, { label: 'Frame', keys: ['A'] }, { label: 'Rectangle', keys: ['R'] }, { label: 'Pen', keys: ['P'] }, { label: 'Text', keys: ['T'] },
    { label: 'Comment', keys: ['C'] }, { label: 'Hand', keys: ['H', 'Space'] }, { label: 'Components', keys: ['⇧I'] },
  ] },
  { group: 'Selection', items: [
    { label: 'Select all', keys: ['⌘A'] }, { label: 'Select parent', keys: ['⇧↵', 'Esc'] }, { label: 'Select children', keys: ['↵'] },
    { label: 'Edit text', keys: ['↵'] }, { label: 'Edit points', keys: ['↵'] }, { label: 'Next sibling', keys: ['⇥'] }, { label: 'Previous sibling', keys: ['⇧⇥'] },
  ] },
  { group: 'Arrange', items: [
    { label: 'Group', keys: ['⌘G'] }, { label: 'Ungroup', keys: ['⇧⌘G'] }, { label: 'Frame selection', keys: ['⇧F'] },
    { label: 'Wrap in flex', keys: ['⇧A'] }, { label: 'Remove flex', keys: ['⌥⇧A'] },
    { label: 'Bring to front', keys: [']'] }, { label: 'Send to back', keys: ['['] }, { label: 'Move forward', keys: ['⌘]'] }, { label: 'Move backward', keys: ['⌘['] },
    { label: 'Nudge', keys: ['←↑→↓'] }, { label: 'Nudge large', keys: ['⇧←↑→↓'] },
    { label: 'Resize', keys: ['⌘←↑→↓'] }, { label: 'Resize by 10', keys: ['⇧⌘←↑→↓'] },
    { label: 'Hug contents', keys: ['⌥⇧⌘R'] }, { label: 'Fill container', keys: ['⌥⇧⌘F'] },
    { label: 'Clip content', keys: ['⌥C'] }, { label: 'Swap fill and border', keys: ['⇧X'] }, { label: 'Opacity', keys: ['0–9'] },
  ] },
  { group: 'Edit', items: [
    { label: 'Undo', keys: ['⌘Z'] }, { label: 'Redo', keys: ['⇧⌘Z'] }, { label: 'Copy', keys: ['⌘C'] }, { label: 'Cut', keys: ['⌘X'] },
    { label: 'Paste', keys: ['⌘V'] }, { label: 'Paste on top', keys: ['⇧⌘V'] }, { label: 'Paste to replace', keys: ['⇧⌘R'] },
    { label: 'Duplicate', keys: ['⌘D'] }, { label: 'Copy styles', keys: ['⌥⌘C'] }, { label: 'Paste styles', keys: ['⌥⌘V'] },
    { label: 'Copy as JSX', keys: ['⇧⌘C'] }, { label: 'Copy as Tailwind', keys: ['⌥T'] }, { label: 'Copy as React style', keys: ['⌥R'] }, { label: 'Export', keys: ['⇧⌘E'] },
    { label: 'Create component', keys: ['⌥⌘K'] }, { label: 'Detach instance', keys: ['⌥⌘B'] },
    { label: 'Rename', keys: ['F2'] }, { label: 'Hide', keys: ['⇧⌘H'] }, { label: 'Lock', keys: ['⇧⌘L'] }, { label: 'Delete', keys: ['⌫'] },
  ] },
  { group: 'View', items: [
    { label: 'Zoom in', keys: ['⌘+'] }, { label: 'Zoom out', keys: ['⌘−'] }, { label: 'Zoom to 100%', keys: ['⌘0'] },
    { label: 'Zoom to fit', keys: ['⇧1'] }, { label: 'Zoom to selection', keys: ['⇧2'] }, { label: 'Zoom at click', keys: ['Z', '⌥Z'] },
    { label: 'Pan', keys: ['←↑→↓'] }, { label: 'Previous page', keys: ['Page Up'] }, { label: 'Next page', keys: ['Page Down'] }, { label: 'Show comments', keys: ['⇧C'] }, { label: 'Rulers', keys: ['⇧R'] }, { label: 'Layout grids', keys: ['⇧G'] }, { label: 'Hide UI', keys: ['⌘\\', '⌘.'] },
    { label: 'Collapse layers', keys: ['⌥L'] }, { label: 'Settings', keys: ['⌘,'] }, { label: 'Keyboard shortcuts', keys: ['?'] },
  ] },
];
// Rows whose label contains the query (any case); empty groups drop out.
export function filterShortcuts(groups: ShortcutGroup[], query: string): ShortcutGroup[] {
  const q = query.trim().toLowerCase();
  return groups.map(group => ({ ...group, items: group.items.filter(item => item.label.toLowerCase().includes(q)) })).filter(group => group.items.length);
}

// Comments tab filter (per user, kept with the view settings). hidden lists author keys (authorKey) left out.
export type ThreadSort = 'newest' | 'oldest' | 'unresolved';
export type ThreadFilter = { sort: ThreadSort; hidden: string[]; scope: 'page' | 'all'; resolved: boolean };
export const authorKey = (actor: Actor) => `${actor.kind}:${actor.id}`;
// Thread authors (first message), in order of first appearance.
export function threadAuthors(doc: Doc): Actor[] {
  const seen = new Map<string, Actor>();
  for (const comment of Object.values(doc.comments)) { const author = comment.messages[0]?.author; if (author && !seen.has(authorKey(author))) seen.set(authorKey(author), author); }
  return [...seen.values()];
}
export function filterThreads(doc: Doc, filter: ThreadFilter, query: string, page: string | null): Comment[] {
  const q = query.trim().toLowerCase();
  const at = (comment: Comment) => comment.messages[0]?.at ?? '';
  const newest = (a: Comment, b: Comment) => at(b).localeCompare(at(a)) || b.id.localeCompare(a.id);
  return Object.values(doc.comments).filter(comment => {
    const author = comment.messages[0]?.author;
    if (!filter.resolved && comment.status === 'resolved') return false;
    if (author && filter.hidden.includes(authorKey(author))) return false;
    if (filter.scope !== 'all' && pageOfNode(doc, comment.nodeId) !== page) return false;
    return !q || nodeLabel(doc, comment.nodeId).toLowerCase().includes(q) || comment.messages.some(message => message.text.toLowerCase().includes(q));
  }).sort(filter.sort === 'oldest' ? (a, b) => -newest(a, b)
    : filter.sort === 'unresolved' ? (a, b) => Number(a.status === 'resolved') - Number(b.status === 'resolved') || newest(a, b) : newest);
}

// Pages list: pages and dividers in display order; the Archive page always last.
export type PageItem = { kind: 'page'; page: Page } | { kind: 'divider'; id: string };
export function pageItems(doc: Doc): PageItem[] {
  return projectPages(doc).map(item => 'divider' in item
    ? { kind: 'divider', id: item.divider }
    : { kind: 'page', page: doc.pages[item.id] });
}
// The page before or after this one in the Pages list; null at either end.
export function pageStep(doc: Doc, page: string, delta: 1 | -1): string | null {
  const pages = pageItems(doc).flatMap(item => item.kind === 'page' ? [item.page.id] : []);
  const index = pages.indexOf(page);
  return index < 0 ? null : pages[index + delta] ?? null;
}

// Brief & notes: each board with a note on it or inside it (canvas order: left to right, then top to bottom),
// its own note, then noted descendants in tree order.
export type NoteBoard = { node: Node; layers: Node[] };
const at = (node: Node, property: string) => Number.parseFloat([...node.styles].reverse().find(([name]) => name === property)?.[1] ?? '') || 0;
export function pageNotes(doc: Doc, page: string): NoteBoard[] {
  const children = childMap(doc);
  const collect = (id: string, layers: Node[]) => {
    for (const child of children.get(id) ?? []) {
      if (child.note) layers.push(child);
      collect(child.id, layers);
    }
  };
  const boards: NoteBoard[] = [];
  for (const node of children.get(page) ?? []) {
    const layers: Node[] = [];
    collect(node.id, layers);
    if (node.note || layers.length) boards.push({ node, layers });
  }
  return boards.sort((a, b) => at(a.node, 'left') - at(b.node, 'left') || at(a.node, 'top') - at(b.node, 'top'));
}
const itemId = (item: PageItem) => item.kind === 'page' ? item.page.id : item.id;
// arrangePages args: a new divider right after the page, or the divider removed.
export const addDividerArgs = (doc: Doc, pageId: string) => ({ order: pageItems(doc).flatMap(item => itemId(item) === pageId ? [pageId, { type: 'divider' as const }] : [itemId(item)]) });
export const removeDividerArgs = (doc: Doc, id: string) => ({ order: pageItems(doc).map(itemId).filter(item => item !== id), removeDividerIds: [id] });

// Theme tab: token types matching TAILWIND_TOKEN_NAMESPACE. A token's type is its tokenMeta type, else its name prefix.
export const TOKEN_TYPES = [
  { type: 'color', label: 'Colour', prefix: '--color-', value: '#FFFFFF' },
  { type: 'spacing', label: 'Spacing', prefix: '--spacing-', value: '8px' },
  { type: 'radius', label: 'Radius', prefix: '--radius-', value: '8px' },
  { type: 'fontFamily', label: 'Font family', prefix: '--font-', value: 'Inter' },
  { type: 'fontSize', label: 'Font size', prefix: '--text-', value: '13px' },
  { type: 'fontWeight', label: 'Font weight', prefix: '--font-weight-', value: '400' },
  { type: 'lineHeight', label: 'Line height', prefix: '--leading-', value: '20px' },
  { type: 'letterSpacing', label: 'Letter spacing', prefix: '--tracking-', value: '0em' },
  { type: 'shadow', label: 'Shadow', prefix: '--shadow-', value: '0 4px 12px #00000066' },
  { type: 'opacity', label: 'Opacity', prefix: '--opacity-', value: '50%' },
  { type: 'breakpoint', label: 'Breakpoint', prefix: '--breakpoint-', value: '768px' },
  { type: 'container', label: 'Container', prefix: '--container-', value: '1200px' },
] as const;
export type TokenType = typeof TOKEN_TYPES[number]['type'] | 'other';
// Longest prefix first, so --font-weight- wins over --font-.
const BY_PREFIX = [...TOKEN_TYPES].sort((a, b) => b.prefix.length - a.prefix.length);
const COLOR_TOKEN_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;
function resolveTokenValue(doc: Doc, name: string): string {
  const seen = new Set<string>();
  let current = name;
  while (!seen.has(current)) {
    seen.add(current);
    const value = (doc.tokens[current] ?? '').trim();
    const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value);
    if (!ref || !Object.hasOwn(doc.tokens, ref[1])) return value;
    current = ref[1];
  }
  return '';
}
export function tokenType(doc: Doc, name: string): TokenType {
  const meta = doc.tokenMeta[name]?.type;
  const explicit = TOKEN_TYPES.find(item => item.type === meta)?.type;
  if (explicit) return explicit;
  if (name.endsWith('--line-height')) return 'lineHeight';
  if (name.endsWith('--letter-spacing')) return 'letterSpacing';
  if (name.endsWith('--font-weight')) return 'fontWeight';
  if (name.startsWith('--text-') && COLOR_TOKEN_VALUE.test(resolveTokenValue(doc, name))) return 'color';
  return BY_PREFIX.find(item => name.startsWith(item.prefix))?.type
    ?? (isShadcnColorToken(name) ? 'color' : isShadcnRadiusToken(name) ? 'radius' : 'other');
}
// The prefix hidden in the list and kept on rename: the type's prefix when the name has it, else "--".
export function tokenPrefix(doc: Doc, name: string): string {
  const prefix = TOKEN_TYPES.find(item => item.type === tokenType(doc, name))?.prefix;
  return prefix && name.startsWith(prefix) && name.length > prefix.length ? prefix : '--';
}
export type TokenRow = { name: string; short: string; value: string };
export type TokenGroup = { type: TokenType; label: string; rows: TokenRow[] };
export function tokenGroups(doc: Doc, query: string): TokenGroup[] {
  const q = query.trim().toLowerCase();
  const groups: TokenGroup[] = [...TOKEN_TYPES.map(({ type, label }) => ({ type, label, rows: [] as TokenRow[] })), { type: 'other', label: 'Other', rows: [] }];
  for (const [name, value] of Object.entries(doc.tokens).sort(([a], [b]) => a.localeCompare(b))) {
    const short = name.slice(tokenPrefix(doc, name).length);
    if (q && !name.toLowerCase().includes(q) && !value.toLowerCase().includes(q)) continue;
    groups.find(group => group.type === tokenType(doc, name))!.rows.push({ name, short, value });
  }
  // Scales read small to large (4px … 64px); colours and anything non-numeric keep name order.
  for (const group of groups) if (group.type !== 'color') group.rows.sort((a, b) => (parseFloat(a.value) - parseFloat(b.value)) || 0);
  return groups.filter(group => group.rows.length);
}
// Full token name for an edited short name, or null when it is empty, malformed or taken by another token.
export function tokenName(doc: Doc, prefix: string, short: string, current?: string): string | null {
  const name = `${prefix}${short.trim()}`;
  if (!/^[A-Za-z0-9_-]+$/.test(short.trim()) || name !== current && Object.hasOwn(doc.tokens, name)) return null;
  return name;
}
// New token of a type: "<prefix>new", then new-2, new-3...
export function newTokenName(doc: Doc, prefix: string): string {
  let n = 1;
  while (Object.hasOwn(doc.tokens, `${prefix}new${n > 1 ? `-${n}` : ''}`)) n++;
  return `${prefix}new${n > 1 ? `-${n}` : ''}`;
}

// Live state of an agent turn: the footer word, the changed dots, the page colour.
export const WORDS = { drawing: 'Drawing', reading: 'Reading', checking: 'Checking', waiting: 'Thinking', working: 'Working' };
export const END_SHOWN = 5000, DOT_LIFE = 5 * 60_000;
type Status = keyof typeof WORDS;

// Footer: the error, else the running status as held (ui/glyph/hold.ts: at most one change a second, 'waiting' after
// 2 s), else the end for 5 s, else "No agent" or "Idle".
export function footerState(input: { error?: string; turn: Turn | null; status: Status; endSeenAt?: number; noAgent: boolean; now: number }): { glyph: GlyphState; word: string } {
  const { error, turn, now } = input;
  if (error) return { glyph: 'error', word: error };
  if (turn?.state === 'running') return { glyph: input.status, word: WORDS[input.status] };
  const ended = turn?.ended;
  // Shown only when the end was seen arriving, or happened under 5 s ago (never for an old turn on reload).
  const shownAt = input.endSeenAt ?? (ended && now - Date.parse(ended.at) < END_SHOWN ? Date.parse(ended.at) : undefined);
  if (ended && shownAt !== undefined && now - shownAt < END_SHOWN) {
    if (ended.by === 'stopped') return { glyph: 'stopped', word: 'Stopped' };
    const changed = Object.keys(turn!.touched).length;
    return { glyph: 'done', word: changed ? `Done · ${changed} changed` : 'Done' };
  }
  return input.noAgent ? { glyph: 'asleep', word: 'No agent' } : { glyph: 'idle', word: 'Idle' };
}

// Changed dots: everything the turn touched while it runs; after it ends, minus the nodes the person selected or
// edited since, and nothing 5 minutes after the end.
export function changedDots(turn: Turn | null, cleared: ReadonlySet<string>, now: number): Turn['touched'] {
  if (!turn) return {};
  if (!turn.ended) return turn.touched;
  if (now - Date.parse(turn.ended.at) >= DOT_LIFE) return {};
  return Object.fromEntries(Object.entries(turn.touched).filter(([id]) => !cleared.has(id)));
}

// More changed layers than this inside one board roll up into one dot on the board row.
export const BOARD_DOT_CAP = 3;

// Rows of `page` that show a changed dot, in one pass: only the highest touched layer of a branch; a board with more
// than BOARD_DOT_CAP of those shows one dot on its own row instead; a dot inside a collapsed row shows on that row.
export function dotRows(doc: Doc, page: string, touched: Turn['touched'], expanded: ReadonlySet<string>, kids = childMap(doc)): Set<string> {
  const rows = new Set<string>();
  for (const board of kids.get(page) ?? []) {
    if (touched[board.id]) { rows.add(board.id); continue; }
    const shown: string[] = []; // per highest touched layer, the row that carries its dot
    const walk = (parent: Node, visible: string | null) => {
      const carrier = visible ?? (parent.type === 'frame' && expanded.has(parent.id) ? null : parent.id);
      for (const node of kids.get(parent.id) ?? []) {
        if (touched[node.id]) shown.push(carrier ?? node.id);
        else walk(node, carrier);
      }
    };
    walk(board, null);
    if (shown.length > BOARD_DOT_CAP) rows.add(board.id);
    else shown.forEach(id => rows.add(id));
  }
  return rows;
}

// Touched nodes at or inside `ids`: what selecting `ids` clears.
export function touchedWithin(doc: Doc, touched: Turn['touched'], ids: string[]): string[] {
  const picked = new Set(ids);
  return Object.keys(touched).filter(id => { for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (picked.has(node.id)) return true; return picked.has(id); });
}

// A page background, with a `var(--token)` binding resolved through the doc's tokens ('' when unresolved).
export function pageColor(value: string, tokens: Record<string, string>): string {
  for (let depth = 0; depth < 4; depth++) {
    const match = /^var\(\s*(--[\w-]+)\s*(?:,\s*(.+))?\)$/.exec(value.trim());
    if (!match) break;
    value = tokens[match[1]] ?? match[2] ?? '';
  }
  return value.trim();
}

// Board labels sit 20px tall, 24px above their board (screen px). A label hides when it would lie on another board's artwork,
// or overlaps a label kept before it, so the first in `boards` wins. `label` is the label's width.
export function coveredLabels(boards: { id: string; x: number; y: number; width: number; height: number; label: number }[]): Set<string> {
  const kept: typeof boards = [], hidden = new Set<string>();
  for (const box of boards) {
    const across = (x: number, width: number) => box.x < x + width && x < box.x + box.label;
    if (boards.some(other => other !== box && across(other.x, other.width) && box.y - 24 < other.y + other.height && other.y < box.y - 4)
      || kept.some(other => across(other.x, other.label) && Math.abs(box.y - other.y) < 20)) hidden.add(box.id);
    else kept.push(box);
  }
  return hidden;
}

// One run at a time: while fn's promise is pending, more calls do nothing and return null (repeat clicks on a button whose write is slow).
// onBusy hears true when a run starts and false when it ends, for the button's busy state.
export function single<A extends unknown[], T>(fn: (...args: A) => Promise<T>, onBusy?: (busy: boolean) => void): (...args: A) => Promise<T | null> {
  let pending = false;
  return async (...args) => {
    if (pending) return null;
    pending = true; onBusy?.(true);
    try { return await fn(...args); } finally { pending = false; onBusy?.(false); }
  };
}
