import type { DisabledStyle, Node, Style } from '../../shared/types.ts';
import type { Box } from '../../shared/worker.ts';
import { effects, EFFECT_PROPERTIES } from './effects.ts';
import { claimsMask, mask } from './mask.ts';
import { BORDER_FAMILY, claimsBorder, claimsDecoration, claimsFeatures, claimsSides, claimsUnderline, clamped, CLAMP, LONGHANDS, ONE, OUTLINE_FAMILY, readOutline, readStroke, STROKE_FAMILY, TRUNCATE, truncated, UNDERLINE, underlined } from './box.ts';
import { SHORTHAND_OF, SHORTHANDS } from './shorthand.ts';
import { claimsFill, COLOR, readFill, TEXT_GRADIENT, textClipped, textGradient } from './fill.ts';
import { claimsCenter, claimsScale, claimsTranslate } from './position.ts';
import { flexFill } from './size.ts';

export type SectionId = 'page' | 'tokens' | 'header' | 'align' | 'position' | 'layout' | 'flex' | 'text' | 'image' | 'appearance' | 'fill' | 'background' | 'underline' | 'stroke' | 'border' | 'outline' | 'effects' | 'mask' | 'grid' | 'motion' | 'colours' | 'notes' | 'css' | 'export';
export type Field = { value: string; mixed: boolean; computed?: string; token?: string; byAgent: boolean };
export type SetStylesArgs = { ids?: string[]; set?: Style[]; remove?: string[]; off?: DisabledStyle[]; updates?: { id: string; set?: Style[]; remove?: string[]; off?: DisabledStyle[] }[] };
export type Facts = { boxes?: Record<string, Box | null>; computed?: Record<string, Record<string, string>>; touched?: Record<string, string[] | '*'>; parent?: Node; parentBox?: Box | null; block?: Box };
// Padding-box corner that left/top count from: the measured containing block, else the parent's box inside its border.
const origin = (facts: Facts, axis: 'x' | 'y') => facts.block ? facts.block[axis] : facts.parentBox![axis] + (Number.parseFloat(facts.computed?.[facts.parent?.id ?? '']?.[axis === 'x' ? 'border-left-width' : 'border-top-width'] ?? '') || 0);
type Control = { id: string; section: SectionId; property: string; types?: Node['type'][]; claims?: (value: string) => boolean };

export const ALIGN_SELF = ['auto', 'flex-start', 'center', 'flex-end', 'baseline'];
const GRID = /^(?:flex-start|start|center|flex-end|end)$/;
const PX = /^(?:\d*\.?\d+px|0)$/;
const INT = /^-?\d+$/, NUMBER = /^\d*\.?\d+$/;
// Agents write the fill as a `background` shorthand more often than as background-color; a colour-only shorthand is the fill.
// Declarations another control already stands for: the Flex section and the size modes.
const REPRESENTED: Record<string, RegExp> = { display: /^(?:flex|block)$/, 'flex-shrink': /^0$/, 'box-sizing': /^border-box$/, flex: /^1(?:\s+1(?:\s+0(?:px|%)?)?)?$/, 'align-self': /^stretch$/ };
const shorthandFill = (node: Node) => COLOR.test([...node.styles].reverse().find(([name]) => name === 'background')?.[1] ?? '');
// A text node's background is its Background section unless it is clipped to the glyphs (then it is the text's Fill).
const textBackground = (node: Node) => node.type === 'text' && !textClipped(node.styles);
export const isFlex = (node: Node) => /^(?:inline-)?flex$/.test(authored(node, 'display'));
const isGrid = (node: Node) => /^(?:inline-)?grid$/.test(authored(node, 'display'));
// Flex and box-alignment declarations that do nothing off flex; on grid the alignment and gaps are Layout extras.
const FLEX_ONLY = ['align-items', 'justify-content', 'flex-wrap', 'flex-direction', 'row-gap', 'column-gap'];
const GRID_EXTRAS = ['gridAlign', 'gridJustify', 'gridRowGap', 'gridColumnGap'];
// Select-style options: control id, property, the values the select offers (others stay CSS rows). Text options live in the Text section's popover.
export const OPTIONS: Record<string, { property: string; values: string[] }> = {
  smoothing: { property: '-webkit-font-smoothing', values: ['auto', 'antialiased', 'subpixel-antialiased', 'none'] },
  synthesis: { property: 'font-synthesis', values: ['auto', 'none'] },
  overflowWrap: { property: 'overflow-wrap', values: ['normal', 'break-word', 'anywhere'] },
  wordBreak: { property: 'word-break', values: ['normal', 'break-all', 'keep-all', 'break-word'] },
  whiteSpace: { property: 'white-space', values: ['normal', 'nowrap', 'pre', 'pre-wrap', 'pre-line', 'break-spaces'] },
  numbers: { property: 'font-variant-numeric', values: ['normal', 'tabular-nums', 'proportional-nums', 'lining-nums', 'oldstyle-nums', 'slashed-zero'] },
  paintOrder: { property: 'paint-order', values: ['normal', 'stroke', 'stroke fill', 'fill'] },
};
// Inherited text properties a frame shows in its own Text section (any one authored gives the frame that section). Its `color` is a Fill row.
export const FRAME_TEXT = ['font', 'font-style', 'text-decoration', 'text-transform', 'font-feature-settings', 'font-family', 'font-weight', 'font-size', 'line-height', 'letter-spacing', 'text-align', 'text-wrap', ...Object.values(OPTIONS).map(item => item.property)];
export const frameText = (node: Node) => node.type === 'frame' && node.styles.some(([name]) => FRAME_TEXT.includes(name));
// Border, Outline: frames other than artboards, media and svg. `parent === null` is an artboard; undefined is a node whose parent is not known.
const bordered = (node: Node, parent: Node | null | undefined) => node.type === 'frame' ? parent !== null : ['text', 'image', 'video', 'svg'].includes(node.type);

// Fields shown only while authored: Layout appends them, Text and Flex list theirs in the details popover. A select when `values`, else a text field.
export type Extra = { id: string; section: 'layout' | 'text' | 'appearance' | 'image'; property: string; label: string; types?: Node['type'][]; values?: string[]; claims?: (value: string) => boolean };
export const DISPLAYS = ['block', 'inline-block', 'inline', 'inline-flex', 'grid', 'contents', 'none'];
export const EXTRAS: Extra[] = [
  // Flex and block are what the Flex section already says; the select shows for the rest.
  { id: 'display', section: 'layout', property: 'display', label: 'Display', values: DISPLAYS },
  { id: 'flexGrow', section: 'layout', property: 'flex-grow', label: 'Grow', claims: value => NUMBER.test(value) },
  { id: 'flexShrink', section: 'layout', property: 'flex-shrink', label: 'Shrink', claims: value => NUMBER.test(value) },
  { id: 'flexBasis', section: 'layout', property: 'flex-basis', label: 'Basis', claims: value => ONE.test(value) || /^(?:content|(?:max|min|fit)-content)$/.test(value) },
  { id: 'layoutGap', section: 'layout', property: 'gap', label: 'Gap', types: ['frame'] },
  { id: 'gridColumns', section: 'layout', property: 'grid-template-columns', label: 'Columns', types: ['frame'] },
  { id: 'gridRows', section: 'layout', property: 'grid-template-rows', label: 'Rows', types: ['frame'] },
  { id: 'gridAlign', section: 'layout', property: 'align-items', label: 'Align', types: ['frame'], values: ['normal', 'start', 'center', 'end', 'flex-start', 'flex-end', 'stretch', 'baseline'] },
  { id: 'gridJustify', section: 'layout', property: 'justify-content', label: 'Justify', types: ['frame'], values: ['normal', 'start', 'center', 'end', 'flex-start', 'flex-end', 'stretch', 'space-between', 'space-around', 'space-evenly'] },
  { id: 'gridRowGap', section: 'layout', property: 'row-gap', label: 'Row gap', types: ['frame'] },
  { id: 'gridColumnGap', section: 'layout', property: 'column-gap', label: 'Column gap', types: ['frame'] },
  { id: 'alignContent', section: 'layout', property: 'align-content', label: 'Align content', types: ['frame'], values: ['normal', 'start', 'center', 'end', 'flex-start', 'flex-end', 'space-between', 'space-around', 'space-evenly', 'stretch'] },
  { id: 'order', section: 'layout', property: 'order', label: 'Order', claims: value => INT.test(value) },
  { id: 'aspectRatio', section: 'layout', property: 'aspect-ratio', label: 'Aspect ratio' },
  { id: 'transform', section: 'layout', property: 'transform', label: 'Transform' },
  { id: 'transformOrigin', section: 'layout', property: 'transform-origin', label: 'Origin' },
  { id: 'offset', section: 'layout', property: 'translate', label: 'Offset', claims: value => !claimsTranslate(value) },
  { id: 'scaleAll', section: 'layout', property: 'scale', label: 'Scale', claims: value => !claimsScale(value) },
  { id: 'zoom', section: 'layout', property: 'zoom', label: 'Zoom' },
  { id: 'pointerEvents', section: 'layout', property: 'pointer-events', label: 'Pointer events', values: ['auto', 'none'] },
  { id: 'boxSizing', section: 'layout', property: 'box-sizing', label: 'Box sizing', values: ['border-box', 'content-box'] },
  { id: 'clipPath', section: 'layout', property: 'clip-path', label: 'Clip path' },
  { id: 'objectPosition', section: 'image', property: 'object-position', label: 'Position', types: ['image', 'video'] },
  { id: 'frameRendering', section: 'appearance', property: 'image-rendering', label: 'Image rendering', types: ['frame'], values: ['auto', 'smooth', 'high-quality', 'pixelated', 'crisp-edges'] },
  { id: 'svgColor', section: 'appearance', property: 'color', label: 'Current colour', types: ['svg'] },
  { id: 'fontStretch', section: 'text', property: 'font-stretch', label: 'Stretch', types: ['text', 'frame'] },
  { id: 'textIndent', section: 'text', property: 'text-indent', label: 'Indent', types: ['text', 'frame'] },
  { id: 'fontVariation', section: 'text', property: 'font-variation-settings', label: 'Variation', types: ['text', 'frame'] },
  { id: 'fontVariant', section: 'text', property: 'font-variant', label: 'Variant', types: ['text', 'frame'] },
  { id: 'fontVariantCaps', section: 'text', property: 'font-variant-caps', label: 'Caps', types: ['text', 'frame'] },
  { id: 'fontVariantLigatures', section: 'text', property: 'font-variant-ligatures', label: 'Ligatures', types: ['text', 'frame'] },
  { id: 'featureList', section: 'text', property: 'font-feature-settings', label: 'Features', types: ['text', 'frame'], claims: value => !claimsFeatures(value) },
  { id: 'underlinePosition', section: 'text', property: 'text-underline-position', label: 'Underline position', types: ['text', 'frame'], values: ['auto', 'under', 'left', 'right', 'from-font'] },
  { id: 'writingMode', section: 'text', property: 'writing-mode', label: 'Writing mode', types: ['text', 'frame'], values: ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr'] },
  { id: 'textAlignLast', section: 'text', property: 'text-align-last', label: 'Align last', types: ['text', 'frame'], values: ['auto', 'start', 'end', 'left', 'right', 'center', 'justify'] },
];
export const controls: Control[] = [
  { id: 'x', section: 'layout', property: 'left' }, { id: 'y', section: 'layout', property: 'top' },
  { id: 'right', section: 'position', property: 'right' }, { id: 'bottom', section: 'position', property: 'bottom' },
  { id: 'translate', section: 'position', property: 'translate', claims: claimsTranslate }, { id: 'scale', section: 'position', property: 'scale', claims: claimsScale },
  { id: 'width', section: 'layout', property: 'width' }, { id: 'height', section: 'layout', property: 'height' },
  { id: 'position', section: 'layout', property: 'position', claims: value => value === 'absolute' },
  // `clip` and `hidden` look the same on the canvas; both read as Clip content.
  { id: 'clip', section: 'layout', property: 'overflow', claims: value => value === 'hidden' || value === 'clip' || value === 'visible' },
  { id: 'direction', section: 'flex', property: 'flex-direction', claims: value => ['row', 'column', 'row-reverse', 'column-reverse'].includes(value) },
  { id: 'gap', section: 'flex', property: 'gap' }, { id: 'padding', section: 'flex', property: 'padding' },
  { id: 'rowGap', section: 'flex', property: 'row-gap' }, { id: 'columnGap', section: 'flex', property: 'column-gap' },
  // The alignment grid shows start, centre and end, plus space-between; other values (space-around, stretch) stay CSS rows.
  { id: 'justify', section: 'flex', property: 'justify-content', claims: value => GRID.test(value) || /^space-(?:between|around|evenly)$/.test(value) }, { id: 'items', section: 'flex', property: 'align-items', claims: value => GRID.test(value) || value === 'baseline' || value === 'stretch' },
  { id: 'wrap', section: 'flex', property: 'flex-wrap', claims: value => ['nowrap', 'wrap', 'wrap-reverse'].includes(value) },
  // Shown in Layout only while authored.
  { id: 'alignSelf', section: 'layout', property: 'align-self', claims: value => ALIGN_SELF.includes(value) || value === 'start' || value === 'end' }, { id: 'zIndex', section: 'layout', property: 'z-index', claims: value => /^-?\d+$/.test(value) },
  { id: 'rotate', section: 'layout', property: 'rotate', claims: value => /^-?\d*\.?\d+deg$/.test(value) },
  ...(['min-width', 'max-width', 'min-height', 'max-height'] as const).map((property): Control => ({ id: property, section: 'layout', property, claims: value => ONE.test(value) && value !== 'auto' })),
  { id: 'fontStyle', section: 'text', property: 'font-style', types: ['text', 'frame'], claims: value => value === 'italic' || value === 'normal' },
  { id: 'textDecoration', section: 'text', property: 'text-decoration', types: ['text', 'frame'], claims: claimsDecoration },
  { id: 'features', section: 'text', property: 'font-feature-settings', types: ['text', 'frame'], claims: claimsFeatures },
  { id: 'textWrap', section: 'text', property: 'text-wrap', types: ['text', 'frame'], claims: value => ['wrap', 'nowrap', 'balance'].includes(value) },
  { id: 'verticalAlign', section: 'text', property: 'align-content', types: ['text'], claims: value => ['start', 'center', 'end'].includes(value) },
  { id: 'textTransform', section: 'text', property: 'text-transform', types: ['text', 'frame'], claims: value => ['none', 'uppercase', 'lowercase', 'capitalize'].includes(value) },
  { id: 'fontFamily', section: 'text', property: 'font-family', types: ['text', 'frame'] }, { id: 'fontWeight', section: 'text', property: 'font-weight', types: ['text', 'frame'] },
  { id: 'fontSize', section: 'text', property: 'font-size', types: ['text', 'frame'] }, { id: 'lineHeight', section: 'text', property: 'line-height', types: ['text', 'frame'] },
  { id: 'letterSpacing', section: 'text', property: 'letter-spacing', types: ['text', 'frame'] }, { id: 'textAlign', section: 'text', property: 'text-align', types: ['text', 'frame'] },
  // A frame's `color` (inherited by its text) is a row under its fill rows.
  { id: 'textColor', section: 'fill', property: 'color', types: ['frame'] },
  ...Object.entries(OPTIONS).map(([id, { property, values }]): Control => ({ id, section: 'text', property, types: ['text', 'frame'], claims: value => values.includes(value) })),
  { id: 'objectFit', section: 'image', property: 'object-fit', types: ['image', 'video'] },
  { id: 'imageRendering', section: 'image', property: 'image-rendering', types: ['image', 'video'], claims: value => ['auto', 'smooth', 'high-quality', 'pixelated', 'crisp-edges'].includes(value) },
  { id: 'radius', section: 'appearance', property: 'border-radius' }, { id: 'opacity', section: 'appearance', property: 'opacity' },
  { id: 'blend', section: 'appearance', property: 'mix-blend-mode', claims: value => /^(normal|multiply|screen|overlay|darken|lighten|color-dodge|color-burn|hard-light|soft-light|difference|exclusion|hue|saturation|color|luminosity)$/.test(value) },
  { id: 'fill', section: 'fill', property: 'background-color', types: ['frame'], claims: value => !/gradient|url\(/i.test(value) },
  // An svg's fill is the CSS `fill` (solid only); a background-color on it stays a CSS row.
  { id: 'svgFill', section: 'fill', property: 'fill', types: ['svg'], claims: value => !/gradient|url\(/i.test(value) },
  { id: 'color', section: 'fill', property: 'color', types: ['text'] },
  { id: 'border', section: 'border', property: 'border', types: ['frame', 'text', 'image', 'video', 'svg'], claims: value => !value.includes(',') },
  { id: 'stroke', section: 'border', property: 'stroke', types: ['svg'] },
  { id: 'strokeWidth', section: 'border', property: 'stroke-width', types: ['svg'], claims: value => PX.test(value) },
  ...EXTRAS.map((extra): Control => ({ ...extra, claims: extra.claims ?? (extra.values ? value => extra.values!.includes(value) : undefined) })),
];

// `colours`: the selection paints with at least one colour (palette.ts), so Selection colours shows above CSS.
export function sections(selection: Node[], facts: Facts = {}, colours = false): SectionId[] {
  if (!selection.length) return ['page', 'tokens'];
  // CSS shows only while it has a row.
  const css = unclaimed(selection[0], facts.parent ?? null).length ? ['css' as const] : [];
  if (selection.length > 1) return ['header', 'align', 'layout', 'appearance', 'fill', ...(colours ? ['colours' as const] : []), ...css];
  const node = selection[0];
  const artboard = !facts.parent;
  const result: SectionId[] = ['notes', 'header'];
  if (!artboard && (node.styles.some(([property, value]) => property === 'position' && value === 'absolute'))) result.push('align', 'position');
  result.push('layout');
  if (!artboard || node.shader || node.motion) result.push('motion');
  // A frame that is not flex shows the dimmed Flex row with a plus.
  if (node.type === 'frame') result.push('flex');
  if (node.type === 'text' || frameText(node)) result.push('text');
  // A video is an image with playback: same sections, its flags live in the Image (Video) section.
  const media = node.type === 'image' || node.type === 'video';
  if (media) result.push('image');
  if (!artboard || node.type !== 'frame') result.push('appearance');
  if (node.type === 'text' || node.type === 'frame' && underlined(node)) result.push(...(underlined(node) ? ['underline' as const] : []));
  if (node.type === 'text' || node.type === 'frame' && [...node.styles, ...node.off ?? []].some(([name]) => STROKE_FAMILY.includes(name))) result.push('stroke');
  result.push('fill');
  if (textBackground(node)) result.push('background');
  if (bordered(node, facts.parent ?? null)) result.push('border', 'outline');
  if (!artboard && ['frame', 'text', 'image', 'video', 'svg'].includes(node.type)) result.push('effects', 'mask');
  if (artboard && node.type === 'frame') result.push('grid');
  if (colours) result.push('colours');
  result.push(...css);
  if (node.type !== 'text') result.push('export');
  return result;
}

// Nothing authored or hidden for the section on this node, so it renders as one empty row with a plus. 'shadow', 'inner' and 'filters' are the parts of Effects.
const has = (node: Node, family: readonly string[]) => [...node.styles, ...node.off ?? []].some(([name]) => family.includes(name));
export function blank(node: Node, id: string): boolean {
  const kinds = () => effects(node).map(row => row.type === 'raw' ? (/shadow$/.test(row.value.property) ? 'shadow' : 'filters') : row.type === 'inner-shadow' ? 'inner' : row.type === 'filter' ? 'filters' : 'shadow');
  switch (id) {
    case 'flex': return !isFlex(node);
    case 'fill': return node.type === 'svg' ? ['', 'none'].includes(authored(node, 'fill')) : node.type !== 'text' && !node.shader && !readFill(node)?.length && !has(node, node.type === 'frame' ? ['background-color', 'color'] : ['background-color']);
    case 'background': return !readFill(node)?.length && !has(node, ['background-color']);
    case 'stroke': return !readStroke(node.styles) && !readStroke(node.off ?? []);
    case 'outline': return !readOutline(node.styles) && !readOutline(node.off ?? []);
    case 'border': return !has(node, node.type === 'svg' ? ['stroke', 'stroke-width'] : BORDER_FAMILY);
    case 'mask': return !mask(node).length;
    case 'grid': return !node.grids?.length;
    case 'shadow': case 'inner': case 'filters': return !kinds().includes(id);
    default: return false;
  }
}
// Motion is never blank here, so it keeps its place under Layout with or without moves.
// Set sections keep their order, empty ones follow as one stack, and the tail (Selection colours, CSS, Export) stays last.
export const TAIL = ['colours', 'css', 'export'];
export function byState<T extends string>(ids: T[], empty: (id: T) => boolean): T[] {
  const head = ids.filter(id => !TAIL.includes(id));
  return [...head.filter(id => !empty(id)), ...head.filter(empty), ...ids.filter(id => TAIL.includes(id))];
}

export function authored(node: Node, property: string): string {
  const shorthand = SHORTHAND_OF[property];
  for (let i = node.styles.length - 1; i >= 0; i--) {
    const [name, value] = node.styles[i];
    if (name === property || property === 'background-color' && name === 'background' && COLOR.test(value)) return value;
    if (name === shorthand) { const parsed = SHORTHANDS[name].parse(value); if (parsed) return parsed[property] ?? ''; }
  }
  return '';
}
// The node's parsed shorthand over `property`, if any (a write unfolds it).
function folded(node: Node, property: string): string | null {
  const shorthand = SHORTHAND_OF[property];
  return shorthand && node.styles.some(([name, value]) => name === shorthand && SHORTHANDS[name].parse(value)) ? shorthand : null;
}

export function read(id: string, nodes: Node[], facts: Facts = {}): Field {
  const control = controls.find(item => item.id === id);
  if (!control) throw new Error(`Unknown control ${id}`);
  const values = nodes.map(node => authored(node, control.property));
  const first = values[0] ?? '';
  const token = /^var\((--[\w-]+)\)$/.exec(first)?.[1];
  // A whole-node touch ('*', a node the agent created) is marked once on its layer row; field dots mark only properties edited on an existing node.
  const touched = nodes.some(node => Array.isArray(facts.touched?.[node.id]) && (facts.touched![node.id] as string[]).includes(control.property));
  const computed = facts.computed?.[nodes[0]?.id]?.[control.property];
  return { value: computed || first || (id === 'blend' ? 'normal' : ''), mixed: nodes.some(node => (facts.computed?.[node.id]?.[control.property] || authored(node, control.property)) !== (computed || first)), ...(computed ? { computed } : {}), ...(token ? { token } : {}), byAgent: touched };
}

export function write(id: string, value: string, nodes: Node[], facts: Facts = {}): SetStylesArgs {
  const control = controls.find(item => item.id === id);
  if (!control) throw new Error(`Unknown control ${id}`);
  const remove = [control.property];
  const set: Style[] = [];
  if (id === 'position' && value === 'absolute') {
    if (!facts.parentBox || nodes.some(node => !facts.boxes?.[node.id])) throw new Error('Absolute positioning needs measured boxes');
    return { updates: nodes.map(node => {
      const box = facts.boxes![node.id]!;
      const marginX = Number.parseFloat(facts.computed?.[node.id]?.['margin-left'] ?? authored(node, 'margin-left')) || 0;
      const marginY = Number.parseFloat(facts.computed?.[node.id]?.['margin-top'] ?? authored(node, 'margin-top')) || 0;
      return { id: node.id, set: [['position', 'absolute'], ['left', `${Math.round(box.x - origin(facts, 'x') - marginX)}px`], ['top', `${Math.round(box.y - origin(facts, 'y') - marginY)}px`]] as Style[], remove: ['position', 'left', 'top'] };
    }) };
  } else if (id === 'padding') {
    remove.push('padding-top', 'padding-right', 'padding-bottom', 'padding-left');
    if (value) set.push([control.property, value]);
  } else if (value && !(id === 'blend' && value === 'normal')) set.push([control.property, value]);
  if (id === 'fill' && nodes.some(shorthandFill)) return { updates: nodes.map(node => ({ id: node.id, set, remove: shorthandFill(node) ? [...remove, 'background'] : remove })) };
  // A shorthand over this property becomes its longhands (their effective values), then this one changes.
  if (nodes.some(node => folded(node, control.property))) return { updates: nodes.map(node => {
    const shorthand = folded(node, control.property);
    if (!shorthand) return { id: node.id, set, remove };
    const others = SHORTHANDS[shorthand].longhands.filter(name => name !== control.property);
    const kept = others.map(name => [name, authored(node, name)] as Style).filter(([, value]) => value);
    return { id: node.id, set: [...kept, ...set], remove: [...remove, shorthand, ...others] };
  }) };
  return { ids: nodes.map(node => node.id), set, remove };
}

export function align(direction: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom', nodes: Node[], facts: Facts): SetStylesArgs {
  if (!nodes.length || !facts.parentBox || nodes.some(node => !facts.boxes?.[node.id])) throw new Error('Alignment needs measured boxes');
  const boxes = nodes.map(node => facts.boxes![node.id]!);
  const horizontal = ['left', 'center', 'right'].includes(direction);
  const start = nodes.length === 1 ? (horizontal ? facts.parentBox.x : facts.parentBox.y) : Math.min(...boxes.map(box => horizontal ? box.x : box.y));
  const end = nodes.length === 1 ? (horizontal ? facts.parentBox.x + facts.parentBox.width : facts.parentBox.y + facts.parentBox.height) : Math.max(...boxes.map(box => horizontal ? box.x + box.width : box.y + box.height));
  const property = horizontal ? 'left' : 'top';
  return { updates: nodes.map((node, index) => {
    const box = boxes[index];
    const size = horizontal ? box.width : box.height;
    const target = direction === 'left' || direction === 'top' ? start : direction === 'right' || direction === 'bottom' ? end - size : (start + end - size) / 2;
    const margin = Number.parseFloat(facts.computed?.[node.id]?.[horizontal ? 'margin-left' : 'margin-top'] ?? authored(node, horizontal ? 'margin-left' : 'margin-top')) || 0;
    return { id: node.id, set: [[property, `${Math.round(target - origin(facts, horizontal ? 'x' : 'y') - margin)}px`]] as Style[], remove: [property] };
  }) };
}

export function bind(id: string, token: string, nodes: Node[]): SetStylesArgs { return write(id, `var(${token})`, nodes); }
export function detach(id: string, nodes: Node[], facts: Facts): SetStylesArgs {
  const control = controls.find(item => item.id === id);
  if (!control) throw new Error(`Unknown control ${id}`);
  const literal = facts.computed?.[nodes[0]?.id]?.[control.property];
  if (!literal) throw new Error('Computed literal unavailable');
  return write(id, literal, nodes, facts);
}

// The extras a section shows for one node: authored, claimed, and not already said by another field.
export function shownExtras(node: Node, section: Extra['section'], parent?: Node | null): Extra[] {
  return EXTRAS.filter(extra => {
    const value = authored(node, extra.property), control = controls.find(item => item.id === extra.id)!;
    if (extra.section !== section || !value || (extra.types && !extra.types.includes(node.type)) || (control.claims && !control.claims(value))) return false;
    if (extra.id === 'display') return value !== 'block';
    if (extra.id === 'boxSizing') return value !== 'border-box';
    if (extra.id === 'layoutGap') return !isFlex(node);
    if (GRID_EXTRAS.includes(extra.id)) return isGrid(node);
    if (extra.property.startsWith('flex-')) return !(parent && flexFill(node, parent) && (extra.id !== 'flexShrink' || value === '1'));
    return true;
  });
}

// `parent`: the node's parent, null for an artboard, omitted when unknown (rules that need it then leave their rows).
export function unclaimed(node: Node, parent?: Node | null): Style[] {
  // Flex controls show only on flex frames, so off flex their declarations stay CSS rows instead of vanishing. Padding shows in Layout off flex.
  const flex = isFlex(node), grid = isGrid(node);
  return node.styles.filter(([property, value]) => {
    // Effects shows every shadow and filter, as a raw text row when it cannot parse one; artboards have no Effects section.
    if (EFFECT_PROPERTIES.includes(property)) return parent === null;
    if (SHORTHANDS[property]) return !(SHORTHANDS[property].parse(value) && (property !== 'inset' || authored(node, 'position') === 'absolute') && (property !== 'font' || node.type === 'text' || node.type === 'frame'));
    if (property.startsWith('mask-')) return !claimsMask(node, property);
    if (FLEX_ONLY.includes(property) && !flex && !(grid && /gap|align-items|justify-content/.test(property))) return false;
    for (const family of ['padding', 'radius', 'margin'] as const) if (LONGHANDS[family].all.includes(property)) return !claimsSides(node, family, property);
    if (BORDER_FAMILY.includes(property) && !bordered(node, parent)) return true;
    if (claimsBorder(node, property)) return false;
    // The Absolute checkbox off stands for relative and static (not on an artboard, which has no checkbox).
    if (property === 'position' && (value === 'relative' || value === 'static')) return parent === null;
    // Fill on the parent's main axis (size modes) stands for the flex longhands it reads.
    if (['flex-grow', 'flex-basis', 'flex-shrink'].includes(property) && parent && flexFill(node, parent) && (property !== 'flex-shrink' || value === '1')) return false;
    if (node.type === 'text' && TRUNCATE.some(([name]) => name === property) && truncated(node)) return false;
    // text-overflow without the rest of the truncate set draws nothing.
    if (property === 'text-overflow' && !truncated(node)) return false;
    if (node.type === 'text' && CLAMP.includes(property) && clamped(node) && (property !== 'display' || value === '-webkit-box')) return false;
    if ((node.type === 'text' || node.type === 'frame') && Object.values(UNDERLINE).includes(property)) return !claimsUnderline(node, property, value);
    if ((node.type === 'text' || node.type === 'frame') && STROKE_FAMILY.includes(property)) return !readStroke(node.styles);
    if (node.type === 'text' && textClipped(node.styles) && (TEXT_GRADIENT.includes(property) || property.startsWith('background'))) return !(TEXT_GRADIENT.includes(property) && textGradient(node.styles));
    if (OUTLINE_FAMILY.includes(property)) return !(bordered(node, parent) && readOutline(node.styles));
    if (REPRESENTED[property]?.test(value)) return false;
    if (claimsFill(node, property)) return false;
    if (claimsCenter(node, property)) return false;
    return !controls.some(control => control.property === property && (control.section !== 'flex' || flex) && (!GRID_EXTRAS.includes(control.id) || grid) && (!control.types || control.types.includes(node.type)) && (!control.claims || control.claims(value)));
  });
}

export function toggleDeclaration(node: Node, property: 'background-color' | 'color' | 'border' | 'stroke'): SetStylesArgs {
  const live = authored(node, property);
  const hidden = [...(node.off ?? [])];
  let index = -1;
  for (let i = hidden.length - 1; i >= 0; i--) if (hidden[i][0] === property) { index = i; break; }
  if (!live && index < 0) throw new Error(`No ${property} row to toggle`);
  if (live) return { updates: [{ id: node.id, remove: property === 'background-color' && shorthandFill(node) ? [property, 'background'] : [property], off: [...hidden.filter(([name]) => name !== property), [property, live]] }] };
  const [, value] = hidden.splice(index, 1)[0];
  return { updates: [{ id: node.id, remove: [property], set: [[property, value]], off: hidden }] };
}
