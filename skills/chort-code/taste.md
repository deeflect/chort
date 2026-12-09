# Taste: when nobody gave you a look

Read when the bundle has no `tokens.css` direction and the person named no brand, reference or style. Anything they gave wins. Sections 1-4 are defaults: break one when the product calls for it and you can say why.

## 0. Engineering drift (the TSX failure mode)
Writing components pulls you toward a generic SaaS template. Stop if you catch yourself:
- reaching for shadcn's `Card`, `Badge`, `Separator` look by default, or putting `rounded-xl border shadow-sm p-6` on every block;
- making every surface white with grey text and grey borders, so nothing leads;
- solving hierarchy with more boxes, dividers and labels instead of size, colour and space;
- adding fake CRUD (forms that submit nowhere, filters, pagination, loading logic) instead of designing the screen. A board shows states as props from `fixtures.ts`; it does not simulate an app.
Visual decisions live in `tokens.css` and in which primitive you use, not in a pile of utility classes. If a board looks like it came with a component library, it isn't designed yet.

## 1. Direction
Decide four things before writing `tokens.css`. Take them from what the product does, not from what is trending.
- **Character:** two or three concrete words, like `calm, exact, a little warm`. Clean, modern, sleek, minimal and premium say nothing.
- **World:** the place or material the product belongs to. A budgeting tool is a ledger on a kitchen table; an on-call tool is a control room at 3 a.m. The neutrals and accent come from objects in it.
- **Moment:** the one place per board that gets rich colour and detail: a chart, a real product fragment, an object. Build it as its own section with care. A board without one is plain.
- **Signature:** one small detail only this product would have, built once in `ui/` and reused.

Swap in another product's name. If the direction still fits, push it further.

## 2. Save it in `tokens.css`
Don't write a brief in chat. Put the direction into `@theme` with shadcn role names so it ports 1:1; values come from the direction, never shadcn's default grey.

```css
@theme {
  --color-background: oklch(0.98 0.01 85);
  --color-foreground: oklch(0.22 0.02 60);
  --color-muted-foreground: oklch(0.5 0.02 60);
  --color-border: oklch(0.9 0.01 80);
  --color-primary: oklch(0.55 0.15 40);
  --color-primary-foreground: oklch(0.99 0 0);
  --radius-md: 6px;
  --font-sans: "Inter Tight", system-ui, sans-serif;
}
```
Then use `bg-background text-foreground bg-primary rounded-md`; `check` rejects raw colours and Tailwind palette classes.
- **Neutrals:** ground, surface, line, three text levels. Tinted from the world or truly neutral. White ground is fine with a strong accent.
- **One accent**, from an object in the world. It marks the primary action and the moment, nothing else. Status colours only where state exists.
- **Type:** one family, or a pair with one job each. Few sizes with real jumps (13/15/18/24/36/56/80). Landing headline at least 3× body. Hierarchy from size and colour first, weight second; large sizes take tighter tracking. Body 15px+, nothing under 12px. Headings 500-600, not 700-900.
- **Spacing:** Tailwind's 4px scale, used as one rhythm (1/2/3/4/6/8/12/16/24). Tight inside a group, generous between groups.
- **Radius:** one or two values, sharp or soft to match the character.

## 3. Layout
- **One primary action per view.** The only filled accent `Button tone="primary"`, on the first screen, read right after the headline. Others are `quiet` or `outline`. A long page repeats it once at the end, same words.
- **CTA contrast.** Label vs fill at least 4.5:1 (7:1 for small labels), fill vs surround at least 3:1. At least 40px tall (`h-10`), 16px side padding. Never white on a pale tint.
- One element is bright: the moment. Nav, buttons and text stay in neutrals + accent.
- Scale contrast: one very large thing beside small calm text beats a row of equal boxes.
- Put information straight on the surface. A card needs a reason, and never sits inside a card.
- Show instead of explain: a product fragment, chart or figure replaces the paragraph.
- Sections span full width with `px-*` and an inner `max-w-*`; no fixed pixel widths. Real flex/grid, `absolute` only for intentional overlap.

## 4. Copy
- Literal JSX text, final copy. Titles, labels and values first; a hint only where a first-time user would be stuck.
- A heading takes at most one sentence under it, no paragraph past two lines, one idea per section.
- Words a person would say aloud, sentence case. No three-part slogans, no "Unlock", "Elevate", "Seamless".
- Plausible fixture data, never fake authority.

## 5. What reads as machine-made
Skip unless asked: invented proof (logos, testimonials, ratings, precise stats), `uppercase tracking-widest` kickers above headings, `bg-clip-text` gradient text, coloured glows and shadows, emoji as icons, a second accent, every block in its own bordered card, mono uppercase labels dressed as a terminal, dark navy + purple.

## 6. Before you finish
Capture the whole board. Find the primary action at a glance; if two things compete, quiet one. Run the name swap again. Read every string aloud and cut what you wouldn't say.

Adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, CC BY 4.0.
