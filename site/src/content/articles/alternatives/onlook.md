---
title: "Onlook alternatives: chort, pen.dev, Paper, Penpot"
description: "Onlook edits a running React app; chort is a $0 board-first design canvas your coding agent draws on over MCP. Compared on price, format and agent access."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Onlook alternatives for designing with a coding agent"
crumb: { href: "/guides", label: "Alternatives", current: "Onlook alternatives" }
updated: "2026-12-10"
list: { title: "Onlook alternatives for designing with a coding agent", description: "Onlook edits a running React app; chort is a $0 board-first design canvas your coding agent draws on over MCP. Compared on price, format and agent access.", order: 3 }
moreTitle: "More guides"
more: ["/guides/paper-vs-pencil-vs-onlook", "/alternatives/pencil", "/alternatives/penpot"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Onlook alternatives for designing with a coding agent", "description": "Onlook edits a running React app; chort is a $0 board-first design canvas your coding agent draws on over MCP. Compared on price, format and agent access.", "datePublished": "2026-12-10", "dateModified": "2026-12-10", "mainEntityOfPage": "https://chort.design/alternatives/onlook", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Alternatives", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Onlook alternatives", "item": "https://chort.design/alternatives/onlook"}]}]}
---

Onlook and [chort](https://chort.design) start from opposite ends. Onlook is code-first: it opens your running React app and turns visual edits into JSX. chort is board-first: Claude Code, Codex or any MCP agent draws screens on a canvas in real HTML and CSS, you comment on them, and the approved board goes to code. chort costs $0. This page is written by chort's maker.

## What Onlook is and what it costs

[Onlook](https://www.onlook.com/) is an open-source visual editor (Apache-2.0) with about 28.3k GitHub stars as of 10 December 2026. It edits a running Next.js and Tailwind app on a canvas, and each visual edit maps to the JSX behind the element, so the code stays the source of truth. You bring the Claude or ChatGPT plan you already have, and it can run your Claude Code or Codex.

Self-hosting from GitHub is free. The team's launch post on Hacker News says a paid hosted cloud is planned. MCP support is tracked in a GitHub issue ([#3300](https://github.com/onlook-dev/onlook/issues/3300)) rather than shipped as a server agents connect to today.

## Alternatives to Onlook for agent design

### chort

chort is a design canvas on your Mac that coding agents work on through MCP (Model Context Protocol). The agent writes a board with `write_html`, edits it with tools such as `update_styles` and `set_text_content`, and runs `check_design` to catch overflow, low contrast and tiny text without a screenshot. You [pin comments on the canvas](/guides/design-feedback-ai-agent-comments), and the agent reads the threads and resolves them. One undo reverts an agent's whole turn.

Boards are real HTML and CSS rendered by Chromium. Code (Beta) boards are live React 19 with Tailwind v4, and agents can export JSX, Tailwind classes or a shadcn handoff. Files are plain folders in ~/Documents/chort, so Git is the history. It is $0, open source under AGPL-3.0, with no account and no call limits. It runs on macOS with Apple silicon only.

### pen.dev

pen.dev, formerly Pencil.dev, keeps designs as .pen JSON files in your Git repo and connects agents through a local MCP server. It ships as a desktop app, including Linux, and as a VS Code or Cursor extension. See [pen.dev alternatives](/alternatives/pencil) for its plans.

### Paper

Paper is a design canvas built on real HTML and CSS with real-time multiplayer. Its MCP server lets Claude Code, Codex and Cursor read and write files while Paper Desktop runs. The free plan includes 100 MCP tool calls a week, and Pro is $20 per editor a month.

### Penpot

Penpot is an open-source design platform (MPL-2.0) that runs in the browser or self-hosted, with an official MCP server. See [Penpot alternatives](/alternatives/penpot) for how it compares with chort.

## Onlook alternatives compared

Prices and features for the other products were checked on 10 December 2026.

| Product | Price | Starts from | Agent access | Best for |
|----|----|----|----|----|
| chort | $0, open source (AGPL-3.0) | A blank board your agent draws on | Local MCP, any client | Designing new screens with a coding agent before code |
| Onlook | Free to self-host (Apache-2.0); paid cloud planned | Your running React app | Runs your Claude Code or Codex; MCP tracked in an issue | Visual edits to an existing Next.js app |
| pen.dev | Free plan; Pro listed at $16 a user a month | A .pen file in your repo | Local MCP | A canvas beside your code in the IDE |
| Paper | Free with 100 MCP calls a week; Pro $20 per editor a month | A shared HTML and CSS canvas | MCP with Paper Desktop running | Team design on a code-native canvas |

## Stay with Onlook if

- The app already exists and you want to nudge spacing, copy and colour on the live page.
- Your stack is Next.js with Tailwind, and you want each edit to land as a JSX diff.
- You need to run it on Windows or Linux, or self-host it for a team.

## Which one to pick

Pick chort when the screen does not exist yet: your agent explores layouts on boards, you review them side by side and comment, and only the approved one becomes code. Pick Onlook when the screen already ships and you want to tune it in place. Many teams can use both, chort before the code and Onlook after it.
