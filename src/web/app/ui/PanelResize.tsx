import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import './PanelResize.css';

export type PanelLayout = {
  leftWidth: number;
  rightWidth: number;
  pagesHeight: number | null;
  flowsHeight: number | null;
};

export const PANEL_BOUNDS = {
  left: { default: 240, min: 180, max: 480 },
  right: { default: 280, min: 240, max: 520 },
  pages: { default: 112, min: 56, max: 640 },
  flows: { default: 112, min: 56, max: 640 },
} as const;

export const DEFAULT_PANEL_LAYOUT: PanelLayout = {
  leftWidth: PANEL_BOUNDS.left.default,
  rightWidth: PANEL_BOUNDS.right.default,
  pagesHeight: null,
  flowsHeight: null,
};

const KEY = 'chort.layout';

export function clampSize(value: number, min: number, max: number): number {
  const high = Math.max(min, max);
  return Math.round(Math.min(high, Math.max(min, value)));
}

function readNumber(value: unknown, min: number, max: number): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? clampSize(value, min, max) : null;
}

export function readPanelLayout(raw: unknown): PanelLayout {
  if (!raw || typeof raw !== 'object') return DEFAULT_PANEL_LAYOUT;
  const r = raw as Record<string, unknown>;
  return {
    leftWidth: readNumber(r.leftWidth, PANEL_BOUNDS.left.min, PANEL_BOUNDS.left.max) ?? DEFAULT_PANEL_LAYOUT.leftWidth,
    rightWidth: readNumber(r.rightWidth, PANEL_BOUNDS.right.min, PANEL_BOUNDS.right.max) ?? DEFAULT_PANEL_LAYOUT.rightWidth,
    pagesHeight: readNumber(r.pagesHeight, PANEL_BOUNDS.pages.min, PANEL_BOUNDS.pages.max),
    flowsHeight: readNumber(r.flowsHeight, PANEL_BOUNDS.flows.min, PANEL_BOUNDS.flows.max),
  };
}

let state: PanelLayout = (() => {
  try {
    return typeof localStorage === 'undefined' ? DEFAULT_PANEL_LAYOUT : readPanelLayout(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_PANEL_LAYOUT;
  }
})();

const listeners = new Set<() => void>();

export function setPanelLayout(patch: Partial<PanelLayout>, persist = true): void {
  state = readPanelLayout({ ...state, ...patch });
  if (persist) {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
  }
  listeners.forEach((fn) => fn());
}

export function persistPanelLayout(): void {
  try { localStorage.setItem(KEY, JSON.stringify(state)); } catch { /* storage unavailable */ }
}

const subscribe = (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; };
export const getPanelLayout = () => state;
export const usePanelLayout = () => useSyncExternalStore(subscribe, getPanelLayout, getPanelLayout);

type HandleProps = {
  axis: 'x' | 'y';
  side: 'start' | 'end' | 'bottom';
  label: string;
  value: number;
  min: number;
  max: number | (() => number);
  onStart?: () => number;
  onChange: (next: number, commit: boolean) => void;
  onReset: () => void;
};

export function ResizeHandle({ axis, side, label, value, min, max, onStart, onChange, onReset }: HandleProps) {
  const [dragging, setDragging] = useState(false);
  const endRef = useRef<(() => void) | null>(null);
  const resolveMax = () => (typeof max === 'function' ? max() : max);

  useEffect(() => () => endRef.current?.(), []);

  function onPointerDown(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    endRef.current?.();
    event.preventDefault();
    event.stopPropagation();
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    const startPos = axis === 'x' ? event.clientX : event.clientY;
    const startVal = onStart ? onStart() : value;
    const cap = resolveMax();
    const sign = side === 'start' ? -1 : 1;
    const bodyClass = axis === 'x' ? 'is-resizing-x' : 'is-resizing-y';
    document.body.classList.add(bodyClass);
    setDragging(true);
    let moved = false;
    let active = true;

    const move = (e: PointerEvent) => {
      const delta = (axis === 'x' ? e.clientX : e.clientY) - startPos;
      if (!moved && Math.abs(delta) < 2) return;
      moved = true;
      onChange(clampSize(startVal + delta * sign, min, cap), false);
    };
    const end = () => {
      if (!active) return;
      active = false;
      if (endRef.current === end) endRef.current = null;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('lostpointercapture', end);
      document.body.classList.remove(bodyClass);
      setDragging(false);
      if (moved) persistPanelLayout();
    };
    endRef.current = end;
    el.addEventListener('pointermove', move);
    el.addEventListener('lostpointercapture', end);
  }

  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 40 : 12;
    const sign = side === 'start' ? -1 : 1;
    if (axis === 'x' && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      const dir = event.key === 'ArrowRight' ? 1 : -1;
      onChange(clampSize((onStart ? onStart() : value) + dir * sign * step, min, resolveMax()), true);
    } else if (axis === 'y' && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      const dir = event.key === 'ArrowDown' ? 1 : -1;
      onChange(clampSize((onStart ? onStart() : value) + dir * step, min, resolveMax()), true);
    } else if (event.key === 'Home' || event.key === 'Enter') {
      event.preventDefault();
      onReset();
    }
  }

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={label}
      aria-valuenow={Math.round(value)}
      aria-valuemin={min}
      aria-valuemax={typeof max === 'number' ? max : undefined}
      title="Drag to resize · Double-click to reset"
      className={`resize-handle is-${side}${dragging ? ' is-dragging' : ''}`}
      onPointerDown={onPointerDown}
      onDoubleClick={(e) => { e.stopPropagation(); onReset(); }}
      onKeyDown={onKeyDown}
    />
  );
}
