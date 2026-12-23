---
title: "Check UI problems with chort before screenshots"
description: "Use chort's check_design tool with your coding agent to find overflow and low contrast as text. The beta costs $0."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Check UI problems with chort before screenshots"
crumb: { href: "/guides", label: "Guides", current: "Check UI problems before screenshots" }
updated: "2026-12-18"
list: { title: "Check UI problems with chort before screenshots", description: "Use chort's check_design tool with your coding agent to find overflow and low contrast as text. The beta costs $0.", order: 10 }
moreTitle: "More guides"
more: ["/guides/design-feedback-ai-agent-comments", "/guides/connect-design-canvas-to-claude-code-mcp", "/guides/export-jsx-tailwind-from-ai-designs"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Check UI problems with chort before screenshots", "description": "Use chort's check_design tool with your coding agent to find overflow and low contrast as text. The beta costs $0.", "datePublished": "2026-12-18", "dateModified": "2026-12-18", "mainEntityOfPage": "https://chort.design/guides/check-design-overflow-contrast-without-screenshots", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Check UI problems before screenshots", "item": "https://chort.design/guides/check-design-overflow-contrast-without-screenshots"}]}]}
---

Connect your coding agent to [chort](https://chort.design) with the `?profile=core` MCP profile, then call `check_design` for text diagnostics. chort can report overflow, low contrast, misalignment and tiny text before you take screenshots.

## Before you start

chort v0.1.19 runs on macOS with Apple silicon (arm64). The product facts for this version were refreshed on 10 December 2026.

You need a coding agent that can connect through MCP, such as Claude Code, Codex, Antigravity, Gemini CLI or OpenCode. The app bundles its own browser and runtime, so you do not need to install Chrome, Node or npm for screenshots and export.

The beta costs $0, with no account or call limits. The [public repository](https://github.com/deeflect/chort) contains the source and releases under AGPL-3.0.

## How do you get text diagnostics?

chort gives your agent a `check_design` tool for inspecting design problems as text. Start with the core MCP profile, then ask the agent to check the board before it takes a screenshot.

1. **Install the app.** Get the signed, Apple-notarized DMG for v0.1.19 from GitHub Releases, or install the Homebrew cask from `deeflect/homebrew-tap`. The Mac app has auto-updates built in.

2. **Connect your agent using `?profile=core`.** The MCP server runs locally inside the app. The core profile exposes 44 tools and uses about 6k tokens of agent context. Its tool set was trimmed from 75,953 agent calls in Dee's design sessions with similar MCP tools.

3. **Ask the agent to write a board with `write_html`.** In Design mode, the agent writes real HTML and CSS artboards over MCP, and the browser lays out the document. You can watch the board on the canvas and make edits yourself.

4. **Ask the agent to call `check_design`.** The tool returns design problems as text, including issues such as overflow, low contrast, misalignment and tiny text. Your agent can use those diagnostics instead of taking repeated screenshots just to find problems.

5. **Ask the agent to edit the affected nodes.** It can use `update_styles` for styles or `set_text_content` for text. Other node tools include `duplicate_nodes`, `move_nodes` and `delete_nodes`.

6. **Ask for a headless screenshot when you need to inspect the result visually.** Screenshots run in a headless browser, so the agent can work without the app window open.

## How do you direct and undo changes?

chort lets you comment on the canvas while the agent works. Agent writes are atomic, and an agent's whole turn undoes in one step.

1. **Add a comment on the canvas.** The agent can read the comment thread and mark it resolved. Use the thread to direct an edit alongside the text returned by `check_design`.

2. **Ask the agent to list checkpoints with `list_checkpoints`.** The agent can see the available checkpoints before restoring one.

3. **Ask the agent to use `restore_checkpoint` when you want to restore a checkpoint.** You can also undo an agent's whole turn in one step.

Documents live in `~/Documents/chort` on your own disk. There is no hosted server or sync, and Git works on the files as the history.

## How do you reuse the design in code?

chort supports reusable components, Tailwind v4 theme tokens and JSX output. Code (Beta) mode also opens local projects or linked React 19 and Tailwind v4 Vite repos.

1. **Ask the agent to create a component with `create_component`.** A main component can have instances that follow it. The agent can use `create_instance` to add one or `detach_instance` to detach one.

2. **Change a design token.** Tokens are CSS custom properties in the Tailwind v4 theme namespaces. Every use follows when you change a token.

3. **Ask the agent to call `get_jsx`.** The tool returns JSX with inline styles or Tailwind classes.

4. **Open a project in Code (Beta) mode.** It supports local `.chort-code` projects and linked React 19 and Tailwind v4 Vite repos. This mode includes live boards, a Technical System view, inline edits and the `chort code` CLI.
