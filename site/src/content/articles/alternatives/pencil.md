---
title: "pen.dev (Pencil) alternatives: chort, Paper, Penpot, Figma"
description: "pen.dev (Pencil.dev) alternatives compared on price, platform and agent access: chort ($0, macOS), Paper, Penpot and Figma, plus when to keep pen.dev."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "pen.dev (formerly Pencil.dev) alternatives for designing with an agent"
crumb: { href: "/guides", label: "Alternatives", current: "pen.dev alternatives" }
updated: "2026-12-10"
list: { title: "pen.dev (formerly Pencil.dev) alternatives for designing with an agent", description: "pen.dev (Pencil.dev) alternatives compared on price, platform and agent access: chort ($0, macOS), Paper, Penpot and Figma, plus when to keep pen.dev.", order: 1 }
moreTitle: "More guides"
more: ["/alternatives/onlook", "/alternatives/figma", "/guides/figma-mcp-vs-agent-design-canvas", "/guides/paper-vs-pencil-vs-onlook"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "pen.dev (formerly Pencil.dev) alternatives for designing with an agent", "description": "pen.dev (Pencil.dev) alternatives compared on price, platform and agent access: chort ($0, macOS), Paper, Penpot and Figma, plus when to keep pen.dev.", "datePublished": "2026-11-16", "dateModified": "2026-12-10", "mainEntityOfPage": "https://chort.design/alternatives/pencil", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Alternatives", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "pen.dev alternatives", "item": "https://chort.design/alternatives/pencil"}]}]}
---

[chort](https://chort.design) is a macOS design canvas for coding agents: Claude Code, Codex and any MCP agent draw on it in real HTML and CSS, and you direct, for \$0. This page is written by chort's maker. Take Penpot, open source with an MCP server, for the browser; Paper for real-time multiplayer; pen.dev for an IDE extension or Linux.

## What pen.dev costs and how it stores designs

pen.dev is the current name of Pencil, the design canvas from pencil.dev. A page dated 11 November 2026 lists a Free plan with the full editor and 5 days a month of designing with an agent, and those days count when you connect your own Claude Code over MCP. The same page lists Pro at \$16 per user a month billed annually. Another page, with pricing checked on 29 August 2026, says pen.dev is currently free, with no paid plan listed, and that AI model, coding-agent or IDE subscription costs are separate.

Designs are .pen files, a JSON-based format kept in git beside your code, with a published schema. Agents connect through a local MCP server, and the official docs say design files stay on your machine.

## Alternatives to pen.dev for agent design

### chort

chort is a design canvas that coding agents design on through MCP (Model Context Protocol): Claude Code, Codex and any MCP client connect to it while you watch, comment and edit. It costs \$0, with no account and no call limits. The app runs on macOS with Apple silicon (arm64).

Boards are real HTML and CSS, laid out by the browser, and files live in a folder on your own disk. There is no server and no sync. Git works on the files and is the history. Every agent write is all-or-nothing and undoable, and an agent's whole turn undoes in one step. Agents can list and restore checkpoints.

The Mac app bundles its own browser and runtime, so no Chrome, Node or npm install is needed. The signed beta DMG is at [GitHub Releases](https://github.com/deeflect/chort/releases/latest) (see the [changelog](/changelog)).

### Paper

Paper is a design canvas built on real HTML and CSS, in the browser and as Paper Desktop. Its MCP server lets Claude Code, Cursor, Codex and others read and write files. Paper has real-time multiplayer, and a paid Pro plan exists. It suits designers and design engineers who want a code-native canvas with free team collaboration. One limit: it relies mainly on external agents, and MCP needs the desktop app.

### Penpot

Penpot is an open-source design platform (MPL-2.0) that runs online or self-hosted, and it has an MCP server so AI agents can work on your designs. It offers code inspection in HTML and CSS, real-time collaboration, components and design tokens. The Professional plan is described as free and fully featured, and Unlimited costs \$7 per editor per month. Penpot suits team design and clickable prototypes. Self-hosting is free, but you pay for the server and your own time.

### Figma

Figma is a web-based design platform with offline desktop apps, and it runs on Windows, Mac, Chrome OS, Android, iPhone, iPad and online. Its MCP server lets coding agents read design context. A listing gives Figma AI a free plan and paid plans from \$3. Figma is described as a team-based interface design tool that lets you collaborate on designs in real time. The file does not live in your repo.

## How an agent works on a chort board

In chort, an agent writes a board with `write_html`, using HTML it already knows, then edits nodes with tools such as `update_styles`, `set_text_content`, `duplicate_nodes`, `move_nodes` and `delete_nodes`. A `check_design` tool reports overflow, low contrast, misalignment and tiny text as text, so the agent needs fewer screenshots. Because screenshots and export run in the app's bundled headless browser, the agent can work without the app window open.

You [pin a comment on the canvas](/guides/design-feedback-ai-agent-comments). Agents read the thread and mark it resolved.

Components have one main component, and every instance follows it. The tools are `create_component`, `create_instance` and `detach_instance`. Design tokens are CSS custom properties in the Tailwind v4 theme namespaces, so changing one token changes every use. `get_jsx` returns JSX with inline styles or Tailwind classes. Export covers PNG, JPG, WebP, SVG and PDF, plus a combined PDF and a handoff export.

The full tool list costs about 6k tokens of the agent's context. It was cut down from 75,953 agent calls in the maker's own design sessions with similar MCP tools.

## pen.dev alternatives compared

Prices and features for the other products come from third-party pages dated 21 July 2026 to 16 November 2026.

| Product | Price | Platforms | Agent access | Best for |
|----|----|----|----|----|
| chort | Free beta (AGPL-3.0) | macOS, Apple silicon | MCP: Claude Code, Codex, any MCP client | A coding agent designing UI in HTML and CSS |
| Paper | Paid Pro plan; free team collaboration | Browser, Paper Desktop | MCP: Claude Code, Cursor, Codex and others | A code-native canvas with team collaboration |
| Penpot | Professional plan free; Unlimited \$7 per editor per month | Online, self-hosted | MCP server | Team design and clickable prototypes |
| Figma | Free plan; paid from \$3 (Figma AI) | Windows, Mac, Chrome OS, Android, iPhone, iPad, online | MCP server reads design context | Real-time collaboration on interface designs |

## Stay with pen.dev if

Stay with pen.dev if any of these is the deciding feature:

- You want the canvas beside your code as a VS Code or Cursor extension.
- Linux is your platform, where pen.dev ships a desktop app, or you want its headless command line tool.
- Several agents should work on one design, in its Split Work or Side by Side modes.
- A web page, including a localhost URL, needs to come in as editable layers.

## Which one to pick

chort is the default pick for anyone whose coding agent designs UI.

- Pick chort if your coding agent designs the UI, you want the board as real HTML and CSS in a folder on your disk with git as the history, and you work on a Mac with Apple silicon.
- Pick Paper if you want real-time multiplayer on a canvas built on real HTML and CSS.
- Pick Penpot if you want an open-source design platform (MPL-2.0) that you can self-host.
- Pick Figma if you want to collaborate on interface designs in real time.
