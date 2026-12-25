import type { DisabledStyle, Node, Style } from '../../shared/types.ts';
import type { SetStylesArgs } from './model.ts';

export type ShadowValue = { x: string; y: string; blur: string; spread: string; color: string };
// One filter function as authored: `name(arg)`.
export type FilterValue = { name: string; arg: string };
export type FilterGroup = 'layer' | 'backdrop';
export type RawValue = { property: string; css: string };
// `text-shadow`: one row per layer, the eye hides the whole declaration. `filter`: one row per function of `filter` (layer) or `backdrop-filter`.
// `raw`: a declaration no row can parse, edited as text.
export type EffectRow = { key: string; type: 'drop-shadow' | 'inner-shadow' | 'text-shadow'; value: ShadowValue; on: boolean }
  | { key: string; type: 'filter'; group: FilterGroup; value: FilterValue; on: boolean } | { key: string; type: 'raw'; value: RawValue; on: boolean };
export const EFFECT_PROPERTIES = ['box-shadow', 'text-shadow', 'filter', 'backdrop-filter'];

export function splitLayers(value: string): string[] {
  const layers: string[] = [];
  let depth = 0, start = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++;
    if (value[i] === ')') depth--;
    if (value[i] === ',' && depth === 0) { layers.push(value.slice(start, i).trim()); start = i + 1; }
  }
  layers.push(value.slice(start).trim());
  return layers;
}

// One layer: optional `inset` (box only), the colour first or last (currentcolor when left out), then 2-4 lengths (2-3 for text).
const SHADOW_COLOR = /^(?:(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color|var)\(.*\)|#[\da-f]{3,8}|[a-z]+)$/i;
const SHADOW_LENGTH = /^(?:-?(?:\d+\.?\d*|\.\d+)(?:px|rem|em)?|var\(--[\w-]+\))$/;
function parseShadow(value: string, text = false): { type: 'drop-shadow' | 'inner-shadow'; value: ShadowValue } | null {
  const parts = value.match(/[a-z-]+\([^()]*(?:\([^()]*\)[^()]*)*\)|\S+/gi) ?? [];
  const inset = parts.filter(part => /^inset$/i.test(part)).length;
  if (inset > (text ? 0 : 1)) return null;
  const rest = parts.filter(part => !/^inset$/i.test(part));
  // A var() at either end is the colour; plain numbers never are.
  const colour = (part?: string) => !!part && SHADOW_COLOR.test(part) && !/^-?[\d.]/.test(part);
  let color = 'currentcolor';
  if (colour(rest[0])) color = rest.shift()!;
  else if (colour(rest[rest.length - 1])) color = rest.pop()!;
  if (rest.length < 2 || rest.length > (text ? 3 : 4) || !rest.every(part => SHADOW_LENGTH.test(part))) return null;
  return { type: inset ? 'inner-shadow' : 'drop-shadow', value: { x: rest[0], y: rest[1], blur: rest[2] ?? '0px', spread: text ? '0px' : rest[3] ?? '0px', color } };
}

function shadowText(row: { type: EffectRow['type']; value: ShadowValue }): string {
  const { x, y, blur, spread, color } = row.value;
  return row.type === 'text-shadow' ? `${x} ${y} ${blur} ${color}` : `${row.type === 'inner-shadow' ? 'inset ' : ''}${x} ${y} ${blur} ${spread} ${color}`;
}

// The eight functions with a number field. Any other function (url(), drop-shadow(), a var() argument) is a text row.
export const FILTER_NAMES = ['blur', 'brightness', 'contrast', 'grayscale', 'hue-rotate', 'invert', 'saturate', 'sepia'] as const;
export type FilterName = typeof FILTER_NAMES[number];
export const filterUnit = (name: FilterName) => name === 'blur' ? 'px' : name === 'hue-rotate' ? 'deg' : '%';
// Added at a value that shows: grayscale, invert and sepia at full, blur at 4px; brightness, contrast, saturate and hue start neutral.
const FILTER_START: Record<FilterName, string> = { blur: '4px', brightness: '100%', contrast: '100%', grayscale: '100%', 'hue-rotate': '0deg', invert: '100%', saturate: '100%', sepia: '100%' };
const NUMBER = '(?:\\d+\\.?\\d*|\\.\\d+)';
const FILTER_ARG = Object.fromEntries(FILTER_NAMES.map(name => [name,
  new RegExp(name === 'blur' ? `^(?:${NUMBER}px|0)$` : name === 'hue-rotate' ? `^(?:-?${NUMBER}deg|0)$` : `^${NUMBER}%?$`, 'i')])) as Record<FilterName, RegExp>;

// The functions of a filter value as authored text, or null when the value is anything but a list of functions.
export function splitFns(value: string): string[] | null {
  if (/[;{}]/.test(value)) return null;
  const fns: string[] = [];
  let i = 0;
  while (i < value.length) {
    if (/\s/.test(value[i])) { i++; continue; }
    const head = /^[a-z-]+\(/i.exec(value.slice(i));
    // A top-level var() can stand for any number of functions, so it is not a row.
    if (!head || /^var\(/i.test(head[0])) return null;
    let depth = 0, j = i + head[0].length - 1;
    for (; j < value.length; j++) { if (value[j] === '(') depth++; if (value[j] === ')' && --depth === 0) break; }
    if (depth) return null;
    fns.push(value.slice(i, j + 1)); i = j + 1;
  }
  return fns.length ? fns : null;
}
const fnParts = (fn: string): FilterValue => { const at = fn.indexOf('('); return { name: fn.slice(0, at).toLowerCase(), arg: fn.slice(at + 1, -1).trim() }; };
export const knownFilter = (fn: FilterValue): fn is { name: FilterName; arg: string } => FILTER_NAMES.includes(fn.name as FilterName) && FILTER_ARG[fn.name as FilterName].test(fn.arg);
// The number a known function shows in its unit: brightness(1.1) and brightness(110%) both read 110.
export function filterAmount(fn: FilterValue): number {
  const n = Number.parseFloat(fn.arg) || 0;
  return Math.round((fn.name === 'blur' || fn.name === 'hue-rotate' || fn.arg.endsWith('%') ? n : n * 100) * 100) / 100;
}

// Declarations whose rows are list items (shadow layers, filter functions). A hidden item is an off entry whose index is its slot in the full list.
const LISTS: Record<string, { split: (value: string) => string[] | null; join: string }> = {
  'box-shadow': { split: splitLayers, join: ', ' }, filter: { split: splitFns, join: ' ' }, 'backdrop-filter': { split: splitFns, join: ' ' },
};
const PROPERTY: Record<string, string> = { shadow: 'box-shadow', filter: 'filter', 'backdrop-filter': 'backdrop-filter' };
const filterProperty = (group: FilterGroup) => group === 'layer' ? 'filter' : 'backdrop-filter';
function liveList(node: Node, property: string): string[] {
  const value = authored(node.styles, property);
  if (value === undefined) return [];
  const items = LISTS[property].split(value);
  if (!items) throw new Error(`Existing ${property} is raw CSS`);
  return items;
}
const listArgs = (node: Node, property: string, items: string[], off: DisabledStyle[]) =>
  writeArgs(node, items.length ? [[property, items.join(LISTS[property].join)]] : [], [property], off);
function authored(styles: Style[], property: string): string | undefined { for (let i = styles.length - 1; i >= 0; i--) if (styles[i][0] === property) return styles[i][1]; return undefined; }
function rows(styles: (Style | DisabledStyle)[], on: boolean): EffectRow[] {
  const result: EffectRow[] = [];
  for (const [index, [property, authoredValue]] of styles.entries()) {
    if (on && styles.slice(index + 1).some(([later]) => later === property)) continue;
    if (!EFFECT_PROPERTIES.includes(property)) continue;
    if (!claimsEffect(property, authoredValue)) { result.push({ key: on ? `raw:${property}` : `off-raw:${index}`, type: 'raw', value: { property, css: authoredValue }, on }); continue; }
    if (property === 'box-shadow' || property === 'text-shadow') {
      const text = property === 'text-shadow', prefix = text ? 'text' : 'shadow';
      splitLayers(authoredValue).map(layer => parseShadow(layer, text)!).forEach((layer, layerIndex) =>
        result.push({ key: on ? `${prefix}:${layerIndex}` : `off-${prefix}:${index}:${layerIndex}`, type: text ? 'text-shadow' : layer.type, value: layer.value, on }));
    }
    else splitFns(authoredValue)!.forEach((fn, at) =>
      result.push({ key: on ? `${property}:${at}` : `off-${property}:${index}:${at}`, type: 'filter', group: property === 'filter' ? 'layer' : 'backdrop', value: fnParts(fn), on }));
  }
  return result;
}

export function effects(node: Node): EffectRow[] { return [...rows(node.styles, true), ...rows(node.off ?? [], false)]; }
export function claimsEffect(property: string, value: string): boolean {
  if (property === 'box-shadow' || property === 'text-shadow') return splitLayers(value).every(layer => !!parseShadow(layer, property === 'text-shadow'));
  if (property === 'filter' || property === 'backdrop-filter') return !!splitFns(value);
  return false;
}
function writeArgs(node: Node, set: Style[], remove: string[], off: DisabledStyle[]): SetStylesArgs { return { updates: [{ id: node.id, set, remove, off }] }; }
function indexedSlots(off: DisabledStyle[], property: string): number[] { return off.filter(([name, , index]) => name === property && index !== undefined).map(([, , index]) => index!).sort((a, b) => a - b); }
function globalSlot(liveIndex: number, off: DisabledStyle[], property: string): number {
  let slot = liveIndex;
  for (const hidden of indexedSlots(off, property)) if (hidden <= slot) slot++;
  return slot;
}
function shiftAfterRemoval(off: DisabledStyle[], slot: number, property: string): DisabledStyle[] {
  return off.map(([name, value, index]) => index !== undefined && index > slot && name === property ? [name, value, index - 1] : index === undefined ? [name, value] : [name, value, index]);
}
const find = (node: Node, key: string) => { const row = effects(node).find(item => item.key === key); if (!row) throw new Error(`Effect row not found: ${key}`); return row; };
const listOf = (key: string) => PROPERTY[key.replace(/^off-/, '').split(':')[0]];

export function writeEffect(node: Node, key: string, value: ShadowValue | FilterValue | RawValue): SetStylesArgs {
  const row = find(node, key);
  if (!row.on) throw new Error('Turn on the effect before editing it');
  if (row.type === 'raw') { const css = (value as RawValue).css.trim(); return writeArgs(node, css ? [[row.value.property, css]] : [], [row.value.property], node.off ?? []); }
  if (row.type === 'filter') {
    const { name, arg } = value as FilterValue, text = `${name}(${arg.trim()})`;
    if (splitFns(text)?.length !== 1) throw new Error('Invalid filter function');
    const property = filterProperty(row.group), items = liveList(node, property);
    items[Number(key.split(':')[1])] = text;
    return listArgs(node, property, items, node.off ?? []);
  }
  const property = row.type === 'text-shadow' ? 'text-shadow' : 'box-shadow';
  const layers = splitLayers(authored(node.styles, property) ?? '');
  const index = Number(key.split(':')[1]);
  const next = { type: row.type, value: value as ShadowValue };
  const authoredValue = shadowText(next);
  if (!parseShadow(authoredValue, property === 'text-shadow')) throw new Error('Invalid shadow value');
  layers[index] = authoredValue;
  return writeArgs(node, [[property, layers.join(', ')]], [property], node.off ?? []);
}

export function addEffect(node: Node, type: 'drop-shadow' | 'inner-shadow' | 'text-shadow'): SetStylesArgs {
  const property = type === 'text-shadow' ? 'text-shadow' : 'box-shadow';
  const current = authored(node.styles, property);
  if (current && !claimsEffect(property, current)) throw new Error(`Existing ${property} is raw CSS`);
  const next = type === 'text-shadow' ? '0px 1px 2px #00000040' : `${type === 'inner-shadow' ? 'inset ' : ''}0px 4px 12px 0px #00000040`;
  return writeArgs(node, [[property, current ? `${current}, ${next}` : next]], [property], node.off ?? []);
}

// Appends one function at its starting value; the other functions keep their text and order.
export function addFilter(node: Node, group: FilterGroup, name: FilterName): SetStylesArgs {
  const property = filterProperty(group);
  return listArgs(node, property, [...liveList(node, property), `${name}(${FILTER_START[name]})`], node.off ?? []);
}

export function toggleEffect(node: Node, key: string): SetStylesArgs {
  const row = find(node, key);
  const property = effectProperty(row);
  const off = [...(node.off ?? [])];
  if (row.type !== 'raw' && LISTS[property]) {
    const live = liveList(node, property);
    if (row.on) {
      const liveIndex = Number(key.split(':')[1]);
      const [hidden] = live.splice(liveIndex, 1);
      off.push([property, hidden, globalSlot(liveIndex, off, property)]);
    }
    else {
      const offIndex = Number(key.split(':')[1]);
      const hidden = off[offIndex];
      if (hidden?.[0] !== property) throw new Error('Hidden effect missing');
      const items = LISTS[property].split(hidden[1]) ?? [];
      const [selected] = items.splice(Number(key.split(':')[2]), 1);
      if (!selected) throw new Error('Hidden effect missing');
      const slot = hidden[2];
      if (items.length) off[offIndex] = slot === undefined ? [property, items.join(LISTS[property].join)] : [property, items.join(LISTS[property].join), slot];
      else off.splice(offIndex, 1);
      const liveIndex = slot === undefined ? live.length : Math.max(0, Math.min(live.length, slot - indexedSlots(off, property).filter(index => index < slot).length));
      live.splice(liveIndex, 0, selected);
    }
    return listArgs(node, property, live, off);
  }
  // Text shadow and raw rows hide and show their whole declaration.
  if (row.on) { off.push([property, authored(node.styles, property)!]); return writeArgs(node, [], [property], off); }
  const index = Number(key.split(':')[1]), hidden = off[index];
  if (hidden?.[0] !== property) throw new Error('Hidden effect missing');
  off.splice(index, 1);
  return writeArgs(node, [[property, hidden[1]]], [property], off);
}
export const effectProperty = (row: EffectRow) => row.type === 'raw' ? row.value.property : row.type === 'filter' ? filterProperty(row.group) : row.type === 'text-shadow' ? 'text-shadow' : 'box-shadow';

export function removeEffect(node: Node, key: string): SetStylesArgs {
  const row = find(node, key);
  const off = [...(node.off ?? [])];
  if (row.type === 'text-shadow' && !row.on) {
    const [, offIndex, layerIndex] = key.split(':').map(Number), hidden = off[offIndex], layers = splitLayers(hidden[1]);
    layers.splice(layerIndex, 1);
    if (layers.length) off[offIndex] = [hidden[0], layers.join(', ')]; else off.splice(offIndex, 1);
    return writeArgs(node, [], [], off);
  }
  if (row.type === 'raw') {
    if (!row.on) off.splice(Number(key.split(':')[1]), 1);
    return writeArgs(node, [], row.on ? [effectProperty(row)] : [], off);
  }
  if (row.type === 'text-shadow') {
    const layers = splitLayers(authored(node.styles, 'text-shadow')!);
    layers.splice(Number(key.split(':')[1]), 1);
    return writeArgs(node, layers.length ? [['text-shadow', layers.join(', ')]] : [], ['text-shadow'], off);
  }
  const property = listOf(key), live = liveList(node, property);
  let slot: number | undefined;
  if (row.on) {
    const liveIndex = Number(key.split(':')[1]);
    slot = globalSlot(liveIndex, off, property);
    live.splice(liveIndex, 1);
  } else {
    const offIndex = Number(key.split(':')[1]);
    const hidden = off[offIndex];
    if (hidden?.[0] !== property) throw new Error('Hidden effect missing');
    const items = LISTS[property].split(hidden[1]) ?? [];
    const itemIndex = Number(key.split(':')[2]);
    if (!items.splice(itemIndex, 1).length) throw new Error('Hidden effect missing');
    slot = hidden[2] === undefined ? undefined : hidden[2] + itemIndex;
    if (items.length) off[offIndex] = hidden[2] === undefined ? [property, items.join(LISTS[property].join)] : [property, items.join(LISTS[property].join), hidden[2]];
    else off.splice(offIndex, 1);
  }
  return listArgs(node, property, live, slot === undefined ? off : shiftAfterRemoval(off, slot, property));
}

// Reorder a live list item (shadow layer or filter function) to live index `to`. Hidden items keep their slots, so only the live list moves.
export function moveEffect(node: Node, key: string, to: number): SetStylesArgs {
  const row = find(node, key);
  if (!row.on || row.type === 'raw' || row.type === 'text-shadow') throw new Error(`Not a live list item: ${key}`);
  const property = listOf(key), live = liveList(node, property);
  const from = Number(key.split(':')[1]);
  if (to < 0 || to >= live.length || to === from) throw new Error('Nothing to move');
  live.splice(to, 0, ...live.splice(from, 1));
  return listArgs(node, property, live, node.off ?? []);
}
