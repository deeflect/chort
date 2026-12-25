import { useLayoutEffect, useRef, type RefObject } from 'react';

// Mode changes (Review / Edit, Canvas / Interact) move chrome instead of cutting it. Measured only while `key` changes: the
// render that sees a new key reads the old layout (React has not touched the DOM yet), the layout effect reads the new one,
// and the difference plays on the compositor (translate, opacity) plus one small width ease, before the first new frame paints.
// A reversal mid-motion starts from where things are on screen. Reduced motion keeps the fades and drops travel and size.
type Box = { x: number; y: number; width: number; height: number };
type Item = Box & { opacity: number };
type Snapshot = { box: Box; items: Map<Element, Item>; fading: Item[] };

const ID = 'mode-motion', CLIP = 'mode-motion-clip';
// Removed children still fading out where they were: frozen, inert DOM that React no longer owns.
const ghosts = new WeakSet<Element>();
const rel = (r: Box, to: Box): Box => ({ x: r.x - to.x, y: r.y - to.y, width: r.width, height: r.height });
const opacity = (el: Element) => +getComputedStyle(el).opacity;
const snapshot = (el: HTMLElement): Snapshot => {
  const box = el.getBoundingClientRect(), children = [...el.children];
  return {
    box,
    items: new Map(children.filter(child => !ghosts.has(child)).map(child => [child, { ...rel(child.getBoundingClientRect(), box), opacity: opacity(child) }])),
    fading: children.filter(child => ghosts.has(child)).map(child => ({ ...rel(child.getBoundingClientRect(), box), opacity: opacity(child) })),
  };
};
const stop = (el: Element, id = ID) => el.getAnimations().forEach(animation => { if (animation.id === id) animation.cancel(); });
const run = (el: Element, frames: Keyframe[], timing: KeyframeAnimationOptions, id = ID) => el.animate(frames, { ...timing, id });
// How far a box (in a box `width` wide) travels to be fully past that box's nearer side edge.
const away = (b: Box, width: number) => b.x + b.width / 2 < width / 2 ? -(b.x + b.width) : width - b.x;
const same = (a: Box, b: Box) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1 && Math.abs(a.width - b.width) < 1 && Math.abs(a.height - b.height) < 1;

const token = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
// A duration token in milliseconds. The built stylesheet writes 300ms as .3s, so a bare parseFloat is a thousand times too short there.
export function durationMs(name: string): number {
  const value = token(name);
  return (parseFloat(value) || 0) * (value.endsWith('ms') ? 1 : 1000);
}
const motionTiming = (duration = '--duration-base'): KeyframeAnimationOptions => ({ duration: durationMs(duration), easing: token('--ease') || 'ease-out' });
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// Children of `ref` that stay slide from their old place (move), a new child fades in, and one that takes the place of a removed
// child of the same height grows from that child's width and line while its contents fade in (file chip to pages pill). With `leave`,
// a detached child animates out inert and hidden from assistive tech, then disappears at the end or the next change. A child that comes back over one still fading picks up from its opacity.
// size: the box itself eases from its old width, clipped while it does, so a rail that gains or loses tools never jumps.
// slide: children matching it (side panels, their open pills) come in from and leave toward the box's nearer side edge at
// full opacity instead of fading; one coming back over its leaving copy starts where that copy is painted. A clipping
// element matching `unclip` in a child that stays (the canvas beside a panel) paints up to the incoming panel's moving edge,
// so nothing under the panel's new place is cut before the panel covers it.
type MotionOptions = { size?: boolean; move?: boolean; leave?: boolean | string; slide?: string; unclip?: string };
export function useModeMotion(ref: RefObject<HTMLElement | null>, key: unknown, { size = false, move = true, leave = false, slide, unclip }: MotionOptions = {}) {
  const seen = useRef(key), before = useRef<Snapshot | null>(null);
  if (seen.current !== key) {
    seen.current = key;
    before.current = ref.current ? snapshot(ref.current) : null;
  }
  useLayoutEffect(() => {
    const el = ref.current, was = before.current;
    before.current = null;
    if (!el || !was) return;
    stop(el);
    for (const child of [...el.children]) {
      stop(child);
      if (unclip) [child, ...child.querySelectorAll(unclip)].forEach(target => stop(target, CLIP));
      // The cancel event arrives later. A quick reversal must expose only the returning controls immediately.
      if (ghosts.has(child)) child.remove();
    }
    const now = snapshot(el), timing = motionTiming(), still = reducedMotion();
    if (!timing.duration) return;
    const grow = (target: Element, from: number, to: number) => {
      if (Math.abs(from - to) >= 0.5) run(target, [{ width: `${from}px`, overflow: 'clip' }, { width: `${to}px`, overflow: 'clip' }], timing);
    };
    if (size && !still) grow(el, was.box.width, now.box.width);
    // Old places in the new box's coordinates, so a ghost stays put on screen while the box itself docks or widens.
    const shift = (box: Item) => ({ ...box, x: box.x + was.box.x - now.box.x, y: box.y + was.box.y - now.box.y });
    // `out` is where it was in the old box, for the side it leaves toward.
    const gone = [...was.items].filter(([child]) => !el.contains(child)).map(([child, box]) => ({ child, box: shift(box), out: away(box, was.box.width) }));
    const fading = was.fading.map(shift);
    const sliding = (child: Element) => !still && !!slide && child.matches(slide);
    const entered: { box: Box; from: number }[] = [];
    for (const [child, box] of now.items) {
      const old = was.items.get(child);
      if (old) {
        const dx = old.x - box.x, dy = old.y - box.y;
        if (move && !still && (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5)) run(child, [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], timing);
        continue;
      }
      const at = gone.findIndex(({ box: old }) => Math.abs(old.height - box.height) < 1 && old.x < box.x + box.width && box.x < old.x + old.width && old.y < box.y + box.height && box.y < old.y + old.height);
      if (at >= 0 && !still) {
        const [{ box: old }] = gone.splice(at, 1);
        grow(child, old.width, box.width);
        // However the box is anchored (left, centre, right), its contents hold where they land while its edges grow to them.
        const hold = now.box.x + box.x - child.getBoundingClientRect().x;
        if (Math.abs(old.y - box.y) >= 0.5) run(child, [{ translate: `0 ${old.y - box.y}px` }, { translate: '0 0' }], timing);
        [...child.children].forEach(inner => run(inner, [{ opacity: 0, translate: `${hold}px 0` }, { opacity: 1, translate: '0 0' }], timing));
      } else if (sliding(child)) {
        const side = Math.sign(away(box, now.box.width));
        const ghost = fading.find(g => Math.sign(away(g, now.box.width)) === side && Math.abs(g.width - box.width) < 1 && Math.abs(g.height - box.height) < 1 && Math.abs(g.y - box.y) < 1);
        const from = ghost ? ghost.x - box.x : away(box, now.box.width);
        run(child, [{ translate: `${from}px 0` }, { translate: '0 0' }], timing);
        entered.push({ box, from });
      } else run(child, [{ opacity: fading.find(ghost => same(ghost, box))?.opacity ?? 0 }, { opacity: 1 }], timing);
    }
    // Each clipping element starts painting from where an incoming panel beside it starts, and its edge rides the panel's.
    if (unclip) for (const [child] of now.items) if (was.items.has(child)) {
      for (const target of [child, ...child.querySelectorAll(unclip)].filter(target => target.matches(unclip))) {
        const r = rel(target.getBoundingClientRect(), now.box);
        let left = 0, right = 0;
        for (const { box, from } of entered) {
          if (Math.abs(box.x + box.width - r.x) < 1) left = Math.max(left, -from);
          if (Math.abs(box.x - r.x - r.width) < 1) right = Math.max(right, from);
        }
        if (left || right) run(target, [{ overflow: 'visible', clipPath: `inset(0px ${-right}px 0px ${-left}px)` }, { overflow: 'visible', clipPath: 'inset(0px)' }], timing, CLIP);
      }
    }
    if (leave) for (const { child, box, out } of gone) if (child instanceof HTMLElement) {
      if (typeof leave === 'string' && !child.matches(leave)) continue;
      child.querySelectorAll('iframe').forEach(frame => frame.remove()); // re-attached, a frame would load again
      child.inert = true;
      child.setAttribute('aria-hidden', 'true');
      Object.assign(child.style, { position: 'absolute', left: '0px', top: '0px', width: `${box.width}px`, height: `${box.height}px`, margin: '0', boxSizing: 'border-box', pointerEvents: 'none' });
      el.append(child);
      ghosts.add(child);
      // A detached node lists no animations, so a slide still running on it (a reversal) is only stoppable once re-attached.
      stop(child);
      [...child.children].forEach(inner => stop(inner));
      // Pinned to its old place in whatever box it now sits in (the parent, or a positioned ancestor).
      const r = child.getBoundingClientRect();
      child.style.left = `${now.box.x + box.x - r.x}px`;
      child.style.top = `${now.box.y + box.y - r.y}px`;
      const fade = sliding(child)
        ? run(child, [{ translate: '0 0', opacity: box.opacity }, { translate: `${out}px 0`, opacity: box.opacity }], { ...timing, fill: 'forwards' })
        : run(child, [{ opacity: box.opacity }, { opacity: 0 }], { ...timing, fill: 'forwards' });
      fade.onfinish = fade.oncancel = () => child.remove();
    }
  }, [key]);
}

// A ref for an element React removes at once (a dialog, a notice): an inert copy fades out in its place. The same kind of element
// coming back takes over from the copy. Opacity only, so reduced motion keeps it.
export const leaveFade = (el: HTMLElement | null) => {
  for (const other of el?.parentElement?.children ?? []) if (ghosts.has(other) && other.className === el!.className) other.remove();
  return () => {
    const timing = motionTiming('--duration-fast');
    if (!el?.isConnected || !timing.duration) return;
    const ghost = el.cloneNode(true) as HTMLElement;
    ghost.inert = true;
    ghost.setAttribute('aria-hidden', 'true');
    const canvases = el.querySelectorAll('canvas'); // a cloned canvas is blank
    ghost.querySelectorAll('canvas').forEach((copy, i) => { if (copy.width && copy.height) copy.getContext('2d')?.drawImage(canvases[i], 0, 0); });
    ghost.querySelectorAll('iframe, video, audio, source').forEach(media => { media.removeAttribute('src'); media.removeAttribute('srcdoc'); }); // a copy would load again
    for (const node of [ghost, ...ghost.querySelectorAll<HTMLElement>('*')]) Object.assign(node.style, { transition: 'none', animation: 'none' }); // nor play its entrance again
    ghost.style.pointerEvents = 'none';
    ghosts.add(ghost);
    const from = opacity(el);
    el.after(ghost);
    const fade = run(ghost, [{ opacity: from }, { opacity: 0 }], { ...timing, fill: 'forwards' });
    fade.onfinish = fade.oncancel = () => ghost.remove();
  };
};

// Elements a relayout moves glide from where they were on screen. Call the result once the new layout is in the DOM.
export function glideFrom(root: Element, moved: string, faded: string) {
  const was = new Map([...root.querySelectorAll(moved)].map(el => [el, el.getBoundingClientRect()]));
  return () => {
    const timing = motionTiming();
    if (!timing.duration || reducedMotion()) return;
    for (const [el, old] of was) {
      stop(el);
      const now = el.getBoundingClientRect(), dx = old.x - now.x, dy = old.y - now.y;
      if (Math.abs(dx) >= 0.5 || Math.abs(dy) >= 0.5) run(el, [{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], timing);
    }
    root.querySelectorAll(faded).forEach(el => { stop(el); run(el, [{ opacity: 0 }, {}], timing); });
  };
}

// Eases a value over the base token with the house easing: `step` gets the eased progress (0 to 1) once per frame, ending on 1.
// Reduced motion lands at once. The returned stop ends it where it is; call it on any other write to the same value.
export function tween(step: (progress: number) => void): () => void {
  const timing = motionTiming();
  if (!timing.duration || reducedMotion()) {
    step(1);
    return () => {};
  }
  // A target-less effect is only a clock that applies the token's easing; it paints nothing.
  const clock = new Animation(new KeyframeEffect(null, null, { ...timing, fill: 'forwards' }));
  let frame = 0;
  const tick = () => {
    const done = clock.playState === 'finished';
    step(done ? 1 : (clock.effect!.getComputedTiming().progress ?? 0));
    if (!done) frame = requestAnimationFrame(tick);
  };
  clock.play();
  frame = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(frame);
    clock.cancel();
  };
}

// Keeps what is under `ref` still on screen while a mode change docks or drops the panels around it: shift gets the
// offset to add to the camera (the opposite of how far the box's top-left corner moved).
export function useScreenAnchor(ref: RefObject<HTMLElement | null>, key: unknown, shift: (dx: number, dy: number) => void) {
  const seen = useRef(key), before = useRef<DOMRect | null>(null);
  if (seen.current !== key) {
    seen.current = key;
    before.current = ref.current?.getBoundingClientRect() ?? null;
  }
  useLayoutEffect(() => {
    const was = before.current, now = ref.current?.getBoundingClientRect();
    before.current = null;
    if (was && now && !same(was, now)) shift(was.x - now.x, was.y - now.y);
  }, [key]);
}
