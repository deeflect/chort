// One vector path as anchors with absolute handles (same coordinates as the anchors), to and from svg path data.
export type Pt = { x: number; y: number };
export type PathPoint = Pt & { in?: Pt; out?: Pt };
export type Path = { points: PathPoint[]; closed: boolean };
export type Box = { x: number; y: number; width: number; height: number };

const num = (value: number) => String(Math.round(value * 100) / 100 || 0);
const pair = (p: Pt) => `${num(p.x)} ${num(p.y)}`;
const segment = (a: PathPoint, b: PathPoint) => a.out || b.in ? `C${pair(a.out ?? a)} ${pair(b.in ?? b)} ${pair(b)}` : `L${pair(b)}`;

export function toD(path: Path): string {
  const [first, ...rest] = path.points;
  if (!first) return '';
  let d = `M${pair(first)}`, last: PathPoint = first;
  for (const point of rest) { d += segment(last, point); last = point; }
  // A straight closing segment is the Z itself; a curved one is drawn back to the start first.
  if (path.closed) d += `${last !== first && (last.out || first.in) ? segment(last, first) : ''}Z`;
  return d;
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, Z: 0 };
const same = (a: Pt, b: Pt) => a.x === b.x && a.y === b.y;
// A handle on its own anchor is no handle.
const handle = (h: Pt, anchor: Pt) => same(h, anchor) ? undefined : h;

// One subpath of M L H V C S Q T Z (absolute or relative); null for anything else (arcs, several subpaths, bad data).
export function fromD(d: string): Path | null {
  if (!/^[\s,MLHVCSQTZmlhvcsqtz\d.eE+-]*$/.test(d)) return null;
  const tokens = d.match(/[A-Za-z]|[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? [];
  const points: PathPoint[] = [];
  let closed = false, at: Pt = { x: 0, y: 0 }, control: Pt | null = null, prior = '', i = 0;
  const add = (to: Pt, c1?: Pt, c2?: Pt) => {
    const last = points.at(-1)!;
    if (c1) { const out = handle(c1, last); if (out) last.out = out; }
    const next: PathPoint = { x: to.x, y: to.y };
    if (c2) { const into = handle(c2, to); if (into) next.in = into; }
    points.push(next); at = to;
  };
  while (i < tokens.length) {
    let command = tokens[i];
    if (/[A-Za-z]/.test(command)) i++;
    else if (prior && prior.toUpperCase() !== 'Z') command = prior.toUpperCase() === 'M' ? (prior === 'M' ? 'L' : 'l') : prior; // implicit repeat
    else return null;
    const upper = command.toUpperCase();
    if (!(upper in ARGS) || closed) return null;
    if (upper === 'Z') { if (!points.length) return null; closed = true; prior = command; continue; }
    const values = tokens.slice(i, i + ARGS[upper]).map(Number);
    if (values.length < ARGS[upper] || values.some(Number.isNaN)) return null;
    i += ARGS[upper];
    const rel = command !== upper, base = rel ? at : { x: 0, y: 0 };
    const p = (k: number): Pt => ({ x: base.x + values[k], y: base.y + values[k + 1] });
    if (upper === 'M') { if (points.length) return null; at = p(0); points.push({ ...at }); control = null; prior = command; continue; }
    if (!points.length) return null;
    // S and T reflect the previous control point only after their own kind of curve.
    const from = at, reflect = (kinds: RegExp) => control && kinds.test(prior) ? { x: 2 * from.x - control.x, y: 2 * from.y - control.y } : from;
    const quad = (q: Pt, to: Pt) => { add(to, { x: from.x + 2 / 3 * (q.x - from.x), y: from.y + 2 / 3 * (q.y - from.y) }, { x: to.x + 2 / 3 * (q.x - to.x), y: to.y + 2 / 3 * (q.y - to.y) }); control = q; };
    if (upper === 'L') { add(p(0)); control = null; }
    else if (upper === 'H') { add({ x: (rel ? from.x : 0) + values[0], y: from.y }); control = null; }
    else if (upper === 'V') { add({ x: from.x, y: (rel ? from.y : 0) + values[0] }); control = null; }
    else if (upper === 'C') { const c2 = p(2); add(p(4), p(0), c2); control = c2; }
    else if (upper === 'S') { const c2 = p(0); add(p(2), reflect(/[CS]/i), c2); control = c2; }
    else if (upper === 'Q') quad(p(0), p(2));
    else quad(reflect(/[QT]/i), p(0));
    prior = command;
  }
  if (!points.length) return null;
  // A closing segment that ends on the start: its end handle belongs to the first point.
  if (closed && points.length > 1 && same(points.at(-1)!, points[0])) { const end = points.pop()!; if (end.in) points[0].in = end.in; else delete points[0].in; }
  return { points, closed };
}

// The roots in (0, 1) of a cubic's derivative on one axis.
function extrema(a: number, b: number, c: number, d: number): number[] {
  const qa = -a + 3 * b - 3 * c + d, qb = 2 * (a - 2 * b + c), qc = b - a;
  const roots = Math.abs(qa) < 1e-12 ? (Math.abs(qb) < 1e-12 ? [] : [-qc / qb]) : (() => {
    const disc = qb * qb - 4 * qa * qc;
    return disc < 0 ? [] : [(-qb + Math.sqrt(disc)) / (2 * qa), (-qb - Math.sqrt(disc)) / (2 * qa)];
  })();
  return roots.filter(t => t > 0 && t < 1);
}
const cubicAt = (a: number, b: number, c: number, d: number, t: number) => (1 - t) ** 3 * a + 3 * (1 - t) ** 2 * t * b + 3 * (1 - t) * t * t * c + t ** 3 * d;

// The exact box of the drawn path: anchors plus curve extrema, not the handle hull.
export function bounds(path: Path): Box {
  const pts = path.points;
  if (!pts.length) return { x: 0, y: 0, width: 0, height: 0 };
  const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
  const pairs = pts.slice(1).map((p, i) => [pts[i], p]);
  if (path.closed && pts.length > 1) pairs.push([pts.at(-1)!, pts[0]]);
  for (const [a, b] of pairs) {
    if (!a.out && !b.in) continue;
    const c1 = a.out ?? a, c2 = b.in ?? b;
    for (const t of extrema(a.x, c1.x, c2.x, b.x)) xs.push(cubicAt(a.x, c1.x, c2.x, b.x, t));
    for (const t of extrema(a.y, c1.y, c2.y, b.y)) ys.push(cubicAt(a.y, c1.y, c2.y, b.y, t));
  }
  const x = Math.min(...xs), y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

// Moves the path so its bounds start at (pad, pad); box is the old-coordinate bounds grown by pad on each side.
export function fit(path: Path, pad: number): { path: Path; box: Box } {
  const b = bounds(path), dx = pad - b.x, dy = pad - b.y;
  const move = (p: Pt) => ({ x: p.x + dx, y: p.y + dy });
  return {
    path: { closed: path.closed, points: path.points.map(p => ({ ...move(p), ...(p.in ? { in: move(p.in) } : {}), ...(p.out ? { out: move(p.out) } : {}) })) },
    box: { x: b.x - pad, y: b.y - pad, width: b.width + 2 * pad, height: b.height + 2 * pad },
  };
}
