import { describe, expect, it } from 'vitest';
import type { Doc, Node } from '../src/shared/types.ts';
import { tokenUses, usesToken } from '../src/web/app/editor/layerFilter.ts';

const node = (id: string, parent: string, order: string, styles: Node['styles'] = [], extra: Partial<Node> = {}): Node =>
  ({ id, type: 'frame', name: id, parent, order, styles, ...extra });
const doc = {
  schema: 1, nextId: 1, dividers: {}, tokens: { '--color-primary': '#303ee8', '--color-primary-hover': '#1d28c1' }, tokenMeta: {}, comments: {},
  pages: { p: { id: 'p', name: 'Page', order: 'a', background: '' }, q: { id: 'q', name: 'Other', order: 'b', background: '' } },
  nodes: Object.fromEntries([
    node('board', 'p', 'a'),
    node('header', 'board', 'a'),
    node('button', 'header', 'a', [['color', 'var(--color-primary)'], ['border-color', 'var( --color-primary , red)']]), // repeated: one layer
    node('hover', 'header', 'b', [], { states: { hover: [['background-color', 'var(--color-primary)']] } }), // bound only in a state
    node('near', 'board', 'b', [['color', 'var(--color-primary-hover)']]), // a longer name, not a use
    node('defines', 'board', 'c', [['--accent', 'var(--color-primary)']]), // a definition, not a use
    node('off', 'board', 'd', [], { off: [['color', 'var(--color-primary)']] }), // disabled declaration
    node('elsewhere', 'q', 'a', [['color', 'var(--color-primary)']]), // another page
  ].map(item => [item.id, item])),
} as Doc;

describe('token uses', () => {
  it('counts each bound layer on the page once, including states, but not definitions, longer names, disabled values or other pages', () => {
    const { matches, rows } = tokenUses(doc, 'p', '--color-primary');
    expect(matches).toEqual(['button', 'hover']);
    expect(rows.map(row => [row.node.id, row.depth, row.expanded])).toEqual([['board', 0, true], ['header', 1, true], ['button', 2, false], ['hover', 2, false]]);
    expect(tokenUses(doc, 'p', '--color-primary-hover').matches).toEqual(['near']);
    expect(tokenUses(doc, 'q', '--color-primary').matches).toEqual(['elsewhere']);
  });
  it('escapes token names and matches fallbacks', () => {
    expect(usesToken(node('a', 'p', 'a', [['width', 'var(--size\\.5, 4px)']]), '--size\\.5')).toBe(true);
    expect(usesToken(node('a', 'p', 'a', [['width', 'var(--sizeX5)']]), '--size.5')).toBe(false);
  });
});
