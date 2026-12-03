// The camera of each (file, page), on its own channel: panning and zooming never re-render the editor (useEditor).
// - setCamera stores the value at once, so getCamera() (non-reactive, for handlers) is always current, and schedules
//   one flush per frame. The flush writes the world transform and notifies useCamera() subscribers in the same rAF
//   callback, so React commits the screen-space marks before that frame paints.
// - A page's first camera flushes at once, so the opening fit lands before the first paint.
// - useHasCamera() re-renders only when a camera first exists (or the active file/page changes), not on every move.
import { useSyncExternalStore } from 'react';
import { canvas, dots, getUi } from '../store.ts';
import { dotGrid, type Camera } from './logic.ts';

const cameras = new Map<string, Camera>();
const listeners = new Set<() => void>();
let frame = 0;
let pageFor: (file: string) => string | null = () => null;
let easing: { key: string; to: Camera } | null = null;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export function setPageResolver(fn: (file: string) => string | null): void { pageFor = fn; }

function cameraKey(): string | null {
  const file = getUi().active;
  if (!file) return null;
  const page = pageFor(file);
  return page ? `${file}\0${page}` : file;
}

export function getCamera(): Camera | null {
  const key = cameraKey();
  return (key && cameras.get(key)) || null;
}

export function getTargetCamera(): Camera | null {
  const key = cameraKey();
  return key && easing?.key === key ? easing.to : getCamera();
}

// Writes the active page's camera onto the world element; also called by the canvas on render (mount, file or page switch).
export function applyCamera(): void {
  const camera = getCamera();
  if (!camera) return;
  canvas.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  // The dots layer's own inline styles only: a custom property here would restyle every board node each frame.
  const grid = dotGrid(camera);
  // Pan moves the layer (its 32px overhang covers one gap), so only a zoom repaints the pattern; 32 % gap puts a dot on the layer's screen origin.
  dots.style.backgroundSize = `${grid.gap}px ${grid.gap}px`;
  dots.style.backgroundPosition = `${32 % grid.gap}px ${32 % grid.gap}px`;
  dots.style.transform = `translate(${grid.x}px, ${grid.y}px)`;
}

function flush(): void {
  frame = 0;
  applyCamera();
  listeners.forEach(listener => listener());
}

export function syncCamera(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  applyCamera();
  listeners.forEach(listener => listener());
}

export function setCamera(camera: Camera, keepEase = false): void {
  const key = cameraKey();
  if (!key) return;
  if (!keepEase) easing = null;
  const first = !cameras.has(key);
  cameras.set(key, camera);
  if (first) { cancelAnimationFrame(frame); flush(); }
  else if (!frame) frame = requestAnimationFrame(flush);
}

export const useCamera = () => useSyncExternalStore(subscribe, getCamera);
export const useHasCamera = () => useSyncExternalStore(subscribe, () => getCamera() !== null);

// Eases the active camera to `to` (ease-out cubic) over `ms`; 0 sets it at once. Any other camera write (a pan, a zoom)
// ends the ease, so the person always wins.
export function easeCamera(to: Camera, ms: number): void {
  const from = getCamera(), key = cameraKey();
  if (!key || !from || !ms) { setCamera(to); return; }
  const start = performance.now();
  let last: Camera = from;
  easing = { key, to };
  const step = (now: number) => {
    if (cameraKey() !== key || getCamera() !== last) { if (easing?.key === key) easing = null; return; }
    const t = Math.min(1, (now - start) / ms), k = 1 - (1 - t) ** 3;
    last = t < 1 ? { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, zoom: from.zoom + (to.zoom - from.zoom) * k } : to;
    setCamera(last, t < 1);
    if (t < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
