import type { Node, Style } from '../../shared/types.ts';
import type { Layer } from './astro-source.ts';

// A fixed, in-flow copy of the board inside itself defeats max-width on the page.
// Below the board width let its rows wrap and grow vertically. Keep explicitly
// positioned designs and the shared component definitions out of the rewrite.
export type FlowNode = Pick<Layer, 'node' | 'full' | 'boundary'> & { children: FlowNode[] };
export function narrowFlow(root: FlowNode) {
  const board = new Map(root.full), width = board.get('width');
  const [shell] = root.children;
  if (!width || !/^\d+(?:\.\d+)?px$/.test(width) || root.children.length !== 1 || shell.boundary) return;
  const outer = new Map(shell.full);
  if (outer.get('width') !== width || outer.get('display') !== 'flex' || outer.has('height') && outer.get('height') !== board.get('height')) return;
  const rules = new Map<FlowNode, Style[]>();
  function visit(layer: FlowNode, split = false) {
    const style = new Map(layer.full), size = style.get('width'), height = style.get('height');
    if (layer.boundary || layer.node.type !== 'frame' || /^(absolute|fixed)$/.test(style.get('position') ?? '')) return;
    const flex = style.get('display') === 'flex', row = flex && !style.get('flex-direction')?.startsWith('column');
    const props: Style[] = [];
    if (layer === root || flex && size?.endsWith('px')) {
      if (layer !== root && !style.has('max-width')) props.push(['max-width', '100%']);
      if (height?.endsWith('px')) props.push(['height', 'auto']);
    }
    if (row && layer.children.length > 1 && !style.has('flex-wrap') && !style.has('flex-flow')) {
      props.push(['flex-wrap', 'wrap']);
    }
    // Space distributed along an axis can vanish entirely once the row wraps.
    if (flex && !style.has('gap') && !style.has('row-gap') && (row && style.get('justify-content') === 'space-between' ||
      !row && layer.children.some(child => new Map(child.full).get('margin-top') === 'auto'))) props.push(['row-gap', '0.5em']);
    if (split && flex) {
      if (size && !style.has('flex-grow') && !style.has('flex')) props.push(['flex-grow', '1']);
      if (style.get('flex') === '1' && !style.has('flex-basis')) props.push(['flex-basis', 'auto']);
    }
    if (props.length) rules.set(layer, props);
    for (const child of layer.children) visit(child, row && !!size && layer.children.length === 2);
  }
  visit(root);
  if (rules.has(shell)) return { width, rules };
}

// A button-like row is a review hint only. Its icon does not specify an action.
export function actionRow(node: Node, children: Node[] | undefined) {
  if (children?.length !== 2 || children[0].type !== 'text' || children[1].type !== 'svg') return false;
  const styles = new Map(node.styles);
  return styles.get('display') === 'flex' && (styles.get('flex-direction') ?? 'row') === 'row' &&
    styles.get('align-items') === 'center' && styles.get('justify-content') === 'space-between' &&
    styles.has('border-radius') && (styles.has('background') || styles.has('background-color'));
}

// A single text heading with a body explicitly hidden in the collapsed variant.
// No guess based on copy, layer names or notes.
export function disclosure(layer: Layer) {
  const [heading, body] = layer.children;
  if (!layer.boundary || layer.tag !== 'div' || layer.children.length !== 2 ||
    !layer.children.every(child => !child.boundary && child.tag === 'span' && child.fields[0]?.[0] === 'text' && !child.children.length)) return false;
  const layout = new Map(layer.styles);
  return layout.get('display') === 'flex' && layout.get('flex-direction') === 'column' &&
    layer.states.every(([state, pairs]) => state === 'collapsed' && pairs.every(([key]) => key === 'gap')) &&
    !heading.states.length && body.states.length === 1 && body.states[0][0] === 'collapsed' &&
    body.states[0][1].length === 1 && body.states[0][1][0][0] === 'display' && body.states[0][1][0][1] === 'none';
}
