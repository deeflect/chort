---
name: chort-code
description: Review and edit Astro or React projects in chort Code (Beta) through MCP.
---

# Work in chort Code (Beta)

Edit source on disk. Call `code_project({action, fileId})`; without `fileId`, `boards` lists projects. `?profile=code` MCP has its own tools. The CLI is not on PATH: run the `cli` path `boards` returns (`<cli> code <cmd>`, or `<cli> wait FILE` to block until the person comments or edits).

| Job | CLI | `code_project` | `?profile=code` |
|---|---|---|---|
| Boards, system, usage | `boards` | `boards` | `list_boards` |
| Selection or `threadId` | - | `selection` | `get_selection` |
| Screenshot (`matrix`: all states) | `capture` | `screenshot` | `get_screenshot` |
| Types, lint, renders | `check` | `check` | `check_board` |
| Comments | `comments` | `comments` | `list_comments` |
| Resolve | `resolve` | `resolve` | `resolve_comment` |

## Astro & linked apps

- **Trust:** only the person grants it, in the Chort window; ask them. Astro starts in static preview; Project mode runs custom configs/integrations.
- **Astro System:** shared `.astro` components auto-mine into `shared[]` without manual registration.
- **Linked app:** match repo conventions and PORT.md exports/tokens. Before editing shared source, run `chort code impact SOURCE --baseline`, then `--compare`, and report coverage gaps.

## React starter layout

Use domain names for groups.

- **Foundations (`tokens.css`, `motion.ts`):** `@theme` only in `tokens.css` (sole home of raw colours, radii, fonts, shadows, spacing); timings/springs in `motion.ts`.
- **Elements (`ui/` → `system.elements`):** Atomic primitives (`ui/` <= 180 lines, others <= 400: `file-length`), literal-union variants (`tone: "primary" | "quiet"`), all 4 states. Register with `source: "ui/..."` and optional `group`; mount without `min-h-dvh` shells.
- **Components (`components/` → `system.components`):** Multi-element chrome shared by 2+ boards (`TopNav`, `AppShell`, `DataTable`, `Modal`). Register with `source`, optional `group`, `widths` (`[1280, 390]`), and `states`.
- **Sections (`sections/`):** Single-page compositions; promote to `System` when reused.
- **Boards (`boards/*.board.tsx`) & `fixtures.ts`:** Screen × viewport × state. Group flows with `group`; link subpages via `parent`, `via`, `links: [{ to, label }]`.

Allowed: React 19, Tailwind v4, `motion/react`, `lucide-react`, unstyled Radix. Banned unasked: routers, auth, fetch/API clients, global stores, form libs, shadcn dumps, `chort` imports, raw hex/rgb outside `tokens.css`. Keep display copy as literal JSX text for double-click editing.

## React starter loop

1. **Inventory first.** Run `boards` to inspect boards, `system`, `systemUsage`, `tokens.css`, `motion.ts`, and `origin.seeded` items (read `.chort-port/<portId>/PORT.md` + `screenshot.png`). Reuse what exists; never fork lookalikes. No look given: read `taste.md`.
2. **Foundations first.** Write `tokens.css` and `motion.ts` before JSX. Name files, boards, and groups after the domain.
3. **Elements, then anchor screen.** Build `ui/` primitives (`system.elements`) and capture the screen.
4. **Repeating Components before screen 2.** Extract shared chrome into `components/` (`system.components`) with desktop + mobile `widths` and `states`; capture both.
5. **Rule of Two.** When a second board imports from `ui/`, `components/`, or `sections/`, register it in `system`. Keep `unregisteredRepeats` and `unusedItems` clear.
6. **Motion & comments.** Read `motion.md` for animations/`holdReady`. Fix comments (`file:line:col`) or port-pin threads in shared items; resolve with one-line note.
7. **Finish.** Run `finish` (or `origin <id> --done` + `check --final`), capture finals, and report diffs.

## Craft floor

- One primary action per view; one bright moment per board; neutrals + one accent; images <= 10 MiB.
- Every interactive control ships hover, active, focus-visible and disabled.
- Hierarchy from size and colour, not nested cards. Fix in place.
- Never say done without a capture you looked at.
