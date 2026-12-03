// Shorthands agents write (`font`, `flex`, `inset`), read into the longhands their fields show. A write unfolds them into longhands.
import { expandCss, tokens } from './box.ts';

type Parsed = Record<string, string>;
const NUMBER = /^\d*\.?\d+$/;
const BASIS = /^(?:\d*\.?\d+(?:px|%|r?em|ch|[sdl]?v[hw])|0|auto|content|max-content|min-content|fit-content|(?:var|calc)\(.*\))$/;

function flex(value: string): Parsed | null {
  const v = value.trim();
  const keyword = ({ none: ['0', '0', 'auto'], auto: ['1', '1', 'auto'], initial: ['0', '1', 'auto'] } as Record<string, string[]>)[v];
  const parts = tokens(v), numbers: string[] = [];
  let basis: string | undefined;
  for (const part of keyword ? [] : parts) {
    if (NUMBER.test(part) && numbers.length < 2 && (basis === undefined || !numbers.length)) numbers.push(part);
    else if (basis === undefined && BASIS.test(part)) basis = part;
    else return null;
  }
  const [grow, shrink, base] = keyword ?? [numbers[0] ?? '1', numbers[1] ?? '1', basis ?? (numbers.length ? '0%' : 'auto')];
  return !keyword && !parts.length ? null : { 'flex-grow': grow, 'flex-shrink': shrink, 'flex-basis': base };
}

// [style] [weight] [stretch] size[/line-height] family; variant and system keywords stay raw.
const PREFIX = /^(?:normal|italic|oblique|bold|bolder|lighter|[1-9]00|(?:ultra-|extra-|semi-)?(?:condensed|expanded))$/;
const FONT = /^((?:\S+\s+)*?)(\d*\.?\d+(?:px|r?em|%|pt)|var\(--[\w-]+\))(?:\s*\/\s*(\d*\.?\d+(?:px|r?em|%)?|normal|var\(--[\w-]+\)))?\s+(\S.*)$/;
function font(value: string): Parsed | null {
  const match = FONT.exec(value.trim());
  if (!match) return null;
  const [, prefix, size, lineHeight = 'normal', family] = match;
  const result: Parsed = { 'font-style': 'normal', 'font-weight': '400', 'font-size': size, 'line-height': lineHeight, 'font-family': family.trim() };
  for (const part of tokens(prefix)) {
    if (!PREFIX.test(part)) return null;
    if (part === 'italic' || part === 'oblique') result['font-style'] = part;
    else if (/condensed|expanded/.test(part)) result['font-stretch'] = part;
    else if (part !== 'normal') result['font-weight'] = part;
  }
  return result;
}

function inset(value: string): Parsed | null {
  const sides = expandCss(value, 'margin');
  return sides && { top: sides[0], right: sides[1], bottom: sides[2], left: sides[3] };
}

export const SHORTHANDS: Record<string, { longhands: string[]; parse: (value: string) => Parsed | null }> = {
  flex: { longhands: ['flex-grow', 'flex-shrink', 'flex-basis'], parse: flex },
  font: { longhands: ['font-style', 'font-weight', 'font-stretch', 'font-size', 'line-height', 'font-family'], parse: font },
  inset: { longhands: ['top', 'right', 'bottom', 'left'], parse: inset },
};
// Longhand -> the shorthand that can set it.
export const SHORTHAND_OF: Record<string, string> = Object.fromEntries(Object.entries(SHORTHANDS).flatMap(([name, { longhands }]) => longhands.map(longhand => [longhand, name])));
