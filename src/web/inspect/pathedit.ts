// Point editing of one vector path: anchor and handle moves, insert on a segment, remove, corner / smooth, and the markup edit.
import { fromD, type Box, type Path, type PathPoint, type Pt } from './path.ts';

const lerp = (a: Pt, b: Pt, t: number): Pt => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const same = (a: Pt, b: Pt) => Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9;
const put = (path: Path, i: number, point: PathPoint): Path => ({ ...path, points: path.points.map((p, k) => k === i ? point : p) });

// Segment i runs from point i to the next one (the closing segment is the last index).
export function segmentCount(path: Path): number { return Math.max(0, path.points.length - 1 + (path.closed && path.points.length > 1 ? 1 : 0)); }
const ends = (path: Path, i: number) => [path.points[i], path.points[(i + 1) % path.points.length]] as const;

export function pointAt(path: Path, i: number, t: number): Pt {
  const [a, b] = ends(path, i), c1 = a.out ?? a, c2 = b.in ?? b;
  const ab = lerp(a, c1, t), bc = lerp(c1, c2, t), cd = lerp(c2, b, t);
  return lerp(lerp(ab, bc, t), lerp(bc, cd, t), t);
}

// The anchor moves and takes both of its handles along.
export function moveAnchor(path: Path, i: number, to: Pt): Path {
  const p = path.points[i], dx = to.x - p.x, dy = to.y - p.y, move = (h: Pt) => ({ x: h.x + dx, y: h.y + dy });
  return put(path, i, { x: to.x, y: to.y, ...(p.in ? { in: move(p.in) } : {}), ...(p.out ? { out: move(p.out) } : {}) });
}

// One handle to `to`; unless broken (⌥) the opposite one turns to the opposite side and keeps its own length.
export function moveHandle(path: Path, i: number, side: 'in' | 'out', to: Pt, broken: boolean): Path {
  const p = path.points[i], other = side === 'in' ? 'out' : 'in', next: PathPoint = { ...p };
  if (same(to, p)) delete next[side]; else next[side] = { x: to.x, y: to.y };
  const opposite = p[other], length = Math.hypot(to.x - p.x, to.y - p.y);
  if (!broken && opposite && length > 0) {
    const keep = Math.hypot(opposite.x - p.x, opposite.y - p.y);
    next[other] = { x: p.x - (to.x - p.x) / length * keep, y: p.y - (to.y - p.y) / length * keep };
  }
  return put(path, i, next);
}

// The segment nearest `at` within `tolerance` (same units as the path), as its index and curve parameter.
export function hitSegment(path: Path, at: Pt, tolerance: number): { index: number; t: number } | null {
  let best: { index: number; t: number; distance: number } | null = null;
  const STEPS = 100;
  for (let i = 0; i < segmentCount(path); i++) for (let s = 0; s <= STEPS; s++) {
    const t = s / STEPS, p = pointAt(path, i, t), distance = Math.hypot(p.x - at.x, p.y - at.y);
    if (!best || distance < best.distance) best = { index: i, t, distance };
  }
  return best && best.distance <= tolerance ? { index: best.index, t: best.t } : null;
}

// A new anchor at t on segment i; de Casteljau keeps the curve, a line gets a plain point. The new point is index i + 1.
export function insertPoint(path: Path, i: number, t: number): Path {
  const [a, b] = ends(path, i), points = path.points.map(p => ({ ...p }));
  const na = points[i], nb = points[(i + 1) % points.length];
  let point: PathPoint;
  if (!a.out && !b.in) point = lerp(a, b, t);
  else {
    const c1 = a.out ?? a, c2 = b.in ?? b;
    const ab = lerp(a, c1, t), bc = lerp(c1, c2, t), cd = lerp(c2, b, t), abc = lerp(ab, bc, t), bcd = lerp(bc, cd, t);
    point = { ...lerp(abc, bcd, t), in: abc, out: bcd };
    if (same(ab, a)) delete na.out; else na.out = ab;
    if (same(cd, b)) delete nb.in; else nb.in = cd;
  }
  points.splice(i + 1, 0, point);
  return { ...path, points };
}

export const removePoint = (path: Path, i: number): Path => ({ ...path, points: path.points.filter((_, k) => k !== i) });

// Smooth (any handle) becomes a corner; a corner gets handles along its neighbours' direction, a third of the way to each.
export function toggleSmooth(path: Path, i: number): Path {
  const p = path.points[i], n = path.points.length;
  if (p.in || p.out) return put(path, i, { x: p.x, y: p.y });
  const prev = i > 0 ? path.points[i - 1] : path.closed && n > 2 ? path.points[n - 1] : null;
  const next = i < n - 1 ? path.points[i + 1] : path.closed && n > 2 ? path.points[0] : null;
  const from = prev ?? p, to = next ?? p, length = Math.hypot(to.x - from.x, to.y - from.y);
  if (!length) return path;
  const ux = (to.x - from.x) / length, uy = (to.y - from.y) / length, point: PathPoint = { x: p.x, y: p.y };
  if (prev) { const l = Math.hypot(p.x - prev.x, p.y - prev.y) / 3; point.in = { x: p.x - ux * l, y: p.y - uy * l }; }
  if (next) { const l = Math.hypot(next.x - p.x, next.y - p.y) / 3; point.out = { x: p.x + ux * l, y: p.y + uy * l }; }
  return put(path, i, point);
}

// Markup with exactly one <path> whose d parses and no other shape: its path, else null (not editable).
const PATH_TAG = /<path\b[^>]*>/gi, D_ATTR = /(\sd\s*=\s*)(["'])([^"']*)\2/i, VIEWBOX = /(<svg\b[^>]*?\sviewBox\s*=\s*)(["'])([^"']*)\2/i;
const SHAPES = /<(?:rect|circle|ellipse|line|polyline|polygon|text|use|image)\b/i;
export function editablePath(svg: string): Path | null {
  const tags = svg.match(PATH_TAG) ?? [];
  if (tags.length !== 1 || SHAPES.test(svg)) return null;
  const d = D_ATTR.exec(tags[0])?.[3];
  return d ? fromD(d) : null;
}

export function viewBoxOf(svg: string): Box | null {
  const values = VIEWBOX.exec(svg)?.[3].trim().split(/[\s,]+/).map(Number);
  return values?.length === 4 && values.every(Number.isFinite) ? { x: values[0], y: values[1], width: values[2], height: values[3] } : null;
}

// Replaces only the path's d (and the root viewBox when given); every other attribute stays as written.
export function replacePath(svg: string, d: string, viewBox?: string): string {
  let out = svg.replace(PATH_TAG, tag => tag.replace(D_ATTR, (_, head: string, quote: string) => `${head}${quote}${d}${quote}`));
  if (viewBox !== undefined) out = out.replace(VIEWBOX, (_, head: string, quote: string) => `${head}${quote}${viewBox}${quote}`);
  return out;
}

// The path through a point mapping (an affine one keeps every curve, e.g. to screen coordinates).
export function mapPath(path: Path, f: (p: Pt) => Pt): Path {
  return { closed: path.closed, points: path.points.map(p => ({ ...f(p), ...(p.in ? { in: f(p.in) } : {}), ...(p.out ? { out: f(p.out) } : {}) })) };
}
