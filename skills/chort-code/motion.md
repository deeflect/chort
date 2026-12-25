# Motion: live from the first build

Every effect you write here ships as is, so there is nothing to port later. The target is quiet and exact: nobody notices an animation, they notice the product feels fast and solid. A control that ignores the cursor or a panel that hard-cuts reads as broken; a bounce or glow reads as cheap.

## 1. Tokens in `motion.ts`
```ts
export const ease = {
  out: [0.22, 1, 0.36, 1],      // enters or answers the user
  inOut: [0.65, 0, 0.35, 1],    // moves while staying on screen
} as const;
export const dur = { tap: 0.12, hover: 0.15, pop: 0.18, panel: 0.28, drawer: 0.34 } as const;
export const spring = {
  snappy: { type: "spring", visualDuration: 0.18, bounce: 0 },
  panel: { type: "spring", visualDuration: 0.3, bounce: 0 },
} as const;
```
Mirror the two curves in `tokens.css` so CSS uses the same ones:
```css
@theme { --ease-out: cubic-bezier(0.22,1,0.36,1); --ease-in-out: cubic-bezier(0.65,0,0.35,1); }
```
Micro-interactions 120-200ms, panels and drawers 240-360ms, exits about two thirds of the entrance. Never ease-in, linear only for progress and spinners. `bounce` stays 0 (0.1 at most for a drag release). No inline magic numbers.

## 2. Every control answers the hand
Each interactive primitive in `ui/` ships all four, plus selected/loading where they occur:
- **hover:** one step only: next surface, line 8% to 14%, or text muted to foreground. `transition-colors duration-150 ease-out`. No lift, no scale, no shadow growth. Tailwind v4 `hover:` is already gated to hover-capable pointers.
- **active:** small controls `active:scale-[0.97]`; rows and anything wider than ~240px take one surface step darker instead.
- **focus-visible:** `focus-visible:outline-2 outline-offset-2 outline-ring`, instant, never transitioned. Never `focus:` alone, never `outline-none` without a replacement.
- **disabled:** `disabled:text-muted-foreground disabled:pointer-events-none`, no hover. Say why next to it.
A state change never moves layout: no border width, weight or padding that differs between states. Hit area at least 40px (`check` flags targets under 24px as `cramped-target`). Actions confirm where fired (copy cross-fades to a check, reverts after ~2s). Everything that opens closes by trigger, outside click and Esc.

## 3. GPU only
Animate `transform`, `opacity`, `clip-path`, colours. Never `width`, `height`, `top`, `left`, `margin`, `padding` (`chort code check` flags them). Use `transition-[transform,opacity]` or `transition-colors`, never `transition-all`. One exception: disclosures open with `grid-template-rows: 0fr` to `1fr`. Size changes in Motion use `layout`, which animates by transform.

## 4. Recipes
| Thing | Motion |
|---|---|
| Menu, popover | opacity + scale 0.96 to 1 from the trigger (`transform-origin` there), `dur.pop` in, ~0.12 out |
| Dialog | backdrop fades 0.2; panel fade + scale 0.97 to 1, `dur.panel` |
| Drawer, sheet | slides its own size from its edge, `dur.drawer` in, ~0.22 out |
| Toast | fade + rise 8px, 0.25 in, 0.16 out |
| Tabs, toggle | indicator slides via `layoutId`, `ease.inOut`, 0.2; panels swap without sliding |
| Changing number | `tabular-nums`; tween only the key figure |
| List entrance | stagger 0.04-0.06, max six items, done inside 0.5s, readable from frame one |
Never `scale(0)`. Rise 6-12px at most. Keyboard shortcuts land instantly. Things used a hundred times a day get under 100ms or nothing. Use CSS transitions or Motion `animate` props (interruptible), not keyframes, for state changes.

## 5. Reduced motion
Wrap each board's root in `<MotionConfig reducedMotion="user">`: Motion drops transform and layout travel, keeps opacity and colour. In CSS, put travel behind `motion-safe:` (`motion-safe:active:scale-[0.97]`). Fades still run; nothing autoplays. Never a global `0.01ms` kill.

## 6. Capture, Pause and slow-mo hygiene
Chort captures, Pauses and slows boards (Replay, Pause, 0.25×, 0.1×) by controlling CSS and Web Animations. Keep motion inside what it can control:
- Prefer CSS or Motion: hand `requestAnimationFrame` loops ignore Pause. Where one is needed (a rolling figure, a tween over SVG points), keep it in `motion.ts`, ending on the final value. Never flatten an existing animation to pass `check`.
- Entrances finish on their own into the final layout; content never waits on a timer to appear.
- A board whose first frame isn't final (entrance motion, late fonts, an image decoding) gates its capture:
```ts
declare global { interface Window { __chortHoldReady?: () => () => void } }
const release = window.__chortHoldReady?.(); // no-op outside chort
// ...call release() once the entrance settles (onAnimationComplete) or fonts load
```
Release exactly once; chort bounds the wait, so a missing release only slows capture. Optional chaining keeps the shipped app clean.
- Looping motion only on things that are actually live (a recording dot, a running job), and it must still read correctly when paused.

## 7. Restraint check
For each animation, say what it explains: where a thing came from, where it went, that a press registered, that a value changed. If nobody would miss it, delete it. No bounce, pulse, shimmer (skeletons excepted), glow, parallax or cursor-chasing as decoration.
