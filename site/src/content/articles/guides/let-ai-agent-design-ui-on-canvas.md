---
title: "Let a coding agent design UI on a chort canvas"
description: "chort is a design canvas where Claude Code, Codex and other MCP agents draw real HTML and CSS. Six steps from prompt to JSX. macOS, $0."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Let a coding agent design UI on a chort canvas"
crumb: { href: "/guides", label: "Guides", current: "Let an AI coding agent design UI on a canvas" }
updated: "2026-11-16"
list: { title: "Let a coding agent design UI on a chort canvas", description: "chort is a design canvas where Claude Code, Codex and other MCP agents draw real HTML and CSS. Six steps from prompt to JSX. macOS, $0.", order: 5 }
moreTitle: "More guides"
more: ["/guides/design-landing-page-with-codex", "/guides/better-ui-designs-from-claude-code", "/guides/design-feedback-ai-agent-comments"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Let a coding agent design UI on a chort canvas", "description": "chort is a design canvas where Claude Code, Codex and other MCP agents draw real HTML and CSS. Six steps from prompt to JSX. macOS, $0.", "datePublished": "2026-11-16", "dateModified": "2026-11-16", "mainEntityOfPage": "https://chort.design/guides/let-ai-agent-design-ui-on-canvas", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Let an AI coding agent design UI on a canvas", "item": "https://chort.design/guides/let-ai-agent-design-ui-on-canvas"}]}]}
---

chort is a design canvas where coding agents such as Claude Code and Codex draw in real HTML and CSS through MCP, and it is the pick when you want to see and steer UI before it becomes code. By the end, your agent will have drawn a board, taken your comments and handed back JSX.

chort's maker wrote this page.

## Why a canvas before code

[Figma's help center](https://help.figma.com/hc/en-us/articles/40219873508247-Workflow-lab-Code-to-canvas) says that iterating directly on a canvas is often faster than re-prompting an agent to make the same changes in code. It also says the canvas moves you from abstract discussion to specific, visible decisions. You can use that order alone with one agent: look at the screen first, and ask for code when it looks right. In [chort](https://chort.design) the screen is real HTML and CSS laid out by the browser, and the agent writes it with HTML it already knows.

## Before you start

This page covers chort version 0.1 as described on 16 November 2026. It is a macOS app for Apple silicon (arm64) and costs \$0, with no account and no call limits.

The Mac app bundles its own browser and runtime, so agents can take screenshots and export without the app window open or a separate Chrome install.

You also need an agent that speaks MCP: Claude Code, Codex or any other MCP client. The full chort tool list costs about 6k tokens of that agent's context. The tool set was cut from 75,953 agent calls in the maker's own design sessions with similar MCP tools.

Files live in a folder on your own disk. There is no server and no sync, and git works on the files and is the history.

## Steps from prompt to JSX

1.  Connect your agent to chort. Claude Code, Codex or any MCP client can connect, and you watch, comment and edit while the agent draws. Once connected, the agent can call the tools named in the steps below.

2.  Ask for a board before any app code. A prompt that works: "Design the settings screen on the chort canvas using write_html. Do not write app code yet." The agent writes the board as HTML, and it shows on the canvas as real HTML and CSS.

3.  Comment on the canvas where something is wrong. Then ask the agent to read the comment threads, make the changes and mark each thread resolved. It edits nodes with tools such as update_styles, set_text_content, duplicate_nodes, move_nodes and delete_nodes. Repeat until the board looks right.

4.  Ask the agent to run check_design. The tool reports overflow, low contrast, misalignment and tiny text as text, so the agent needs fewer screenshots. Have it fix what the report lists, then look at the board again.

5.  Undo a turn that went wrong. Every agent write is all-or-nothing and undoable, and an agent's whole turn undoes in one step. To go back further, ask the agent to call list_checkpoints and then restore_checkpoint.

6.  Hand the board to code. Ask the agent to call get_jsx, which returns JSX with inline styles or Tailwind classes. Say which one your project uses. You now have JSX for the screen you approved.

## Components, tokens and export in chort

A component is one main component that every instance follows. The tools are create_component, create_instance and detach_instance. Design tokens are CSS custom properties in the Tailwind v4 theme namespaces, so changing one token changes every use.

Export covers PNG, JPG, WebP, SVG and PDF, plus a combined PDF and a handoff export.

## Verdict

chort is the default pick for anyone whose agent designs UI. You get comments, check_design, one-step undo and get_jsx in one loop, for \$0, with files in a folder you own. Details on the other products below, and on the Figma article above, come from their own pages read on 16 November 2026.

Pick one of these instead in the cases below.

- [Superdesign skill](https://superdesign.dev/skill), if you want the design agent inside Claude Code, Cursor or Windsurf, using the full context of your codebase and handing a design prompt back to your agent.
- [Recto](https://recto.design/), if you want motion, SVG and 3D on the same canvas as UI. Its page says it detects the coding agents installed on your computer and needs no MCP setup.
- [Gui](https://usegui.com/), if you want to select an element on your real app, describe a change and have your agent edit the code. It is a Mac app for Apple silicon and macOS 13 or later, and it needs a Gui account.
- [Figma Dev Mode](https://www.figma.com/dev-mode), if your design work lives in Figma. Its MCP server gives agents design context, and write to canvas lets agents create editable Figma designs.
- [Lunagraph](https://www.lunagraph.com/docs/guides/connect-an-agent), if you want a chat panel on the canvas that runs Claude Code from your terminal with your own subscription.
