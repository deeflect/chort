// Screen-space marks that follow the camera: Follow re-renders on every move; PanFollow skips React during pure pan
// by shifting its layer with a GPU transform and committing on zoom or settle.
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { getCamera, onCamera, registerPanLayer, useCamera, usePanCamera, useZoomPercent } from './camera.ts';
import type { Camera } from './logic.ts';

export function Follow({ children }: { children: (camera: Camera) => ReactNode }) {
  const camera = useCamera();
  return camera ? children(camera) : null;
}

export function PanFollow({ children }: { children: (camera: Camera) => ReactNode }) {
  const camera = usePanCamera();
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || !camera) return;
    return registerPanLayer(el, camera);
  });
  return camera ? <div ref={layer} className="pan-layer">{children(camera)}</div> : null;
}

export function ZoomFollow({ children }: { children: (percent: number) => ReactNode }) {
  const percent = useZoomPercent();
  return percent !== null ? children(percent) : null;
}

export function PixelGrid({ show }: { show: boolean }) {
  const percent = useZoomPercent();
  const visible = show && percent !== null && percent >= 800;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!visible) return;
    const paint = (camera: Camera | null) => {
      const el = ref.current;
      if (!el || !camera) return;
      const size = `${camera.zoom}px ${camera.zoom}px`;
      if (el.style.backgroundSize !== size) el.style.backgroundSize = size;
      el.style.backgroundPosition = `${camera.x}px ${camera.y}px`;
    };
    paint(getCamera());
    return onCamera(paint);
  }, [visible]);
  return visible ? <div ref={ref} className="pixel-grid" aria-hidden /> : null;
}
