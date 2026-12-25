import { flowName, flows } from '../../../shared/project-nav.ts';
import type { Board, CodeArea, FramePick, FrameRect, Target } from '../../../shared/code.ts';
import { SNAP_DISTANCE, snapMove, type Line, type Rect, type SpacingGuide } from '../editor/logic.ts';
export type { Line, SpacingGuide };

export type Pick = FramePick & { boardId: string };
export type Draft = { pick: Pick; kind: 'comment'; text?: string; area?: CodeArea; key?: string; host?: HTMLElement } | { pick: Pick; kind: 'text'; text: string; hash: string };
export type Position = Required<Omit<Target, 'boardId'>> & { id?: string; rect: FrameRect };
// One composer per draft: one whose element moved keeps its key, and its typed text.
export const draftKey = (d: Draft): string => d.kind === 'comment' && d.key || (d.kind === 'comment' && d.area ? 'area' : d.kind + d.pick.source + d.pick.instanceHint + (d.pick.offset ? `:${d.pick.offset.x},${d.pick.offset.y}` : ''));
export { ALL_FLOWS } from '../../../shared/project-nav.ts';
export const BOARD_HEADER_H = 36;
export const LANE_HEADER_H = 44;
export const MAX_EXPANDED_HEIGHT = 8000;

export const sameAnchor = (a: Omit<Target, 'boardId'>, b: Omit<Target, 'boardId'>) =>
  a.source === b.source && (a.instanceHint ?? 0) === (b.instanceHint ?? 0);
// Canvas references are 1x renders: draw them at their own width so a 390px view never squashes a 1280px frame.
export function referenceOverlay(naturalWidth: number | undefined, viewWidth: number, scale: number) {
  const width = naturalWidth || viewWidth;
  return { width: width * scale, note: width !== viewWidth ? `Reference is ${width}px; this view is ${viewWidth}px` : undefined };
}
export const sourceLabel = (source: string) => source.split('/').at(-1) ?? source;
export { flowName, flows };
export function viewports(board: Board) {
  const views = [...new Map(board.viewports.map((v) => [v.width + '×' + v.height, v])).values()];
  if (views.length === 1) {
    for (const [width, height] of [
      [1440, 900],
      [768, 1024],
      [390, 844],
    ]) {
      if (width !== views[0].width) views.push({ width, height });
    }
  }
  return views.map((v) => ({
    ...v,
    label: views.some((other) => other.width === v.width && other.height !== v.height) ? v.width + '×' + v.height : String(v.width),
  }));
}
export function directEdit(pick: Pick, message: { editable: boolean; text: string; hash?: string }): Draft {
  return message.editable && message.hash ? { kind: 'text', pick, text: message.text, hash: message.hash } : { kind: 'comment', pick };
}
export type Camera = { x: number; y: number; scale: number };
export function zoomAt(camera: Camera, x: number, y: number, scale: number): Camera {
  scale = Math.min(2, Math.max(0.1, scale));
  const ratio = scale / camera.scale;
  return { scale, x: x - (x - camera.x) * ratio, y: y - (y - camera.y) * ratio };
}

export function guardHeightMetric(prevHeight: number | undefined, baseHeight: number, nextHeight: number) {
  const clamped = Math.min(MAX_EXPANDED_HEIGHT, Math.ceil(nextHeight));
  // Stop 100vh/min-h-screen sections from runaway-inflating when an iframe grows past its base viewport height.
  if (prevHeight && prevHeight > baseHeight + 4 && clamped > prevHeight + 4) {
    const prevGrow = prevHeight - baseHeight;
    if (clamped - prevHeight >= prevGrow * 0.7) return prevHeight;
  }
  return clamped;
}

// Only growth that follows the frame's own growth can run away. extra: what the viewport units added at this frame height,
// taken off later reports, so an edit still grows or shrinks the board by its real amount.
export function measuredHeight(
  last: { frame: number; extra: number } | undefined,
  prev: number | undefined,
  base: number,
  next: { scrollHeight: number; frame: number },
) {
  const height = guardHeightMetric(undefined, base, next.scrollHeight);
  const kept = last && last.frame !== next.frame ? guardHeightMetric(prev, base, height) : height - (last?.extra ?? 0);
  return { height: kept, seen: { frame: next.frame, extra: height - kept } };
}

export function resolveBoardHeights(
  boards: Board[],
  resolutions: Record<string, string>,
  clipped: Record<string, boolean>,
  metrics: Record<string, { scrollWidth: number; scrollHeight: number }>,
  thumbSizes?: Record<string, { width: number; height: number }>,
) {
  const out: Record<string, number> = {};
  for (const board of boards) {
    if (clipped[board.id]) continue;
    const views = viewports(board);
    const base = views.find((v) => v.label === resolutions[board.id]) ?? views[0];
    const measured = metrics[board.id]?.scrollHeight;
    const thumb = thumbSizes?.[board.id];
    const fallback = thumb && thumb.width === base.width ? thumb.height : undefined;
    const h = measured ?? fallback;
    if (h && h > base.height) out[board.id] = Math.min(MAX_EXPANDED_HEIGHT, Math.ceil(h));
  }
  return out;
}

export type FlowNode = {
  board: Board;
  views: ReturnType<typeof viewports>;
  size: ReturnType<typeof viewports>[number];
  baseHeight: number;
  x: number;
  y: number;
  width: number;
  height: number;
  depth: number;
  lane: string;
};
export type BoardOffset = { x: number; y: number };
export type FlowEdge = {
  id: string;
  from: string;
  to: string;
  kind: 'tree' | 'link';
  label?: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  busX?: number;
  sameLane: boolean;
};
export type FlowLane = {
  name: string;
  count: number;
  x: number;
  y: number;
  width: number;
  height: number;
};
export type FlowLayout = {
  nodes: FlowNode[];
  edges: FlowEdge[];
  lanes: FlowLane[];
  bounds: { width: number; height: number };
};

export function flowLayout(
  boards: Board[],
  resolutions: Record<string, string>,
  scale: number,
  heights?: Record<string, number>,
  options?: { lanes?: boolean; offsets?: Record<string, BoardOffset> },
): FlowLayout {
  if (!boards.length) return { nodes: [], edges: [], lanes: [], bounds: { width: 0, height: 0 } };
  const colGap = Math.max(180, Math.round(256 * scale));
  const rowGap = Math.max(48, Math.round(96 * scale));
  const sectionGap = Math.max(76, Math.round(140 * scale));
  const laneGap = Math.max(96, Math.round(168 * scale));
  const offsets = options?.offsets;
  const offsetOf = (id: string) => offsets?.[id];

  const sized = new Map<string, { views: ReturnType<typeof viewports>; size: ReturnType<typeof viewports>[number]; baseHeight: number; w: number; h: number }>();
  for (const board of boards) {
    const views = viewports(board);
    const base = views.find((v) => v.label === resolutions[board.id]) ?? views[0];
    const override = heights?.[board.id];
    const expanded = override && override > base.height ? Math.min(MAX_EXPANDED_HEIGHT, override) : base.height;
    const size = expanded === base.height ? base : { ...base, height: expanded };
    sized.set(board.id, { views, size, baseHeight: base.height, w: size.width * scale, h: size.height * scale });
  }

  const inAll = new Set(boards.map((b) => b.id));
  const parentOf = new Map<string, string>();
  for (const b of boards) {
    if (b.parent && b.parent !== b.id && inAll.has(b.parent)) parentOf.set(b.id, b.parent);
  }
  // Break any cycle so every node reaches a root in finite depth.
  for (const b of boards) {
    const seen = new Set<string>([b.id]);
    let cur = parentOf.get(b.id);
    while (cur) {
      if (seen.has(cur)) {
        parentOf.delete(b.id);
        break;
      }
      seen.add(cur);
      cur = parentOf.get(cur);
    }
  }

  const nodes: FlowNode[] = [];
  const lanes: FlowLane[] = [];

  if (parentOf.size > 0) {
    const groupOrder = new Map<string, number>();
    for (const b of boards) {
      const g = flowName(b);
      if (!groupOrder.has(g)) groupOrder.set(g, groupOrder.size);
    }
    const childrenOf = new Map<string, Board[]>();
    for (const b of boards) {
      const p = parentOf.get(b.id);
      if (!p) continue;
      if (!childrenOf.has(p)) childrenOf.set(p, []);
      childrenOf.get(p)!.push(b);
    }
    if (options?.lanes) {
      for (const kids of childrenOf.values()) {
        kids.sort((a, b) => (groupOrder.get(flowName(a)) ?? 0) - (groupOrder.get(flowName(b)) ?? 0));
      }
    }
    const roots = boards.filter((b) => !parentOf.has(b.id));
    if (options?.lanes) {
      roots.sort((a, b) => (groupOrder.get(flowName(a)) ?? 0) - (groupOrder.get(flowName(b)) ?? 0));
    }

    const depthOf = new Map<string, number>();
    const colWidths: number[] = [];
    const assignDepth = (b: Board, d: number) => {
      depthOf.set(b.id, d);
      colWidths[d] = Math.max(colWidths[d] ?? 0, sized.get(b.id)!.w);
      for (const c of childrenOf.get(b.id) ?? []) assignDepth(c, d + 1);
    };
    for (const r of roots) assignDepth(r, 0);

    const colX: number[] = [];
    for (let d = 0; d < colWidths.length; d++) {
      colX[d] = d === 0 ? 0 : colX[d - 1] + colWidths[d - 1] + colGap;
    }

    // Track which board introduces each flow group so section headers sit right above their section without touching wires.
    const groupStarts = new Set<string>();
    if (options?.lanes) {
      const seenGroups = new Set<string>();
      const walk = (b: Board) => {
        const g = flowName(b);
        if (!seenGroups.has(g)) {
          seenGroups.add(g);
          groupStarts.add(b.id);
        }
        for (const c of childrenOf.get(b.id) ?? []) walk(c);
      };
      for (const r of roots) walk(r);
    }

    const subHeight = new Map<string, number>();
    const measure = (b: Board): number => {
      const own = BOARD_HEADER_H + sized.get(b.id)!.h;
      const kids = childrenOf.get(b.id) ?? [];
      if (!kids.length) {
        subHeight.set(b.id, own);
        return own;
      }
      let kidsTotal = 0;
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        const opensSection = options?.lanes && groupStarts.has(c.id);
        if (i > 0) kidsTotal += opensSection ? sectionGap : rowGap;
        if (opensSection) kidsTotal += LANE_HEADER_H;
        kidsTotal += measure(c);
      }
      const total = Math.max(own, kidsTotal);
      subHeight.set(b.id, total);
      return total;
    };
    for (const r of roots) measure(r);

    const place = (b: Board, y: number) => {
      const s = sized.get(b.id)!;
      const d = depthOf.get(b.id) ?? 0;
      const off = offsetOf(b.id);
      nodes.push({
        board: b,
        views: s.views,
        size: s.size,
        baseHeight: s.baseHeight,
        x: colX[d] + (off ? off.x * scale : 0),
        y: y + (off ? off.y * scale : 0),
        width: s.w,
        height: s.h,
        depth: d,
        lane: options?.lanes ? flowName(b) : '',
      });
      let cy = y;
      const kids = childrenOf.get(b.id) ?? [];
      for (let i = 0; i < kids.length; i++) {
        const c = kids[i];
        const opensSection = options?.lanes && groupStarts.has(c.id);
        if (i > 0) cy += opensSection ? sectionGap : rowGap;
        if (opensSection) cy += LANE_HEADER_H;
        place(c, cy);
        cy += subHeight.get(c.id)!;
      }
    };

    let ry = 0;
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i];
      if (i > 0) ry += laneGap;
      if (options?.lanes && groupStarts.has(r.id)) ry += LANE_HEADER_H;
      place(r, ry);
      ry += subHeight.get(r.id)!;
    }

    if (options?.lanes) {
      const byGroup = new Map<string, FlowNode[]>();
      for (const n of nodes) {
        if (!byGroup.has(n.lane)) byGroup.set(n.lane, []);
        byGroup.get(n.lane)!.push(n);
      }
      for (const [name, list] of byGroup) {
        const minX = Math.min(...list.map((n) => n.x));
        const minY = Math.min(...list.map((n) => n.y)) - LANE_HEADER_H;
        const maxRight = Math.max(...list.map((n) => n.x + n.width));
        const maxBottom = Math.max(...list.map((n) => n.y + BOARD_HEADER_H + n.height));
        lanes.push({ name, count: list.length, x: minX, y: minY, width: maxRight - minX, height: maxBottom - minY });
      }
    }
  } else {
    const grouped: [string, Board[]][] = options?.lanes ? [...flows(boards)] : [['', boards]];
    let laneY = 0;
    for (const [laneName, laneBoards] of grouped) {
      const contentTop = laneY + (options?.lanes ? LANE_HEADER_H : 0);
      // Flat flow: pages go left-to-right; same-name variants stack vertically in one column.
      const variantCounts = new Map<string, number>();
      for (const b of laneBoards) {
        if (b.variant) variantCounts.set(b.name, (variantCounts.get(b.name) ?? 0) + 1);
      }
      const columns: Board[][] = [];
      const variantCols = new Map<string, Board[]>();
      for (const b of laneBoards) {
        if (b.variant && (variantCounts.get(b.name) ?? 0) > 1) {
          let col = variantCols.get(b.name);
          if (!col) {
            col = [];
            variantCols.set(b.name, col);
            columns.push(col);
          }
          col.push(b);
        } else {
          columns.push([b]);
        }
      }
      const laneNodes: FlowNode[] = [];
      let x = 0;
      for (let d = 0; d < columns.length; d++) {
        const col = columns[d];
        let y = contentTop;
        let colW = 0;
        for (const b of col) {
          const s = sized.get(b.id)!;
          const off = offsetOf(b.id);
          laneNodes.push({
            board: b,
            views: s.views,
            size: s.size,
            baseHeight: s.baseHeight,
            x: x + (off ? off.x * scale : 0),
            y: y + (off ? off.y * scale : 0),
            width: s.w,
            height: s.h,
            depth: d,
            lane: laneName,
          });
          colW = Math.max(colW, s.w);
          y += BOARD_HEADER_H + s.h + rowGap;
        }
        x += colW + colGap;
      }
      const maxRight = Math.max(0, ...laneNodes.map((n) => n.x + n.width));
      const maxBottom = Math.max(contentTop, ...laneNodes.map((n) => n.y + BOARD_HEADER_H + n.height));
      if (options?.lanes) {
        lanes.push({ name: laneName, count: laneBoards.length, x: 0, y: laneY, width: maxRight, height: maxBottom - laneY });
      }
      nodes.push(...laneNodes);
      laneY = maxBottom + laneGap;
    }
  }

  const byId = new Map(nodes.map((n) => [n.board.id, n]));
  const anchorY = (n: FlowNode) => n.y + BOARD_HEADER_H + Math.min(n.height * 0.5, Math.max(48, 160 * scale));
  const edges: FlowEdge[] = [];
  const seenEdges = new Set<string>();

  for (const n of nodes) {
    const pid = n.board.parent;
    if (!pid || pid === n.board.id) continue;
    const from = byId.get(pid);
    if (!from) continue;
    seenEdges.add(pid + '->' + n.board.id);
    const x1 = from.x + from.width;
    const x2 = n.x;
    const busX = x2 > x1 + 24 ? Math.round(x1 + (x2 - x1) * 0.22) : undefined;
    edges.push({
      id: pid + '->' + n.board.id,
      from: pid,
      to: n.board.id,
      kind: 'tree',
      label: n.board.via,
      x1,
      y1: anchorY(from),
      x2,
      y2: anchorY(n),
      busX,
      sameLane: from.lane === n.lane,
    });
  }
  for (const n of nodes) {
    for (const link of n.board.links ?? []) {
      if (link.to === n.board.id) continue;
      const to = byId.get(link.to);
      const key = n.board.id + '->' + link.to;
      if (!to || seenEdges.has(key)) continue;
      seenEdges.add(key);
      edges.push({
        id: n.board.id + '~>' + link.to,
        from: n.board.id,
        to: link.to,
        kind: 'link',
        label: link.label,
        x1: n.x + n.width,
        y1: anchorY(n),
        x2: to.x,
        y2: anchorY(to),
        sameLane: n.lane === to.lane,
      });
    }
  }

  const bounds = {
    width: Math.max(0, ...nodes.map((n) => n.x + n.width)),
    height: Math.max(0, ...nodes.map((n) => n.y + BOARD_HEADER_H + n.height)),
  };
  return { nodes, edges, lanes, bounds };
}

export function layout(boards: Board[], resolutions: Record<string, string>, scale: number, heights?: Record<string, number>) {
  return flowLayout(boards, resolutions, scale, heights).nodes;
}

// Boards open below the top chrome: 12px inset, the 36px Canvas / Interact pill, 12px clear.
export const TOP_CLEAR = 60;

export function fitCamera(
  boards: Board[],
  resolutions: Record<string, string>,
  heights: Record<string, number>,
  viewport: { width: number; height: number },
  lanes = false,
): Camera {
  if (!boards.length || !viewport.width || !viewport.height) return { x: 24, y: TOP_CLEAR, scale: 0.5 };
  const pad = 48;
  const availW = Math.max(120, viewport.width - pad * 2);
  const availH = Math.max(120, viewport.height - pad * 2 - 56);
  const unit = flowLayout(boards, resolutions, 1, heights, { lanes }).bounds;
  if (!unit.width || !unit.height) return { x: pad, y: TOP_CLEAR, scale: 0.5 };
  const scale = Math.min(1, Math.max(0.12, Math.min(availW / unit.width, availH / unit.height)));
  const fitted = flowLayout(boards, resolutions, scale, heights, { lanes }).bounds;
  return {
    scale,
    x: Math.round(Math.max(pad, (viewport.width - fitted.width) / 2)),
    y: Math.round(fitted.height < availH ? Math.max(TOP_CLEAR, (viewport.height - fitted.height) / 2) : TOP_CLEAR),
  };
}

export function initialCamera(
  boards: Board[],
  resolutions: Record<string, string>,
  heights: Record<string, number>,
  viewport: { width: number; height: number },
  lanes = false,
): Camera {
  if (!boards.length || !viewport.width) return { x: 24, y: TOP_CLEAR, scale: 0.5 };
  const firstW = viewports(boards[0]).find((v) => v.label === resolutions[boards[0].id])?.width ?? viewports(boards[0])[0].width;
  if (boards.length === 1) {
    const scale = Math.min(1, Math.max(0.35, (viewport.width * 0.69) / firstW));
    return { scale, x: Math.round((viewport.width - firstW * scale) / 2), y: TOP_CLEAR };
  }
  const unit = flowLayout(boards, resolutions, 1, heights, { lanes }).bounds;
  // Keep boards live (>= 0.35) while framing the root board with the next column peeking on the right.
  const fitAllScale = unit.width > 0 ? (viewport.width - 96) / unit.width : 0.5;
  const targetRatio = lanes ? 0.48 : 0.56;
  const scale = Math.min(1, Math.max(0.38, Math.min(fitAllScale >= 0.38 ? fitAllScale : (viewport.width * targetRatio) / firstW, 1)));
  const fitted = flowLayout(boards, resolutions, scale, heights, { lanes }).bounds;
  const x = fitted.width <= viewport.width - 80 ? Math.round((viewport.width - fitted.width) / 2) : 40;
  return { scale, x, y: TOP_CLEAR };
}

export function zoomCameraAt(
  camera: Camera,
  nextScale: number,
  boards: Board[],
  resolutions: Record<string, string>,
  heights: Record<string, number>,
  options: { lanes?: boolean; offsets?: Record<string, BoardOffset> },
  point: { x: number; y: number } | { boardId: string; u: number; v: number },
): Camera {
  const scale = Math.min(2, Math.max(0.1, nextScale));
  if (Math.abs(scale - camera.scale) < 1e-6 || !boards.length) {
    return 'x' in point ? zoomAt(camera, point.x, point.y, scale) : camera;
  }
  const cur = flowLayout(boards, resolutions, camera.scale, heights, options).nodes;
  const next = flowLayout(boards, resolutions, scale, heights, options).nodes;
  if ('boardId' in point) {
    const a = cur.find((n) => n.board.id === point.boardId);
    const b = next.find((n) => n.board.id === point.boardId);
    if (!a || !b) return camera;
    const px = camera.x + a.x + point.u * camera.scale;
    const py = camera.y + a.y + BOARD_HEADER_H + point.v * camera.scale;
    return { scale, x: px - (b.x + point.u * scale), y: py - (b.y + BOARD_HEADER_H + point.v * scale) };
  }
  const dist = (n: FlowNode) => {
    const sx = camera.x + n.x, sy = camera.y + n.y;
    const dx = point.x < sx ? sx - point.x : point.x > sx + n.width ? point.x - (sx + n.width) : 0;
    const dy = point.y < sy ? sy - point.y : point.y > sy + BOARD_HEADER_H + n.height ? point.y - (sy + BOARD_HEADER_H + n.height) : 0;
    return dx * dx + dy * dy;
  };
  let anchor = cur[0], best = dist(cur[0]);
  for (let i = 1; i < cur.length; i++) {
    const d = dist(cur[i]);
    if (d < best) { best = d; anchor = cur[i]; }
  }
  const target = next.find((n) => n.board.id === anchor.board.id);
  if (!target) return zoomAt(camera, point.x, point.y, scale);
  const u = (point.x - (camera.x + anchor.x)) / camera.scale;
  const v = (point.y - (camera.y + anchor.y + BOARD_HEADER_H)) / camera.scale;
  return { scale, x: point.x - (target.x + u * scale), y: point.y - (target.y + BOARD_HEADER_H + v * scale) };
}

export function snapBoardDrag(
  id: string,
  rows: FlowNode[],
  startOffset: BoardOffset,
  scale: number,
  totalDx: number,
  totalDy: number,
  disableSnap: boolean,
): { offset: BoardOffset; guides: Line[]; spacings: SpacingGuide[] } {
  const node = rows.find((r) => r.board.id === id);
  if (!node) return { offset: { x: startOffset.x + totalDx / scale, y: startOffset.y + totalDy / scale }, guides: [], spacings: [] };
  if (disableSnap) {
    return { offset: { x: startOffset.x + totalDx / scale, y: startOffset.y + totalDy / scale }, guides: [], spacings: [] };
  }
  const moving: Rect = { x: node.x + totalDx, y: node.y + BOARD_HEADER_H + totalDy, width: node.width, height: node.height };
  const others: Rect[] = rows
    .filter((r) => r.board.id !== id)
    .map((r) => ({ x: r.x, y: r.y + BOARD_HEADER_H, width: r.width, height: r.height }));
  const homeX = node.x - startOffset.x * scale;
  const homeY = node.y + BOARD_HEADER_H - startOffset.y * scale;
  const snap = snapMove(moving, others, SNAP_DISTANCE, undefined, { x: [homeX], y: [homeY] });
  const dx = totalDx + snap.dx;
  const dy = totalDy + snap.dy;
  const nx = Math.abs(startOffset.x + dx / scale) < 0.5 / scale ? 0 : startOffset.x + dx / scale;
  const ny = Math.abs(startOffset.y + dy / scale) < 0.5 / scale ? 0 : startOffset.y + dy / scale;
  return { offset: { x: nx, y: ny }, guides: snap.guides, spacings: snap.spacings ?? [] };
}

export function startBoardDrag(
  e: { button: number; clientX: number; clientY: number; preventDefault: () => void; stopPropagation: () => void },
  onDrag: (totalDx: number, totalDy: number, ctrlKey: boolean) => void,
  onStart?: () => void,
  onEnd?: () => void,
) {
  if (e.button !== 0) return;
  e.preventDefault();
  e.stopPropagation();
  const origin = { x: e.clientX, y: e.clientY };
  let dragged = false;
  const move = (ev: PointerEvent) => {
    const dx = ev.clientX - origin.x;
    const dy = ev.clientY - origin.y;
    if (!dragged && Math.hypot(dx, dy) < 3) return;
    if (!dragged) { dragged = true; onStart?.(); }
    onDrag(dx, dy, ev.ctrlKey);
  };
  const end = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', end);
    window.removeEventListener('pointercancel', end);
    if (dragged) onEnd?.();
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', end);
  window.addEventListener('pointercancel', end);
}

// Pause and speed apply only in Interact, where their controls show.
export const livePlayback = (interact: boolean, paused: boolean, speed: number) => interact ? { paused, speed } : { paused: false, speed: 1 };
// The playback pill's speeds, normal first.
export const SPEEDS = [1, 0.5, 0.25, 0.1] as const;
export const nextSpeed = (speed: number) => SPEEDS[(SPEEDS.indexOf(speed as (typeof SPEEDS)[number]) + 1) % SPEEDS.length];

// Zoomed far out, pictures stand in; a board without one stays live.
export function warmBoards(rows: FlowNode[], camera: Camera, width: number, height: number, active: string | null, pictured: (id: string) => boolean = () => true) {
  if (camera.scale < 0.35) {
    rows = rows.filter((r) => !pictured(r.board.id));
    active = null;
  }
  const visible = rows
    .filter((r) => r.y + camera.y + BOARD_HEADER_H + r.height > 0 && r.y + camera.y < height && r.x + camera.x + r.width > 0 && r.x + camera.x < width)
    .map((r) => r.board.id);
  return [...new Set([...(active ? [active] : []), ...visible])].slice(0, 3);
}

export type Edge = 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w' | 'nw';
// Moves the named edges of a framed area by a board-pixel delta; dragging past the opposite edge flips it.
export function resizeArea(r: FrameRect, edge: Edge, dx: number, dy: number): FrameRect {
  let x1 = r.x, y1 = r.y, x2 = r.x + r.width, y2 = r.y + r.height;
  if (edge.includes('w')) x1 += dx;
  if (edge.includes('e')) x2 += dx;
  if (edge.includes('n')) y1 += dy;
  if (edge.includes('s')) y2 += dy;
  return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.max(1, Math.abs(x2 - x1)), height: Math.max(1, Math.abs(y2 - y1)) };
}
