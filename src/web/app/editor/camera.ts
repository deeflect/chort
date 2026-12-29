// The camera of each (file, page), on its own channel: panning and zooming never re-render the editor (useEditor).
// - setCamera stores the value at once, so getCamera() (non-reactive, for handlers) is always current, and schedules
//   one flush per frame. The flush writes the world transform, shifts pan-layers on pure pan without React re-renders,
//   and notifies direct listeners + React subscribers in the same rAF callback.
// - A page's first camera flushes at once, so the opening fit lands before the first paint.
// - useHasCamera() re-renders only when a camera first exists (or the active file/page changes), not on every move.
import { useSyncExternalStore } from 'react';
import { canvas, dots, getUi } from '../store.ts';
import { dotGrid, type Camera } from './logic.ts';

const cameras = new Map<string, Camera>();
const listeners = new Set<() => void>();
const panListeners = new Set<() => void>();
const frameListeners = new Set<(camera: Camera) => void>();
const panLayers = new Map<HTMLElement, Camera>();
let frame = 0;
let settleTimer = 0;
let moving = false;
let committedKey: string | null = null;
let committedZoom = NaN;
let committedCam: Camera | null = null;
let appliedKey: string | null = null;
let appliedCam: Camera | null = null;
let pageFor: (file: string) => string | null = () => null;
let motionSink: ((zoom: number, moving: boolean) => void) | null = null;
let easeId = 0;
let easing: { key: string; to: Camera; frame: number } | null = null;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const subscribePan = (listener: () => void) => { panListeners.add(listener); return () => { panListeners.delete(listener); }; };

export function setPageResolver(fn: (file: string) => string | null): void { pageFor = fn; }
export function setMotionSink(fn: ((zoom: number, moving: boolean) => void) | null): void {
  if (!fn) stopMotion();
  motionSink = fn;
}
export function onCamera(fn: (camera: Camera) => void): () => void {
  frameListeners.add(fn);
  return () => { frameListeners.delete(fn); };
}
export function registerPanLayer(el: HTMLElement, base: Camera): () => void {
  panLayers.set(el, base);
  const current = getAppliedCamera();
  el.style.transform = current && current.zoom === base.zoom && (current.x !== base.x || current.y !== base.y)
    ? `translate(${current.x - base.x}px, ${current.y - base.y}px)`
    : '';
  return () => { panLayers.delete(el); };
}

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

function setMoving(next: boolean, zoom: number): void {
  if (moving === next) return;
  moving = next;
  if ('willChange' in canvas.style) canvas.style.willChange = next ? 'transform' : '';
  motionSink?.(zoom, next);
}

// Writes the active page's camera onto the world element; also called by the canvas on render (mount, file or page switch).
export function applyCamera(): void {
  const key = cameraKey(), camera = getCamera();
  if (easing && easing.key !== key) stopMotion();
  if (!camera) return;
  appliedKey = key;
  appliedCam = camera;
  canvas.style.transform = `translate(${camera.x}px, ${camera.y}px) scale(${camera.zoom})`;
  // The dots layer's own inline styles only: a custom property here would restyle every board node each frame.
  const grid = dotGrid(camera);
  // Pan moves the layer (its 32px overhang covers one gap), so only a zoom repaints the pattern; 32 % gap puts a dot on the layer's screen origin.
  const size = `${grid.gap}px ${grid.gap}px`;
  if (dots.style.backgroundSize !== size) {
    dots.style.backgroundSize = size;
    dots.style.backgroundPosition = `${32 % grid.gap}px ${32 % grid.gap}px`;
  }
  dots.style.transform = `translate(${grid.x}px, ${grid.y}px)`;
}

function commitPanLayers(): void {
  const key = cameraKey(), camera = getCamera();
  committedKey = key;
  committedZoom = camera?.zoom ?? NaN;
  committedCam = camera;
  panListeners.forEach(listener => listener());
}

function flush(forceReact = false): void {
  frame = 0;
  applyCamera();
  const key = cameraKey(), camera = getCamera();
  if (camera) {
    const purePan = !forceReact && key === committedKey && camera.zoom === committedZoom && panLayers.size > 0;
    if (purePan) {
      for (const [el, base] of panLayers) el.style.transform = `translate(${camera.x - base.x}px, ${camera.y - base.y}px)`;
    } else {
      committedKey = key;
      committedZoom = camera.zoom;
      committedCam = camera;
      panListeners.forEach(listener => listener());
    }
    frameListeners.forEach(listener => listener(camera));
  }
  listeners.forEach(listener => listener());
}

export function syncCamera(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  flush(true);
}

function cancelEase(): void {
  if (easing) cancelAnimationFrame(easing.frame);
  easing = null;
}

function clearSettle(): void {
  clearTimeout(settleTimer);
  settleTimer = 0;
}

function stopMotion(): void {
  cancelEase();
  cancelAnimationFrame(frame);
  frame = 0;
  clearSettle();
  setMoving(false, getCamera()?.zoom ?? appliedCam?.zoom ?? 1);
}

function jumpCamera(key: string, camera: Camera): void {
  cameras.set(key, camera);
  if (!moving) motionSink?.(camera.zoom, false);
  stopMotion();
  flush(true);
}

export function setCamera(camera: Camera, keepEase = false): void {
  const key = cameraKey();
  if (!key) return;
  if (!cameras.has(key) || (easing && easing.key !== key)) return jumpCamera(key, camera);
  if (!keepEase) cancelEase();
  cameras.set(key, camera);
  setMoving(true, camera.zoom);
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    settleTimer = 0;
    const current = getCamera();
    setMoving(false, current?.zoom ?? camera.zoom);
    commitPanLayers();
  }, 150) as unknown as number;
  if (!frame) frame = requestAnimationFrame(() => flush(false));
}

export const getAppliedCamera = (): Camera | null => (cameraKey() === appliedKey ? appliedCam : null) ?? getCamera();
export const getPanCamera = (): Camera | null => (cameraKey() === committedKey ? committedCam : null) ?? getCamera();
export const useCamera = () => useSyncExternalStore(subscribe, getCamera);
export const usePanCamera = () => useSyncExternalStore(subscribePan, getPanCamera);
export const useHasCamera = () => useSyncExternalStore(subscribe, () => getCamera() !== null);
export const useZoomPercent = () => useSyncExternalStore(subscribe, () => {
  const camera = getCamera();
  return camera ? Math.round(camera.zoom * 100) : null;
});

// Eases the active camera to `to` (ease-out cubic, geometric zoom) over `ms`; 0 sets it at once. Any other camera write
// (a pan, a zoom) ends the ease, so the person always wins.
export function easeCamera(to: Camera, ms: number): void {
  const from = getCamera(), key = cameraKey();
  if (!key) return stopMotion();
  if (!from || !ms) return jumpCamera(key, to);
  cancelEase();
  clearSettle();
  const id = ++easeId, start = performance.now();
  let last: Camera = from;
  const step = (now: number) => {
    if (!easing || id !== easeId) return;
    if (cameraKey() !== key || getCamera() !== last) return stopMotion();
    const t = Math.min(1, (now - start) / ms), k = 1 - (1 - t) ** 3;
    if (t < 1) {
      const zoom = from.zoom > 0 && to.zoom > 0 ? from.zoom * (to.zoom / from.zoom) ** k : from.zoom + (to.zoom - from.zoom) * k;
      const u = Math.abs(to.zoom - from.zoom) > 1e-6 ? (zoom - from.zoom) / (to.zoom - from.zoom) : k;
      last = { x: from.x + (to.x - from.x) * u, y: from.y + (to.y - from.y) * u, zoom };
    } else {
      last = to;
      easing = null;
    }
    cameras.set(key, last);
    cancelAnimationFrame(frame);
    flush(t >= 1);
    if (id !== easeId) return;
    if (t < 1) {
      if (easing) easing.frame = requestAnimationFrame(step);
    } else {
      setMoving(false, to.zoom);
    }
  };
  easing = { key, to, frame: requestAnimationFrame(step) };
  setMoving(true, from.zoom);
}
