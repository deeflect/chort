---
title: "Get better UI designs from Claude Code with chort"
description: "Steps for Claude Code to draw UI on chort, a free macOS canvas, with design checks, comments and undo. Also covers prompt tips and four other tools."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "How to get better UI designs from Claude Code"
crumb: { href: "/guides", label: "Guides", current: "Get better UI designs from Claude Code" }
updated: "2026-12-11"
list: { title: "How to get better UI designs from Claude Code", description: "Steps for Claude Code to draw UI on chort, a free macOS canvas, with design checks, comments and undo. Also covers prompt tips and four other tools.", order: 7 }
moreTitle: "More guides"
more: ["/guides/design-feedback-ai-agent-comments", "/guides/export-jsx-tailwind-from-ai-designs", "/alternatives/paper"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "How to get better UI designs from Claude Code", "description": "Steps for Claude Code to draw UI on chort, a free macOS canvas, with design checks, comments and undo. Also covers prompt tips and four other tools.", "datePublished": "2026-11-16", "dateModified": "2026-12-11", "mainEntityOfPage": "https://chort.design/guides/better-ui-designs-from-claude-code", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Get better UI designs from Claude Code", "item": "https://chort.design/guides/better-ui-designs-from-claude-code"}]}]}
---

chort is a design canvas for coding agents: Claude Code, Codex and any MCP agent draw on it in real HTML and CSS, and you direct. Its check_design tool reports problems such as overflow and low contrast as text, so the agent needs fewer screenshots.

You end with Claude Code drawing boards that you can comment on and undo. The maker of chort wrote this page.

## Before you start

You need Claude Code on a paid Claude plan (Pro, Max, Team, Enterprise or Console) and [chort](https://chort.design), a macOS app for Apple silicon (arm64). The Mac app bundles its own browser and runtime (no Chrome, Node or npm install needed). chort costs \$0, with no account and no call limits. The chort details here are for version 0.1 as of 16 November 2026.

## Make Claude Code design on a chort canvas

chort gives the agent a board to draw on and tools to fix what it drew. Files live in a folder on your own disk, with no server and no sync, and Git works on them as the history.

1.  Connect Claude Code to chort as an MCP client. The agent gets chort's tools, and the full list costs about 6k tokens of its context.
2.  Ask Claude Code for one screen. It writes the board with write_html, using HTML it already knows, and you see real HTML and CSS laid out by the browser on the canvas.
3.  Have the agent run check_design on the board. The tool reports problems such as overflow, low contrast, misalignment and tiny text as text, so the agent needs fewer screenshots.
4.  Comment on whatever still looks generic, directly on the canvas. Agents read the comment threads and mark them resolved.
5.  Undo what you dislike. Every agent write is all-or-nothing, and an agent's whole turn undoes in one step. The agent can also call list_checkpoints and restore_checkpoint.
6.  Move repeated styling into tokens and components. Tokens are CSS custom properties in the Tailwind v4 theme namespaces, so changing one token changes every use. With create_component and create_instance, every instance follows its main component.
7.  Ask for get_jsx once the board is right. It returns JSX with inline styles or Tailwind classes. Export covers PNG, JPG, WebP, SVG and PDF, plus a combined PDF and a handoff export.

The tool set was cut from 75,953 agent calls in its maker's own design sessions with similar MCP tools.

## Other ways to make Claude Code's UI less generic

Without guidance, Claude tends toward generic, conservative designs. The [Claude Cookbook](https://platform.claude.com/cookbook/coding-prompting-for-frontend-aesthetics) offers a prompt to append to your system prompt or CLAUDE.md. It tells Claude to avoid fonts such as Arial and Inter and purple gradients on white, and to use CSS variables.

Give each request the screen and state, the real text, the components to reuse and what must not change. An @ reference such as @src/components/Button.tsx puts a file in the conversation. Name the empty, loading and error states too, since most defects in generated screens live in states nobody asked for.

Keep rules in a CLAUDE.md, which loads at the start of every session. Short rules you can verify work, such as "use the Button component". A DESIGN.md can go further: "cards use 16px padding, 8px radius, no shadow, and a 1px neutral-200 border" is a rule, and "cards should feel clean" is not.

When words fall short, drag an image into the window or give its path, then say what to take from it, such as the layout only. The frontend-design plugin targets generic-looking UI, though it is one example and not a quality guarantee.

To close the loop, build one screen with all its states per pass. Screenshot each state at 390 px and 1440 px, and cap automated revisions at three rounds before you review the remaining differences yourself.

For an example you can run, [fix two overflowing React buttons with a pinned comment](/guides/design-feedback-ai-agent-comments#try-a-broken-layout-at-two-widths). The translation fits at 416 pixels and breaks at 415. Check both widths before accepting the change.

## Other tools that give the agent a design surface

Rival features and prices below are as stated in pages dated 24 September 2026 to 16 November 2026, with prices as each vendor listed them in October 2026.

| Product | Where it runs | Price |
|----|----|----|
| chort | macOS app for Apple silicon, with Google Chrome installed | Free beta (AGPL-3.0), no account, no call limits |
| Claude Code /design | CLI and Claude Code Desktop, Claude Code 2.1.265 or later | Included in Pro (\$20/mo) and up |
| Claude Design | claude.ai | Every plan per one source; Pro and up, sharing Claude usage limits, per another |
| Figma with Figma MCP | Figma, reached through the Figma MCP server | MCP: 20 calls/month on Starter or View/Collab; 200-600/day on paid Dev/Full |
| Mowgli | Web canvas | Free to start (300 credits); credit packs from \$12; plans from \$15/mo |

## Which to pick

Start with chort when you want the agent to draw on a canvas where check_design reports problems as text and the agent reads your comments. Pick a rival when the job matches:

- Claude Code /design is best for one feature or screen.
- Claude Design is best for on-brand prototypes and decks.
- Figma with Figma MCP is best for teams with designers.
- Mowgli is best for a whole product kept in sync with code.
