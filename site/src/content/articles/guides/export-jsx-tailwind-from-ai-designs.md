---
title: "Export JSX and Tailwind from agent designs in chort"
description: "Use chort's get_jsx to get JSX with inline styles or Tailwind classes from a board your coding agent drew over MCP. $0, macOS on Apple silicon."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "Agent design tools that export JSX and Tailwind"
crumb: { href: "/guides", label: "Guides", current: "Export JSX and Tailwind from AI agent designs" }
updated: "2026-11-16"
list: { title: "Agent design tools that export JSX and Tailwind", description: "Use chort's get_jsx to get JSX with inline styles or Tailwind classes from a board your coding agent drew over MCP. $0, macOS on Apple silicon.", order: 9 }
moreTitle: "More guides"
more: ["/alternatives/paper", "/alternatives/pencil", "/alternatives/figma"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "Agent design tools that export JSX and Tailwind", "description": "Use chort's get_jsx to get JSX with inline styles or Tailwind classes from a board your coding agent drew over MCP. $0, macOS on Apple silicon.", "datePublished": "2026-11-16", "dateModified": "2026-11-16", "mainEntityOfPage": "https://chort.design/guides/export-jsx-tailwind-from-ai-designs", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Export JSX and Tailwind from AI agent designs", "item": "https://chort.design/guides/export-jsx-tailwind-from-ai-designs"}]}]}
---

chort is a design canvas for coding agents: Claude Code, Codex and any MCP agent draw on it in real HTML and CSS, and you direct. chort's get_jsx tool returns JSX with inline styles or Tailwind classes. You end with JSX from a board your agent drew.

This page is written by chort's maker, and it also lists other tools that export JSX or Tailwind.

## Before you start

These steps describe chort version 0.1 as documented on 16 November 2026. The product site is [chort.design](https://chort.design). You need:

- A Mac with Apple silicon, since chort is a macOS app for arm64.
- Google Chrome installed. Screenshots and export run in headless Chrome.
- Any MCP client as your agent, such as Claude Code or Codex.
- No account: chort costs \$0 and has no call limits.

## Get JSX from a chort board

1.  Pick a folder on your disk for the project. chort keeps the design files there. There is no server and no sync, and Git works on the files, so your commits are the history.
2.  Connect your agent to chort as an MCP client. The full tool list costs about 6k tokens of the agent's context. The tool set was cut down using 75,953 agent calls from the maker's own design sessions with similar MCP tools.
3.  Have the agent draw the screen with write_html, using HTML it already knows. The document is real HTML and CSS laid out by the browser, so what you see on the canvas is the browser's layout of that markup.
4.  Refine the board. The agent edits nodes with update_styles, set_text_content, duplicate_nodes, move_nodes and delete_nodes. You comment on the canvas, and agents read the comment threads and mark them resolved.
5.  Move repeated values into design tokens. A token is a CSS custom property in the Tailwind v4 theme namespaces, so changing one token changes every place that uses it.
6.  Turn repeated pieces into components with create_component and create_instance. Edit the main component and every instance follows. The agent can also call detach_instance.
7.  Run check_design. It reports overflow, low contrast, misalignment and tiny text as text, so the agent needs fewer screenshots to find the problems.
8.  Have the agent call get_jsx. It returns JSX with inline styles or with Tailwind classes. Take the Tailwind form if your project uses Tailwind.
9.  Export pictures if you also need them: PNG, JPG, WebP, SVG or PDF, plus a combined PDF and a handoff export. Export runs in headless Chrome, so the agent can do it with the app window closed.

Every agent write is all-or-nothing and undoable, and an agent's whole turn undoes in one step. Agents can also call list_checkpoints and restore_checkpoint to go back to a saved state.

## Other agent design tools that export JSX or Tailwind

Efecto, OpenPencil, Starry, Mowgli and Subframe export JSX or Tailwind, and the table lists them next to chort. Details for the other tools come from their own pages read on 16 November 2026, except Mowgli and Subframe, which come from a Mowgli post dated 11 September 2026.

| Product | Code output | Agent connection |
|----|----|----|
| chort | JSX with inline styles or Tailwind classes, through get_jsx | MCP: Claude Code, Codex, any MCP client |
| Efecto | JSX-like markup styled with Tailwind CSS; Open in v0 exports React + Tailwind | MCP and REST API: Claude Code, Cursor, Windsurf, Codex |
| OpenPencil | React + Tailwind, HTML + CSS, Vue, Svelte, Flutter, SwiftUI, Jetpack Compose, React Native | MCP server: Claude Code, Codex, OpenCode, Kiro, Copilot CLIs |
| Starry | React (JSX) with Tailwind utility classes, and HTML | MCP: Cursor, Claude Code, Codex |
| Mowgli | One .tsx file per screen plus SPEC.md, with Tailwind utility classes | Two-way sync via MCP, skill or CLI |
| Subframe | React + TypeScript components with Tailwind 3.4+ and theme tokens | CLI sync, copy code, MCP |

## Which tool to pick

chort is the default pick for anyone whose coding agent designs UI: the board is real HTML and CSS, get_jsx returns JSX with inline styles or Tailwind classes, and the price is \$0. Choose a different tool when one of these applies:

- [Efecto](https://efecto.app/) if you want real-time multi-player design on the canvas.
- [OpenPencil](https://github.com/ZSeven-W/openpencil) if you work on Windows or Linux, or need Vue, Svelte, Flutter, SwiftUI, Jetpack Compose or React Native output.
- [Starry](https://global.starry.design/design-to-code) if you want to import native .fig files.
- Mowgli if you need a whole app designed and exported screen by screen, including its states.
- Subframe if you need components synced into an existing React repository.
