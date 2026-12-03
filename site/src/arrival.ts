// Arrival. First visit (no localStorage flag): firstLoad() builds the page as a board. Later visits: the loader glyph sits big
// in the middle, glides into the nav slot, swirls into the nav's state, then the whole page fades in at once.
// Only under html.arrive (set in index.html when motion is allowed); without it, on a load scrolled down or with a hash, the page is already finished.
import { useSyncExternalStore } from 'react';
import type { GlyphState } from '../../src/web/app/ui/glyph/Glyph.tsx';
import { agent, startMischief } from './agent.ts';
import { firstLoad } from './firstLoad.ts';

const SEEN = 'chort-seen';
const SWIRL = 650; // the engine's state change: 0.2 s into the ball, 0.42 s out
const seen = () => { try { return localStorage.getItem(SEEN) === '1'; } catch { return false; } };
const remember = () => { try { localStorage.setItem(SEEN, '1'); } catch { /* no storage: every visit is a first one */ } };

// The loader glyph's state: working while it travels, then it follows the nav glyph, so the hand-over is not a cut.
let landed = false;
const loaderState = (): GlyphState => !landed || agent.owner ? 'working' : 'idle';
const subs = new Set<() => void>();
export const useLoader = () => useSyncExternalStore(fn => { subs.add(fn); const off = agent.subscribe(fn); return () => { subs.delete(fn); off(); }; }, loaderState, () => 'working' as GlyphState);

export function startArrival() {
  const root = document.documentElement;
  root.classList.add('live');
  const el = document.querySelector<HTMLElement>('.loader');
  if (!root.classList.contains('arrive') || scrollY > 0 || location.hash) {
    if (root.classList.contains('arrive')) { // reloaded mid-page: the pill starts as a circle around its glyph until the scroll check has drawn it, then unrolls
      root.classList.add('regrow');
      setTimeout(() => root.classList.remove('regrow'), 200);
    }
    root.classList.remove('arrive'); el?.remove(); remember(); startMischief(); return;
  }
  const first = !seen();
  remember();
  if (first) { root.classList.add('settled'); el?.remove(); firstLoad(); return; }

  const slot = document.querySelector<HTMLElement>('.nav-glyph');
  const settle = () => {
    if (root.classList.contains('settled')) return;
    root.classList.add('settled');
    setTimeout(() => el?.remove(), 400); // the loader covers the nav glyph until the page has faded in
    document.querySelectorAll('[data-land]').forEach(node => node.classList.add('is-landed'));
    startMischief();
  };
  const land = () => {
    if (landed) return;
    landed = true;
    subs.forEach(fn => fn());
    setTimeout(settle, SWIRL);
  };
  if (!el || !slot) { settle(); return; }
  const to = slot.getBoundingClientRect();
  el.style.left = `${to.left}px`;
  el.style.top = `${to.top}px`;
  el.style.translate = `${innerWidth / 2 - to.left - to.width / 2}px ${innerHeight / 2 - to.top - to.height / 2}px`;
  el.style.scale = '2';
  setTimeout(() => {
    el.classList.add('is-moving');
    el.style.translate = '0 0';
    el.style.scale = '1';
  }, 500);
  el.addEventListener('transitionend', land, { once: true });
  setTimeout(land, 1400); // in case no transition ends (tab in the background)
}
