import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import './Slider.css';

// The value a slider key asks for: arrows step (Shift: ×10), Home and End go to the ends; null for any other key.
export function sliderKey(event: { key: string; shiftKey: boolean }, value: number, min: number, max: number, step = 1): number | null {
  const delta = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
  if (delta) return Math.min(max, Math.max(min, value + delta * step * (event.shiftKey ? 10 : 1)));
  return event.key === 'Home' ? min : event.key === 'End' ? max : null;
}

// Track and thumb for one number in [min, max]. Drag previews through onPreview and commits once on release; arrow keys step (Shift: ×10)
// and commit each press. Sits in a row beside a number field.
export function Slider({ label, value, min, max, step = 1, onCommit, onPreview, disabled, className = '' }: {
  label: string; value: number; min: number; max: number; step?: number; onCommit: (value: number) => void; onPreview?: (value: number | null) => void; disabled?: boolean; className?: string;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), []);
  // Released but not yet echoed: the thumb holds the committed value until `value` moves off `from`, so it never snaps back meanwhile.
  const [held, setHeld] = useState<{ value: number; from: number } | null>(null);
  const fit = (n: number) => Math.min(max, Math.max(min, Math.round((n - min) / step) * step + min));
  useEffect(() => setHeld(null), [value]);
  const shown = drag ?? (held?.from === value ? held.value : Math.min(max, Math.max(min, value)));
  // The thumb's centre travels between half a thumb in from each end, so the pointer maps over that span.
  const at = (event: { clientX: number; currentTarget: Element }) => {
    const box = event.currentTarget.getBoundingClientRect(), thumb = event.currentTarget.querySelector('.slider-thumb')?.getBoundingClientRect().width ?? 0;
    return fit(min + (max - min) * Math.min(1, Math.max(0, (event.clientX - box.left - thumb / 2) / (box.width - thumb || 1))));
  };
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0 || cancelDrag.current) return;
    const { currentTarget: el, pointerId } = event;
    el.setPointerCapture(pointerId);
    el.focus();
    let last = at(event);
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      last = at({ clientX: e.clientX, currentTarget: el });
      setDrag(last); onPreview?.(last);
    };
    const finish = (e?: PointerEvent) => {
      if (e && e.pointerId !== pointerId) return;
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', finish);
      el.removeEventListener('pointercancel', finish);
      cancelDrag.current = null;
      const commit = e?.type === 'pointerup' && last !== value;
      setDrag(null);
      setHeld(commit ? { value: last, from: value } : null);
      // The adjacent number field keeps the last numeric preview after the canvas preview clears.
      if (!commit && last !== value) onPreview?.(value);
      onPreview?.(null);
      if (commit) onCommit(last);
    };
    cancelDrag.current = finish;
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
    setDrag(last); onPreview?.(last);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const to = sliderKey(event, shown, min, max, step);
    if (to === null) return;
    const next = fit(to);
    event.preventDefault(); event.stopPropagation();
    if (next !== value) onCommit(next);
  };
  return <div role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={shown} aria-disabled={disabled || undefined}
    className={`slider interactive ${className}`} style={{ '--at': (shown - min) / (max - min || 1) } as CSSProperties} onPointerDown={down} onKeyDown={key}>
    <span className="slider-track"><span className="slider-fill" /></span>
    <span className="slider-thumb" />
  </div>;
}
