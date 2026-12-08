---
name: chort-code
description: Design in a chort Code (Beta) bundle: React 19 + TypeScript + Tailwind v4 + Motion boards and a 3-tier Design System, verified by screenshot and lint.
---

# Work in chort Code (Beta)

The design is the code. Edit `.tsx`/`.css` on disk; chort renders boards and system items, tracks reuse, captures them and lints them. Use CLI (`chort code <cmd> --json`) or `profile=code` MCP:

| Job | CLI | MCP |
|---|---|---|
| Boards, system & usage | `boards` | `list_boards` |
| Current selection | - | `get_selection` |
| Screenshot (board or system id) | `capture` | `get_screenshot` |
| Typecheck, lint, responsive & coverage | `check` | `check_board` |
| Anchored comments | `comments` | `list_comments` |
| Resolve | `resolve` | `resolve_comment` |

`init` makes a bundle; `link <repo>` binds boards to an app's `src/`. One writer per bundle at a time.

## 3-Tier Design System & Layout

Every project has different repeating parts (marketing chrome, SaaS shells/tables/filters, commerce drawers). Use 3 tiers + optional domain `group` names:

- **Foundations (`tokens.css`, `motion.ts`):** `@theme` only in `tokens.css` (sole home of raw colours, radii, fonts, shadows, spacing); named timings/springs in `motion.ts`.
- **Elements (`ui/` → `system.elements`):** Atomic primitives (<= 180 LOC), literal-union variants (`tone: "primary" | "quiet"`), all 4 states. Register with `source: "ui/..."` and optional `group`; mount without `min-h-dvh` shells.
- **Components (`components/` → `system.components`):** Repeating multi-element assemblies & chrome shared by 2+ boards (`TopNav`, `AppShell`, `Sidebar`, `SiteFooter`, `FilterBar`, `DataTable`, `Modal`). Register with `source`, optional `group`, `widths` (e.g. `[1280, 390]`), and interactive `states`.
- **Sections (`sections/`):** Single-page compositions. Keep out of `System` until reused on a second board.
- **Boards (`boards/*.board.tsx`) & `fixtures.ts`:** Screen × viewport × state. Group flows with `group`; link subpages via `parent`, `via`, and `links: [{ to, label }]`.

Allowed: React 19, Tailwind v4, `motion/react`, `lucide-react`, unstyled Radix for a11y. Banned unasked: routers, auth, fetch/API clients, global stores, form libs, shadcn dumps, `chort` imports, raw hex/rgb outside `tokens.css`. Keep display copy as literal JSX text (`<h1>Close the month</h1>`) for double-click editing.

## The loop

1. **Inventory first.** Run `boards` (`list_boards`) to inspect boards, `system.elements`, `system.components`, `systemUsage`, `tokens.css`, and `motion.ts`. Reuse what exists; never fork a lookalike. No tokens/look given: read `taste.md`.
2. **Foundations first.** Write `tokens.css` and `motion.ts` before JSX. Name files, boards, and groups after the domain (never `Board1`, `Component.tsx`).
3. **Elements, then anchor screen.** Build core `ui/` primitives (register in `system.elements`), explore 2-3 anchor board variants, capture rest + one state, keep the winner and delete losers.
4. **Repeating Components before screen 2.** Extract shared chrome & assemblies into `components/`, register in `system.components` with desktop + mobile `widths` and `states`, and capture both widths via `capture`/`get_screenshot`.
5. **Rule of Two.** When a second board imports a file from `ui/`, `components/`, or `sections/`, promote and register it in `system`. Keep `unregisteredRepeats` and `unusedItems` clear.
6. **Motion & comments.** Read `motion.md` for animations/`holdReady`. Fix anchored comments (`file:line:col`) in the shared element/component so every board updates; resolve with a one-line note.
7. **Finish.** `check` must pass (types, lint, board & component responsive checks, coverage). Capture final boards and key components and report differences.

## Craft floor

- One primary action per view; one bright moment per board; neutrals + one accent.
- Every interactive control ships hover, active, focus-visible and disabled.
- Hierarchy from size and colour, not nested cards. Fix in place — never fork.
- Never say done without a capture you looked at.
