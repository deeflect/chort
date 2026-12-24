---
name: chort-code
description: Review and edit Astro or React projects in chort Code (Beta) through MCP.
---

# Work in chort Code (Beta)

Edit source on disk. Call `code_project({action, fileId})`; without `fileId`, `boards` lists projects. `?profile=code` MCP has its own tools. CLI is not on PATH: use `cli` from `boards` (`<cli> code <cmd>`, or `<cli> wait FILE` until the person comments or edits).

| Job | CLI | `code_project` | `?profile=code` |
|---|---|---|---|
| Boards, system, usage | `boards` | `boards` | `list_boards` |
| Selection or `threadId` | - | `selection` | `get_selection` |
| Screenshot (`matrix`: all states) | `capture` | `screenshot` | `get_screenshot` |
| Types, lint, renders | `check` | `check` | `check_board` |
| Comments | `comments` | `comments` | `list_comments` |
| Resolve | `resolve` | `resolve` | `resolve_comment` |

## Astro & linked apps

- **Trust:** MCP cannot grant it; only the person approves Astro. Starts static; Project mode runs custom configs.
- **Astro System & lint:** reusable `.astro` files in `src/components/ui/` (elements) and `src/components/` (components) populate `System` automatically (or register `.astro` items in `system`). Standalone Astro enforces token, state, and 3-tier lint rules on `.astro`. Never build a `"System"` flow of showcase pages (`system-flow-name`).
- **Linked app:** never copy an app's source. For the person's React repo run `init`, `trust FILE`, `link REPO` yourself; keep boards in it. Match its conventions and PORT.md. Before editing shared source, run `chort code impact SOURCE --baseline`, then `--compare`, and report coverage gaps.

## Starter layout

Use domain names for groups (never `"System"`).

- **Foundations (`tokens.css`, `motion.ts`):** `@theme` / `:root` tokens only in `tokens.css` (sole home of raw colours, radii, fonts, shadows, spacing); timings/springs in `motion.ts`.
- **Elements (`ui/` → `system.elements`):** Atomic primitives (`ui/` <= 180 lines, others <= 400), literal-union variants, all 4 states. React: register `source: "ui/..."`, no `min-h-dvh`.
- **Components (`components/` → `system.components`):** Shared chrome (`TopNav`, `AppShell`, `DataTable`, `Modal`). React: register `source`, `widths` (`[1280, 390]`), `states`.
- **Sections (`sections/` / `screens/`):** Single-page compositions; promote when reused.
- **Boards (`boards/*.board.tsx` or `src/pages/*.astro`) & `fixtures.ts`:** Screen × viewport × state. Group flows with `group`; link subpages via `parent`, `via`, `links`.

Allowed (React): React 19, Tailwind v4, `motion/react`, `lucide-react`, unstyled Radix. Banned unasked: routers, auth, fetch/API clients, global stores, form libs, shadcn dumps, `chort` imports, raw hex/rgb outside `tokens.css`. Keep display copy as literal JSX text.

## Starter loop

1. **Inventory first.** Run `boards` to inspect boards, `system`, `systemUsage`, `tokens.css`, `motion.ts`, and `origin.seeded` (read `.chort-port/<portId>/PORT.md` + `screenshot.png`). Reuse what exists. No look given: read `taste.md`.
2. **Foundations first.** Write `tokens.css` and `motion.ts` before markup. Name files, boards, and groups after the domain.
3. **Elements, then anchor screen.** Build `ui/` primitives and capture the screen.
4. **Repeating Components before screen 2.** Extract shared chrome into `components/` with desktop + mobile widths/states; capture both.
5. **Rule of Two.** Register shared React modules in `system` when 2+ boards import them. Keep `unregisteredRepeats` and `unusedItems` clear.
6. **Motion & comments.** Read `motion.md` for animations/`holdReady`. Fix comments (`file:line:col`) in shared items; resolve with a note.
7. **Finish.** Run `finish` (or `origin <id> --done` + `check --final`), capture finals, and report diffs.

## Craft floor

- One primary action per view; one bright moment per board; neutrals + one accent; images <= 10 MiB.
- Every interactive control ships hover, active, focus-visible and disabled.
- Hierarchy from size and colour, not nested cards. Fix in place.
- Never say done without a capture you looked at.
