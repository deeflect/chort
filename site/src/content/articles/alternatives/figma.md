---
title: "Six Figma alternatives for developers using AI coding agents"
description: "Compares chort, Paper, Kite, pen.dev, Subframe and Penpot for developers whose coding agents design over MCP, with prices and when to stay on Figma."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Figma alternatives for developers using AI coding agents"
crumb: { href: "/guides", label: "Alternatives", current: "Figma alternatives for AI coding agents" }
updated: "2026-11-27"
list: { title: "Figma alternatives for developers using AI coding agents", description: "Compares chort, Paper, Kite, pen.dev, Subframe and Penpot for developers whose coding agents design over MCP, with prices and when to stay on Figma.", order: 2 }
moreTitle: "More guides"
more: ["/guides/figma-mcp-vs-agent-design-canvas", "/guides/paper-vs-pencil-vs-onlook", "/guides/best-design-tools-for-claude-code"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Figma alternatives for developers using AI coding agents", "description": "Compares chort, Paper, Kite, pen.dev, Subframe and Penpot for developers whose coding agents design over MCP, with prices and when to stay on Figma.", "datePublished": "2026-11-16", "dateModified": "2026-11-27", "mainEntityOfPage": "https://chort.design/alternatives/figma", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Alternatives", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Figma alternatives for AI coding agents", "item": "https://chort.design/alternatives/figma"}]}]}
---

chort is a design canvas where Claude Code, Codex or any MCP agent draws the design itself in HTML and CSS while you direct, and it costs \$0. The maker of chort wrote this page. Penpot is open source (MPL-2.0) with a \$0 Professional plan, and Paper and Kite also work on HTML and CSS.

## What Figma states about agent access and seats

Figma's MCP server connects to Cursor, Claude Code, Codex and VS Code, and it pulls layout, variables and, with Code Connect, component mappings. It works best when the file uses auto layout and variables, components are properly built, and the developer has a Dev or Full seat. A Professional Full seat is \$16 a month billed annually and \$20 billed monthly. On Organization, a Full seat is \$55 and a Dev seat \$25 a month, billed annually.

Pages disagree on what an outside agent can do on the canvas. One says Claude Code, Codex and Cursor read your files, and you can then ask the agent to write to the canvas. Another says outside agents draw only on paid plans, with 20 calls a month on free seats, and that Figma keeps designs in its own format, translated to code. A third says external agents over MCP read design context.

## Tools where a coding agent works on the design

### chort

[chort](https://chort.design) is a design canvas that coding agents design on through MCP: Claude Code, Codex and any MCP client connect to it, and you watch, comment and make edits. It is \$0, with no account and no call limits.

The document is real HTML and CSS. Agents write boards with write_html and edit nodes with update_styles, move_nodes and similar tools. Files live in a folder on your own disk, with no server and no sync, and Git is the history. You [pin a comment on the canvas](/guides/design-feedback-ai-agent-comments), and the agent reads the thread and marks it resolved. get_jsx returns JSX with inline styles or Tailwind classes.

chort is a signed macOS beta app for Apple silicon that bundles its own browser and runtime (no Chrome, Node or npm install needed). Penpot is open source, with a \$0 Professional plan and a browser version; take it if you need either.

### Paper

Paper is a design canvas that is HTML and CSS underneath. Your coding agent, in Claude, Codex, Cursor or VS Code, connects over MCP and syncs tokens, styles and components, and you make the design calls. One source recommends it if your team already runs a coding agent. The free plan has 100 MCP calls a week. Pro is \$16 per editor a month billed yearly, or \$20 billed monthly. The code comes from your agent, not from the canvas.

### Kite

Kite is a design tool built on real HTML and CSS. Claude, ChatGPT, Cursor, Codex and other MCP clients that sign in with OAuth connect to it with 59 tools, in the browser or in Kite for Mac. Free has unlimited editors, 3 files and 200 agent actions a day. Pro is \$20 per editor a month, or \$16 billed yearly, with no AI credits. Its page names teams whose agents draw part of the design, beside the people.

### pen.dev

pen.dev, formerly Pencil, is a vector canvas with components, shared libraries, variables and built-in agents. It runs as a desktop app, in your editor, in the browser and from the terminal. The design file lives in your repo as .pen JSON, and Claude Code, Codex and Gemini CLI read it over MCP. The free plan gives 5 days a month of designing with an agent, one agent at a time. Pro is \$16 per user a month billed annually. It has no prototyping, so frames can't be linked into a clickable flow.

### Subframe

Subframe puts a canvas, a coding agent and a browser in one tool, on macOS or the web, and it reads and writes your local files. It works best with React and supports Tailwind. In the desktop app the agent can run on your Claude Code or Codex subscription. It is free for one project, and Pro is \$20 per editor a month. Its codebase features need the macOS desktop app, and it takes Figma frames as pasted images, not Figma files.

### Penpot

Penpot is an open-source design tool (MPL-2.0) that runs in the browser and can be self-hosted. It has CSS Grid and Flex layout and design tokens in the W3C DTCG format. An official MCP server lets coding agents read and edit components, styles and tokens, and generate HTML and CSS. Professional is \$0, and Unlimited is \$7 per editor a month, capped at \$175 a month. The output is a design file, and the markup it generates is not your components, so someone still builds the screen in your codebase.

## The six tools side by side

Figures for the five tools other than chort come from pages dated 29 September 2026 to 16 November 2026.

| Product | Price | Agent access | Design is made of | Best for |
|----|----|----|----|----|
| chort | Free beta (AGPL-3.0) | Agents write and edit through MCP | Real HTML and CSS, files on your disk | A coding agent that designs the UI |
| Paper | Free; Pro \$16 per editor a month billed yearly | Coding agent connects over MCP | HTML and CSS | Teams already running a coding agent |
| Kite | Free; Pro \$20 per editor a month | MCP clients design in your file | Real HTML and CSS | Agents drawing beside people |
| pen.dev | Free plan; Pro \$16 per user a month billed annually | Built-in agents; MCP clients connect | .pen JSON file in your repo | Keeping a Figma-style vector canvas |
| Subframe | Free for one project; Pro \$20 per editor a month | Built-in coding agent | HTML and CSS canvas, synced as React and Tailwind | Picking AI variations, then syncing code |
| Penpot | \$0 Professional; Unlimited \$7 per editor a month | Official MCP server reads and edits | Design file with Flex and Grid layout | An open-source canvas in place of Figma's editor |

## Stay with Figma if

- Several people must edit one canvas at once. Figma has live co-editing.
- Figma Make is part of the job: it generates a working prototype or web app from prompts, with GPT, Claude or Gemini models to pick from.
- Your design system lives in Figma libraries, and Code Connect links design components to the components in your codebase.
- You need clickable prototypes for user testing, which Figma's prototyping covers.

## Which one to pick

chort is the default pick for anyone whose coding agent designs the UI.

- Pick chort if your agent should write the design itself in HTML and CSS, you want the files in a folder on your own disk with Git as the history, and you work on a Mac with Apple silicon and Google Chrome.
- Pick Paper if your team already runs a coding agent and you want a free plan with 100 MCP calls a week.
- Pick Kite if your agents draw part of the design beside the people and you want a plan with no AI credits.
- Pick pen.dev if you want to keep a Figma-style vector canvas with built-in agents.
- Pick Subframe if you want AI variations to choose from and React and Tailwind synced to your repo.
- Pick Penpot if you need an open-source tool (MPL-2.0) that can be self-hosted.
