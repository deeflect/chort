import { describe, expect, it, vi } from 'vitest';

const world = { style: { transform: '' } };
let subscribe: (listener: () => void) => () => void = () => () => {};
const dots = { style: { backgroundSize: '', backgroundPosition: '', transform: '' } };
vi.mock('../src/web/app/store.ts', () => ({ canvas: world, dots, getUi: () => ({ active: 'file' }) }));
// Captures the camera channel's subscribe when useCamera() runs; no React render needed.
vi.mock('react', () => ({ useSyncExternalStore: (sub: typeof subscribe, get: () => unknown) => { subscribe = sub; return get(); } }));
const frames: FrameRequestCallback[] = [];
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
vi.stubGlobal('cancelAnimationFrame', () => {});

describe('camera channel', () => {
  it('coalesces the moves of a frame into one notification with the last value', async () => {
    const { getCamera, setCamera, useCamera } = await import('../src/web/app/editor/camera.ts');
    useCamera();
    let notified = 0;
    subscribe(() => notified++);
    // A file's first camera flushes at once.
    setCamera({ x: 0, y: 0, zoom: 1 });
    expect(world.style.transform).toBe('translate(0px, 0px) scale(1)');
    expect([notified, frames.length]).toEqual([1, 0]);

    setCamera({ x: 10, y: 0, zoom: 1 });
    setCamera({ x: 20, y: 5, zoom: 2 });
    // Current before the flush; the transform and subscribers wait for the frame.
    expect(getCamera()).toEqual({ x: 20, y: 5, zoom: 2 });
    expect([notified, frames.length, world.style.transform]).toEqual([1, 1, 'translate(0px, 0px) scale(1)']);
    frames.shift()!(0);
    expect([notified, world.style.transform]).toEqual([2, 'translate(20px, 5px) scale(2)']);
    expect(useCamera()).toEqual({ x: 20, y: 5, zoom: 2 });
    // The dots layer follows in the same flush, through its own inline styles.
    expect(dots.style).toEqual({ backgroundSize: '16px 16px', backgroundPosition: '0px 0px', transform: 'translate(4px, 5px)' });
  });
});

describe('dot grid', () => {
  it('keeps the on-screen gap in [16, 32) by powers of two and a dot on the world origin', async () => {
    const { dotGrid } = await import('../src/web/app/editor/logic.ts');
    for (const zoom of [0.02, 0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8, 64]) {
      const { gap } = dotGrid({ x: 0, y: 0, zoom });
      expect(gap).toBeGreaterThanOrEqual(16);
      expect(gap).toBeLessThan(32);
      expect(Number.isInteger(Math.log2(gap / (16 * zoom)))).toBe(true);
    }
    expect(dotGrid({ x: 0, y: 0, zoom: 1 })).toEqual({ gap: 16, x: 0, y: 0 });
    expect(dotGrid({ x: 0, y: 0, zoom: 0.25 }).gap).toBe(16); // world spacing 64
    expect(dotGrid({ x: 0, y: 0, zoom: 4 }).gap).toBe(16); // world spacing 4
    expect(dotGrid({ x: 0, y: 0, zoom: 1.5 }).gap).toBe(24);
    // Offsets wrap into one gap, negatives included.
    expect(dotGrid({ x: -5, y: 37, zoom: 1 })).toEqual({ gap: 16, x: 11, y: 5 });
  });
});
