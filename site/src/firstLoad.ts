// The first visit's build, run instead of the loader glide. One replaceable module: arrival.ts only calls firstLoad().
// The whole page is a board on the app's dotted canvas, fitted to the viewport; the agent fills it top to bottom one section per call,
// then one camera move takes the board to scale 1 at the viewport's top-left and the page is simply there. BuildChrome.tsx draws the label, edge, comet and call outlines.
import { useSyncExternalStore } from 'react';
import { agent } from './agent.ts';

export type Item = { key: string; section: number; pass: number; build?: string };
type Rect = { x: number; y: number; w: number; h: number };
export type Build = { on: boolean; phase: 'build' | 'done' | 'zoom'; fit: number; width: number; height: number; outlines: { id: number; rect: Rect; gone: boolean }[] };

// Rows grouped by their data-land value (empty: alone), in page order; inside a section, pass 2 after pass 1.
export function stepOrder(items: Item[]): number[][] {
  const groups = new Map<string, number[]>();
  // A bare `data-land` renders as "true" in React; it means a row of its own, not one shared group.
  items.forEach((item, index) => { const key = item.key && item.key !== 'true' ? item.key : `#${index}`; const group = groups.get(key); if (group) group.push(index); else groups.set(key, [index]); });
  return [...groups.values()].sort((a, b) => { const x = items[a[0]], y = items[b[0]]; return x.section - y.section || x.pass - y.pass || a[0] - b[0]; });
}
// The build's calls: a section's text in one call (data-build splits off a part, the numbers row), then its small graphics one call each.
export const buildOrder = (items: Item[]) =>
  stepOrder(items.map((item, index) => ({ ...item, key: item.pass === 1 ? `s${item.section}:${item.build ?? ''}` : `#${index}` })));

export const SLOW = 1.15; // the build's pace: every duration and gap below and in site.css (--slow) is multiplied by it
const PACE = 170 * SLOW, ART = 110 * SLOW, CONTENT = 80 * SLOW, START = 200 * SLOW; // ms between calls, between graphics, outline to content, before the first call
const DONE = 200 * SLOW, HOLD = 650 * SLOW; // last content to the comet's end, then to the camera move
const LABEL = 40, GUTTER = 24, MOVE = 850; // the label row above the board, the fit's margin, the hand-over's length
const inOut = (t: number) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2; // ease-in-out (cubic)

let state: Build = { on: false, phase: 'build', fit: 1, width: 0, height: 0, outlines: [] };
const subs = new Set<() => void>();
const update = (patch: Partial<Build>) => { state = { ...state, ...patch }; subs.forEach(fn => fn()); };
export const useBuild = () => useSyncExternalStore(fn => (subs.add(fn), () => { subs.delete(fn); }), () => state, () => state);

export function firstLoad() {
  const root = document.documentElement;
  const stage = document.querySelector<HTMLElement>('.stage');
  const els = [...document.querySelectorAll<HTMLElement>('[data-land]')];
  if (!stage) { els.forEach(el => el.classList.add('is-landed')); return; }

  const sections: Element[] = [];
  const sectionOf = (el: HTMLElement) => {
    let node: HTMLElement = el;
    while (node.parentElement && node.parentElement !== stage && node.parentElement.tagName !== 'MAIN') node = node.parentElement;
    if (!sections.includes(node)) sections.push(node);
    return node;
  };
  const items = els.map(el => ({ key: el.dataset.land ?? '', section: sections.indexOf(sectionOf(el)), pass: Number(el.dataset.pass ?? 1), build: el.dataset.build }));
  const steps = buildOrder(items).map(group => group.map(index => els[index]));

  // Every call's box in page px, measured once before the camera moves, so the build never reads layout per frame.
  root.classList.add('building');
  const W = stage.offsetWidth, H = stage.scrollHeight, top = stage.getBoundingClientRect().top;
  const rects = steps.map(group => {
    const boxes = group.map(el => el.getBoundingClientRect()).filter(r => r.width || r.height);
    const y = Math.min(...boxes.map(r => r.top)) - top, x = Math.min(...boxes.map(r => r.left));
    return { x, y, w: Math.max(...boxes.map(r => r.right)) - x, h: Math.max(...boxes.map(r => r.bottom)) - top - y };
  });

  // The camera: one transform for the stage and every build layer, as --cx, --cy (screen px) and --cs on the root; it starts on the whole page.
  const fit = Math.min(1, (innerHeight - LABEL - 2 * GUTTER) / H);
  const from = { x: (innerWidth - W * fit) / 2, y: LABEL + GUTTER + (innerHeight - LABEL - 2 * GUTTER - H * fit) / 2 };
  const camera = (x: number, y: number, s: number) => { root.style.setProperty('--cx', `${x}`); root.style.setProperty('--cy', `${y}`); root.style.setProperty('--cs', `${s}`); };
  const reveal = (h: number) => {
    stage.style.clipPath = `inset(0 0 ${Math.max(0, H - h)}px 0)`;
    update({ height: h });
  };
  let ended = false, frame = 0;
  root.style.setProperty('--slow', `${SLOW}`);
  camera(from.x, from.y, fit);
  reveal(0);
  // Schedule the clip transition on the next animation frame so the initial clip lands without forcing synchronous layout.
  frame = requestAnimationFrame(() => {
    if (!ended) stage.style.transition = 'clip-path calc(150ms * var(--slow)) var(--ease)'; // the edge below moves with the same ease
  });
  update({ on: true, phase: 'build', fit, width: W, outlines: [] });
  agent.take('arrival', null);

  const timers: number[] = [];
  const later = (fn: () => void, ms: number) => { timers.push(window.setTimeout(fn, ms)); };
  let outline = 0;
  const call = (group: HTMLElement[], rect: Rect, last: boolean) => {
    reveal(last ? H : Math.max(state.height, rect.y + rect.h));
    // The last call's outline fades as this one appears; anything older is already gone, so two at most.
    const going = state.outlines.filter(o => !o.gone).map(o => ({ ...o, gone: true }));
    update({ outlines: [...going, { id: ++outline, rect, gone: false }] });
    later(() => update({ outlines: state.outlines.filter(o => !going.some(g => g.id === o.id)) }), 300 * SLOW);
    later(() => group.forEach(el => el.classList.add('is-landed')), CONTENT);
  };
  let t = START;
  steps.forEach((group, index) => {
    later(() => call(group, rects[index], index === steps.length - 1), t);
    t += group.some(el => el.dataset.pass === '2') && steps[index + 1]?.some(el => el.dataset.pass === '2') ? ART : PACE;
  });

  // Hand-over: the comet fades and the label glyph swirls to done, then the camera alone moves to scale 1 with the page's top-left at the viewport's.
  // Nothing fades or unmounts during the move; at its end the transform is the identity, so dropping the wrappers changes no pixel.
  const finish = () => {
    if (ended) return;
    ended = true;
    timers.forEach(clearTimeout);
    cancelAnimationFrame(frame);
    els.forEach(el => el.classList.add('is-landed'));
    stage.style.transition = stage.style.clipPath = '';
    ['--cx', '--cy', '--cs', '--slow'].forEach(name => root.style.removeProperty(name));
    root.classList.remove('building');
    removeEventListener('wheel', skip, true); removeEventListener('touchstart', skip, true); removeEventListener('keydown', skip, true); removeEventListener('pointerdown', skip, true);
    update({ on: false, outlines: [] });
    agent.release('arrival');
  };
  later(() => { update({ phase: 'done', outlines: state.outlines.map(o => ({ ...o, gone: true })) }); agent.release('arrival'); }, t + CONTENT + DONE);
  later(() => {
    update({ phase: 'zoom' });
    stage.style.transition = '';
    let start = 0;
    const step = (now: number) => {
      start ||= now;
      const k = Math.min(1, (now - start) / MOVE), e = inOut(k);
      camera(from.x * (1 - e), from.y * (1 - e), fit + (1 - fit) * e);
      if (k < 1) frame = requestAnimationFrame(step);
      else frame = requestAnimationFrame(finish); // one frame at the identity before the wrappers go
    };
    frame = requestAnimationFrame(step);
    later(finish, MOVE + 400); // in case frames stop (tab in the background)
  }, t + CONTENT + DONE + HOLD);

  // Any wheel, touch, key or press jumps to the finished page; the input itself goes through.
  const skip = (event: Event) => { finish(); if (event instanceof WheelEvent) scrollBy(event.deltaX, event.deltaY); }; // the locked page ate this wheel's scroll
  addEventListener('wheel', skip, { capture: true, passive: true });
  addEventListener('touchstart', skip, { capture: true, passive: true });
  addEventListener('keydown', skip, true);
  addEventListener('pointerdown', skip, true);
}
