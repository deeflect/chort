---
title: "Paper alternatives for AI agents: chort and four others"
description: "Compare chort, OpenDesign, Penpot, pen.dev and Doop as Paper alternatives for coding agents over MCP. Written by chort's maker; chort is $0."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Paper alternatives for designing with an AI agent"
crumb: { href: "/guides", label: "Alternatives", current: "Paper alternatives" }
updated: "2026-11-27"
list: { title: "Paper alternatives for designing with an AI agent", description: "Compare chort, OpenDesign, Penpot, pen.dev and Doop as Paper alternatives for coding agents over MCP. Written by chort's maker; chort is $0.", order: 0 }
moreTitle: "More guides"
more: ["/alternatives/pencil", "/alternatives/figma", "/guides/figma-mcp-vs-agent-design-canvas"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Paper alternatives for designing with an AI agent", "description": "Compare chort, OpenDesign, Penpot, pen.dev and Doop as Paper alternatives for coding agents over MCP. Written by chort's maker; chort is $0.", "datePublished": "2026-11-16", "dateModified": "2026-11-27", "mainEntityOfPage": "https://chort.design/alternatives/paper", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Alternatives", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Paper alternatives", "item": "https://chort.design/alternatives/paper"}]}]}
---

chort is a \$0 design canvas where Claude Code, Codex or any MCP agent draws your UI in real HTML and CSS, as on Paper. This page is written by chort's maker. OpenDesign is open source and free to run locally, Penpot can be self-hosted, pen.dev stores designs as .pen files, and Doop runs in the browser.

## What Paper is and what it costs

Paper is a design tool whose canvas is real HTML and CSS, and its MCP server lets coding agents such as Claude Code, Cursor and Codex read and write your design files. Its free plan includes 100 MCP tool calls a week. The Pro plan is listed at \$20 per editor a month, or \$16 billed yearly, with 1 million MCP tool calls a week. Your agent needs Paper Desktop running to work on your files. There is no open-source or self-hosted version of the editor.

## Five Paper alternatives that take an agent over MCP

### chort

[chort](https://chort.design) is a design canvas that coding agents design on through MCP. Claude Code, Codex and any MCP client connect to it while you watch and comment. The document is real HTML and CSS laid out by the browser, and agents write boards with `write_html`. It costs \$0 with no account and no call limits, and version 0.1 is a macOS app for Apple silicon. Files live in a folder on your own disk, and git works on them and is the history. Agents read your comment threads and mark them resolved. Every agent write is undoable, and an agent's whole turn undoes in one step. The Mac app bundles its own browser and runtime, so agents can take screenshots and export without the app window open or a separate Chrome install. To self-host or choose your own agent and model, take OpenDesign, which is open source and free to run locally.

### OpenDesign

OpenDesign is an open-source, local-first design tool that drives coding agents you already have, such as Claude Code, Codex, Cursor and Gemini CLI, and saves results as files in your project. It uses the Apache-2.0 license and is free to run locally; you pay only for the model usage of the agent that drives it. It runs as a desktop app or deploys with Docker. It suits anyone who wants control: self-hosting, extending the tool, choosing their own agent and model. It brings no model of its own.

### Penpot

Penpot is an open-source design platform for teams, freemium, under the MPL-2.0 license. It runs online or self-hosted in a private cloud, on-premise or air-gapped, with Docker or Kubernetes. It has components, design tokens in the W3C DTCG format, vector editing and a free MCP server your agent can use to read and change components, tokens and layers. It suits teams that want AI-readiness without giving up stability or data control. Designs are SVG-based vectors, not live HTML, so they need translating into code.

### pen.dev

pen.dev, formerly Pencil, is a desktop canvas that stores each design as a .pen file you can commit next to your code. It is listed as free and proprietary, for Mac and Linux, plus Cursor and Visual Studio Code. A local MCP server validates agent reads and writes against a schema, and there is a built-in agent. It suits engineering-led teams who want designs versioned, diffed and reviewed with the same workflow as code. The canvas is not HTML and CSS, so output still needs translating to code.

### Doop

Doop is a browser-based multiplayer canvas where agents connect over MCP with OAuth and design on a shared canvas. It has a free tier, and there is nothing to install: a share link is the whole onboarding. Teammates comment on frames, and their feedback reaches the agent as structured tasks. It suits stakeholder review, design crit, or several agents and humans iterating on one canvas at once. It is a closed, hosted product.

## Paper alternatives compared

The table compares chort, OpenDesign, Penpot, pen.dev and Doop on price, platform and where designs live. Prices, platforms and features of Paper and the other tools come from pages dated 15 August 2026 to 30 September 2026 and from listings read on 16 November 2026.

| Product | Price | Platforms | Where designs live | Best for |
|----|----|----|----|----|
| chort | Free beta (AGPL-3.0) | macOS, Apple silicon | Folder on your disk, git as history | Coding agents designing UI in real HTML and CSS |
| OpenDesign | Free to run locally; Apache-2.0 | Desktop app, Docker | Files in your project | Control: self-hosting, extending, your own agent and model |
| Penpot | Freemium; MPL-2.0 | Online, self-hosted | Open formats: SVG, CSS, JSON | Teams that want AI-readiness with data control |
| pen.dev | Free | Mac, Linux, Cursor, Visual Studio Code | .pen files in your repo | Engineering-led teams versioning designs like code |
| Doop | Free tier | Browser | Shared browser canvas | Stakeholder review and design crit |

## What to test before you switch

Run one real task end to end in each tool you shortlist, such as asking the agent to design a pricing page in your brand colors and then apply your feedback. The task shows four things: whether the agent can both read and write and sees what you see, including screenshots, computed styles and selection; how a teammate's comment reaches the agent; what you keep if you leave in a year; and how long it takes to connect your agent.

## Stay with Paper if

Stay with Paper if your work depends on one of these Paper features:

- An OKLCH uniform picker and Display P3 wide-gamut color management.
- Shader effects, with 20+ GPU effects such as mesh gradients, liquid metal and halftone patterns.
- Built-in image generation from Flux 2, Nano Banana Pro, OpenAI Image Edit 1.5 and Seedream 4.5.
- The Snapshot browser extension, which brings in content from any webpage, plus pasting designs from Figma or HTML.

## Which one to pick

chort is the default pick for anyone whose coding agent designs UI.

- Pick chort if you want agents writing real HTML and CSS over MCP, your files in a folder on your own disk with git as the history, and [comments that agents resolve](/guides/design-feedback-ai-agent-comments).
- Pick OpenDesign if you want an open-source, local-first tool that runs on the coding agent you already have.
- Pick Penpot if you want an open-source platform you can self-host, with components, tokens and vector editing.
- Pick pen.dev if you want designs stored as .pen files in your repo.
- Pick Doop if you want a shared browser canvas where teammates comment on an agent's frames.
