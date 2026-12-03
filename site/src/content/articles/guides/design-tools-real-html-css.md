---
title: "Six design tools where the design is real HTML and CSS"
description: "Six design tools that keep designs as HTML and CSS, compared on price, platform and fit for coding agents. Several are free, including chort at $0."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Design tools where the design is real HTML and CSS"
crumb: { href: "/guides", label: "Guides", current: "Design tools where the design is real HTML and CSS" }
updated: "2026-11-27"
list: { title: "Design tools where the design is real HTML and CSS", description: "Six design tools that keep designs as HTML and CSS, compared on price, platform and fit for coding agents. Several are free, including chort at $0.", order: 3 }
moreTitle: "More guides"
more: ["/guides/connect-design-canvas-to-claude-code-mcp", "/guides/let-ai-agent-design-ui-on-canvas", "/guides/design-landing-page-with-codex"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Design tools where the design is real HTML and CSS", "description": "Six design tools that keep designs as HTML and CSS, compared on price, platform and fit for coding agents. Several are free, including chort at $0.", "datePublished": "2026-11-16", "dateModified": "2026-11-27", "mainEntityOfPage": "https://chort.design/guides/design-tools-real-html-css", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Design tools where the design is real HTML and CSS", "item": "https://chort.design/guides/design-tools-real-html-css"}]}]}
---

chort is a \$0 design canvas where coding agents draw in real HTML and CSS over MCP, the pick when an agent designs your UI. chort's maker wrote this page and ordered the entries by fit for that job. Take Kalka (free, MIT) for Windows or Linux, Paper for a shared team file, OpenDesign for Apache-2.0 open source.

## Criteria and comparison

A tool is listed when its design is HTML and CSS, or plain code files, and an agent or built-in AI can write to it. Order follows fit for a coding agent that designs UI: access over MCP, where the files live, and price. Vector tools such as Penpot, whose designs are SVG-based and need translating into code, are left out. Details for products other than chort were checked on 16 November 2026.

| Product | Price | Best for |
|----|----|----|
| chort | Free beta (AGPL-3.0) | Agents writing the board over MCP, files on your disk |
| Kalka | Free, MIT licence | Restyling an agent's HTML draft by hand on a canvas |
| Paper | Free plan; Pro \$16 per editor a month on yearly billing | Design teams working with agents in one shared file |
| OpenDesign | Apache-2.0 open source; paid plans exist | Prototypes, landing pages and slides on your own machine |
| Scamp | Free | Visual controls and raw CSS on one canvas |
| Alloy | Free to capture and edit; paid plans add higher limits | Redesigning a page that already exists |

## Six tools that keep the design as code

### chort

chort is a design canvas that coding agents design on through MCP. Claude Code, Codex and any MCP client connect to it, and you watch, comment and make edits.

The document is real HTML and CSS, laid out by the browser. An agent writes a board with HTML it already knows (`write_html`) and edits nodes with `update_styles`, `set_text_content`, `duplicate_nodes`, `move_nodes` and `delete_nodes`.

It ranks first here for one case: an agent designing your UI on files you keep. The files sit in a folder on your own disk, with no server, no account and no sync, and Git is the history. Every agent write is all-or-nothing and undoable, an agent's whole turn undoes in one step, and agents can list and restore checkpoints with `list_checkpoints` and `restore_checkpoint`. `check_design` reports overflow, low contrast, misalignment and tiny text as text, so the agent needs fewer screenshots. You comment on the canvas, and agents read the threads and mark them resolved.

Tokens are CSS custom properties in the Tailwind v4 theme namespaces, `get_jsx` returns JSX, and export covers PNG, JPG, WebP, SVG and PDF. The full tool list costs about 6k tokens of the agent's context.

- Price: \$0, with no call limits.
- Platforms: macOS app for Apple silicon (arm64), version 0.1.
- Best for: agents writing the board over MCP, files on your disk, \$0.
- Limit: macOS on Apple silicon only right now (Windows, Linux and Intel Macs are not supported yet). The Mac app bundles its own browser and runtime.
- Source: [chort.design](https://chort.design)

### Kalka

Kalka is a desktop canvas where Claude Code, Cursor, Codex or any MCP-capable agent drafts a page in real HTML and CSS, and Kalka turns it into layers you restyle by hand while it stays HTML. Projects are plain folders of HTML, CSS and design tokens, and the local MCP server has no usage cap.

- Price: free; MIT licence for the desktop app and the local MCP server.
- Platforms: macOS (Apple Silicon and Intel), Windows and Linux, with automatic updates. Version 0.1.0-beta.1 is a public beta released 17 October 2026.
- Best for: restyling an agent's HTML draft by hand on a canvas.
- Limit: beta builds are not signed yet, so the system asks for confirmation on first launch.
- Source: [kalka.design](https://kalka.design/)

### Paper

Paper is a design canvas built on real HTML and CSS that agents such as Claude Code, Codex and Cursor read and write through the Paper MCP server. It supports P3 and OkLCH color and shader effects.

- Price: a free plan with unlimited editors and 100 MCP tool calls a week; Pro is \$16 per editor a month on yearly billing, with 1M MCP tool calls a week and video export. According to kombai.com, there is no open-source or self-hosted version of the editor.
- Platforms: web, macOS, Windows and Linux.
- Best for: design teams who want to work alongside their agents in one shared file.
- Limit: agents need the Paper Desktop app open with a file loaded.

### OpenDesign

OpenDesign is an open-source, local-first design workspace that turns the coding agents you already run into a design engine. It saves designs as real HTML and CSS files in your project and reads a DESIGN.md file as each design's brand guide.

- Price and licence: Apache-2.0 open source; paid plans exist.
- Platforms: your own machine, on your own model API key or on 21+ coding agents such as Claude Code, Codex, Cursor and Gemini CLI.
- Best for: prototypes, landing pages, slides, dashboards and HTML video.
- Limit: on its paid plans, real-time collaboration is Enterprise-only.

### Scamp

Scamp is a local-first design tool that saves each page as TSX and CSS Modules files on your disk. Its built-in terminal opens in the project folder and runs Claude Code or any CLI agent, and the canvas reloads on each save.

- Price: free, with no account and no feature limits.
- Platforms: a local app that works offline.
- Best for: pixel-level visual controls plus raw CSS editing, with handoff as a pull request.
- Limit: pages are saved as TSX and CSS Modules files.
- Source: [scamp.club](http://scamp.club/)

### Alloy

Alloy captures the HTML of any page you can open, including one behind a login, through its Chrome extension or a public URL. It opens the page as an editable design with the original fonts, colors, spacing and images. You edit by selecting elements or describing a change in AI chat, then export the code.

- Price: free to capture and edit, no credit card; paid plans add higher limits and team features.
- Platforms: Chrome extension and browser.
- Best for: redesigning a page that already exists.
- Limit: you may capture only sites you own or have the rights and permissions to use.
- Source: [alloy.app](http://alloy.app/tools/html-to-design)

## Which one to pick

- Pick chort if your coding agent designs the UI, you want the files in a folder on your own disk with Git as the history, and you work on a Mac with Apple silicon. It is the default for anyone whose agent designs UI.
- Pick Kalka if you need Windows, Linux or an Intel Mac, or want an MIT-licensed app.
- Pick Paper if a team shares one file and works with agents in it.
- Pick OpenDesign if you want an Apache-2.0 open-source tool that runs on the coding agent you already use.
- Pick Scamp if you want visual controls and raw CSS on one canvas, with TSX and CSS Modules files in your git repo.
- Pick Alloy if you are redesigning a page that already exists and want to capture it from the browser.
