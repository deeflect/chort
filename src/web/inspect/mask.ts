import type { DisabledStyle, Node, Style } from '../../shared/types.ts';
import type { SetStylesArgs } from './model.ts';

export type MaskValue = { source: 'image'; src: string; mode: 'alpha' | 'luminance' } | { source: 'gradient'; css: string; mode: 'alpha' | 'luminance' } | { source: 'fade'; direction: 0 | 90 | 180 | 270; from: number; to: number; mode: 'alpha' | 'luminance' };
export type MaskRow = { key: 'mask' | 'off-mask'; type: 'image' | 'fade' | 'gradient'; value: MaskValue; on: boolean };
const PROPERTIES = ['mask-image', 'mask-size', 'mask-position', 'mask-repeat', 'mask-mode'];
function authored(styles: (Style | DisabledStyle)[], name: string): string | undefined { for (let i = styles.length - 1; i >= 0; i--) if (styles[i][0] === name) return styles[i][1]; return undefined; }
function parse(styles: (Style | DisabledStyle)[], on: boolean): MaskRow | null {
  const image = authored(styles, 'mask-image');
  if (!image) return null;
  const mode = authored(styles, 'mask-mode') ?? 'alpha';
  if (mode !== 'alpha' && mode !== 'luminance') return null;
  const asset = /^url\(\s*['"]?(\/?assets\/[\w./%-]+)['"]?\s*\)$/i.exec(image);
  if (asset && !asset[1].includes('..') && authored(styles, 'mask-size') === 'cover' && authored(styles, 'mask-position') === 'center' && authored(styles, 'mask-repeat') === 'no-repeat') return { key: on ? 'mask' : 'off-mask', type: 'image', value: { source: 'image', src: asset[1], mode }, on };
  const fade = /^linear-gradient\(\s*(0|90|180|270)deg\s*,\s*#000\s+(\d+(?:\.\d+)?)%\s*,\s*transparent\s+(\d+(?:\.\d+)?)%\s*\)$/i.exec(image);
  if (fade && !['mask-size', 'mask-position', 'mask-repeat'].some(property => authored(styles, property) !== undefined)) return { key: on ? 'mask' : 'off-mask', type: 'fade', value: { source: 'fade', direction: Number(fade[1]) as 0 | 90 | 180 | 270, from: Number(fade[2]), to: Number(fade[3]), mode }, on };
  // Any other gradient on its own is the gradient's text.
  if (/^(?:repeating-)?(?:linear|radial|conic)-gradient\(.*\)$/is.test(image.trim()) && !['mask-size', 'mask-position', 'mask-repeat'].some(property => authored(styles, property) !== undefined)) return { key: on ? 'mask' : 'off-mask', type: 'gradient', value: { source: 'gradient', css: image.trim(), mode }, on };
  return null;
}
export function mask(node: Node): MaskRow[] { return [parse(node.styles, true), parse(node.off ?? [], false)].filter((row): row is MaskRow => !!row); }
export function claimsMask(node: Node, property: string): boolean { return PROPERTIES.includes(property) && !!parse(node.styles, true); }

export function writeMask(node: Node, value: MaskValue): SetStylesArgs {
  const set: Style[] = value.source === 'image'
    ? [['mask-image', `url("${value.src}")`], ['mask-size', 'cover'], ['mask-position', 'center'], ['mask-repeat', 'no-repeat'], ['mask-mode', value.mode]]
    : value.source === 'gradient' ? [['mask-image', value.css.trim()], ...(value.mode === 'luminance' ? [['mask-mode', 'luminance'] as Style] : [])]
    : [['mask-image', `linear-gradient(${value.direction}deg, #000 ${value.from}%, transparent ${value.to}%)`], ['mask-mode', value.mode]];
  if (value.source === 'image' && (!/^\/?assets\/[\w./%-]+$/.test(value.src) || value.src.includes('..'))) throw new Error('Mask image must be a file asset');
  if (value.source === 'gradient' && !/gradient\(/i.test(value.css)) throw new Error('Mask gradient must be a gradient');
  if (value.source === 'fade' && (!Number.isFinite(value.from) || !Number.isFinite(value.to) || value.from < 0 || value.to > 100 || value.from >= value.to || ![0, 90, 180, 270].includes(value.direction))) throw new Error('Invalid fade stops');
  return { updates: [{ id: node.id, set, remove: PROPERTIES, off: (node.off ?? []).filter(([property]) => !PROPERTIES.includes(property)) }] };
}

export function toggleMask(node: Node): SetStylesArgs {
  const row = mask(node)[0];
  if (!row) throw new Error('Mask row not found');
  const live = node.styles.filter(([property]) => PROPERTIES.includes(property));
  const hidden = (node.off ?? []).filter(([property]) => PROPERTIES.includes(property));
  return { updates: [{ id: node.id, set: row.on ? [] : hidden.map(([name, value]): Style => [name, value]), remove: PROPERTIES, off: row.on ? [...(node.off ?? []).filter(([property]) => !PROPERTIES.includes(property)), ...live] : (node.off ?? []).filter(([property]) => !PROPERTIES.includes(property)) }] };
}

// Minus: the mask declarations, live and hidden.
export function removeMask(node: Node): SetStylesArgs {
  return { updates: [{ id: node.id, remove: PROPERTIES, off: (node.off ?? []).filter(([property]) => !PROPERTIES.includes(property)) }] };
}
