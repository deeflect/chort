// Screen-space marks that follow the camera: only this re-renders on pan and zoom, calling the canvas's latest
// render function with the current camera. Renders nothing until the file has a camera.
import type { ReactNode } from 'react';
import { useCamera } from './camera.ts';
import type { Camera } from './logic.ts';

export function Follow({ children }: { children: (camera: Camera) => ReactNode }) {
  const camera = useCamera();
  return camera ? children(camera) : null;
}
