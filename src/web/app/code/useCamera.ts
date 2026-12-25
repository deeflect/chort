import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Board } from '../../../shared/code.ts';
import { glideFrom } from '../ui/motion.ts';
import { BOARD_HEADER_H, flowLayout, TOP_CLEAR, type BoardOffset, type Camera, type FlowNode } from './model.ts';

export const worldTransform = (c: Camera) => 'translate(' + c.x + 'px,' + c.y + 'px)';

// Where each project's canvas was left, for the way back from another tab.
const cameras = new Map<string, { group: string; camera: Camera }>();
export const leaveCamera = (file: string, group: string | null, camera: Camera) => { if (group) cameras.set(file, { group, camera }); };
export const lastCamera = (file: string, group: string) => { const last = cameras.get(file); return last?.group === group ? last.camera : null; };

// The part of the canvas between floating panels, and a camera fitted to it put in its place.
export const clearView = (size: { width: number; height: number }, left: number, right: number) => ({
  width: Math.max(size.width - left - right, Math.min(size.width, 240)), height: size.height, at: (c: Camera): Camera => ({ ...c, x: c.x + left }),
});

export type ZoomLayout = {
  boards: Board[];
  resolutions: Record<string, string>;
  heights: Record<string, number>;
  lanes: boolean;
  offsets: Record<string, BoardOffset>;
};

export type ZoomPoint = { x: number; y: number } | { boardId: string; u: number; v: number };

// Re-anchors a visual GPU-scaled zoom to the exact flowLayout camera at the settled scale.
export function settleZoomCamera(drawn: Camera, visual: Camera, point: { x: number; y: number }, layout: ZoomLayout): Camera {
  if (!layout.boards.length || drawn.scale <= 0) return visual;
  const ratio = visual.scale / drawn.scale;
  const wx = (point.x - visual.x) / ratio;
  const wy = (point.y - visual.y) / ratio;
  const opts = { lanes: layout.lanes, offsets: layout.offsets };
  const cur = flowLayout(layout.boards, layout.resolutions, drawn.scale, layout.heights, opts).nodes;
  const next = flowLayout(layout.boards, layout.resolutions, visual.scale, layout.heights, opts).nodes;
  if (!cur.length || !next.length) return visual;
  const dist = (n: FlowNode) => {
    const dx = wx < n.x ? n.x - wx : wx > n.x + n.width ? wx - (n.x + n.width) : 0;
    const dy = wy < n.y ? n.y - wy : wy > n.y + BOARD_HEADER_H + n.height ? wy - (n.y + BOARD_HEADER_H + n.height) : 0;
    return dx * dx + dy * dy;
  };
  let anchor = cur[0], best = dist(cur[0]);
  for (let i = 1; i < cur.length; i++) {
    const d = dist(cur[i]);
    if (d < best) { anchor = cur[i]; best = d; }
  }
  const target = next.find((n) => n.board.id === anchor.board.id);
  if (!target) return visual;
  const u = (wx - anchor.x) / drawn.scale;
  const v = (wy - anchor.y - BOARD_HEADER_H) / drawn.scale;
  return { scale: visual.scale, x: point.x - (target.x + u * visual.scale), y: point.y - (target.y + BOARD_HEADER_H + v * visual.scale) };
}

// The Code canvas camera. `at` is its latest place. Both pan and pinch-zoom drive `.code-world` directly with a GPU
// transform once per frame (zero React renders or flowLayout passes mid-gesture) and commit to React when motion settles.
export function useCamera() {
  const [camera, setCameraNow] = useState<Camera>({ x: 24, y: TOP_CLEAR, scale: 0.5 });
  const at = useRef(camera), drawn = useRef(camera), frame = useRef(0),
    zoomOrigin = useRef<{ x: number; y: number } | null>(null),
    world = useRef<HTMLDivElement>(null), glideIn = useRef<(() => void) | null>(null);
  // Entering Interact from the overview eases the zoom in; any other camera write stops that ease where it is.
  const ease = useRef(() => {});
  const paint = () => {
    const el = world.current;
    if (!el) return;
    const c = at.current, base = drawn.current;
    const ratio = base.scale > 0 ? c.scale / base.scale : 1;
    el.style.transformOrigin = '0 0';
    el.style.setProperty('--unzoom', String(1 / ratio)); // titles keep their size while the boards scale
    el.style.transform = Math.abs(ratio - 1) < 1e-6
      ? worldTransform(c)
      : `translate(${c.x}px,${c.y}px) scale(${ratio})`;
  };
  const setMotion = (active: boolean) => {
    if (world.current) world.current.style.willChange = active ? 'transform' : '';
  };
  const place = (next: Camera) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    zoomOrigin.current = null;
    at.current = next;
    setCameraNow(next);
  };
  const setCamera = (next: Camera | ((c: Camera) => Camera)) => {
    ease.current();
    place(typeof next === 'function' ? next(at.current) : next);
  };
  const schedulePaint = () => {
    setMotion(true);
    frame.current ||= requestAnimationFrame(() => {
      frame.current = 0;
      paint();
    });
  };
  const glide = (next: (c: Camera) => Camera) => {
    ease.current();
    at.current = next(at.current);
    schedulePaint();
  };
  const glideZoom = (dy: number, point: ZoomPoint, rows: FlowNode[]) => {
    ease.current();
    const c = at.current, base = drawn.current;
    let px: number, py: number;
    if ('x' in point) {
      px = point.x; py = point.y;
    } else {
      const row = rows.find((n) => n.board.id === point.boardId);
      if (!row || base.scale <= 0) return;
      const ratio = c.scale / base.scale;
      px = c.x + (row.x + point.u * base.scale) * ratio;
      py = c.y + (row.y + BOARD_HEADER_H + point.v * base.scale) * ratio;
    }
    const nextScale = Math.min(2, Math.max(0.1, c.scale * Math.exp(-Math.max(-250, Math.min(250, dy)) * 0.01)));
    const k = nextScale / c.scale;
    at.current = { scale: nextScale, x: px - (px - c.x) * k, y: py - (py - c.y) * k };
    zoomOrigin.current = { x: px, y: py };
    schedulePaint();
  };
  const settle = (layout?: ZoomLayout) => {
    cancelAnimationFrame(frame.current);
    frame.current = 0;
    setMotion(false);
    const cur = at.current, base = drawn.current;
    if (cur.scale !== base.scale && zoomOrigin.current && layout) {
      at.current = settleZoomCamera(base, cur, zoomOrigin.current, layout);
      // Gaps do not scale with the boards, so the neighbours of the one under the pointer land somewhere else.
      if (world.current) glideIn.current = glideFrom(world.current, '.code-board, .code-lane', '.code-wires');
    }
    zoomOrigin.current = null;
    setCameraNow(at.current);
  };
  // A render in the middle of a pan or zoom must not put the world back where React last saw it.
  useLayoutEffect(() => {
    drawn.current = camera;
    paint();
    glideIn.current?.();
    glideIn.current = null;
  });
  useEffect(() => () => {
    ease.current();
    cancelAnimationFrame(frame.current);
    frame.current = 0;
  }, []);
  return { camera, at, world, ease, place, setCamera, glide, glideZoom, settle };
}
