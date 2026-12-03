import { useEffect, useRef, useState, type ComponentType } from 'react';
import type { GlyphState } from '../../src/web/app/ui/glyph/Glyph.tsx';
import idle from '../../design/mark/svg/idle-small.svg?raw';
import working from '../../design/mark/svg/working-small.svg?raw';
import drawing from '../../design/mark/svg/drawing-small.svg?raw';

type Live = ComponentType<{ state: GlyphState; size?: number; label?: string }>;
type Tone = 'mark' | 'on-mark' | 'fg-2';
const path = (svg: string) => /\sd="([^"]+)"/.exec(svg)![1];
// The stills are the small-size drawings, each filling its own 480 board (as the favicon does); the live engine swaps in after.
const BOARD = '0 0 480 480';
const STILL: Partial<Record<GlyphState, { d: string; box: string }>> = {
  idle: { d: path(idle), box: BOARD },
  working: { d: path(working), box: BOARD },
  drawing: { d: path(drawing), box: BOARD },
};
const HOLD = 1000; // a state shows at least this long, so quick turns never stutter the swirl
const busy = (state: GlyphState) => state === 'working' || state === 'drawing' || state === 'reading' || state === 'checking';

// The still glyph is in the HTML (server render, no script); the live glyph replaces it after load in the same box.
// The engine is imported lazily because it reads matchMedia when it loads. State changes go through the engine's own swirl.
export function GlyphMark({ state = 'drawing', size, label, tone }: { state?: GlyphState; size: number; label?: string; tone?: Tone }) {
  const [Live, setLive] = useState<Live | null>(null);
  const [shown, setShown] = useState(state);
  const since = useRef(0);
  useEffect(() => { void import('../../src/web/app/ui/glyph/Glyph.tsx').then(m => setLive(() => m.Glyph)); }, []);
  useEffect(() => {
    if (state === shown) return;
    const wait = setTimeout(() => { since.current = performance.now(); setShown(state); }, Math.max(0, since.current + HOLD - performance.now()));
    return () => clearTimeout(wait);
  }, [state, shown]);
  const still = STILL[shown] ?? STILL.drawing!;
  return <span className={`mark mark-${tone ?? (busy(shown) ? 'mark' : 'fg-2')}`} style={{ width: size, height: size }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
    {Live ? <Live state={shown} size={size} /> : <svg viewBox={still.box} width={size} height={size} fill="currentColor" style={{ overflow: 'visible' }}><path d={still.d} /></svg>}
  </span>;
}
