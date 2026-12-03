import { useEffect, useRef, useState, type ReactNode } from 'react';
import engine from './engine.ts';
import { holdStatus, type Held } from './hold.ts';
import './glyph.css';

const G = engine as unknown as { mount(el: HTMLElement, options: { state: string; size: number; fit?: boolean; enter?: boolean }): { set(state: string): void; remove(): void } };

export type GlyphState = 'idle' | 'working' | 'reading' | 'drawing' | 'checking' | 'done' | 'waiting' | 'stopped' | 'error' | 'asleep';

const TONE: Record<GlyphState, string> = {
  idle: 'fg-2', asleep: 'fg-3', done: 'fg', waiting: 'fg', stopped: 'fg', error: 'fg',
  working: 'mark', reading: 'mark', drawing: 'mark', checking: 'mark',
};

// The raw status held by hold.ts; re-renders the caller when a held change comes due. The footer word reads it too.
export function useHeld<T extends string>(raw: T): T {
  const ref = useRef<Held<T> | null>(null);
  const { held, wake } = holdStatus(ref.current, raw, Date.now());
  ref.current = held;
  const [, tick] = useState(0);
  useEffect(() => {
    if (wake === null) return;
    const timer = setTimeout(() => tick(n => n + 1), wake - Date.now() + 20);
    return () => clearTimeout(timer);
  }, [wake]);
  return held.shown;
}

// Every change swirls through the ball (engine.ts). `enter` unrolls it from the ball on mount; `leaving` fades it out
// after the swirl and skips the hold, so the end state shows at once.
export function Glyph({ state, size = 16, label, enter, leaving }: { state: GlyphState; size?: number; label?: string; enter?: boolean; leaving?: boolean }) {
  const host = useRef<HTMLSpanElement>(null);
  const glyph = useRef<{ set(state: string): void; remove(): void } | null>(null);
  const held = useHeld(state), shown = leaving ? state : held;
  useEffect(() => {
    glyph.current = G.mount(host.current!, { state: shown, size, fit: true, enter }); // fit: the drawing fills its slot, as on the boards
    return () => { glyph.current?.remove(); glyph.current = null; };
  }, [size]);
  useEffect(() => { glyph.current?.set(shown); }, [shown]);
  return <span ref={host} className={`glyph glyph-${TONE[shown]}${enter ? ' is-entering' : ''}${leaving ? ' is-leaving' : ''}`} style={{ width: size, height: size }}
    role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

const still = matchMedia('(prefers-reduced-motion: reduce)');
const LEAVE = 950; // the swirl to 'done' (620ms) and the fade after it (300ms), in glyph.css

// A glyph shown only while something runs: it swirls in from the ball, and when `state` goes null it swirls to
// 'done', fades and is removed. Null while gone.
export function useLive(state: GlyphState | null | undefined): { state: GlyphState; leaving: boolean } | null {
  const [gone, setGone] = useState(!state);
  useEffect(() => {
    if (state) { setGone(false); return; }
    const timer = setTimeout(() => setGone(true), still.matches ? 0 : LEAVE);
    return () => clearTimeout(timer);
  }, [!state]);
  if (state) return { state, leaving: false };
  return gone ? null : { state: 'done', leaving: true };
}

// useLive as a component; `fallback` (a file icon, a dot) takes the slot when the glyph is gone.
export function LiveGlyph({ state, size, label, fallback = null }: { state: GlyphState | null | undefined; size?: number; label?: string; fallback?: ReactNode }) {
  const live = useLive(state), had = useRef(false);
  if (live) had.current = true;
  if (live) return <Glyph state={live.state} size={size} label={label} enter leaving={live.leaving} />;
  return fallback ? <span className={`glyph-fallback${had.current ? ' is-entering' : ''}`}>{fallback}</span> : null;
}
