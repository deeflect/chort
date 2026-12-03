// Pen tool: the path being drawn (canvas coordinates), its screen marks, and the svg node it becomes.
import type { ReactNode } from 'react';
import type { NewNode } from '../../../shared/ops.ts';
import type { Style } from '../../../shared/types.ts';
import { fit, toD, type Path, type Pt } from '../../inspect/path.ts';
import type { Camera } from './logic.ts';

export type Pen = { path: Path; parent: string | null; pointer: Pt | null; dragging: number | null };
const STROKE = 2;
const near = (a: Pt, b: Pt, tolerance: number) => Math.hypot(a.x - b.x, a.y - b.y) <= tolerance;

// ⇧: 45° steps around `from`, same distance.
export function constrain(from: Pt, to: Pt): Pt {
  const angle = Math.round(Math.atan2(to.y - from.y, to.x - from.x) / (Math.PI / 4)) * (Math.PI / 4), length = Math.hypot(to.x - from.x, to.y - from.y);
  return { x: from.x + Math.cos(angle) * length, y: from.y + Math.sin(angle) * length };
}

// A press: the first point starts a path; on the first point closes it; on the last point (a double-click) finishes it open.
export function penDown(pen: Pen | null, at: Pt, shift: boolean, tolerance: number, parent: () => string | null): { pen: Pen; finish?: boolean } {
  if (!pen) return { pen: { path: { points: [{ ...at }], closed: false }, parent: parent(), pointer: at, dragging: 0 } };
  const points = pen.path.points, last = points.at(-1)!;
  if (points.length > 1 && near(at, points[0], tolerance)) return { pen: { ...pen, path: { points, closed: true } }, finish: true };
  if (near(at, last, tolerance)) return { pen, finish: points.length > 1 };
  return { pen: { ...pen, path: { points: [...points, shift ? constrain(last, at) : { ...at }], closed: false }, pointer: at, dragging: points.length } };
}

// Pointer moves: while pressed the drag sets the out handle and mirrors the in handle (a smooth point); otherwise the rubber band.
export function penMove(pen: Pen, at: Pt, shift: boolean, tolerance: number): Pen {
  if (pen.dragging === null) return { ...pen, pointer: shift ? constrain(pen.path.points.at(-1)!, at) : at };
  const points = [...pen.path.points], { x, y } = points[pen.dragging];
  const out = shift ? constrain({ x, y }, at) : at;
  points[pen.dragging] = near(out, { x, y }, tolerance) ? { x, y } : { x, y, out, in: { x: 2 * x - out.x, y: 2 * y - out.y } };
  return { ...pen, path: { ...pen.path, points }, pointer: at };
}

// Esc / Backspace: drop the last point; null when none is left.
export const penBack = (pen: Pen): Pen | null => pen.path.points.length > 1 ? { ...pen, path: { ...pen.path, points: pen.path.points.slice(0, -1) }, dragging: null } : null;

const round = (value: number) => Math.round(value * 100) / 100;
const px = (value: number) => `${round(value)}px`;
// The finished path as one svg node at `origin` (the parent's canvas position). Fill and stroke are node styles so the
// inspector colours them; the markup carries none. On the page (only frames go there) it is wrapped in a frame its size,
// see-through and unclipped so it reads as the vector alone.
export function penNode(path: Path, origin: Pt, page: boolean): NewNode | null {
  if (path.points.length < 2) return null;
  const { path: local, box } = fit(path, STROKE / 2), width = round(box.width), height = round(box.height);
  const size: Style[] = [['width', px(width)], ['height', px(height)]];
  const vector: NewNode = { type: 'svg', name: 'Vector', svg: `<svg viewBox="0 0 ${width} ${height}" width="100%" height="100%" overflow="visible"><path d="${toD(local)}"/></svg>`,
    styles: [['position', 'absolute'], ['left', page ? '0px' : px(box.x - origin.x)], ['top', page ? '0px' : px(box.y - origin.y)], ...size,
      ['fill', path.closed ? '#D9D9D9' : 'none'], ['stroke', '#000000'], ['stroke-width', `${STROKE}px`]] };
  return page ? { type: 'frame', name: 'Vector', styles: [['left', px(box.x - origin.x)], ['top', px(box.y - origin.y)], ...size, ['background-color', 'transparent'], ['overflow', 'visible']], children: [vector] } : vector;
}

// Screen marks of a path (screen coordinates): the outline, anchor squares, and one point's handles (line + knob).
function Marks({ path, handles, selected, children }: { path: Path; handles: number | null; selected?: number | null; children?: ReactNode }) {
  const at = handles === null ? undefined : path.points[handles];
  return <svg className="pen-marks" aria-hidden>
    <path d={toD(path)} />
    {children}
    {at && [at.in, at.out].map((h, i) => h && <g key={i}><line x1={at.x} y1={at.y} x2={h.x} y2={h.y} /><circle cx={h.x} cy={h.y} r={3} /></g>)}
    {path.points.map((p, i) => <rect key={i} className={i === selected ? 'is-selected' : undefined} x={p.x - 3.5} y={p.y - 3.5} width={7} height={7} />)}
  </svg>;
}

// Pen: the path so far, the rubber band to the pointer and the last point's handles.
export function PenMarks({ pen, camera }: { pen: Pen; camera: Camera }) {
  const s = (p: Pt): Pt => ({ x: camera.x + p.x * camera.zoom, y: camera.y + p.y * camera.zoom });
  const points = pen.path.points.map(p => ({ ...s(p), ...(p.in ? { in: s(p.in) } : {}), ...(p.out ? { out: s(p.out) } : {}) }));
  const last = points.at(-1)!;
  const to = pen.pointer && pen.dragging === null ? s(pen.pointer) : null;
  return <Marks path={{ points, closed: pen.path.closed }} handles={points.length - 1}>{to && <path d={toD({ points: [last, to], closed: false })} />}</Marks>;
}

// Point editing: the selected anchor is filled and shows its handles.
export const PointMarks = ({ path, selected }: { path: Path; selected: number | null }) => <Marks path={path} handles={selected} selected={selected} />;
