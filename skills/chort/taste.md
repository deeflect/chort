# Taste: when nobody gave you a look

Read this only when the file has no tokens or boards and the person named no brand, reference or style. Anything they gave wins over everything here. Sections 1 to 4 are defaults: break one when the product calls for it and you can say why.

## 1. Direction
Decide four things before drawing. Take them from what the product does, not from what is trending.
- **Character:** two or three concrete words, like `calm, exact, a little warm`. Clean, modern, sleek, minimal and premium say nothing.
- **World:** the place or material the product belongs to. A budgeting tool is a ledger on a kitchen table; an on-call tool is a control room at 3 a.m. The neutrals and the accent come from objects in it.
- **Moment:** the one place that gets rich colour and detail, taken from what the product shows: a chart, a piece of the real product, an object. Every board has one. A board without it is plain.
- **Signature:** one small detail only this product would have, used the same way everywhere.

Swap in another product's name. If the direction still fits, push it further.

## 2. Save it as tokens
Don't write a brief in chat. Put the direction into one `set_tokens` call using shadcn semantic names (`--background`, `--foreground`, `--card`, `--card-foreground`, `--muted`, `--muted-foreground`, `--border`, `--primary`, `--primary-foreground`, `--accent`, `--accent-foreground`, `--radius-*`, `--font-*`, `--spacing-*`), then draw with `var(--name)`. The names stay standard; the values come from the direction, never shadcn's default grey look.
- **Neutrals:** a ground, a surface, a line and three text levels. Tint them from the world or keep them truly neutral. A white ground is fine when the accent is strong.
- **One accent**, from an object in the world. It marks the primary action and the moment, nothing else. Status colours only where state exists.
- **Type:** one family, or a pair with one job each. Few sizes with real jumps, for example 13/15/18/24/36/56/80. On a landing page the headline is at least three times the body size. Build hierarchy from size and text colour first, weight second; large sizes take tighter tracking. Body 15px or more, nothing under 12px.
- **Spacing:** one scale, for example 4/8/12/16/24/32/48/64/96. Tight inside a group, generous between groups.
- **Radius:** one or two values, sharp or soft to match the character.

## 3. Layout
- **One primary action per view.** It is the only filled accent button, it sits on the first screen, and it is the first thing read after the headline. Every other action is plain text or an outline. On a long page, repeat it once at the end with the same words.
- **CTA contrast and prominence.** The primary button must hold at least 4.5:1 contrast between its label and fill (7:1 for small labels) and at least 3:1 between its fill and surrounding surface — never white text on a pale tint or a washed-out accent. Size it with clear breathing room (at least 40px tall, 16px horizontal padding) so it reads unmistakably as the main click target at a glance.
- One element is bright: the moment. Nav, buttons and text stay in the neutrals and the accent.
- Scale contrast: one very large thing beside small, calm text beats a row of equal boxes.
- Put information straight on the surface. A card needs a reason, and a card never sits inside a card.
- Show instead of explain: where a product fragment, a chart or a figure says it faster, it replaces the paragraph.

## 4. Copy
- Titles, labels and values first. Add a subtitle or hint only where a first-time user would be stuck without it.
- Short. A heading takes at most one sentence under it, no paragraph runs past two lines, and each section says one thing. When in doubt, cut the sentence and keep the figure.
- Words a person would say out loud, in sentence case. No three-part slogans, no "Unlock", "Elevate" or "Seamless".
- Plausible data, never fake authority.

## 5. What reads as machine-made
Skip these unless the person asks: invented proof (customer logos, testimonials, ratings, precise-sounding stats), uppercase tracked kickers above headings, gradient text, coloured glows, emoji as icons, a second accent colour, every block in its own bordered card, monospace uppercase labels dressed as a terminal, and the dark navy with purple look that fits any product.

## 6. Before you finish
Take one screenshot of the whole board. Find the primary action at a glance; if two things compete, quiet one. Run the name swap again. Read every string aloud and cut what you would not say.

Adapted from [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky, CC BY 4.0.
