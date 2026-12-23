---
title: "Penpot alternatives for coding agents: chort, Paper, pen.dev"
description: "Penpot is a browser/Docker design tool with MCP added on; chort is a $0 native Mac canvas built for coding agents. Compared on price, setup and output."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Penpot alternatives for designing with a coding agent"
crumb: { href: "/guides", label: "Alternatives", current: "Penpot alternatives" }
updated: "2026-12-10"
list: { title: "Penpot alternatives for designing with a coding agent", description: "Penpot is a browser/Docker design tool with MCP added on; chort is a $0 native Mac canvas built for coding agents. Compared on price, setup and output.", order: 4 }
moreTitle: "More guides"
more: ["/alternatives/figma", "/alternatives/onlook", "/guides/connect-design-canvas-to-claude-code-mcp"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Penpot alternatives for designing with a coding agent", "description": "Penpot is a browser/Docker design tool with MCP added on; chort is a $0 native Mac canvas built for coding agents. Compared on price, setup and output.", "datePublished": "2026-12-10", "dateModified": "2026-12-10", "mainEntityOfPage": "https://chort.design/alternatives/penpot", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Alternatives", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Penpot alternatives", "item": "https://chort.design/alternatives/penpot"}]}]}
---

Penpot is a team design tool that gained an MCP server; [chort](https://chort.design) is a design canvas built for the agent first. In chort, Claude Code, Codex or any MCP agent draws your UI in real HTML and CSS on your Mac while you direct with comments, for $0. Penpot stays the better pick for browser-based team design and self-hosting. This page is written by chort's maker.

## What Penpot is and what it costs

[Penpot](https://penpot.app/) is an open-source design platform (MPL-2.0) with about 63.4k GitHub stars as of 10 December 2026. It runs in the browser at penpot.app or self-hosted with Docker. It has Flex and Grid layout, components, design tokens in the W3C format and real-time collaboration. Professional is $0, and Unlimited is $7 per editor a month, capped at $175 a month.

An official MCP server lets coding agents read and edit components, styles and tokens. It sits beside the editor as a separate piece to install and connect, and setup problems show up in Penpot's issue tracker ([#13471](https://github.com/penpot/penpot/issues/13471), [#13621](https://github.com/penpot/penpot/issues/13621)).

## Alternatives to Penpot for agent design

### chort

chort is a native macOS app for Apple silicon that bundles its own browser and runtime, so there is no Docker, Chrome, Node or npm install. The MCP server is part of the app: start chort and your agent connects. The core profile has 44 tools in about 6k tokens, cut down from 75,953 real agent calls.

The agent writes boards in HTML it already knows, edits nodes with tools such as `update_styles` and `move_nodes`, and checks its own work with `check_design`. You [pin comments](/guides/design-feedback-ai-agent-comments), the agent resolves them, and one undo reverts its whole turn. Tokens are CSS custom properties in Tailwind v4 namespaces, with themes you can export to shadcn. Files are plain folders in ~/Documents/chort with Git as the history. It is $0 under AGPL-3.0, with no account and no call limits.

### Paper

Paper is a design canvas built on real HTML and CSS, in the browser and as Paper Desktop, with real-time multiplayer. Its MCP server works while Paper Desktop runs. The free plan includes 100 MCP tool calls a week, and Pro is $20 per editor a month.

### pen.dev

pen.dev, formerly Pencil.dev, stores designs as .pen JSON files in your repo and connects agents through a local MCP server. It runs as a desktop app, including Linux, or as an IDE extension.

### Figma

Figma's MCP server gives coding agents design context from Figma files. The local server reads; editing goes through Figma's remote MCP, and Figma rate-limits MCP on every plan. See [Figma alternatives](/alternatives/figma).

## Penpot alternatives compared

Prices and features for the other products were checked on 10 December 2026.

| Product | Price | Runs on | Agent access | Best for |
|----|----|----|----|----|
| chort | $0, open source (AGPL-3.0) | macOS, Apple silicon | MCP built into the app | A coding agent designing UI on your Mac |
| Penpot | Professional $0; Unlimited $7 per editor a month | Browser, self-hosted with Docker | Official MCP server, installed separately | Open-source team design and self-hosting |
| Paper | Free with 100 MCP calls a week; Pro $20 per editor a month | Browser, Paper Desktop | MCP with Paper Desktop running | A code-native canvas with multiplayer |
| pen.dev | Free plan; Pro listed at $16 a user a month | Desktop incl. Linux, IDE extension | Local MCP | Design files in your Git repo |

## Stay with Penpot if

- Your team designs together in the browser, on any operating system.
- You must self-host the design tool on your own servers.
- Designers lead and agents assist, rather than the other way round.

## Which one to pick

Pick chort if your coding agent does most of the drawing, you work on a Mac with Apple silicon, and you want the board as HTML and CSS in a folder you own. Pick Penpot for open-source team design in the browser or on your own servers.
