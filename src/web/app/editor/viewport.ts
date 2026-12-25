// The canvas viewport's size. When the window or a panel changes it, the camera only pans: the zoom is the person's.
import { useEffect, useRef, type RefObject } from 'react';
import { useScreenAnchor } from '../ui/motion.ts';
import { getCamera, getTargetCamera, setCamera, syncCamera } from './camera.ts';
import { fit, union, type Camera, type Rect } from './logic.ts';

export type Inset = { top: number; right: number; bottom: number; left: number };
type Size = { width: number; height: number };
type Board = Rect & { id: string };

// Boards whose top left corner is in view.
export const inView = (boards: Board[], camera: Camera, size: Size): string[] => boards.filter(board => {
  const x = board.x * camera.zoom + camera.x, y = board.y * camera.zoom + camera.y;
  return x >= 0 && y >= 0 && x < size.width && y < size.height;
}).map(board => board.id);

// The camera after the view goes from one size to another: the centre holds, but an edge of `seen` that was in view stays in
// view. When both edges no longer fit, the top left wins.
export function resizeCamera(camera: Camera, seen: Rect | null, from: Size, to: Size, inset: Inset, shift = { x: (to.width - from.width) / 2, y: (to.height - from.height) / 2 }): Camera {
  const axis = (at: number, start: number, size: number, move: number, was: number, now: number, lead: number, trail: number) => {
    const near = at + start * camera.zoom, length = size * camera.zoom, left = was - near - length;
    const far = left >= 0 ? now - length - Math.min(trail, left) : Infinity;
    return at + Math.max(Math.min(near + move, far), Math.min(lead, near)) - near;
  };
  if (!seen) return { ...camera, x: camera.x + shift.x, y: camera.y + shift.y };
  return { ...camera,
    x: axis(camera.x, seen.x, seen.width, shift.x, from.width, to.width, inset.left, inset.right),
    y: axis(camera.y, seen.y, seen.height, shift.y, from.height, to.height, inset.top, inset.bottom) };
}

// Follows the viewport's size and returns its cached screen rect.
export function useViewport(viewport: RefObject<HTMLDivElement | null>, panels: string, inset: Inset, boards: () => Board[], fitPage: () => void): RefObject<DOMRect | null> {
  const size = useRef<Size>({ width: 0, height: 0 }), screen = useRef<Size>({ width: 0, height: 0 });
  const rect = useRef<DOMRect | null>(null);
  // Where a resize began: every step pans from there, so growing the window back returns the boards to where they were.
  const start = useRef<{ camera: Camera; size: Size; seen: string[]; set: Camera } | null>(null);
  const measured = () => {
    const box = viewport.current!;
    size.current = { width: box.clientWidth, height: box.clientHeight };
    screen.current = { width: innerWidth, height: innerHeight };
    rect.current = box.getBoundingClientRect();
    return size.current;
  };
  const bounds = (ids: string[]) => union(boards().filter(board => ids.includes(board.id)));
  useEffect(() => {
    measured();
    const observer = new ResizeObserver(() => {
      const was = size.current, now = measured(), camera = getCamera();
      if (!camera || now.width === was.width && now.height === was.height) return;
      const from = start.current?.set === camera ? start.current : { camera, size: was, seen: inView(boards(), camera, was) };
      const set = resizeCamera(from.camera, bounds(from.seen), from.size, now, inset);
      start.current = { ...from, set };
      setCamera(set);
    });
    observer.observe(viewport.current!);
    const moved = () => { rect.current = viewport.current!.getBoundingClientRect(); };
    window.addEventListener('resize', moved);
    return () => { observer.disconnect(); window.removeEventListener('resize', moved); };
  }, []);
  useScreenAnchor(viewport, panels, (dx, dy) => {
    const was = size.current, window = screen.current, now = measured(), camera = getCamera();
    if (!camera) return;
    const wider = screen.current.width - window.width, taller = screen.current.height - window.height;
    const all = now.width < was.width ? union(boards()) : null, fitted = fit(all, was, inset), target = getTargetCamera();
    const anchored = { ...camera, x: camera.x + dx, y: camera.y + dy };
    // The window crossed a width that docks or drops a panel: one step covers both.
    if (wider || taller) setCamera(resizeCamera(camera, bounds(inView(boards(), camera, was)), was, now, inset, { x: dx + wider / 2, y: dy + taller / 2 }));
    // Keep close-ups anchored. Only reframe a fitted page when docking would clip it.
    else if (all && target && target.zoom === fitted.zoom && target.x === fitted.x && target.y === fitted.y &&
        (anchored.x + all.x * camera.zoom < inset.left || anchored.x + (all.x + all.width) * camera.zoom > now.width - inset.right)) fitPage();
    else setCamera(anchored);
    syncCamera();
  });
  return rect;
}
