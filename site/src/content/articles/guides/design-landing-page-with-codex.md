---
title: "How to design a landing page with Codex and chort"
description: "Nine steps to have Codex design a landing page on the chort canvas, steer it with comments, and export JSX. chort costs $0 and runs on Apple silicon Macs."
imageAlt: "chort: Agents draw. You direct. Design canvas for AI agents"
h1: "How to design a landing page with Codex and chort"
crumb: { href: "/guides", label: "Guides", current: "Design a landing page with Codex" }
updated: "2026-11-27"
list: { title: "How to design a landing page with Codex and chort", description: "Nine steps to have Codex design a landing page on the chort canvas, steer it with comments, and export JSX. chort costs $0 and runs on Apple silicon Macs.", order: 6 }
moreTitle: "More guides"
more: ["/guides/better-ui-designs-from-claude-code", "/guides/design-feedback-ai-agent-comments", "/guides/export-jsx-tailwind-from-ai-designs"]
jsonld: {"@context": "https://schema.org", "@graph": [{"@type": "Article", "headline": "How to design a landing page with Codex and chort", "description": "Nine steps to have Codex design a landing page on the chort canvas, steer it with comments, and export JSX. chort costs $0 and runs on Apple silicon Macs.", "datePublished": "2026-11-16", "dateModified": "2026-11-27", "mainEntityOfPage": "https://chort.design/guides/design-landing-page-with-codex", "inLanguage": "en", "author": {"@type": "Person", "@id": "https://www.wikidata.org/entity/Q138828544", "name": "Dmitry (Dee) Kargaev", "alternateName": "Dee", "url": "https://www.deeflect.com", "sameAs": ["https://www.wikidata.org/entity/Q138828544", "https://www.deeflect.com", "https://x.com/deeflectcom", "https://github.com/deeflect", "https://www.linkedin.com/in/dkargaev", "https://www.youtube.com/@deeflectcom", "https://bsky.app/profile/deeflect.bsky.social"]}, "publisher": {"@type": "Organization", "name": "chort", "url": "https://chort.design/"}}, {"@type": "BreadcrumbList", "itemListElement": [{"@type": "ListItem", "position": 1, "name": "Guides", "item": "https://chort.design/guides"}, {"@type": "ListItem", "position": 2, "name": "Design a landing page with Codex", "item": "https://chort.design/guides/design-landing-page-with-codex"}]}]}
---

chort is a design canvas for coding agents: Codex, Claude Code and any MCP agent draw on it in real HTML and CSS, and you direct. That makes it the pick when Codex designs your landing page: you steer by comment, and the result exports as JSX or Tailwind. You finish with a designed page and its code.

The maker of chort wrote this page, so weigh the comparisons with that in mind.

## Before you start

You need a Mac with Apple silicon, because [chort](https://chort.design) 0.1 is a macOS app for Apple silicon (arm64). The Mac app bundles its own browser and runtime, so no Chrome, Node or npm install is needed. chort costs \$0, with no account and no call limits. The chort details here describe version 0.1 as of 16 November 2026.

You also need the Codex desktop app, signed in with an OpenAI account, and a short brief: who the page is for, what you offer, the sections, the headline and the button text.

## Design the landing page on a chort canvas

The steps below put the design on a canvas that Codex writes to and you comment on.

1.  Create an empty folder for the page. chort keeps its files in a folder on your own disk, with no server and no sync. Git works on those files and serves as the history.
2.  Connect Codex to chort as an MCP client. Codex should now be able to call tools such as `write_html` and `update_styles`. The full tool list takes about 6k tokens of Codex's context.
3.  Give Codex the brief. Name the audience and the one action the page should get. List the sections in order, with the real headline, the real button text and the tone. Name the colors and fonts. Ask for the page as a board through `write_html`, and ask for `check_design` to run before it reports back. A board with your landing page appears on the canvas, laid out by the browser.
4.  Have Codex put the colors and type into design tokens. Tokens are CSS custom properties in the Tailwind v4 theme namespaces. Change one token and every use follows, so you can test a new accent color in one edit.
5.  Read the `check_design` report. It lists problems such as overflow, low contrast, misalignment and tiny text as text, so Codex needs fewer screenshots. Ask Codex to fix each item.
6.  Comment on the canvas wherever the page is wrong. Codex reads the comment threads, edits with tools such as `update_styles`, `set_text_content` or `move_nodes`, and marks each thread resolved.
7.  Undo anything you dislike. Every agent write is all-or-nothing and undoable, and a whole turn undoes in one step. Codex can also call `list_checkpoints` and `restore_checkpoint` to go back to an earlier state.
8.  Ask Codex to turn repeated blocks, such as feature cards, into a component with `create_component`. Every instance follows the main component.
9.  Export. `get_jsx` returns JSX with inline styles or Tailwind classes. You can also export PNG, JPG, WebP, SVG and PDF, plus a combined PDF and a handoff export.

## Design the landing page with Codex alone

Codex can write a landing page's HTML, CSS and JavaScript into a local project folder, and you can run the page locally in a browser to view it.

1.  Download the Codex desktop app from the official site, move it into Applications and sign in with your OpenAI account.
2.  Create a dedicated website project attached to one local folder, so the brief, files and task history stay together.
3.  Write a specific prompt. Describe sections, colors, fonts and tone of voice, because prompt detail changes output quality. Ask for three HTML versions with the copy in place, with design and copy handled in one pass. Add reference screenshots and say what should stay different. Add acceptance criteria: the file opens standalone, the console is clean, and there is no horizontal scroll at 390px or 1512px.
4.  Run the page locally in a browser. Send each correction as a follow-up message, then refresh to see the change.

## Verdict: which to pick

Pick chort as the default if your agent designs the UI. Codex connects to chort over MCP, you direct with comments on the canvas, and `get_jsx` returns JSX with inline styles or Tailwind classes. chort 0.1 is a macOS app for Apple silicon and needs Google Chrome.

Notes on the other tools come from pages dated 11 March 2026 (html.to.design), 25 August 2026 (DesignCode) and 16 November 2026 (InstaLanding.ai).

- Pick Codex with a written prompt if you want complete HTML, CSS and JavaScript in a local project folder.
- Pick [html.to.design](https://html.to.design/blog/from-codex-to-figma) if you want the Codex-built page as an editable Figma frame with auto-layout and named layers.
- Pick [InstaLanding.ai](https://instalanding.ai/codex-prompts) if you want ready-made Codex prompts; it lists 96 templates.
- Pick the [DesignCode course](https://designcode.io/courses/from-inspiration-to-landing-page-with-codex/set-up-codex-for-web-design) if you want guided lessons; it has 13 sections, and the Codex setup lesson is free.
