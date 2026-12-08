// The page's one agent. It works in turns: one holder (the first-load build) runs several calls, so only
// one thing moves at a time. For the whole turn the nav glyph is working.
import { useSyncExternalStore } from 'react';

type Who = 'arrival';
type State = { owner: Who | null; block: string | null };
const IDLE: State = { owner: null, block: null };
let state = IDLE;
const subs = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; subs.forEach(fn => fn()); };

export const MIN_TURN = 2500; // a turn never ends sooner, so the working glyph is never a blink
let started = 0, ending = 0;

export const agent = {
  get owner() { return state.owner; },
  take(who: Who, block: string | null) {
    if (state.owner && state.owner !== who) return false;
    clearTimeout(ending);
    if (state.owner !== who) { started = performance.now(); set({ owner: who, block }); }
    else if (state.block !== block) set({ block });
    return true;
  },
  release(who: Who) {
    if (state.owner !== who) return;
    clearTimeout(ending);
    const end = () => { if (state.owner === who) set({ owner: null, block: null }); };
    const wait = started + MIN_TURN - performance.now();
    if (wait > 0) ending = window.setTimeout(end, wait); else end();
  },
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },
};

export const useAgent = () => useSyncExternalStore(agent.subscribe, () => state, () => IDLE);
