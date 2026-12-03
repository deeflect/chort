// Four-sided values (padding, radius, border widths) and the text extras: read what agents wrote, write one folded form.
import type { DisabledStyle, Node, Style } from '../../shared/types.ts';
import { COLOR } from './fill.ts';
import type { SetStylesArgs } from './model.ts';

export type Four = [number, number, number, number];
export type Family = 'padding' | 'radius' | 'margin';
// Logical sides as physical indexes (left-to-right horizontal writing assumed): `*-block` is top/bottom, `*-inline` is left/right.
const logical = (prefix: string): Record<string, number[]> => ({ [`${prefix}-block`]: [0, 2], [`${prefix}-inline`]: [3, 1], [`${prefix}-block-start`]: [0], [`${prefix}-block-end`]: [2], [`${prefix}-inline-start`]: [3], [`${prefix}-inline-end`]: [1] });
// CSS order: padding and margin T R B L; radius TL TR BR BL. `all`: every declaration the family reads (and a write replaces).
export const LONGHANDS: Record<Family, { property: string; longhands: string[]; logical: Record<string, number[]>; all: string[] }> = Object.fromEntries(Object.entries({
  padding: { property: 'padding', longhands: ['padding-top', 'padding-right', 'padding-bottom', 'padding-left'], logical: logical('padding') },
  margin: { property: 'margin', longhands: ['margin-top', 'margin-right', 'margin-bottom', 'margin-left'], logical: logical('margin') },
  radius: { property: 'border-radius', longhands: ['border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius'], logical: {} },
}).map(([family, item]) => [family, { ...item, all: [item.property, ...item.longhands, ...Object.keys(item.logical)] }])) as never;

const px = (part: string, negative = false): number | null => { const match = (negative ? /^(-?\d*\.?\d+)px$/ : /^(\d*\.?\d+)px$/).exec(part); return part === '0' || negative && part === '-0' ? 0 : match ? Number(match[1]) : null; };
// 1 to 4 px values, CSS expansion; null when any part is not px or 0. Margin allows negatives.
export function expand(value: string, negative = false): Four | null {
  const parts = value.trim().split(/\s+/).map(part => px(part, negative));
  if (!parts.length || parts.length > 4 || parts.some(part => part === null)) return null;
  const [t, r = t, b = t, l = r] = parts as number[];
  return [t, r, b, l];
}
// Fewest values that expand back to the same four.
export function fold(values: Four): string {
  const [t, r, b, l] = values;
  const parts = r !== l ? [t, r, b, l] : t !== b ? [t, r, b] : t !== r ? [t, r] : [t];
  return parts.map(n => n === 0 ? '0' : `${n}px`).join(' ');
}

export type Sides = [string, string, string, string];
// One CSS value a field keeps as authored: any length unit, auto, or a var()/calc()-style function.
export const ONE = /^(?:-?(?:\d*\.?\d+)(?:px|%|r?em|ch|ex|pt|[sdl]?v[hw]|vmin|vmax|fr)|-?0|auto|none|(?:var|calc|min|max|clamp)\(.*\))$/;
// Whitespace-separated parts, keeping function arguments whole.
export function tokens(value: string): string[] {
  const parts: string[] = [];
  let depth = 0, current = '';
  for (const ch of value.trim()) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (/\s/.test(ch) && !depth) { if (current) parts.push(current); current = ''; } else current += ch;
  }
  if (current) parts.push(current);
  return parts;
}
// One side's value, or null: negatives and auto only for margin, none never.
export function sideValue(part: string, family: Family): string | null {
  if (!ONE.test(part) || part === 'none' || family !== 'margin' && (part === 'auto' || part.startsWith('-') && part !== '-0')) return null;
  return part === '-0' ? '0' : part;
}
export function expandCss(value: string, family: Family): Sides | null {
  const parts = tokens(value).map(part => sideValue(part, family));
  if (!parts.length || parts.length > 4 || parts.some(part => part === null)) return null;
  const [t, r = t, b = t, l = r] = parts as string[];
  return [t, r, b, l];
}
// Effective four values as authored text: shorthand then longhands in authored order. null = nothing set or not representable.
export function readSidesCss(node: Node, family: Family): Sides | null {
  const { property, longhands, logical } = LONGHANDS[family];
  let values: Sides | null = null;
  for (const [name, value] of node.styles) {
    if (name === property) {
      if (family === 'radius' && value.includes('/')) return null;
      const next = expandCss(value, family);
      if (!next) return null;
      values = next;
    } else if (longhands.includes(name) || logical[name]) {
      const sides = logical[name] ?? [longhands.indexOf(name)];
      const parts = tokens(value).map(part => sideValue(part, family));
      if (!parts.length || parts.length > sides.length || parts.some(part => part === null)) return null;
      values ??= ['0', '0', '0', '0'];
      sides.forEach((side, i) => { values![side] = (parts[i] ?? parts[0])!; });
    }
  }
  return values;
}
// The same in px numbers (canvas handles); null when any side is not px.
export function readSides(node: Node, family: Family): Four | null {
  const values = readSidesCss(node, family)?.map(part => px(part, family === 'margin'));
  return values && values.every(part => part !== null) ? values as Four : null;
}
const css = (part: number | string) => typeof part === 'number' ? (part === 0 ? '0' : `${part}px`) : part;
export function foldCss(values: (number | string)[]): string {
  const [t, r, b, l] = values.map(css);
  return (r !== l ? [t, r, b, l] : t !== b ? [t, r, b] : t !== r ? [t, r] : [t]).join(' ');
}
// A whole `var(--x)` shorthand with no longhand after it binds the uniform value to that token.
export function boundSides(node: Node, family: Family): string | null {
  const { property, all } = LONGHANDS[family];
  let token: string | null = null;
  for (const [name, value] of node.styles) {
    if (name === property) token = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1] ?? null;
    else if (all.includes(name)) token = null;
  }
  return token;
}
// The family's shorthand, as authored, when it is the family's only declaration and the fields cannot read it (`8px / 4px`, `calc()` lists): the main field's text.
export const rawSides = (node: Node, family: Family) => { const own = node.styles.filter(([name]) => LONGHANDS[family].all.includes(name)); return own.length && own.every(([name]) => name === LONGHANDS[family].property) && !readSidesCss(node, family) && !boundSides(node, family) ? own.at(-1)![1] : null; };
export const claimsSides = (node: Node, family: Family, property: string) => LONGHANDS[family].all.includes(property) && (!!readSidesCss(node, family) || !!boundSides(node, family) || !!rawSides(node, family));
// The literal a token-bound shorthand detaches to: the token's own value, through one alias hop. null when it is not a sides value.
export function tokenSides(tokens: Record<string, string>, token: string, family: Family): Sides | null {
  const value = tokens[token] ?? '', alias = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1];
  return expandCss(alias ? tokens[alias] ?? '' : value, family);
}

export function bindSides(nodes: Node[], family: Family, token: string): SetStylesArgs {
  const { property, all } = LONGHANDS[family];
  return { ids: nodes.map(node => node.id), set: [[property, `var(${token})`]], remove: all };
}

export function writeSides(nodes: Node[], family: Family, values: Four | Sides): SetStylesArgs {
  if (values.some(n => typeof n === 'number' ? !Number.isFinite(n) || n < 0 && family !== 'margin' : sideValue(n, family) === null)) throw new Error('Invalid sides');
  const { property, all } = LONGHANDS[family];
  return { ids: nodes.map(node => node.id), set: [[property, foldCss(values)]], remove: all };
}

export type Mode = 'one' | 'axis' | 'side';
export const simplest = (values: (number | string)[], axis = true): Mode => values.every(n => n === values[0]) ? 'one' : axis && values[0] === values[2] && values[1] === values[3] ? 'axis' : 'side';

// Border: widths T R B L plus one style and colour. Storage: `border` shorthand, then `border-width` when sides differ.
export type BorderValue = { widths: Four; style: string; color: string };
export const BORDER_SIDES = ['border-top', 'border-right', 'border-bottom', 'border-left'];
const BORDER_PARTS = ['width', 'style', 'color'] as const;
const BORDER_LONGHANDS = BORDER_SIDES.flatMap(side => BORDER_PARTS.map(part => `${side}-${part}`));
export const BORDER_FAMILY = ['border', 'border-width', 'border-style', 'border-color', ...BORDER_SIDES, ...BORDER_LONGHANDS];

// Every side after the cascade (initial: medium none currentcolor); null when any value is outside what the fields show.
export type BorderSide = { width: number; style: string; color: string };
const LINE = /^(?:none|hidden|solid|dashed|dotted|double)$/;
const WIDTHS: Record<string, number> = { thin: 1, medium: 3, thick: 5 };
const borderWidth = (raw: string) => WIDTHS[raw] ?? px(raw);
const borderColor = (raw: string) => !LINE.test(raw) && borderWidth(raw) === null && COLOR.test(raw) ? raw : null;
const INITIAL_SIDE: BorderSide = { width: 3, style: 'none', color: 'currentcolor' };
const drawn = (side: BorderSide) => side.width > 0 && side.style !== 'none' && side.style !== 'hidden';
// A shorthand resets the parts it leaves out.
function borderShorthand(value: string): BorderSide | null {
  const side = { ...INITIAL_SIDE }, seen = new Set<string>();
  for (const part of tokens(value.trim())) {
    const key = borderWidth(part) !== null ? 'width' : LINE.test(part) ? 'style' : borderColor(part) ? 'color' : null;
    if (!key || seen.has(key)) return null;
    seen.add(key);
    if (key === 'width') side.width = borderWidth(part)!; else side[key] = part;
  }
  return seen.size ? side : null;
}
export function readBorderSides(styles: (Style | DisabledStyle)[]): BorderSide[] | null {
  const sides = [0, 1, 2, 3].map(() => ({ ...INITIAL_SIDE }));
  const parse: Record<keyof BorderSide, (raw: string) => number | string | null> = { width: borderWidth, style: (raw: string) => LINE.test(raw) ? raw : null, color: borderColor };
  for (const [name, value] of styles) {
    const raw = value.trim();
    if (name === 'border' || BORDER_SIDES.includes(name)) {
      const side = borderShorthand(raw);
      if (!side) return null;
      sides.forEach((_, i) => { if (name === 'border' || BORDER_SIDES[i] === name) sides[i] = { ...side }; });
    } else if (BORDER_LONGHANDS.includes(name)) {
      const at = BORDER_SIDES.findIndex(side => name.startsWith(`${side}-`)), key = name.slice(BORDER_SIDES[at].length + 1) as keyof BorderSide, next = parse[key](raw);
      if (next === null) return null;
      (sides[at] as Record<string, unknown>)[key] = next;
    } else if (/^border-(?:width|style|color)$/.test(name)) {
      const key = name.slice(7) as keyof BorderSide, list = tokens(raw).map(parse[key]);
      if (!list.length || list.length > 4 || list.some(item => item === null)) return null;
      const [t, r = t, b = t, l = r] = list;
      [t, r, b, l].forEach((next, i) => { (sides[i] as Record<string, unknown>)[key] = next; });
    }
  }
  return sides;
}
// One style and colour shared by every drawn side (the single-row field); null when sides differ or nothing is drawn.
export function readBorder(styles: (Style | DisabledStyle)[]): BorderValue | null {
  const sides = readBorderSides(styles), lines = sides?.filter(drawn) ?? [];
  if (!lines.length || lines.some(side => side.style !== lines[0].style || side.color !== lines[0].color)) return null;
  return { widths: sides!.map(side => drawn(side) ? side.width : 0) as Four, style: lines[0].style, color: lines[0].color };
}
// Each drawn side as its own shorthand.
export function writeBorderSides(node: Node, sides: BorderSide[]): SetStylesArgs {
  const set = sides.flatMap((side, i): Style[] => drawn(side) ? [[BORDER_SIDES[i], `${side.width ? `${side.width}px` : '0'} ${side.style} ${side.color}`]] : []);
  return { updates: [{ id: node.id, set, remove: BORDER_FAMILY }] };
}
// The declarations readBorder stood for, so they leave the CSS section.
export const claimsBorder = (node: Node, property: string) => BORDER_FAMILY.includes(property) && !!readBorderSides(node.styles);

export function writeBorder(node: Node, value: BorderValue): SetStylesArgs {
  if (value.widths.some(n => !Number.isFinite(n) || n < 0)) throw new Error('Invalid border width');
  const [w] = value.widths;
  const uniform = value.widths.every(n => n === w);
  const set: Style[] = [['border', `${uniform ? fold([w, w, w, w]) : '1px'} ${value.style} ${value.color}`]];
  if (!uniform) set.push(['border-width', fold(value.widths)]);
  return { updates: [{ id: node.id, set, remove: BORDER_FAMILY }] };
}
// Minus: every declaration of a family (border, outline, text stroke), live and hidden.
export function removeFamily(node: Node, family: string[]): SetStylesArgs {
  return { updates: [{ id: node.id, remove: family, off: (node.off ?? []).filter(([name]) => !family.includes(name)) }] };
}
export const removeBorder = (node: Node) => removeFamily(node, BORDER_FAMILY);
// Eye: the whole family moves between styles and off together.
export function toggleFamily(node: Node, family: string[]): SetStylesArgs {
  const live = node.styles.filter(([name]) => family.includes(name));
  const rest = (node.off ?? []).filter(([name]) => !family.includes(name));
  if (live.length) return { updates: [{ id: node.id, remove: family, off: [...rest, ...live] }] };
  const hidden = (node.off ?? []).filter(([name]) => family.includes(name));
  if (!hidden.length) throw new Error(`No ${family[0]} to toggle`);
  return { updates: [{ id: node.id, set: hidden.map(([name, value]): Style => [name, value]), off: rest }] };
}
export const toggleBorder = (node: Node) => toggleFamily(node, BORDER_FAMILY);

// Space-separated parts, keeping `rgb(1 2 3)` and `var(--x)` whole.
const parts = (value: string) => value.trim().match(/[^\s(]+(?:\([^)]*\))?/g) ?? [];
const PX_SIGNED = /^(?:-?\d*\.?\d+px|0)$/;
const PX_AUTO = /^(?:\d*\.?\d+px|0|auto)$/;

// Outline: four longhands; an `outline` shorthand is read, and replaced by them on the first edit.
export type OutlineValue = { color: string; width: string; style: string; offset: string };
export const OUTLINE_FAMILY = ['outline', 'outline-color', 'outline-width', 'outline-style', 'outline-offset'];
export const OUTLINE_STYLES = ['solid', 'dashed', 'dotted', 'double'];
export function readOutline(styles: (Style | DisabledStyle)[]): OutlineValue | null {
  let result = null as OutlineValue | null;
  for (const [name, raw] of styles) {
    const value = raw.trim();
    if (name === 'outline') {
      // The shorthand resets colour, width and style; offset is not part of it.
      result = { color: 'currentcolor', width: '3px', style: 'none', offset: result ? result.offset : '0' };
      const seen = new Set<string>();
      for (const part of parts(value)) {
        const key = px(part) !== null ? 'width' : OUTLINE_STYLES.includes(part) ? 'style' : COLOR.test(part) ? 'color' : null;
        if (!key || seen.has(key)) return null;
        seen.add(key);
        result[key] = part;
      }
    } else if (OUTLINE_FAMILY.includes(name)) {
      result ??= { color: 'currentcolor', width: '3px', style: 'none', offset: '0' };
      const key = name.slice('outline-'.length) as keyof OutlineValue;
      if (!(key === 'color' ? COLOR.test(value) : key === 'style' ? OUTLINE_STYLES.includes(value) : key === 'width' ? px(value) !== null : PX_SIGNED.test(value))) return null;
      result[key] = value;
    }
  }
  return result && OUTLINE_STYLES.includes(result.style) ? result : null;
}
export function writeOutline(node: Node, value: OutlineValue): SetStylesArgs {
  if (px(value.width) === null || !PX_SIGNED.test(value.offset) || !OUTLINE_STYLES.includes(value.style)) throw new Error('Invalid outline');
  const set: Style[] = [['outline-style', value.style], ['outline-width', value.width], ['outline-color', value.color]];
  if (Number.parseFloat(value.offset)) set.push(['outline-offset', value.offset]);
  return { updates: [{ id: node.id, set, remove: OUTLINE_FAMILY, off: (node.off ?? []).filter(([name]) => !OUTLINE_FAMILY.includes(name)) }] };
}

// Text stroke: width and colour longhands; the `-webkit-text-stroke` shorthand is read, and replaced on the first edit.
export type StrokeValue = { color: string; width: string };
export const STROKE_FAMILY = ['-webkit-text-stroke', '-webkit-text-stroke-width', '-webkit-text-stroke-color'];
export function readStroke(styles: (Style | DisabledStyle)[]): StrokeValue | null {
  let result: StrokeValue | null = null;
  for (const [name, raw] of styles) {
    const value = raw.trim();
    if (name === STROKE_FAMILY[0]) {
      result = { color: 'currentcolor', width: '0' };
      const seen = new Set<string>();
      for (const part of parts(value)) {
        const key = px(part) !== null ? 'width' : COLOR.test(part) ? 'color' : null;
        if (!key || seen.has(key)) return null;
        seen.add(key);
        result[key] = part;
      }
    } else if (name === STROKE_FAMILY[1] || name === STROKE_FAMILY[2]) {
      result ??= { color: 'currentcolor', width: '0' };
      if (name === STROKE_FAMILY[1] ? px(value) === null : !COLOR.test(value)) return null;
      result[name === STROKE_FAMILY[1] ? 'width' : 'color'] = value;
    }
  }
  return result;
}
export function writeStroke(node: Node, value: StrokeValue): SetStylesArgs {
  if (px(value.width) === null) throw new Error('Invalid stroke width');
  return { updates: [{ id: node.id, set: [['-webkit-text-stroke-width', value.width], ['-webkit-text-stroke-color', value.color]], remove: STROKE_FAMILY, off: (node.off ?? []).filter(([name]) => !STROKE_FAMILY.includes(name)) }] };
}

// Text extras.
export type Underline = { style?: string; thickness?: string; offset?: string; color?: string };
export const UNDERLINE: Record<keyof Underline, string> = { style: 'text-decoration-style', thickness: 'text-decoration-thickness', offset: 'text-underline-offset', color: 'text-decoration-color' };
const DETAILS = Object.keys(UNDERLINE) as (keyof Underline)[];
export const LINE_STYLES = ['solid', 'double', 'dotted', 'dashed', 'wavy'];
const detail = (key: keyof Underline, value: string) => key === 'style' ? LINE_STYLES.includes(value) : key === 'color' ? COLOR.test(value) : (key === 'offset' ? PX_SIGNED.test(value) || value === 'auto' : PX_AUTO.test(value));
// Line keywords plus, from an agent's shorthand, one style, thickness and colour each; null when anything else is in it.
export function decoration(value: string): ({ underline: boolean; strike: boolean } & Underline) | null {
  const result: { underline: boolean; strike: boolean } & Underline = { underline: false, strike: false };
  for (const part of parts(value)) {
    const key = part === 'underline' ? 'underline' : part === 'line-through' ? 'strike' : part === 'none' ? null : LINE_STYLES.includes(part) ? 'style' : PX_AUTO.test(part) ? 'thickness' : COLOR.test(part) ? 'color' : undefined;
    if (key === undefined || key && result[key]) return null;
    if (key === 'underline' || key === 'strike') result[key] = true;
    else if (key) result[key] = part;
  }
  return result;
}
// Shorthand extras only show (and so are only claimed) while the Underline section is there.
export const claimsDecoration = (value: string) => { const d = decoration(value); return !!d && (d.underline || d.strike || DETAILS.every(key => !d[key])); };
// An underline, or a strike with its own style, thickness or colour (the section then edits the strike line).
export const underlined = (node: Node) => { const d = decoration(last(node, 'text-decoration') ?? ''); return !!d && (d.underline || d.strike && (DETAILS.some(key => d[key]) || node.styles.some(([name]) => Object.values(UNDERLINE).includes(name)))); };
// Effective authored details: the shorthand's extras, then longhands in order, raw (unrepresentable ones included).
function underlineCss(node: Node): Underline {
  const result: Underline = {};
  for (const [name, value] of node.styles) {
    if (name === 'text-decoration') {
      const d = decoration(value);
      for (const key of ['style', 'thickness', 'color'] as const) { if (d?.[key]) result[key] = d[key]; else delete result[key]; }
    } else { const key = DETAILS.find(k => UNDERLINE[k] === name); if (key) result[key] = value.trim(); }
  }
  return result;
}
// What the Underline fields show: only the values they can stand for; the rest stay CSS rows.
export const readUnderline = (node: Node): Underline => Object.fromEntries(Object.entries(underlineCss(node)).filter(([key, value]) => detail(key as keyof Underline, value)));
export const claimsUnderline = (node: Node, property: string, value: string) => { const key = DETAILS.find(k => UNDERLINE[k] === property); return !!key && underlined(node) && detail(key, value.trim()); };
// The shorthand holds only the lines; details follow it as longhands (it would reset them).
export function writeDecoration(nodes: Node[], next: { underline: boolean; strike: boolean }, patch: Underline = {}): SetStylesArgs {
  const value = [next.underline && 'underline', next.strike && 'line-through'].filter(Boolean).join(' ');
  return { updates: nodes.map(node => {
    const was = decoration(last(node, 'text-decoration') ?? '');
    // Details belong to the line the section edits: drop them when that line goes (underline, or the last line).
    const details: Underline = !next.underline && (was?.underline || !next.strike) ? {} : { ...underlineCss(node), ...patch };
    return { id: node.id, set: [...(value ? [['text-decoration', value] as Style] : []), ...DETAILS.flatMap((key): Style[] => details[key] ? [[UNDERLINE[key], details[key]!]] : [])],
      remove: ['text-decoration', ...Object.values(UNDERLINE)] };
  }) };
}

// OpenType switches; ligatures are on by default, so off is the entry `"liga" 0`.
export const FEATURES = { tnum: '"tnum"', liga: '"liga" 0', smcp: '"smcp"' } as const;
const entries = (value: string) => value.trim() === 'normal' ? [] : value.split(',').map(entry => entry.trim()).filter(Boolean);
const norm = (entry: string) => entry.replace(/'/g, '"').replace(/\s+/g, ' ');
export const claimsFeatures = (value: string) => { const list = entries(value); return !!list.length && list.every(entry => (Object.values(FEATURES) as string[]).includes(norm(entry))); };
// A list with other features shows every box unchecked; a click still adds to it.
export function readFeatures(value: string): Record<keyof typeof FEATURES, boolean> {
  const known = !value.trim() || claimsFeatures(value);
  const list = known ? entries(value).map(norm) : [];
  return { tnum: list.includes(FEATURES.tnum), liga: known && !list.includes(FEATURES.liga), smcp: list.includes(FEATURES.smcp) };
}
export function writeFeature(nodes: Node[], value: string, key: keyof typeof FEATURES, on: boolean): SetStylesArgs {
  const list = entries(value).filter(entry => norm(entry) !== FEATURES[key]);
  if (key === 'liga' ? !on : on) list.push(FEATURES[key]);
  return { ids: nodes.map(node => node.id), set: list.length ? [['font-feature-settings', list.join(', ')]] : [], remove: ['font-feature-settings'] };
}

export const TRUNCATE: Style[] = [['white-space', 'nowrap'], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']];
function last(node: Node, property: string) { for (let i = node.styles.length - 1; i >= 0; i--) if (node.styles[i][0] === property) return node.styles[i][1]; return undefined; }
// Multi-line truncate: a line count in `-webkit-line-clamp` (or `line-clamp`) claims the box, orient and overflow it needs.
export const CLAMP = ['-webkit-line-clamp', 'line-clamp', '-webkit-box-orient', 'display', 'overflow', 'text-overflow'];
export function clamped(node: Node): number | null { const lines = last(node, '-webkit-line-clamp') ?? last(node, 'line-clamp'); return lines && /^\d+$/.test(lines) ? Number(lines) : null; }
export const truncated = (node: Node) => TRUNCATE.every(([property, value]) => last(node, property) === value) || clamped(node) !== null;
// Everything either form wrote, per node (display only when it is the clamp box).
const truncateRemove = (node: Node) => [...new Set([...TRUNCATE.map(([property]) => property), ...CLAMP.filter(name => name !== 'display'), ...(last(node, 'display') === '-webkit-box' ? ['display'] : [])])];
// Truncate is no-wrap: turning it on drops `text-wrap`, and Wrap or Balance turn it off, so neither silently undoes the other.
export function writeTruncate(nodes: Node[], on: boolean): SetStylesArgs {
  return { updates: nodes.map(node => ({ id: node.id, set: on ? TRUNCATE : [], remove: [...truncateRemove(node), ...(on ? ['text-wrap'] : [])] })) };
}
// 1 line is the single-line truncate; more is the clamp set.
export function writeLines(nodes: Node[], lines: number): SetStylesArgs {
  if (!Number.isInteger(lines) || lines < 1) throw new Error('Lines must be a whole number');
  if (lines === 1) return writeTruncate(nodes, true);
  return { updates: nodes.map(node => ({ id: node.id, remove: [...truncateRemove(node), 'text-wrap'],
    set: [['display', '-webkit-box'], ['-webkit-box-orient', 'vertical'], ['-webkit-line-clamp', String(lines)], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']] as Style[] })) };
}
export function writeWrap(nodes: Node[], value: 'wrap' | 'nowrap' | 'balance'): SetStylesArgs {
  const off = value !== 'nowrap' && nodes.some(truncated);
  return { updates: nodes.map(node => ({ id: node.id, set: value === 'wrap' ? [] : [['text-wrap', value]] as Style[], remove: ['text-wrap', ...(off ? truncateRemove(node) : [])] })) };
}
