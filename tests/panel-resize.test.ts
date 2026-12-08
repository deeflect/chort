import { describe, expect, it, vi } from 'vitest';

const cleanups: Array<() => void> = [];
vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useState: <T,>(initial: T | (() => T)): [T, (next: T) => void] => [
      typeof initial === 'function' ? (initial as () => T)() : initial,
      () => {},
    ],
    useRef: <T,>(initial: T) => ({ current: initial }),
    useEffect: (effect: () => void | (() => void)) => {
      const cleanup = effect();
      if (cleanup) cleanups.push(cleanup);
    },
  };
});

import { clampSize, DEFAULT_PANEL_LAYOUT, PANEL_BOUNDS, readPanelLayout, ResizeHandle } from '../src/web/app/ui/PanelResize.tsx';

describe('panel layout persistence and bounds', () => {
  it('returns defaults for empty or malformed stored values', () => {
    expect(readPanelLayout(null)).toEqual(DEFAULT_PANEL_LAYOUT);
    expect(readPanelLayout('bad')).toEqual(DEFAULT_PANEL_LAYOUT);
    expect(readPanelLayout({ leftWidth: 'wide', rightWidth: NaN, pagesHeight: Infinity, pagesExpanded: 1 })).toEqual(
      DEFAULT_PANEL_LAYOUT,
    );
  });

  it('clamps stored widths and heights into valid bounds', () => {
    expect(
      readPanelLayout({
        leftWidth: 40,
        rightWidth: 999,
        pagesHeight: 20,
        flowsHeight: 9999,
      }),
    ).toEqual({
      leftWidth: PANEL_BOUNDS.left.min,
      rightWidth: PANEL_BOUNDS.right.max,
      pagesHeight: PANEL_BOUNDS.pages.min,
      flowsHeight: PANEL_BOUNDS.flows.max,
    });
  });

  it('clamps dynamic max cleanly even when container is shorter than min', () => {
    expect(clampSize(300, 56, 200)).toBe(200);
    expect(clampSize(10, 56, 40)).toBe(56);
    expect(clampSize(185.6, 180, 480)).toBe(186);
  });

  it('cleans up active drag listeners and body resize class idempotently on unmount', () => {
    const classes = new Set<string>();
    vi.stubGlobal('document', {
      body: {
        classList: {
          add: (cls: string) => { classes.add(cls); },
          remove: (cls: string) => { classes.delete(cls); },
          contains: (cls: string) => classes.has(cls),
        },
      },
    });
    try {
      cleanups.length = 0;
      const listeners = new Map<string, Set<EventListener>>();
      const el = {
        setPointerCapture: vi.fn(),
        addEventListener: (type: string, fn: EventListener) => {
          if (!listeners.has(type)) listeners.set(type, new Set());
          listeners.get(type)!.add(fn);
        },
        removeEventListener: (type: string, fn: EventListener) => {
          listeners.get(type)?.delete(fn);
        },
      };
      const handle = ResizeHandle({
        axis: 'x',
        side: 'end',
        label: 'Resize sidebar',
        value: 240,
        min: 180,
        max: 480,
        onChange: vi.fn(),
        onReset: vi.fn(),
      });
      const props = handle.props as { onPointerDown: (event: unknown) => void };
      props.onPointerDown({
        button: 0,
        pointerId: 1,
        clientX: 240,
        clientY: 0,
        currentTarget: el,
        preventDefault() {},
        stopPropagation() {},
      });

      expect(classes.has('is-resizing-x')).toBe(true);
      expect(listeners.get('pointermove')?.size).toBe(1);
      expect(listeners.get('lostpointercapture')?.size).toBe(1);
      const [lostCapture] = [...listeners.get('lostpointercapture')!];

      while (cleanups.length) cleanups.pop()!();
      expect(classes.has('is-resizing-x')).toBe(false);
      expect(listeners.get('pointermove')?.size).toBe(0);
      expect(listeners.get('lostpointercapture')?.size).toBe(0);

      // Idempotent: a late lostpointercapture after unmount must not touch subsequent body state.
      classes.add('is-resizing-x');
      lostCapture({} as Event);
      expect(classes.has('is-resizing-x')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
