import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { easeCamera, getCamera, getTargetCamera, setCamera, setMotionSink, setPageResolver, syncCamera } from '../src/web/app/editor/camera.ts';
import { canvas } from '../src/web/app/store.ts';

vi.mock('../src/web/app/store.ts', () => ({
  canvas: { style: { willChange: '' } }, dots: { style: {} }, getUi: () => ({ active: 'file' }),
}));

const start = { x: 0, y: 0, zoom: 1 };
const first = { x: 120, y: 0, zoom: 2 };
const latest = { x: 420, y: 0, zoom: 3 };
const frames: FrameRequestCallback[] = [];
const cancel = vi.fn();
const motion = vi.fn();

beforeEach(({ task }) => {
  frames.length = 0;
  cancel.mockClear();
  motion.mockClear();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  vi.stubGlobal('cancelAnimationFrame', cancel);
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'] });
  setPageResolver(() => task.name);
  setCamera(start);
  setMotionSink(motion);
});

afterEach(() => {
  setMotionSink(null);
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('only lets the newest fit move the camera, until a manual pan or zoom', () => {
  easeCamera(first, 90);
  easeCamera(latest, 90);

  // Deliver even the cancelled frame to simulate a callback already dequeued.
  frames[0](30);
  expect(getCamera()).toBe(start);
  expect(getTargetCamera()).toBe(latest);
  expect(cancel).toHaveBeenCalledWith(1);
  frames[1](60);
  frames[2](90);
  expect(getCamera()).toBe(latest);
  expect(canvas.style.transform).toBe('translate(420px, 0px) scale(3)');

  easeCamera(first, 90);
  frames[3](30);
  const manual = { x: 50, y: 12, zoom: 1.5 };
  setCamera(manual);
  expect(cancel).toHaveBeenCalledWith(5);
  frames[4](90);
  frames[5](90);
  expect(getCamera()).toBe(manual);
  expect(getTargetCamera()).toBe(manual);
  expect(canvas.style.transform).toBe('translate(50px, 12px) scale(1.5)');
});

it('stops an active fit on detach, even if its next frame was already dequeued', () => {
  easeCamera(first, 90);
  frames[0](30);
  const stopped = getCamera();
  setMotionSink(null);
  frames[1](90);
  expect(getCamera()).toBe(stopped);
  expect(getTargetCamera()).toBe(stopped);
  expect(cancel).toHaveBeenCalledWith(2);
  expect(canvas.style.willChange).toBe('');
  expect(motion).toHaveBeenLastCalledWith(stopped!.zoom, false);
});

it('cancels a pending manual flush and settle timer on detach', () => {
  setCamera(first);
  setMotionSink(null);
  expect(cancel).toHaveBeenCalledWith(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(canvas.style.willChange).toBe('');
});

it.each(['instant fit', 'first camera on another page'])('settles an interrupted fit on %s', (action) => {
  easeCamera(first, 90);
  frames[0](30);
  expect(canvas.style.willChange).toBe('transform');
  if (action === 'instant fit') easeCamera(latest, 0);
  else {
    setPageResolver(() => 'new page');
    setCamera(latest);
  }
  expect(cancel).toHaveBeenCalledWith(2);
  expect(canvas.style.willChange).toBe('');
  expect(motion).toHaveBeenLastCalledWith(latest.zoom, false);
  expect(vi.getTimerCount()).toBe(0);
  frames[1](90);
  expect(getCamera()).toBe(latest);
  expect(getTargetCamera()).toBe(latest);
});

it.each(['page sync', 'next frame'])('ends motion when %s detects a page switch', (action) => {
  easeCamera(first, 90);
  frames[0](30);
  setPageResolver(() => 'empty page');
  if (action === 'page sync') syncCamera();
  else frames[1](90);
  expect(canvas.style.willChange).toBe('');
  expect(motion).toHaveBeenLastCalledWith(expect.any(Number), false);
  expect(getCamera()).toBeNull();
});

it('keeps moving past the previous manual settle deadline until the fit ends', () => {
  setCamera(first);
  frames[0](0);
  easeCamera(latest, 300);
  frames[1](100);
  vi.advanceTimersByTime(160);
  expect(canvas.style.willChange).toBe('transform');
  expect(motion).toHaveBeenLastCalledWith(first.zoom, true);
  frames[2](300);
  expect(motion).toHaveBeenLastCalledWith(latest.zoom, false);
  expect(canvas.style.willChange).toBe('');
});
