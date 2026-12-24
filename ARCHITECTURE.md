# Architecture — chort

> High-level living map (Matklad style). Keep ≤120 lines. Document only durable boundaries, data flows, and invariants — never function-by-function lists.

## System & Assumed Load
- **Purpose:** Local-first HTML/CSS design canvas and React/Vite Code (Beta) canvas operated concurrently by a human in a browser/Electron window and coding agents over local HTTP MCP.
- **Assumed load:** Single workstation operator + 1–3 local coding agents concurrently editing a handful of open `.chort` / `.chort-code` bundles on `127.0.0.1:4117`; public marketing/docs site + bug-report & anonymized telemetry endpoints on Cloudflare Workers (`chort.design`, rate-limited 5 reports/IP/min and 10 telemetry batches/IP/min).
- **Primary stack:** Node `>=22.23.4` (`--experimental-strip-types`, Rolldown bundle for desktop), React 19 + Vite 8 (`src/web`), Electron 45 macOS shell (`electron`), Puppeteer + headless Chromium worker (`src/core/worker`), Astro 7 + Cloudflare Worker (`site`).

## Bird's-Eye Map
```mermaid
flowchart LR
  UI["React Editor / Electron Window"] -->|HTTP POST /api + WS /ws| Core["Node Core (src/core)"]
  Agent["Coding Agents / bin/chort"] -->|MCP /mcp + /api/code/*| Core
  Core --> Store["Workspace FS (.chort / .chort-code)"]
  Core -->|Puppeteer CDP| Chrome["Headless Chrome Worker (worker.html)"]
  Core -->|IPC fork| Runner["Code Beta Vite 8 Runner (per trusted repo)"]
  UI -->|Isolated /code-frame iframe| Runner
  UI -.->|Bug reports| Site["chort.design CF Worker -> GitHub Issues"]
```

## Module Boundaries
| Module / Dir | Owns | May Import | Must NOT Import |
|---|---|---|---|
| `src/shared` | Pure schemas, types, ops, wire protocol, config constants, JSX/token helpers | Own files + isomorphic npm deps (`zod`) | `node:*`, `src/core`, `src/web`, `electron`, `site` |
| `src/core/doc` | Immutable document store (`mutative`), ops, validation, migrations, atomic file persistence, `.history/` | `src/shared`, `node:*` | `src/web`, `src/core/tools`, `src/core/worker`, `src/core/code` |
| `src/core` (root, `workspace`, `tools`, `worker`, `code`) | HTTP/WS/MCP ingress, workspace lifecycle, headless Chrome capture/measure, Code Beta trust/runtime/AST edits | `src/shared`, sibling `src/core/*`, `electron/lock.mjs`, `node:*` | `src/web`, `site` |
| `src/web` (`app`, `client`, `inspect`, `render`, `worker`, `desktop`) | React editor, Code editor UI, WS mirror, inspector logic, Shadow DOM canvas renderer, `worker.html` entry | `src/shared`, browser APIs, React/DOM deps | `src/core`, `node:*`, `electron`, `site` |
| `electron` | Single-instance window, native menu, auto-updater, IPC bridge, spawning `dist-core/core.mjs` utility process | `electron`, `node:*`, `dist-core/core.mjs` | `src/core/*`, `src/web/*` source directly |
| `bin/chort.mjs` | Thin CLI for `chort code ...` calling `127.0.0.1:$CHORT_PORT/api/code/*` | `node:*` | `src/*`, `electron/*` |
| `site` | Astro static site (`site/src`) + Cloudflare Worker (`site/worker.ts`) for `POST /api/report` | `src/shared/report.ts` (worker); `src/web/app/ui/*` + `design/mark/svg/*` (Astro) | `src/core`, `electron`, `node:*` (in `site/worker.ts`) |

## Data, Indexes & Hot Paths
- **Primary stores (no SQL DB — filesystem bundles):**
  - `.chort` design bundle: deterministic-key JSON `doc.json` (schema v2, atomic temp+`fsync`+rename), `<bundle>/.history/index.json` + per-turn `<uuid>.json` checkpoints (capped at 50), SHA-256 content-addressed `<bundle>/assets/<64-hex>.<ext>`, and `<bundle>/.cache/thumb.webp`.
  - `.chort-code` project bundle: `chort.json` manifest, `<bundle>/.cache/board-<id>.webp` / `thumb.webp` previews, and project comments.
  - Workspace metadata: `<workspace>/.chort/state.json` (opened timestamps, seen agents, `codeTrust` grants, legacy `.aiui` mapping) and `<workspace>/.chort-open` PID lockfile.
- **Hot read/write paths:**
  - Editor & MCP writes flow through a single per-document serialized promise queue (`createStore`), computing `mutative` patches, applying to the headless Chrome worker stage, recording `.history`, and debouncing disk writes (`100 ms`).
  - Canvas rendering (`src/web/app/editor/Canvas.tsx` + `src/web/render/apply.ts`) mounts each artboard in Shadow DOM; assets & fonts serve with `immutable` 1-year cache headers and byte-range streaming (`src/core/http.ts`).
  - Headless Chromium recycles after `1,000` captures (`BROWSER_RECYCLE_CAPTURES`); idle unwatched docs unload after `10 min` (`UNLOAD_IDLE`).
- **Frontend performance boundaries:** Vite builds 4 standalone HTML entries (`index`, `dev`, `worker`, `desktop`); `vite` itself is a `devDependency` and never loaded in packaged production builds (`dev: false`).

## Trust Boundaries & Invariants
- **Localhost HTTP/WS boundary:** `src/core/http.ts` binds `127.0.0.1` only and enforces strict `Host` + `Origin` checks on HTTP and WS upgrade (blocking cross-origin browser requests); `agents.connect` additionally requires a non-empty browser `Origin` (blocking curl/CLI spawns), while local CLI (`bin/chort.mjs`) calls `/api/code/*` and MCP (`profile=code`) exposes only the 6 read/capture/check/comment tools (standard MCP can also create and finish projects through `code_project`, never grant trust); SVG assets serve under `sandbox; default-src 'none'`.
- **Code (Beta) isolation & trust:** Executing a `.chort-code` project or linked repo requires an explicit user `codeTrust` grant keyed by filesystem identity (`dev:ino:birthtimeSec`). `src/core/code/runner.ts` verifies `realpath` containment + root identity on every request/module load, installs missing deps with `--ignore-scripts`, and renders previews on a separate localhost origin inside `/code-frame` with validated `postMessage` schemas and dynamic `frame-src` CSP. The Open React project wizard (`src/core/code/setup.ts`) inspects a checkout read-only; one confirmed `code/setup-open` call, bound to the inspected folder identity, may run `npm ci --ignore-scripts` when the checkout has no `node_modules`, write one new wrapper file, and grant the new bundle's trust and link. Local packages outside the checkout (`file:`, `link:`, `portal:`, `workspace:`) run only once granted: by the wizard, which lists them, or by `code/link`, which a local CLI can call and which returns them (the CLI can already trust a React project and link any checkout, so this adds no reach); MCP cannot link. The grant pins each folder's identity. Astro pages default to a static preview that runs frontmatter only (`astro` grant). Running a site's own `astro dev` with its config file, integrations, islands and page scripts (`src/core/code/astro-project.ts`) needs a second `project` grant on that bundle and folder identity: `http.ts` requires a browser `Origin` header on that route (a browser-boundary guard rather than an OS-level barrier against local processes), and the CLI, MCP, a plain trust or a relink never issue it; the server is forced onto `127.0.0.1` and stops with its runner.
- **Electron IPC boundary:** `BrowserWindow` runs with `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`; every IPC handler verifies `event.senderFrame === mainFrame` and app/desktop origin before running.
- **Concurrency & durability invariants:** Workspace `.chort-open` prevents two servers/Electron profiles mutating one workspace. Every `doc.json` write checks `ino:size:mtime:ctime` + SHA-256 hash against the last saved baseline to fail closed on external edit conflicts; store mutations stage+rollback atomically before publishing; undo refuses overlapping agent edits on the same node paths.
- **Cloudflare Worker (`site/worker.ts`):** `GITHUB_TOKEN` is a Wrangler secret (never in `vars`); `REPORT_LIMIT` runs before reading the request stream (capped at `6 MB`), and reporter text sanitizes `@mentions` and code-fence escapes. `POST /api/telemetry` enforces `TELEMETRY_LIMIT` + `16 KB` fatal-UTF-8 body cap, validates closed per-event enums/booleans/bounded integers (`src/shared/telemetry.ts`, zero freeform text), and writes deduplicated anonymized rows to Cloudflare D1 (`TELEMETRY_DB`) without storing IP addresses; client telemetry is opted-in by default with first-run opt-out + existing-user corner notice (events held until decided), Settings toggle, and `DO_NOT_TRACK` / `CHORT_TELEMETRY=0` kill-switches stored in `0600` user-level `telemetry.json`.

## Intentional Shortcuts
- `shortcut:` `src/core/doc/ops.ts` — unresolved CSS auto-placement falls back to estimated right edge until rendered bounds exist.
- `shortcut:` `src/core/handoff.ts` — font shorthand splits on size token (ignores system-font keywords) and reads text runs against the node face.
- `shortcut:` `src/shared/system.ts` — negative spacing values are exempt from design-check token spread warnings.
- `shortcut:` `src/web/inspect/fill.ts` — active tokens stored in module state (set by `useEditor`); hidden fill rows drop origin metadata.
