import type { Node, Style } from './types.ts';

// Interactive states on components: a state's pairs are a delta over `styles`. hover, pressed, focus and disabled have CSS meaning; other names are custom.
export const STATE_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const stateName = (name: string) => STATE_NAME.test(name) && name !== 'default';

// The main a node is an instance of: an instance root, or a copy of one inside another instance (its source chain reaches a main). Otherwise undefined.
export function mainOf(nodes: Record<string, Node>, node: Node): Node | undefined {
  let at = node.source ? nodes[node.source] : undefined;
  for (let hops = 0; at && hops < 64; hops++, at = at.source ? nodes[at.source] : undefined) if (at.component) return at;
}
export const isBoundary = (nodes: Record<string, Node>, node: Node) => node.component === true || !!mainOf(nodes, node);

// The state a node shows: the pick of its own component boundary (nearest main or instance root up from it), never one passed through a nested instance.
// A preview on a boundary wins over its pick.
export function shownState(nodes: Record<string, Node>, id: string, preview?: { root: string; name?: string } | null): string | undefined {
  for (let at: Node | undefined = nodes[id]; at; at = nodes[at.parent]) if (isBoundary(nodes, at)) return preview?.root === at.id ? preview.name : at.state;
}

const BG_NON_COLOR = /^(?:none|scroll|fixed|local|repeat|repeat-x|repeat-y|no-repeat|space|round|cover|contain|auto|center|top|bottom|left|right|border-box|padding-box|content-box|text)$/i;
const PREFIX_SHORTHANDS = new Set([
  'margin', 'padding', 'animation', 'transition', 'text-decoration', 'text-emphasis',
  'list-style', 'column-rule', 'scroll-margin', 'scroll-padding', 'grid-template',
  'grid-row', 'grid-column', 'border-image', 'background-position',
  'border-top', 'border-right', 'border-bottom', 'border-left', 'mask', 'offset',
]);
const BORDER_SIDE = /^border-(?:top|right|bottom|left|inline|block)$/;
const BORDER_SUB = /^border-(?:width|style|color)$/;

// Single CSS color token (hex, named/system color, or a balanced color function or --color- token; any other token may hold a gradient) — never an image, gradient, or multi-part shorthand.
export function isSimpleColor(raw: string): boolean {
  const value = raw.replace(/\s*!important\s*$/i, '').trim();
  if (!value) return false;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(value)) return true;
  if (/^[a-z]+$/i.test(value)) return !BG_NON_COLOR.test(value);
  const fn = /^(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|var(?=\(--color-))\(/i.exec(value);
  if (!fn || !value.endsWith(')')) return false;
  let depth = 0;
  for (let i = fn[0].length - 1; i < value.length; i++) {
    if (value[i] === '(') depth++;
    else if (value[i] === ')' && --depth === 0) return i === value.length - 1;
  }
  return false;
}

// True when CSS shorthand `whole` resets longhand `part`.
export function coversProperty(whole: string, part: string): boolean {
  if (whole === part) return false;
  if (whole === 'background') return part.startsWith('background-');
  if (whole === 'border') return part.startsWith('border-') && !/^border-(?:.*-)?radius$|^border-(?:collapse|spacing)$/.test(part);
  if (whole === 'border-radius') return /^border-(?:top|bottom|start|end)-(?:left|right|start|end)-radius$/.test(part);
  if (whole === 'border-width' || whole === 'border-style' || whole === 'border-color') {
    const kind = whole.slice('border-'.length);
    return new RegExp(`^border-(?:top|right|bottom|left|inline(?:-start|-end)?|block(?:-start|-end)?)-${kind}$`).test(part);
  }
  if (whole === 'border-inline') return /^border-(?:left|right|inline)(?:-(?:start|end))?(?:-(?:width|style|color))?$/.test(part);
  if (whole === 'border-block') return /^border-(?:top|bottom|block)(?:-(?:start|end))?(?:-(?:width|style|color))?$/.test(part);
  if (whole === 'gap') return part === 'row-gap' || part === 'column-gap';
  if (whole === 'font') return part.startsWith('font-') || part === 'line-height';
  if (whole === 'flex') return part === 'flex-grow' || part === 'flex-shrink' || part === 'flex-basis';
  if (whole === 'flex-flow') return part === 'flex-direction' || part === 'flex-wrap';
  if (whole === 'grid') return part.startsWith('grid-template') || part.startsWith('grid-auto');
  if (whole === 'grid-area') return part.startsWith('grid-row') || part.startsWith('grid-column');
  if (whole === 'inset') return /^(?:top|right|bottom|left)$/.test(part) || part.startsWith('inset-');
  if (whole === 'inset-inline') return part === 'left' || part === 'right' || part.startsWith('inset-inline-');
  if (whole === 'inset-block') return part === 'top' || part === 'bottom' || part.startsWith('inset-block-');
  if (whole === 'margin-inline') return part === 'margin-left' || part === 'margin-right' || part.startsWith('margin-inline-');
  if (whole === 'margin-block') return part === 'margin-top' || part === 'margin-bottom' || part.startsWith('margin-block-');
  if (whole === 'padding-inline') return part === 'padding-left' || part === 'padding-right' || part.startsWith('padding-inline-');
  if (whole === 'padding-block') return part === 'padding-top' || part === 'padding-bottom' || part.startsWith('padding-block-');
  if (whole === 'outline') return part.startsWith('outline-') && part !== 'outline-offset';
  if (whole === 'overflow') return part === 'overflow-x' || part === 'overflow-y';
  if (whole === 'place-items') return part === 'align-items' || part === 'justify-items';
  if (whole === 'place-content') return part === 'align-content' || part === 'justify-content';
  if (whole === 'place-self') return part === 'align-self' || part === 'justify-self';
  if (whole === 'columns') return part === 'column-width' || part === 'column-count';
  return PREFIX_SHORTHANDS.has(whole) && part.startsWith(`${whole}-`);
}

// True when two distinct CSS properties touch a shared sub-property so declaration order matters.
export function shorthandsOverlap(a: string, b: string): boolean {
  if (a === b) return false;
  if (coversProperty(a, b) || coversProperty(b, a)) return true;
  if (BORDER_SIDE.test(a) && BORDER_SUB.test(b) || BORDER_SIDE.test(b) && BORDER_SUB.test(a)) return true;
  if (a === 'border-inline' && /^border-(?:left|right)/.test(b) || b === 'border-inline' && /^border-(?:left|right)/.test(a)) return true;
  if (a === 'border-block' && /^border-(?:top|bottom)/.test(b) || b === 'border-block' && /^border-(?:top|bottom)/.test(a)) return true;
  return false;
}

// True when setting `nextProp` fully supersedes an earlier `[prevProp, prevValue]` declaration.
export function supersedesProperty(prevProp: string, prevValue: string, nextProp: string): boolean {
  return prevProp === nextProp || coversProperty(nextProp, prevProp) || (prevProp === 'background' && nextProp === 'background-color' && isSimpleColor(prevValue));
}

// The pairs a node shows in a state: base without properties superseded by the delta, then the delta (it wins over every base pair, as an exported state rule does).
export function stateStyles(styles: Style[], states: Record<string, Style[]> | undefined, name: string | undefined): Style[] {
  const delta = name && Object.hasOwn(states ?? {}, name) ? states![name] : undefined;
  if (!delta?.length) return styles;
  const deltaProps = delta.map(([property]) => property);
  return [...styles.filter(([property, value]) => !deltaProps.some(next => supersedesProperty(property, value, next))), ...delta];
}

export const BUILT_IN_STATES = ['hover', 'pressed', 'focus', 'disabled'];

// The main whose states a node is edited in: the nearest main up from it; none for a copy inside an instance.
export function mainAt(nodes: Record<string, Node>, id: string): Node | undefined {
  for (let at: Node | undefined = nodes[id]; at; at = nodes[at.parent]) { if (at.source !== undefined) return; if (at.component) return at; }
}
const layersOf = (nodes: Record<string, Node>, main: string) => Object.values(nodes).filter(node => node.states && mainAt(nodes, node.id)?.id === main);

// A main's states: declared on its root or written on any of its own layers. Built-ins first in their order, then custom names A–Z.
export function statesOf(nodes: Record<string, Node>, main: string): string[] {
  const names = new Set(layersOf(nodes, main).flatMap(node => Object.keys(node.states!)));
  return [...BUILT_IN_STATES.filter(name => names.has(name)), ...[...names].filter(name => !BUILT_IN_STATES.includes(name)).sort()];
}
// Style pairs a state changes across the main's own layers.
export const stateCount = (nodes: Record<string, Node>, main: string, name: string) =>
  layersOf(nodes, main).reduce((sum, node) => sum + (Object.hasOwn(node.states!, name) ? node.states![name].length : 0), 0);
