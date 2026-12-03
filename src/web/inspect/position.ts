// Pins for an absolute node: which sides each axis is anchored to, and the declarations that put a box there.
// Shared by the Position section and the canvas so a move, nudge or resize keeps the node's own mode.
import type { Node, Style } from '../../shared/types.ts';

export type Pin = 'start' | 'end' | 'both' | 'center';
export type Pins = { x: Pin; y: Pin };
export type Rect = { x: number; y: number; width: number; height: number };
type Axis = 'x' | 'y';
export const SIDES: Record<Axis, { start: string; end: string; size: 'width' | 'height' }> = { x: { start: 'left', end: 'right', size: 'width' }, y: { start: 'top', end: 'bottom', size: 'height' } };

const last = (node: Node, property: string) => { for (let i = node.styles.length - 1; i >= 0; i--) if (node.styles[i][0] === property) return node.styles[i][1].trim(); return ''; };
const CENTER = /^(?:50%|calc\(50% ([+-]) (\d*\.?\d+)px\))$/;
// The only translate and scale shapes the Position section stands for.
const TRANSLATE: Record<string, [boolean, boolean]> = { '-50%': [true, false], '-50% 0': [true, false], '-50% 0px': [true, false], '0 -50%': [false, true], '0px -50%': [false, true], '-50% -50%': [true, true] };
const SCALE: Record<string, [number, number]> = { '-1 1': [-1, 1], '1 -1': [1, -1], '-1 -1': [-1, -1] };
const shape = (value: string) => value.replace(/\s+/g, ' ');
export const claimsTranslate = (value: string) => shape(value) in TRANSLATE;
export const claimsScale = (value: string) => shape(value) in SCALE;
// [sx, sy], or null when an unclaimed scale is authored.
export function readScale(node: Node): [number, number] | null { const value = shape(last(node, 'scale')); return !value ? [1, 1] : SCALE[value] ?? null; }

export function readPins(node: Node): Pins {
  const translated = TRANSLATE[shape(last(node, 'translate'))] ?? [false, false];
  const pin = (axis: Axis, index: number): Pin => {
    const start = last(node, SIDES[axis].start), end = last(node, SIDES[axis].end);
    if (start && end) return 'both';
    if (end) return 'end';
    return CENTER.test(start) && translated[index] ? 'center' : 'start';
  };
  return { x: pin('x', 0), y: pin('y', 1) };
}
// A centred `left`/`top` is a calc the generic CSS rules would leave as a row.
export const claimsCenter = (node: Node, property: string) => (property === 'left' && readPins(node).x === 'center') || (property === 'top' && readPins(node).y === 'center');
export const centerOffset = (value: string) => { const match = CENTER.exec(value.trim()); return !match ? 0 : (match[1] === '-' ? -1 : 1) * Number(match[2]); };
export const centerValue = (offset: number) => offset === 0 ? '50%' : `calc(50% ${offset < 0 ? '-' : '+'} ${Math.abs(offset)}px)`;

const round = (n: number) => Math.round(n * 100) / 100;
// `box` is where the border box shows (translate included, rotate and scale not) relative to the containing block's padding edge;
// `container` is that padding box. An axis stretched between both sides drops its width/height.
// shortcut: margins are ignored, so a node with margin-left/top drifts by it; fold margins in when agents start writing them on absolute nodes.
export function place(node: Node, pins: Pins, box: Rect, container: { width: number; height: number }): { set: Style[]; remove: string[] } {
  const set: Style[] = [];
  const remove: string[] = [];
  for (const axis of ['x', 'y'] as const) {
    const { start, end, size: dimension } = SIDES[axis];
    const at = axis === 'x' ? box.x : box.y, length = axis === 'x' ? box.width : box.height, room = axis === 'x' ? container.width : container.height;
    remove.push(start, end);
    if (pins[axis] === 'start' || pins[axis] === 'both') set.push([start, `${round(at)}px`]);
    if (pins[axis] === 'end' || pins[axis] === 'both') set.push([end, `${round(room - at - length)}px`]);
    if (pins[axis] === 'center') set.push([start, centerValue(round(at + length / 2 - room / 2))]);
    if (pins[axis] === 'both') remove.push(dimension);
  }
  const translate = pins.x === 'center' ? pins.y === 'center' ? '-50% -50%' : '-50% 0' : pins.y === 'center' ? '0 -50%' : '';
  if (translate) { remove.push('translate'); set.push(['translate', translate]); }
  else if (claimsTranslate(last(node, 'translate'))) remove.push('translate');
  return { set, remove };
}
