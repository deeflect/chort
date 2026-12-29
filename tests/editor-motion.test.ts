import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Doc, Node } from '../src/shared/types.ts';
import { MAX_MOTION_SECONDS } from '../src/shared/motion.ts';

const renderer = { setMotion: vi.fn(), element: vi.fn(() => ({})) };
const client = { mirror: { file: 'a.chort', renderer }, documents: new Map<string, { doc: Doc; rev: number }>() };
vi.mock('../src/web/app/store.ts', () => ({ client }));
const chipProps = vi.fn();
vi.mock('../src/web/app/ui/Chip.tsx', () => ({ Chip: (props: Record<string, unknown>) => { chipProps(props); return null; } }));
const frames: FrameRequestCallback[] = [];
vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
vi.stubGlobal('cancelAnimationFrame', () => { frames.length = 0; });

const { clampMotionTime, isMotionPlaying, MotionPlay, motionPlayShown, playMotion, stopMotion } = await import('../src/web/app/editor/Motion.tsx');

const board = (motion?: Node['motion']) => ({ nodes: { b: { id: 'b', type: 'frame', name: 'b', parent: 'page', order: 'a', styles: [], ...motion ? { motion } : {} } } }) as unknown as Doc;
const step = (now: number) => frames.splice(0).forEach(frame => frame(now));

describe('editor motion', () => {
  beforeEach(() => {
    stopMotion();
    renderer.setMotion.mockClear();
    client.mirror.file = 'a.chort';
    client.documents.clear();
    client.documents.set('a.chort', { doc: board([{ effect: 'fade', start: 0, duration: 2, ease: 'out' }]), rev: 1 });
  });

  it('keeps start + duration within the cap for sub-hundredth times', () => {
    for (const other of [0.123, 59.874, 0.001, 30.005]) {
      const cap = clampMotionTime(999, 0, MAX_MOTION_SECONDS - other);
      expect(cap + other).toBeLessThanOrEqual(MAX_MOTION_SECONDS + 1e-9);
      expect(cap).toBe(Math.round(cap * 100) / 100);
    }
    expect(clampMotionTime(0.123, 0, 60)).toBe(0.12);
    expect(clampMotionTime(-1, 0.1, 60)).toBe(0.1);
    expect(clampMotionTime(60, 0, 60)).toBe(60);
  });

  it('stops by itself when the motion is cleared mid-play', () => {
    playMotion('b');
    step(1000);
    step(1500);
    expect(isMotionPlaying()).toBe(true);
    expect(renderer.setMotion).toHaveBeenLastCalledWith(0.5, 'b');
    client.documents.set('a.chort', { doc: board(), rev: 2 });
    step(1600);
    expect(isMotionPlaying()).toBe(false);
    expect(frames).toHaveLength(0);
    expect(renderer.setMotion).toHaveBeenLastCalledWith(null);
  });

  it('stops at a shortened length', () => {
    playMotion('b');
    step(1000);
    client.documents.set('a.chort', { doc: board([{ effect: 'fade', start: 0, duration: 0.3, ease: 'out' }]), rev: 2 });
    step(1500);
    expect(isMotionPlaying()).toBe(false);
  });

  it('leaves another open file alone when it stops', () => {
    playMotion('b');
    step(1000);
    client.mirror.file = 'b.chort';
    stopMotion();
    expect(isMotionPlaying()).toBe(false);
    expect(renderer.setMotion).not.toHaveBeenCalledWith(null);
  });

  it('shows play only with label room, unless that board is playing', () => {
    expect(motionPlayShown(200, false, false)).toBe(true);
    expect(motionPlayShown(200, true, false)).toBe(false);
    expect(motionPlayShown(63, false, false)).toBe(false);
    expect(motionPlayShown(10, true, true)).toBe(true);
  });

  it('positions the play chip with standalone translate so :active scale does not jump', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createElement } = await import('react');
    chipProps.mockClear();
    const doc = board([{ effect: 'fade', start: 0, duration: 0.5, ease: 'out' }]);
    client.documents.set('a.chort', { doc, rev: 1 });
    renderToStaticMarkup(createElement(MotionPlay, { doc, id: 'b', rect: { x: 800, y: 120, width: 400 }, covered: false }));
    const style = (chipProps.mock.calls[0]?.[0] as { style?: Record<string, unknown> })?.style;
    expect(style?.translate).toBe('calc(1200px - 100%) 94px');
    expect(style?.transform).toBeUndefined();
  });

  it('does not leak playing state across files with colliding board IDs and shares one boardMotionLengths pass per rev', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createElement } = await import('react');
    const motionMod = await import('../src/shared/motion.ts');

    const multiBoardDoc = {
      nodes: {
        b: { id: 'b', type: 'frame', name: 'Board B', parent: 'p1', order: 'a0', styles: [], motion: [{ effect: 'fade', start: 0, duration: 2, ease: 'out' }] },
        c: { id: 'c', type: 'frame', name: 'Board C', parent: 'p1', order: 'a1', styles: [], motion: [{ effect: 'rise', start: 0, duration: 1.5, ease: 'out' }] },
      },
    } as unknown as Doc;

    // Start playing board 'b' in a.chort, then switch active mirror file to b.chort which also has a board 'b'.
    playMotion('b');
    step(1000);
    step(1400);
    client.mirror.file = 'b.chort';
    client.documents.set('b.chort', { doc: multiBoardDoc, rev: 7 });

    const spy = vi.spyOn(motionMod, 'boardMotionLengths');
    chipProps.mockClear();
    try {
      renderToStaticMarkup(createElement('div', null,
        createElement(MotionPlay, { doc: multiBoardDoc, id: 'b', rect: { x: 0, y: 40, width: 300 }, covered: false }),
        createElement(MotionPlay, { doc: multiBoardDoc, id: 'c', rect: { x: 400, y: 40, width: 300 }, covered: false }),
      ));
      // b.chort's board 'b' must render idle ("Play motion, 2.0 s"), not a.chort's active playback ("Stop motion" / "0.4 s").
      const firstChip = chipProps.mock.calls[0]?.[0] as { 'aria-label'?: string; children?: string };
      const secondChip = chipProps.mock.calls[1]?.[0] as { 'aria-label'?: string; children?: string };
      expect(firstChip['aria-label']).toBe('Play motion, 2.0 s');
      expect(firstChip.children).toBe('2.0 s');
      expect(secondChip['aria-label']).toBe('Play motion, 1.5 s');
      // Both boards on rev 7 shared a single boardMotionLengths(doc) pass.
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });
});
