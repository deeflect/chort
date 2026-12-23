import type { Style } from '../../shared/types.ts';

// Drafts size boards as content boxes. A page caps its board at 100% of the screen, which only holds for the outer edge,
// so fold padding and borders into the sizes and switch to border-box: the same pixels on desktop, no overflow on a phone.
const sides = { top: [0], right: [1], bottom: [2], left: [3], 'block-start': [0], 'inline-end': [1], 'block-end': [2], 'inline-start': [3],
  block: [0, 2], inline: [3, 1] } as Record<string, number[]>;
const lines = new Set('none hidden dotted dashed solid double groove ridge inset outset'.split(' '));
const named: Record<string, string> = { thin: '1px', medium: '3px', thick: '5px' };
const length = /^(?:thin|medium|thick|[+-]?[\d.]+[a-z%]*|(?:calc|min|max|clamp)\(.*\))$/i;
const intrinsic = /^(?:auto|none|fit-content|min-content|max-content|stretch|-webkit-fill-available)$|^fit-content\(/;
const grows: Record<string, number[]> = { width: [3, 1], 'min-width': [3, 1], 'max-width': [3, 1], 'inline-size': [3, 1], 'min-inline-size': [3, 1],
  'max-inline-size': [3, 1], height: [0, 2], 'min-height': [0, 2], 'max-height': [0, 2], 'block-size': [0, 2], 'min-block-size': [0, 2], 'max-block-size': [0, 2] };

function words(value: string) {
  const out: string[] = [];
  let depth = 0, at = '';
  for (const c of value.trim()) {
    if (!depth && /\s/.test(c)) { if (at) out.push(at); at = ''; continue; }
    depth += c === '(' ? 1 : c === ')' ? -1 : 0;
    at += c;
  }
  return at ? [...out, at] : out;
}
// Spread 1–4 shorthand values, or one value per named side, onto [top, right, bottom, left].
function assign(target: string[], side: string | undefined, list: string[]) {
  const at = side ? sides[side] : [0, 1, 2, 3];
  if (!at || !list.length || list.length > (side ? at.length : 4)) return false;
  const spread = side ? [list[0], list[1] ?? list[0]] : [list[0], list[1] ?? list[0], list[2] ?? list[0], list[3] ?? list[1] ?? list[0]];
  at.forEach((index, i) => { target[index] = spread[i]; });
  return true;
}
const sum = (terms: string[]) => terms.every(term => /^-?[\d.]+px$/.test(term))
  ? `${+terms.reduce((total, term) => total + parseFloat(term), 0).toFixed(3)}px` : `calc(${terms.join(' + ')})`;

// Returns the styles unchanged whenever a value cannot be read with certainty.
export function borderBox(styles: Style[], states: Style[] = []): Style[] {
  const pad = ['0', '0', '0', '0'], width = ['medium', 'medium', 'medium', 'medium'], line = ['none', 'none', 'none', 'none'];
  let sizing = 'content-box';
  const box = (key: string) => /^(?:padding|box-sizing|writing-mode|direction)/.test(key) || key in grows || key.startsWith('border') && !/(?:radius|color|image)/.test(key);
  if (states.some(([key]) => box(key))) return styles;
  for (const [key, value] of styles) {
    if (!box(key)) continue;
    if (/^(?:writing-mode|direction)$/.test(key) || /\b(?:inherit|initial|unset|revert(?:-layer)?)\b/i.test(value) || /!important\b/i.test(value)) return styles;
    if (key === 'box-sizing') { sizing = value.trim(); continue; }
    const padding = /^padding(?:-(.+))?$/.exec(key);
    if (padding) {
      if (!assign(pad, padding[1], words(value))) return styles;
      continue;
    }
    const border = /^border(?:-(block-start|block-end|inline-start|inline-end|top|right|bottom|left|block|inline))?(?:-(width|style))?$/.exec(key);
    if (!border) continue;
    const [, side, part] = border, list = words(value);
    if (part === 'width' ? !list.every(item => length.test(item)) : part === 'style' && !list.every(item => lines.has(item))) return styles;
    if (part) {
      if (!assign(part === 'width' ? width : line, side, list)) return styles;
      continue;
    }
    // A border shorthand resets width and style; a var() could be either, so it cannot be read.
    if (list.some(item => item.includes('var('))) return styles;
    const found = list.find(item => length.test(item)) ?? 'medium', kind = list.find(item => lines.has(item)) ?? 'none';
    for (const index of side ? sides[side] : [0, 1, 2, 3]) { width[index] = found; line[index] = kind; }
  }
  if (sizing !== 'content-box') return styles;
  const edge = (index: number) => [pad[index], /^(?:none|hidden)$/.test(line[index]) ? '0' : named[width[index]] ?? width[index]];
  const extra = (indexes: number[]) => indexes.flatMap(edge).filter(term => !/^[+-]?[0.]+[a-z%]*$/i.test(term));
  // Vertical padding percentages resolve against the width, so they cannot join a height.
  if (!extra([0, 1, 2, 3]).length || extra([0, 2]).some(term => term.includes('%'))) return styles;
  return [...styles.filter(([key]) => key !== 'box-sizing').map(([key, value]): Style => {
    const terms = key in grows ? extra(grows[key]) : [];
    return terms.length && !intrinsic.test(value) ? [key, sum([value, ...terms])] : [key, value];
  }), ['box-sizing', 'border-box']];
}
