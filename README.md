<p align="center"><a href="https://chort.design"><img src="assets/icon-512.png" alt="chort icon" width="112"></a></p>
<h1 align="center">chort</h1>
<p align="center"><strong>Design canvas for coding agents — real HTML and CSS over MCP</strong></p>
<p align="center"><a href="https://chort.design">Website</a> · <a href="https://youtu.be/du8EQkYv-Ek">Watch 47s demo</a> · <a href="https://github.com/deeflect/chort/releases/latest">Download Beta (macOS Apple silicon)</a> · <a href="https://github.com/deeflect/chort/issues/new">Report a bug</a></p>
<p align="center"><img src="https://img.shields.io/badge/platform-macOS%20Apple%20silicon-111111?style=flat-square" alt="platform: macOS Apple silicon"> <img src="https://img.shields.io/badge/status-free%20beta-111111?style=flat-square" alt="status: free beta"> <img src="https://img.shields.io/badge/license-AGPL--3.0-111111?style=flat-square" alt="license: AGPL-3.0"></p>
<p align="center"><img src="assets/og.png" alt="chort: design canvas for coding agents" width="100%"></p>

chort (chort.design) is a local macOS HTML/CSS design canvas for AI coding agents by Dmitry (Dee) Kargaev — distinct from Insilico crypto charting (chort.com) and the Slavic folklore term. Claude Code, Codex and any MCP agent draw boards in real HTML and CSS laid out by a real browser engine, while you direct, comment on the canvas, and export clean JSX/Tailwind.

The beta is free, with no account or call limits.

## Download

Grab the latest signed & notarized macOS beta installer from **[GitHub Releases](https://github.com/deeflect/chort/releases/latest)**:

- **macOS (Apple silicon):** `chort-0.1.19-mac-arm64.dmg`

Automatic updates are built in and pull directly from this repository's GitHub Releases (`chort → Check for Updates…`).

## Features

- **Real HTML & CSS:** Agents write boards with `write_html` and edit styles with `update_styles`—no custom vector format translation.
- **Local files, Git history:** Boards live in `~/Documents/chort` on your disk. No hosted server, no account, no cloud sync.
- **Canvas comments:** Comment directly on frames; agents read the threads, apply fixes, and resolve them.
- **Automated design checks:** `check_design` reports overflow, low contrast, misalignment and tiny text as text so agents need fewer screenshots.
- **Components & Tailwind v4 tokens:** Main components + instances, CSS custom property design tokens, atomic undo per agent turn, and checkpoints.
- **Clean code & export:** `get_jsx` returns JSX with Tailwind classes or inline styles; export PNG, JPG, WebP, AVIF, SVG, PDF and handoff bundles.
- **Self-contained Mac app:** Bundles its own headless browser and runtime—no Chrome, Node or npm install required.

## Run from source

Install Node.js 22.23.4 or newer, npm, and Google Chrome. From the repository root, run:

```sh
npm ci
npm run dev -- /absolute/path/to/workspace
```

Open `http://127.0.0.1:4117/`. The workspace directory holds your designs. Set `CHORT_PORT` to choose another port or `CHORT_CHROME` to select a Chrome executable. To run a production build locally, use `npm run build` followed by `npm start -- /absolute/path/to/workspace`.

## MCP setup

In the desktop app, open **Settings → Agents** to connect Claude Code, Codex, Antigravity, Grok Build, OpenCode, or Gemini CLI and install the bundled skill. Start a new agent session and keep chort open. For a source checkout, run the command for your client while the server is running:

```sh
claude mcp add --scope user --transport http chort http://127.0.0.1:4117/mcp/claude-code
codex mcp add chort --url http://127.0.0.1:4117/mcp/codex
agy mcp add --type http chort http://127.0.0.1:4117/mcp/antigravity
grok mcp add --scope user --transport http chort http://127.0.0.1:4117/mcp/grok
opencode mcp add --global --url http://127.0.0.1:4117/mcp/opencode chort
gemini mcp add --scope user --transport http chort http://127.0.0.1:4117/mcp/gemini-cli
```

Other HTTP MCP clients can connect to `http://127.0.0.1:4117/mcp`. The [agent guide](skills/chort/SKILL.md) walks through creating, inspecting, and exporting a board.

## Build a DMG

On Apple silicon macOS, run `npm ci` and `npm run app:build`. The local installer is written to `release/chort-0.1.19-mac-arm64.dmg`. Automatic updates require a signed release. See [macOS updates](docs/mac-updates.md).

## Tests

Install FFmpeg (including ffprobe) and Poppler (including pdfinfo) for the media and PDF checks. With dependencies installed, run:

```sh
npm run typecheck
npm run build
npm run site:build
npm test
CHORT_PRODUCTION_SMOKE=1 npm test -- tests/production.test.ts
```

## Contributing

See the [contribution guide](CONTRIBUTING.md) to report a bug, propose a feature, or send a patch. Please report vulnerabilities using the [security policy](SECURITY.md).

## Team working sessions

Using chort on a product your team already ships? I do paid design-engineering working sessions: bring one real screen, we rebuild it on the canvas and port it to your codebase — [hi@deeflect.com](mailto:hi@deeflect.com).

## License

chort is licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
