// The page's one agent. It works in turns: one holder (the arrival, the app preview's run, a mischief edit) runs several calls,
// so only one thing moves at a time. For the whole turn the nav glyph is working and the comet runs on `block`;
// each call outlines the piece it touches. Pins listed in `resolved` read as resolved.
import { useSyncExternalStore } from 'react';
import { SWAPS, type PinId, type SwapId } from './mischief.ts';

type Who = 'arrival' | 'preview' | 'mischief';
type State = { owner: Who | null; block: string | null; resolved: PinId[] };
const IDLE: State = { owner: null, block: null, resolved: [] };
let state = IDLE;
const subs = new Set<() => void>();
const set = (next: Partial<State>) => { state = { ...state, ...next }; subs.forEach(fn => fn()); };

export const MIN_TURN = 2500; // a turn never ends sooner, so the comet is never a blink
export const CALL = 240; // how long a call wears its outline; the outline then fades over 150 ms
let started = 0, ending = 0;

export const agent = {
  get owner() { return state.owner; },
  quietUntil: 0, // the preview's last visitor action + 6 s; the agent stays out of the preview until then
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
  call(els: Element[], ms = CALL) {
    els.forEach(el => el.classList.add('is-call'));
    setTimeout(() => els.forEach(el => el.classList.remove('is-call')), ms);
  },
  resolve(pin: PinId) { if (!state.resolved.includes(pin)) set({ resolved: [...state.resolved, pin] }); },
  subscribe(fn: () => void) { subs.add(fn); return () => { subs.delete(fn); }; },
};

export const useAgent = () => useSyncExternalStore(agent.subscribe, () => state, () => IDLE);

// Which swap spot to edit next: one in view and not the last one touched; now and then it puts a swapped one back.
export function pick(spots: { id: SwapId; swapped: boolean }[], last: SwapId | null, random = Math.random): SwapId | null {
  const pool = spots.filter(spot => spot.id !== last);
  if (!pool.length) return null;
  const back = pool.filter(spot => spot.swapped), fresh = pool.filter(spot => !spot.swapped);
  const from = back.length && (!fresh.length || random() < 0.4) ? back : fresh;
  return from[Math.floor(random() * from.length)].id;
}

// A mischief turn, in ms from its start: comet and working glyph, then the outline, the strike, the new words; the comet runs on to the turn's end.
export const EDIT = { outline: 500, strike: 550, swap: 850, unoutline: 1050, done: 1200 };

// After arrival, every 8 to 14 s: one small edit to a word in view. Only while the tab is visible, motion is allowed and nobody else is in a turn.
export function startMischief() {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let last: SwapId | null = null;
  const later = () => setTimeout(edit, 8000 + Math.random() * 6000);
  const usable = (el: HTMLElement) => {
    const box = el.getBoundingClientRect();
    return box.width > 0 && box.top >= 80 && box.bottom <= innerHeight && !el.closest('html.arrive [data-land]:not(.is-landed)') // 80: clear of the sticky nav
      && !(el.closest('.app') && performance.now() < agent.quietUntil)
      && !el.matches(':hover') && !el.parentElement?.matches(':hover') && !el.parentElement?.contains(document.activeElement);
  };
  const edit = () => {
    if (document.hidden || agent.owner) return later();
    const spots = [...document.querySelectorAll<HTMLElement>('[data-swap]')].filter(usable);
    const id = pick(spots.map(el => ({ id: el.dataset.swap as SwapId, swapped: el.classList.contains('is-swapped') })), last);
    const el = spots.find(spot => spot.dataset.swap === id);
    if (!id || !el || !agent.take('mischief', el.closest<HTMLElement>('[data-comet]')?.dataset.comet ?? null)) return later();
    last = id;
    const old = el.querySelector(el.classList.contains('is-swapped') ? '.swap-alt' : ':scope > :first-child')!;
    setTimeout(() => el.classList.add('is-call'), EDIT.outline);
    setTimeout(() => old.classList.add('is-struck'), EDIT.strike);
    setTimeout(() => {
      const swapped = el.classList.toggle('is-swapped');
      document.querySelectorAll(`[data-swap-mirror="${id}"]`).forEach(mirror => mirror.classList.toggle('is-swapped', swapped));
      if (!swapped) return;
      const resolves = (SWAPS[id] as { resolves?: PinId }).resolves;
      if (resolves) agent.resolve(resolves);
    }, EDIT.swap);
    setTimeout(() => el.classList.remove('is-call'), EDIT.unoutline);
    setTimeout(() => { old.classList.remove('is-struck'); agent.release('mischief'); later(); }, EDIT.done);
  };
  later();
}
