// Selection colours: every colour the selection and its descendants paint with, through declarations a control claims.
// Raw CSS rows are never read or rewritten here.
import type { Doc, Node, Style } from '../../shared/types.ts';
import { formatCss, parseCss } from './color.ts';
import { unclaimed, type SetStylesArgs } from './model.ts';

const PAINT = /^(?:background(?:-color|-image)?|color|border(?:-(?:top|right|bottom|left))?(?:-color)?|outline(?:-color)?|-webkit-text-stroke(?:-color)?|fill|stroke|box-shadow|text-shadow)$/;
// url() is matched only so a colour-looking fragment inside it is skipped.
const FIND = /url\([^)]*\)|#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|color)\([^()]*\)|var\(--[\w-]+\)/gi;

// Colours written inside svg markup: paint attributes, and the same properties in style attributes.
const MARKUP = /(\s)(fill|stroke|stop-color|flood-color|style)(\s*=\s*)(["'])(.*?)\4/gi;
const PROPERTY = /((?:^|;)\s*(?:fill|stroke|stop-color|flood-color)\s*:\s*)([^;]*)/gi;
// Every paint value in the markup through `swap`; string in, string out (`<style>` is stripped by safeSvg, so not read).
export function mapMarkup(svg: string, swap: (css: string) => string): string {
  const colours = (value: string) => value.replace(FIND, css => swap(css));
  return svg.replace(/<[^>]+>/g, tag => tag.replace(MARKUP, (_all, space: string, name: string, eq: string, quote: string, value: string) =>
    `${space}${name}${eq}${quote}${name.toLowerCase() === 'style' ? value.replace(PROPERTY, (_m, head: string, css: string) => head + colours(css)) : colours(value)}${quote}`));
}
export const markupColours = (svg: string): string[] => { const found: string[] = []; mapMarkup(svg, css => { if (!/^url\(/i.test(css)) found.push(css); return css; }); return found; };

export type Swatch = { key: string; value: string; token?: string; count: number; ids: string[] };

// One key per colour: a token by name, a literal as hex (display-p3 when wide) with its alpha. null: not a colour.
export function colourKey(css: string): string | null {
  if (/^var\(--[\w-]+\)$/.test(css)) return css;
  const colour = parseCss(css);
  return colour ? formatCss(colour.rgb, colour.alpha, 'hex', colour.gamut) : null;
}

// The selected nodes and all their descendants.
function scope(doc: Doc, nodes: Node[]): Node[] {
  const ids = new Set(nodes.map(node => node.id));
  const all = Object.values(doc.nodes);
  for (let grew = true; grew;) { grew = false; for (const node of all) if (!ids.has(node.id) && ids.has(node.parent)) { ids.add(node.id); grew = true; } }
  return all.filter(node => ids.has(node.id));
}

const paints = (node: Node): Set<Style> => { const raw = new Set(unclaimed(node)); return new Set(node.styles.filter(style => PAINT.test(style[0]) && !raw.has(style))); };

// Shown for several nodes, one node with children, or one svg with colours in its markup. Most used first; ties keep the order first seen.
export function selectionColours(doc: Doc, nodes: Node[]): Swatch[] {
  const lone = nodes.length === 1 && !Object.values(doc.nodes).some(node => node.parent === nodes[0].id);
  if (!nodes.length || lone && !markupColours(nodes[0].svg ?? '').some(colourKey)) return [];
  const rows = new Map<string, Swatch>();
  for (const node of scope(doc, nodes)) for (const css of [...[...paints(node)].flatMap(([, value]) => [...value.matchAll(FIND)].map(([css]) => css)), ...markupColours(node.svg ?? '')]) {
    const key = colourKey(css);
    if (!key) continue;
    let row = rows.get(key);
    if (!row) rows.set(key, row = { key, value: css, ...(key.startsWith('var(') ? { token: key.slice(4, -1) } : {}), count: 0, ids: [] });
    row.count++;
    if (!row.ids.includes(node.id)) row.ids.push(node.id);
  }
  return [...rows.values()].sort((a, b) => b.count - a.count);
}

// Swaps one colour for `next` wherever it occurs, touching only the colour inside each value: one setStyles update per node,
// and the new markup of each svg that wrote it inside (the caller sends those as setSvg in the same batch).
export function replaceColour(doc: Doc, nodes: Node[], key: string, next: string): { updates: NonNullable<SetStylesArgs['updates']>; svg: { id: string; svg: string }[] } {
  const updates: NonNullable<SetStylesArgs['updates']> = [], svg: { id: string; svg: string }[] = [];
  for (const node of scope(doc, nodes)) {
    const markup = node.svg && mapMarkup(node.svg, css => colourKey(css) === key ? next : css);
    if (markup && markup !== node.svg) svg.push({ id: node.id, svg: markup });
    const own = paints(node);
    let from = -1;
    const values = node.styles.map((style, index) => {
      if (!own.has(style)) return style[1];
      const value = style[1].replace(FIND, css => colourKey(css) === key ? next : css);
      if (value !== style[1] && from < 0) from = index;
      return value;
    });
    if (from < 0) continue;
    // setStyles appends, so every declaration from the first change on is written again in order: the cascade stays as authored.
    updates.push({ id: node.id, set: node.styles.slice(from).map(([property], index): Style => [property, values[from + index]]), ...(node.off ? { off: node.off } : {}) });
  }
  if (!updates.length && !svg.length) throw new Error('Colour not found');
  return { updates, svg };
}
