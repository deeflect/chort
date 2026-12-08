// Arrival. First visit (no localStorage flag): firstLoad() builds the page as a board. Every later visit shows the finished page at once.
// Only under html.arrive (set in index.astro on a first visit when motion is allowed); without it, on a load scrolled down or with a hash, the page is already finished.
import { firstLoad } from './firstLoad.ts';

export function startArrival() {
  const root = document.documentElement;
  root.classList.add('live');
  document.querySelector('.loader')?.remove();
  try { localStorage.setItem('chort-seen', '1'); } catch { /* no storage: every visit is a first one */ }
  if (!root.classList.contains('arrive')) return;
  if (scrollY > 0 || location.hash) { root.classList.remove('arrive'); return; }
  root.classList.add('settled');
  firstLoad();
}
