import type { Node, Style } from '../../shared/types.ts';
import type { SetStylesArgs } from './model.ts';

export type SizeMode = 'fixed' | 'fill' | 'hug' | 'relative' | 'none';
export type Axis = 'width' | 'height';
function value(node: Node | undefined, key: string): string { if (!node) return ''; for (let i = node.styles.length - 1; i >= 0; i--) if (node.styles[i][0] === key) return node.styles[i][1]; return ''; }
function main(parent: Node | undefined, axis: Axis): boolean { return value(parent, 'display') === 'flex' && (value(parent, 'flex-direction') || 'row').startsWith(axis === 'width' ? 'row' : 'column'); }

const BASIS = /^(?:0(?:px|%)?|auto)?$/;
// Fill on the parent's main axis: `flex: 1` (or `1 1 0`), or `flex-grow: 1` with a zero, auto or unset basis.
export function flexFill(node: Node, parent: Node | undefined): boolean {
  const axis: Axis = main(parent, 'width') ? 'width' : 'height';
  return main(parent, axis) && (/^1(?:\s+1(?:\s+0(?:px|%)?)?)?$/.test(value(node, 'flex')) || value(node, 'flex-grow') === '1' && BASIS.test(value(node, 'flex-basis')));
}

export function readSize(node: Node, parent: Node | undefined, axis: Axis): SizeMode {
  const authored = value(node, axis);
  if (authored === '100%' || main(parent, axis) && flexFill(node, parent) || value(parent, 'display') === 'flex' && !main(parent, axis) && (value(node, 'align-self') === 'stretch' || !authored && !value(node, 'align-self') && (!value(parent, 'align-items') || value(parent, 'align-items') === 'stretch'))) return 'fill';
  if (!authored || ['auto', 'fit-content', 'max-content'].includes(authored)) return 'hug';
  if (/^(?:\d+(?:\.\d+)?)(?:px|rem|em|pt)$/.test(authored)) return 'fixed';
  if (/^\d+(?:\.\d+)?%$/.test(authored)) return 'relative';
  return 'none';
}

// What W / H show instead of a number when the size is not fixed (the canvas size pill's words).
export const sizeLabel = (mode: SizeMode) => mode === 'fill' ? 'Fill' : mode === 'hug' ? 'Fit' : null;

// `amount` is px for fixed and a whole percent for relative.
export function writeSize(node: Node, parent: Node | undefined, axis: Axis, mode: Exclude<SizeMode, 'none'>, amount: number): SetStylesArgs {
  const remove: string[] = [axis];
  const set: Style[] = [];
  if (value(parent, 'display') === 'flex') {
    if (main(parent, axis)) {
      if (value(node, 'flex')) remove.push('flex');
      if (mode === 'fill' || value(node, 'flex-grow') === '1') remove.push('flex-grow');
      if (mode === 'fill' || value(node, 'flex-basis') && BASIS.test(value(node, 'flex-basis'))) remove.push('flex-basis');
      if (mode === 'fill' || value(node, 'flex-shrink') === '1') remove.push('flex-shrink');
    } else if (value(node, 'align-self') === 'stretch') remove.push('align-self');
  }
  if (mode === 'fixed') set.push([axis, `${amount}px`]);
  if (mode === 'relative') set.push([axis, `${amount}%`]);
  if (mode === 'hug') set.push([axis, 'fit-content']);
  if (mode === 'fill') {
    if (value(parent, 'display') === 'flex') set.push(main(parent, axis) ? ['flex', '1 1 0'] : ['align-self', 'stretch']);
    else set.push([axis, '100%']);
  }
  return { ids: [node.id], set, remove };
}

// A size as a whole-percent share of the parent's content box.
export const percentOf = (size: number, content: number) => content > 0 ? Math.round(size / content * 100) : 100;
