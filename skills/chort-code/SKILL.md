---
name: chort-code
description: Design in a chort Code (Beta) bundle: React 19 + TypeScript + Tailwind v4 + Motion boards and a 3-tier Design System, verified by screenshot and lint.
---

# Work in chort Code (Beta)

The design is the code. Edit `.tsx`/`.css` on disk; chort renders, tracks reuse, captures and lints. Use CLI (`chort code <cmd> --json`) or `profile=code` MCP:

| Job | CLI | MCP |
|---|---|---|
| Boards, system & usage | `boards` | `list_boards` |
| Current selection | - | `get_selection` |
| Screenshot (board or system id) | `capture` | `get_screenshot` |
| Typecheck, lint, responsive & coverage | `check` | `check_board` |
| Anchored comments | `comments` | `list_comments` |
| Resolve | `resolve` | `resolve_comment` |

`init` makes a bundle; `promote <src.chort>` lifts Canvas boards/elements (`.chort-port/<id>/` + seed TSX or pin); `origin <id> --done|--refresh` updates origin; `link <repo>` binds to an app's `src/`. Clear trust errors with `chort code trust <file>`. One writer per bundle. `steps`: `[{hover|click|focus: css}, {key}, {at: ms}]`.

## 3-Tier Design System & Layout

Use 3 tiers + optional domain `group` names:

- **Foundations (`tokens.css`, `motion.ts`):** `@theme` only in `tokens.css` (sole home of raw colours, radii, fonts, shadows, spacing); timings/springs in `motion.ts`.
- **Elements (`ui/` → `system.elements`):** Atomic primitives (`ui/` <= 180 lines, others <= 400: `file-length`), literal-union variants (`tone: "primary" | "quiet"`), all 4 states. Register with `source: "ui/..."` and optional `group`; mount without `min-h-dvh` shells.
- **Components (`components/` → `system.components`):** Multi-element assemblies & chrome shared by 2+ boards (`TopNav`, `AppShell`, `DataTable`, `Modal`). Register with `source`, optional `group`, `widths` (`[1280, 390]`), and `states`.
- **Sections (`sections/`):** Single-page compositions; promote to `System` when reused.
- **Boards (`boards/*.board.tsx`) & `fixtures.ts`:** Screen × viewport × state. Group flows with `group`; link subpages via `parent`, `via`, `links: [{ to, label }]`.

Allowed: React 19, Tailwind v4, `motion/react`, `lucide-react`, unstyled Radix for a11y. Banned unasked: routers, auth, fetch/API clients, global stores, form libs, shadcn dumps, `chort` imports, raw hex/rgb outside `tokens.css`. Keep display copy as literal JSX text (`<h1>Close the month</h1>`) for double-click editing.

## The loop

1. **Inventory first.** Run `boards` (`list_boards`) to inspect boards, `system`, `systemUsage`, `tokens.css`, `motion.ts`, and `origin.seeded` items (read `.chort-port/<portId>/PORT.md` + `screenshot.png`). Reuse what exists; never fork lookalikes. No look given: read `taste.md`.
2. **Foundations first.** Write `tokens.css` and `motion.ts` before JSX. Name files, boards, and groups after the domain (never `Board1`, `Component.tsx`).
3. **Elements, then anchor screen.** Build `ui/` primitives (`system.elements`), explore 2-3 anchor variants, capture, keep winner, delete losers.
4. **Repeating Components before screen 2.** Extract shared chrome into `components/` (`system.components`) with desktop + mobile `widths` and `states`; capture both.
5. **Rule of Two.** When a second board imports from `ui/`, `components/`, or `sections/`, register it in `system`. Keep `unregisteredRepeats` and `unusedItems` clear.
6. **Motion & comments.** Read `motion.md` for animations/`holdReady`. Fix comments (`file:line:col`) or port-pin threads in shared items; resolve with one-line note.
7. **Finish.** Clear `seeded` (`origin <id> --done`), make `check` `ok` true (types, lint, render, heuristic `findings`, `coverage`), capture finals, and report diffs.

## Craft floor

- One primary action per view; one bright moment per board; neutrals + one accent.
- Every interactive control ships hover, active, focus-visible and disabled.
- Hierarchy from size and colour, not nested cards. Fix in place.
- Never say done without a capture you looked at.
