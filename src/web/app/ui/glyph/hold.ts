import { useEffect, useRef, useState } from 'react';

// How long a shown status holds: a new status shows no sooner than HOLD after the last change, and 'waiting' only once
// the agent has been waiting WAIT_DELAY, so a burst of calls reads as one status, not a flicker per call.
export const HOLD = 1000, WAIT_DELAY = 2000;

export type Held<T extends string = string> = { shown: T; at: number; raw: T; rawAt: number };

// The status to show at `now` given the raw one, and when to look again (null: nothing pending).
export function holdStatus<T extends string>(prev: Held<T> | null, raw: T, now: number): { held: Held<T>; wake: number | null } {
  if (!prev) return { held: { shown: raw, at: now, raw, rawAt: now }, wake: null };
  const held = raw === prev.raw ? prev : { ...prev, raw, rawAt: now };
  if (raw === held.shown) return { held, wake: null };
  const due = Math.max(held.at + HOLD, raw === 'waiting' ? held.rawAt + WAIT_DELAY : 0);
  if (now >= due) return { held: { ...held, shown: raw, at: now }, wake: null };
  return { held, wake: due };
}

// The raw status held; re-renders the caller when a held change comes due. The footer word reads it too.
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
