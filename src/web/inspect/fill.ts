// Fill rows, top to bottom: `background-image` layers (each with its size, position, repeat), then `background-color` as the last solid row.
// A solid row that is not last is stored as `linear-gradient(c, c)`. Hidden rows live in `off` as ['background', layer, row index].
import type { DisabledStyle, Node, Style } from '../../shared/types.ts';
import { tokens } from './box.ts';
import { splitLayers } from './effects.ts';
import type { SetStylesArgs } from './model.ts';

// Any colour expression: literals, functions, color-mix(), light-dark() and var() with or without a fallback.
export const COLOR = /^(?:#[0-9a-f]{3,8}|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([^()]*\)|(?:color-mix|light-dark)\(.*\)|var\(--[\w-]+\s*(?:,.*)?\)|(?!(?:none|inherit|initial|unset|revert)$)[a-z]+)$/i;

export type Stop = { color: string; at: number };
export type Gradient = { kind: 'linear' | 'radial' | 'conic'; angle: number; shape?: string; stops: Stop[]; positioned: boolean };
export type Layer = { type: 'solid'; color: string } | { type: 'gradient'; gradient: Gradient } | { type: 'image'; url: string } | { type: 'raw'; css: string };
// Where one image or gradient layer sits: its entry in each per-layer list. `origin` only while authored.
export type Place = { size: string; position: string; repeat: string; origin?: string };
export type FillRow = { layer: Layer; css: string; on: boolean; place: Place };

// shortcut: the active file's tokens, set by useEditor (state.ts); upgrade to a parameter if fills are read outside the editor.
let fillTokens: Record<string, string> = {};
export const setFillTokens = (next: Record<string, string>) => { fillTokens = next; };
// A var() whose token resolves (through aliases) to a colour, not a gradient, url() or unknown token.
const colourToken = (css: string) => {
  let value = css.trim();
  for (let hop = 0; hop < 4; hop++) { const name = /^var\((--[\w-]+)\)$/.exec(value)?.[1]; if (!name) return COLOR.test(value); value = (fillTokens[name] ?? '').trim(); }
  return false;
};

const NUM = '-?\\d*\\.?\\d+';
const SIDE: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };
const ANY_GRADIENT = /^(?:repeating-)?(?:linear|radial|conic)-gradient\(.*\)$/is;
const URL = /^url\([^)]*\)$/i;
export const INITIAL: Place = { size: 'auto', position: '0% 0%', repeat: 'repeat' };
const LIST: Record<keyof Place, string> = { size: 'background-size', position: 'background-position', repeat: 'background-repeat', origin: 'background-origin' };
const LISTS = Object.values(LIST);
export const FILL_PROPERTIES = ['background', 'background-image', 'background-color', ...LISTS];
const round = (n: number) => Math.round(n * 100) / 100;

// Only the forms the popover can write back; anything else is a raw row kept verbatim.
export function parseGradient(css: string): Gradient | null {
  const match = /^(linear|radial|conic)-gradient\((.*)\)$/is.exec(css.trim());
  if (!match) return null;
  const kind = match[1].toLowerCase() as Gradient['kind'];
  const args = splitLayers(match[2]);
  const head = args[0];
  let angle = kind === 'linear' ? 180 : 0, shape: string | undefined;
  const deg = new RegExp(`^(${NUM})deg$`).exec(head), side = /^to (top|right|bottom|left)$/.exec(head), from = new RegExp(`^from (${NUM})deg$`).exec(head);
  if (kind === 'linear' && (deg || side)) { angle = deg ? Number(deg[1]) : SIDE[side![1]]; args.shift(); }
  else if (kind === 'radial' && /^(circle|ellipse)$/.test(head)) { shape = head; args.shift(); }
  else if (kind === 'conic' && from) { angle = Number(from[1]); args.shift(); }
  if (args.length < 2) return null;
  const parts = args.map(arg => /^(.+?)(?:\s+(-?\d*\.?\d+)%)?$/s.exec(arg));
  if (parts.some(part => !part || !COLOR.test(part[1].trim()))) return null;
  const at: (number | null)[] = parts.map(part => part![2] === undefined ? null : Number(part![2]));
  const positioned = at.some(n => n !== null);
  at[0] ??= 0; at[at.length - 1] ??= 100;
  // Missing positions spread evenly between their neighbours, as CSS does.
  for (let i = 1; i < at.length - 1; i++) if (at[i] === null) {
    let j = i; while (at[j] === null) j++;
    for (let k = i; k < j; k++) at[k] = at[i - 1]! + (at[j]! - at[i - 1]!) * (k - i + 1) / (j - i + 1);
  }
  return { kind, angle, shape, positioned, stops: parts.map((part, i) => ({ color: part![1].trim(), at: round(at[i]!) })) };
}

export function gradientCss(g: Gradient): string {
  const stops = g.stops.map(stop => g.positioned ? `${stop.color} ${round(stop.at)}%` : stop.color).join(', ');
  const head = g.kind === 'linear' ? `${round(g.angle)}deg` : g.kind === 'conic' ? `from ${round(g.angle)}deg` : g.shape;
  return `${g.kind}-gradient(${head ? `${head}, ` : ''}${stops})`;
}

function parseLayer(css: string): Layer {
  if (COLOR.test(css)) return { type: 'solid', color: css };
  const gradient = parseGradient(css);
  if (gradient?.kind === 'linear' && gradient.stops.length === 2 && !gradient.positioned && gradient.stops[0].color === gradient.stops[1].color) return { type: 'solid', color: gradient.stops[0].color };
  if (gradient) return { type: 'gradient', gradient };
  if (URL.test(css)) return { type: 'image', url: css };
  return { type: 'raw', css };
}

const REPEAT = /^(?:repeat|no-repeat|repeat-x|repeat-y|space|round)$/;
const POSITION = /^(?:left|right|top|bottom|center|-?\d*\.?\d+(?:px|%|r?em|v[wh])?|(?:calc|var)\(.*\))$/;
const SIZE = /^(?:auto|cover|contain|\d*\.?\d+(?:px|%|r?em|v[wh])?|(?:calc|var)\(.*\))$/;
type ShorthandLayer = { image: string | null; color: string | null; place: Place };
// One `background` shorthand layer: image, position [/ size], repeat, and a colour on the last layer. A box or attachment keyword makes it unreadable.
export function shorthandLayer(css: string, last: boolean): ShorthandLayer | null {
  let depth = 0, spaced = '';
  for (const ch of css) { if (ch === '(') depth++; if (ch === ')') depth--; spaced += ch === '/' && !depth ? ' / ' : ch; }
  const words = tokens(spaced), position: string[] = [], size: string[] = [], repeat: string[] = [];
  let image: string | null = null, color: string | null = null, lastPosition = -2;
  for (const [i, word] of words.entries()) {
    if (word === '/') { if (lastPosition !== i - 1) return null; continue; }
    if (words[i - 1] === '/' || words[i - 2] === '/' && size.length === 1 && SIZE.test(word)) { if (!SIZE.test(word)) return null; size.push(word); continue; }
    if (POSITION.test(word) && !size.length && position.length < 4 && (!position.length || lastPosition === i - 1)) { position.push(word); lastPosition = i; }
    else if (REPEAT.test(word) && repeat.length < 2 && (!repeat.length || REPEAT.test(words[i - 1]))) repeat.push(word);
    else if (!image && (URL.test(word) || ANY_GRADIENT.test(word) || word === 'none')) image = word;
    else if (last && !color && COLOR.test(word) && !/^(?:scroll|fixed|local)$/i.test(word)) color = word;
    else return null;
  }
  // A lone var() with no image is the colour when its token is one (`background: var(--accent)`); var() among other position words is unreadable.
  if (last && !image && !color && position.length === 1 && !size.length && position[0].startsWith('var(') && colourToken(position[0])) color = position.pop()!;
  if (!image && position.some(word => word.startsWith('var('))) return null;
  if (!last && (!image || image === 'none')) return null;
  return { image: image === 'none' ? null : image, color, place: { size: size.join(' ') || INITIAL.size, position: position.join(' ') || INITIAL.position, repeat: repeat.join(' ') || INITIAL.repeat } };
}

type Authored = { images: string[]; color: string | null; lists: Partial<Record<keyof Place, string[]>> };
function authoredFill(node: Node): Authored | null {
  const result: Authored = { images: [], color: null, lists: {} };
  for (const [name, value] of node.styles) {
    if (name === 'background') {
      const layers = splitLayers(value).map((layer, i, all) => shorthandLayer(layer, i === all.length - 1));
      if (layers.some(layer => !layer)) return null;
      const images = (layers as ShorthandLayer[]).filter(layer => layer.image);
      Object.assign(result, { images: images.map(layer => layer.image!), color: layers.at(-1)!.color, lists: images.length ? Object.fromEntries((['size', 'position', 'repeat'] as const).map(key => [key, images.map(layer => layer.place[key])])) : {} });
    } else if (name === 'background-image') result.images = value.trim() === 'none' ? [] : splitLayers(value);
    else if (name === 'background-color') result.color = value.trim();
    else if (LISTS.includes(name)) result.lists[(Object.keys(LIST) as (keyof Place)[]).find(key => LIST[key] === name)!] = splitLayers(value);
  }
  return result;
}

const at = (list: string[] | undefined, i: number) => list?.length ? list[i % list.length] : undefined;
const placeAt = (lists: Authored['lists'], i: number): Place => ({ size: at(lists.size, i) ?? INITIAL.size, position: at(lists.position, i) ?? INITIAL.position, repeat: at(lists.repeat, i) ?? INITIAL.repeat, ...(lists.origin ? { origin: at(lists.origin, i) } : {}) });

// Hidden rows are one shorthand layer each (`url(a) center / cover no-repeat`).
function parseHidden(css: string): Pick<FillRow, 'layer' | 'place'> {
  const parsed = shorthandLayer(css, true);
  if (parsed?.image && !parsed.color) return { layer: parseLayer(parsed.image), place: parsed.place };
  return { layer: parseLayer(css), place: { ...INITIAL } };
}

// null when a `background` shorthand holds more than the rows can show (a box or attachment keyword): it stays a CSS row.
export function readFill(node: Node): FillRow[] | null {
  const fill = authoredFill(node);
  if (!fill) return null;
  const rows: FillRow[] = fill.images.map((css, i) => ({ css, on: true, layer: parseLayer(css), place: placeAt(fill.lists, i) }));
  if (fill.color) rows.push({ css: fill.color, on: true, layer: { type: 'solid', color: fill.color }, place: { ...INITIAL } });
  const hidden = (node.off ?? []).flatMap(([name, value, index]) => name === 'background' || name === 'background-color' ? [{ index: name === 'background' ? index ?? Infinity : Infinity, value }] : []);
  for (const { index, value } of hidden.sort((a, b) => a.index - b.index)) rows.splice(Math.min(index, rows.length), 0, { css: value, on: false, ...parseHidden(value) });
  return rows;
}

const imageLayers = (rows: FillRow[]) => { const live = rows.filter(row => row.on); return live.at(-1)?.layer.type === 'solid' ? live.slice(0, -1) : live; };
// Every fill longhand is the rows' own once the rows can read the node (lists with no image layer do nothing and are left alone).
export const claimsFill = (node: Node, property: string) => node.type !== 'svg' && FILL_PROPERTIES.includes(property) && !!readFill(node);

export function layerCss(layer: Layer): string {
  return layer.type === 'solid' ? layer.color : layer.type === 'gradient' ? gradientCss(layer.gradient) : layer.type === 'image' ? layer.url : layer.css;
}
const placeCss = (place: Place) => place.size === INITIAL.size && place.position === INITIAL.position && place.repeat === INITIAL.repeat ? '' : ` ${place.position} / ${place.size} ${place.repeat}`;
// shortcut: a hidden row drops its origin, upgrade when hidden rows get their own storage.
const hiddenCss = (row: FillRow) => row.layer.type === 'solid' ? row.layer.color : `${row.layer.type === 'raw' ? row.css : layerCss(row.layer)}${row.layer.type === 'raw' ? '' : placeCss(row.place)}`;

// Writes the whole stack in its storage form: aligned per-layer lists (initial-only lists left out); a `background` shorthand becomes longhands.
export function writeFill(node: Node, rows: FillRow[]): SetStylesArgs {
  const layers = imageLayers(rows);
  const last = rows.filter(row => row.on).at(-1);
  const set: Style[] = [];
  if (layers.length) set.push(['background-image', layers.map(row => row.layer.type === 'solid' ? `linear-gradient(${row.layer.color}, ${row.layer.color})` : row.layer.type === 'image' ? row.layer.url : row.css).join(', ')]);
  if (last?.layer.type === 'solid') set.push(['background-color', last.layer.color]);
  const remove = ['background', 'background-image', 'background-color'];
  const before = readFill(node);
  if (layers.length || before && imageLayers(before).length) {
    remove.push(...LISTS);
    for (const key of ['size', 'position', 'repeat'] as const) if (layers.some(row => row.place[key] !== INITIAL[key])) set.push([LIST[key], layers.map(row => row.place[key]).join(', ')]);
    if (layers.some(row => row.place.origin)) set.push([LIST.origin, layers.map(row => row.place.origin ?? 'padding-box').join(', ')]);
  }
  const off: DisabledStyle[] = [...(node.off ?? []).filter(([name]) => name !== 'background' && name !== 'background-color'), ...rows.flatMap((row, i): DisabledStyle[] => row.on ? [] : [['background', hiddenCss(row), i]])];
  return { updates: [{ id: node.id, set, remove, off }] };
}

const rowsOf = (node: Node) => { const rows = readFill(node); if (!rows) throw new Error('Fill is raw CSS'); return rows; };
const row = (layer: Layer, on = true, place: Place = INITIAL): FillRow => ({ layer, css: layerCss(layer), on, place });
export const addFill = (node: Node, layer: Layer, place: Place = INITIAL) => writeFill(node, [row(layer, true, place), ...rowsOf(node)]);
export const editFill = (node: Node, index: number, layer: Layer, place?: Place) => writeFill(node, rowsOf(node).map((item, i) => i === index ? row(layer, item.on, place ?? item.place) : item));
export const toggleFill = (node: Node, index: number) => writeFill(node, rowsOf(node).map((item, i) => i === index ? { ...item, on: !item.on } : item));
export const removeFill = (node: Node, index: number) => writeFill(node, rowsOf(node).filter((_, i) => i !== index));
// A row's type switch: a solid becomes the first gradient stop, a gradient back to solid keeps its first stop; anything else starts fresh.
export function convertLayer(layer: Layer, to: 'solid' | 'gradient'): Layer {
  if (to === 'solid') return { type: 'solid', color: layer.type === 'solid' ? layer.color : layer.type === 'gradient' ? layer.gradient.stops[0]?.color ?? '#FFFFFF' : '#FFFFFF' };
  if (layer.type === 'gradient') return layer;
  const stops = layer.type === 'solid' ? [{ color: layer.color, at: 0 }, { color: 'transparent', at: 100 }] : [{ color: '#FFFFFF', at: 0 }, { color: '#000000', at: 100 }];
  return { type: 'gradient', gradient: { kind: 'linear', angle: 180, positioned: false, stops } };
}
export const moveFill =(node: Node, from: number, to: number) => { const rows = rowsOf(node); rows.splice(to, 0, ...rows.splice(from, 1)); return writeFill(node, rows); };

// Gradient text: one gradient layer clipped to the glyphs, the colour made transparent. Anything else on a clipped text node stays CSS rows.
export const TEXT_GRADIENT = ['background', 'background-image', 'background-clip', '-webkit-background-clip', '-webkit-text-fill-color'];
export const textClipped = (styles: (Style | DisabledStyle)[]) => styles.some(([name, value]) => name === '-webkit-text-fill-color' || /^(?:-webkit-)?background-clip$/.test(name) && value.trim() === 'text');
export function textGradient(styles: (Style | DisabledStyle)[]): Gradient | null {
  const values: Record<string, string> = {};
  let image = '';
  for (const [name, value] of styles) if (/^(?:-webkit-)?background/.test(name) || name === '-webkit-text-fill-color') { values[name] = value.trim(); if (name === 'background' || name === 'background-image') image = value.trim(); }
  if (Object.keys(values).some(name => !TEXT_GRADIENT.includes(name))) return null;
  const clips = [values['background-clip'], values['-webkit-background-clip']].filter(Boolean);
  if (!clips.length || clips.some(clip => clip !== 'text') || !image || (values['-webkit-text-fill-color'] ?? 'transparent') !== 'transparent') return null;
  const layers = splitLayers(image);
  return layers.length === 1 ? parseGradient(layers[0]) : null;
}
export function writeTextGradient(node: Node, gradient: Gradient): SetStylesArgs {
  return { updates: [{ id: node.id, set: [['background-image', gradientCss(gradient)], ['background-clip', 'text'], ['-webkit-background-clip', 'text'], ['color', 'transparent']], remove: [...TEXT_GRADIENT, 'color'] }] };
}
export function solidText(node: Node, color: string): SetStylesArgs {
  return { updates: [{ id: node.id, set: [['color', color]], remove: [...TEXT_GRADIENT, 'color'], off: (node.off ?? []).filter(([name]) => !TEXT_GRADIENT.includes(name) && name !== 'color') }] };
}
