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

  it('shifts registered pan layers directly on pure pan without notifying pan subscribers until zoom or settle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { getAppliedCamera, getPanCamera, registerPanLayer, setCamera, syncCamera, usePanCamera } = await import('../src/web/app/editor/camera.ts');
      usePanCamera();
      let panNotified = 0;
      const unsub = subscribe(() => panNotified++);
      const layer = { style: { transform: '' } } as unknown as HTMLElement;
      setCamera({ x: 0, y: 0, zoom: 1 });
      syncCamera();
      frames.length = 0;
      const unregister = registerPanLayer(layer, { x: 0, y: 0, zoom: 1 });
      panNotified = 0;

      // Pure pan (zoom unchanged): layer shifts directly via GPU transform, zero pan subscriber notifications,
      // and getPanCamera() stays on the committed pan base so mid-pan child re-renders keep exact offsets.
      setCamera({ x: 30, y: -12, zoom: 1 });
      frames.shift()!(0);
      expect(layer.style.transform).toBe('translate(30px, -12px)');
      expect(getPanCamera()).toEqual({ x: 0, y: 0, zoom: 1 });
      expect(getAppliedCamera()).toEqual({ x: 30, y: -12, zoom: 1 });
      expect(panNotified).toBe(0);

      // A mid-pan React re-render re-registers PanFollow with the committed base and must preserve the live pan offset.
      unregister();
      const unregister2 = registerPanLayer(layer, { x: 0, y: 0, zoom: 1 });
      expect(layer.style.transform).toBe('translate(30px, -12px)');

      // Idle settle commits pan layers once.
      vi.advanceTimersByTime(160);
      expect(getPanCamera()).toEqual({ x: 30, y: -12, zoom: 1 });
      expect(panNotified).toBe(1);

      // Zoom change notifies pan subscribers immediately on flush.
      setCamera({ x: 30, y: -12, zoom: 1.5 });
      frames.shift()!(0);
      expect(panNotified).toBe(2);

      unregister2();
      unsub();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('code camera zoom settle', () => {
  it('keeps the board point under the cursor fixed when committing a GPU-scaled zoom to flowLayout', async () => {
    const { settleZoomCamera } = await import('../src/web/app/code/useCamera.ts');
    const { BOARD_HEADER_H, flowLayout } = await import('../src/web/app/code/model.ts');
    const boards = [
      { id: 'a', name: 'A', module: 'a.tsx', export: 'A', viewports: [{ label: 'd', width: 1200, height: 800 }] },
      { id: 'b', name: 'B', module: 'b.tsx', export: 'B', viewports: [{ label: 'd', width: 1200, height: 800 }] },
    ];
    const layout = { boards, resolutions: {}, heights: {}, lanes: false, offsets: {} };
    const drawn = { x: 40, y: 60, scale: 0.5 };
    const curNodes = flowLayout(boards, {}, drawn.scale, {}, { lanes: false, offsets: {} }).nodes;
    const u = 300, v = 200;
    const px = drawn.x + curNodes[0].x + u * drawn.scale;
    const py = drawn.y + curNodes[0].y + BOARD_HEADER_H + v * drawn.scale;
    // Simulate a 2x pinch-zoom (0.5 -> 1.0) around (px, py).
    const k = 1.0 / drawn.scale;
    const visual = { scale: 1.0, x: px - (px - drawn.x) * k, y: py - (py - drawn.y) * k };
    const settled = settleZoomCamera(drawn, visual, { x: px, y: py }, layout);
    const nextNodes = flowLayout(boards, {}, settled.scale, {}, { lanes: false, offsets: {} }).nodes;
    expect(settled.scale).toBe(1.0);
    expect(settled.x + nextNodes[0].x + u * settled.scale).toBeCloseTo(px, 4);
    expect(settled.y + nextNodes[0].y + BOARD_HEADER_H + v * settled.scale).toBeCloseTo(py, 4);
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
