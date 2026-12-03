# UI rules for chort's own interface

Dee, 2026-11-15: every element is responsive and has its states (hover, active and so on), and the app stays modular and on one design system so it is quick to adjust, improve and fix.

Every writer packet that touches `src/web/app/` names this file. Screen specs stay in `ui-map.md`; the design laws stay in `PAPER-STATUS.md`.

## Rules

1. **States.** Every interactive element has hover, pressed and keyboard focus; disabled where it can be disabled; selected or open where that applies. States come from shared rules, not per-class copies: one global `:focus-visible` ring in `tokens.css`, one hover step and one pressed step. No size or layout change between states. The cursor stays the default arrow (desktop convention); only resize, grab and crosshair cursors are set.
2. **Motion.** State changes use the motion tokens and nothing else. Reduced motion is honoured. The glyph changes state only through its own swirl transition (`ui/glyph/engine.ts` `set()`): it is never mounted, removed or swapped as a straight cut (Dee, 2026-11-16).
3. **Tokens.** Colour, spacing, radius, type, shadow, motion, z-index and control sizes come from `tokens.css`. A literal in component CSS carries a one-line reason. Document values (the default fill of a new rectangle) are not interface and are exempt.
4. **Shared controls.** Buttons, icon buttons, inputs, segmented controls, tabs, switches, checkboxes, select triggers, swatches, menus, popovers, dialogs and tooltips come from `src/web/app/ui/`. A missing control is added there first, with a gallery entry, then used. Feature files do not style a raw `<button>` or `<input>`; canvas handles are the exception.
5. **Structure.** Components render. Pointer maths and document writes live in `logic.ts` or `state.ts` modules beside them. A file over about 400 lines is split at the next change that touches it.
6. **Resize.** The desktop window is at least 900×600. Under 1280 wide the left panel floats, under 1024 both do, and the Home sidebar becomes the rail. Menus, popovers and dialogs never exceed the window: they cap their height and scroll. A new surface is checked at 1440×900 and 900×600.
7. **Gallery.** A dev page shows every shared control in every state. It is what a review looks at, and where a look is changed first.
8. **Guard.** `tests/ui-system.test.ts` holds ratchets: hard-coded values, raw controls outside `ui/`, and `outline: none` outside `tokens.css` may only go down.

## Where the code stands (Sonnet audit 2026-11-15, counts approximate)

- Pressed state on 4 of about 97 interactive classes; hover on 46; focus ring on 62. `tokens.css:77` removes the outline globally and 79 classes add their own ring; 13 have none (`.menu-row`, `.picker-row`, `.page-row`, `.layer-action`, `.thread` and others).
- No control animates its state change. No motion or z-index tokens. `--container-row` and `--container-control` are unused while `28px` is written 40 times and `32px` 25 times.
- About 280 hard-coded values, nearly all in `editor/Editor.css` and `editor/right/styles/styles.css`.
- 67 raw `<button>` and 21 raw `<input>` outside `ui/`; ten separate text-input recipes; `Segmented` exists but `Layout.tsx` hand-builds ten segment buttons. No shared switch, checkbox, select trigger, swatch or tabs.
- `Canvas.tsx` 1,294 lines with one 1,100-line component; `Paint.tsx` 703; `Layout.tsx` 515.
- Resize holds: screenshots at 1000×700 and 760×600 read by main. Menus have no height cap. In the desktop app the window buttons overlap the editor when the tab bar is hidden.
- No gallery and no guard test yet.

## Order of work

1. **Foundation:** global focus ring, shared hover and pressed steps, motion and z-index tokens, control-size tokens in use, menu height cap and real hover, the gallery page, the guard test.
2. **Controls:** one field family replacing the ten recipes; `Segmented` and tabs adopted; switch, checkbox, select trigger and swatch added; raw buttons migrated.
3. **Literals:** `Editor.css` and `styles.css` moved onto tokens, ratchets lowered.
4. **Structure:** split `Canvas.tsx`, `Paint.tsx` and `Layout.tsx`, after the performance fixes that also change `Canvas.tsx`.

Done 2026-11-15: slice 1. States come from the `.interactive` class in `tokens.css` (a control sets `--hover` / `--pressed` to differ); the gallery is `/#gallery` (`ui/Gallery.tsx`); ratchets in `tests/ui-system.test.ts` stand at 804 hard-coded values, 83 raw controls, 11 `outline: none`. The counts above describe the code before slice 1.

Done 2026-11-15: slice 2a. `ui/controls.tsx` now has `Tabs`, `SearchField`, `TextArea`, `SelectTrigger`, `Checkbox`, `Switch`, `Swatch` and `Segmented row`; text inputs share the `.field` shell (`field-row`, `field-flat`, `field-menu`, `field-area`). Option groups in the inspector use `Segmented row`; multi-press toggle groups stay on `.ins-segs` until a toggle-group control exists. Ratchets: 798 / 67 / 9 (after dots and the Settings port). Left for 2b: Layers/Theme tabs, Theme inputs, the remaining raw buttons.

Done 2026-11-15: slice 2b. `ui/controls.tsx` adds `ToggleGroup` (multi-press: one Tab stop, arrows move without writing, Space/Enter toggles, `pressed` true / false / `'mixed'`), `Tabs plain` (text tabs, now the Layers/Theme tabs), `IconButton stroke`, and the `field-inline` field variant (inline renames and the Theme token inputs); `.ins-segs`, `.section-tab` and the comments `.switch-knob` are gone. A raw `<button>` or `<input>` may stay outside `ui/` only when it is (a) a transparent hit area over a composite card or row (`thread-hit`, `card-open`, `list-open`, `page-button`), (b) a canvas-like handle or drawn glyph (`ins-stop`, `ins-pin`, `ins-align-cell`, `stop-button`, `tab-home`, `rail-agent`), (c) the bare input inside a shared `.field` shell or a picker (NumberField, ColorField, ColourPicker, Css value, Paint alpha), (d) a hidden form submit, or (e) a pattern with no shared control yet: disclosure headers (`token-group`, `ins-group`, `ins-toggle`, `ins-preset-head`), ghost inline inputs that show only a background on hover (`ins-name`, Document token name/value, `ins-css-prop`), list entries (`note-entry`, `ins-preset`, `picker-row`, `ins-containers-row`, `checkpoint-restore`, `ins-crumb`) and the field-styled Paint rows. Group (e) is the next slice. Ratchets: 776 / 46 / 9.

Done 2026-11-15: slice 3. Component CSS now reads its colours, spacing, radii, type, line heights, control sizes and hairline shadows from `tokens.css`; computed styles are unchanged (pixel diff at 1440x900 and 900x600). Added to the Derived block: `--line-width` 1px; `--shadow-line`, `--shadow-line-strong`, `--shadow-divider`, `--shadow-divider-top`, `--shadow-divider-end` (hairlines as inset shadows); `--shadow-segment` (pressed or selected segment highlight); `--shadow-swatch` (swatch edge); `--container-dot` 6, `--container-icon` 16, `--container-tile` 20, `--container-small` 24, `--container-section` 36, `--container-header` 48, `--container-field` 120; `--radius-xs` 4. The hard-coded count is 41, all in thread and pin rules, which this slice did not touch. Every other literal kept has a one-line `/* reason */`: off-scale insets and gaps (2, 6, 7, 9, 10, 14px) waiting on a decision to add them to the scale or move to the nearest step, canvas overlay geometry and whites that must read on any page, dark inks for the light canvas, one-off widths and heights (menus, dialogs, columns, thumbnails), sub-scale type (9, 11px), the hue and checker gradients, and two shadows used twice each (panel overlay, dialog).
