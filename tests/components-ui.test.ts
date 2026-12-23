import { describe, expect, it } from 'vitest';
import type { Doc, Node } from '../src/shared/types.ts';
import { canCreate, changesOf, componentIndex, componentList, instanceOf, instancesOf, messageFor, overKeys, placement, shownStyles, stateLabel } from '../src/web/app/editor/components.ts';
import { mainAt, stateCount, statesOf } from '../src/shared/states.ts';

const node = (id: string, parent: string, order: string, extra: Partial<Node> = {}): Node => ({ id, type: 'frame', name: id, parent, order, styles: [], ...extra });
const doc = {
  schema: 1, nextId: 1, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
  pages: { p: { id: 'p', name: 'Page', order: 'a', background: '' } },
  nodes: Object.fromEntries([
    node('card', 'p', 'a', { name: 'Recipe card', component: true }), node('title', 'card', 'a', { type: 'text', name: 'Title' }),
    node('board', 'p', 'b'),
    node('i1', 'board', 'a', { source: 'card', name: 'Recipe card', over: ['background-color'] }),
    node('i1t', 'i1', 'a', { type: 'text', name: 'Title', source: 'title', over: ['@text', 'display'], styles: [['display', 'none']] }),
    node('i2', 'board', 'b', { source: 'card', name: 'Recipe card' }), node('i2t', 'i2', 'a', { type: 'text', name: 'Title', source: 'title' }),
    node('plain', 'board', 'c'),
  ].map(item => [item.id, item])),
} as Doc;

describe('components in the editor', () => {
  it('finds instance roots and their main', () => {
    const shuffled = { ...doc, nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()) };
    expect(instancesOf(shuffled, 'card')).toEqual(['i1', 'i2']);
    expect(instanceOf(doc, 'i1t')?.id).toBe('i1');
    expect(instanceOf(doc, 'plain')).toBeNull();
  });
  it('allows creating a component from one plain frame only', () => {
    expect(canCreate(doc, ['plain'])).toBe(true);
    expect(canCreate(doc, ['card'])).toBe(false);
    expect(canCreate(doc, ['i1'])).toBe(false);
    expect(canCreate(doc, ['i1t'])).toBe(false);
    expect(canCreate(doc, ['plain', 'board'])).toBe(false);
  });
  it('lists changes top-down with board labels', () => {
    expect(changesOf(doc, 'i1')).toEqual([
      { id: 'i1', name: 'Recipe card', label: 'fill', keys: ['background-color'] },
      { id: 'i1t', name: 'Title', label: 'text', keys: ['@text'] },
      { id: 'i1t', name: 'Title', label: 'hidden', keys: ['display'] },
    ]);
    expect(changesOf(doc, 'i2')).toEqual([]);
  });
  it('finds the changed keys an inspector field stands for', () => {
    expect(overKeys(doc.nodes.i1, 'background')).toEqual(['background-color']);
    expect(overKeys(doc.nodes.i1, 'background-color')).toEqual(['background-color']);
    expect(overKeys(doc.nodes.i1, 'width')).toEqual([]);
    expect(overKeys(doc.nodes.i2, 'background')).toEqual([]);
  });
  it('lists mains by name with counts', () => {
    const index = componentIndex(doc, 1);
    expect(componentList(index, '')).toEqual([{ id: 'card', name: 'Recipe card', count: 2 }]);
    expect(componentList(index, 'zzz')).toEqual([]);
  });
  it('shares counts across many mains and expires them on commits and snapshots', () => {
    const large = structuredClone(doc);
    for (let i = 0; i < 100; i++) {
      const main = `main${i}`;
      large.nodes[main] = node(main, 'p', `c${i}`, { component: true });
      for (let j = 0; j < 10; j++) {
        const instance = `instance${i}-${j}`;
        large.nodes[instance] = node(instance, 'board', `d${i}-${j}`, { source: main });
      }
    }
    const before = componentIndex(large, 1);
    expect(before.rows).toHaveLength(101);
    expect(before.counts.get('main99')).toBe(10);
    expect(componentIndex(large, 1)).toBe(before);
    expect(componentList(before, ' MAIN99 ')).toEqual([{ id: 'main99', name: 'main99', count: 10 }]);
    const { i1 } = large.nodes;
    delete i1.source;
    large.nodes.card.name = 'Renamed';
    const detached = componentIndex(large, 2);
    expect(componentList(detached, 'Renamed')).toEqual([{ id: 'card', name: 'Renamed', count: 1 }]);
    i1.source = 'card';
    large.nodes.i3 = node('i3', 'board', 'z', { source: 'card' });
    expect(componentIndex(large, 3).counts.get('card')).toBe(3);
    delete large.nodes.i3;
    expect(componentIndex(large, 4).counts.get('card')).toBe(2);
    expect(componentIndex(doc, 4).rows).toEqual([{ id: 'card', name: 'Recipe card', count: 2 }]);
  });
  it('words the messages, singular included', () => {
    expect(messageFor(doc, { name: 'removeNodes', args: { ids: ['card'] } }, { kind: 'instancesDetached', component: 'card', name: 'Recipe card', instances: 2, roots: ['i1', 'i2'] }))
      .toEqual({ text: 'Recipe card deleted, 2 instances detached', ids: [] });
    expect(messageFor(doc, { name: 'removeNodes', args: { ids: ['title'] } }, { kind: 'overridesLost', component: 'card', name: 'Recipe card', instances: 1, roots: ['i1'] }))
      .toEqual({ text: '1 instance lost a change to Title', ids: ['i1'] });
    expect(messageFor(doc, { name: 'setStyles', args: { ids: ['card'], set: [] } }, { kind: 'overridesLost', component: 'card', name: 'Recipe card', instances: 2, roots: ['i1', 'i2'], layers: ['Title'] }))
      .toEqual({ text: '2 instances lost a change to Title', ids: ['i1', 'i2'] });
    expect(messageFor(doc, { name: 'setStyles', args: { ids: ['card'], set: [] } }, { kind: 'overridesLost', component: 'card', name: 'Recipe card', instances: 1, roots: ['i1'], layers: ['Title', 'Icon'] }))
      .toEqual({ text: '1 instance lost a change to Recipe card', ids: ['i1'] });
    expect(messageFor(doc, { name: 'removeNodes', args: { ids: ['title'] } }, { kind: 'instancesUpdated', component: 'card', name: 'Recipe card', instances: 2, roots: ['i1', 'i2'] })).toBeNull();
    expect(messageFor(doc, { name: 'removeNodes', args: { ids: ['title'] } }, { kind: 'commentsReanchored', comments: [{ id: 'c1', nodeId: 'card' }] })).toBeNull();
  });
  it('places a new instance beside the main, stepping past siblings at the same spot', () => {
    const at = (id: string, left: string, top: string, parent = 'p', order = 'z') => node(id, parent, order, { styles: [['left', left], ['top', top]] });
    const placed = { ...doc, nodes: { ...doc.nodes, card: { ...doc.nodes.card, styles: [['left', '10px'], ['top', '20px']] }, x1: at('x1', '150px', '20px'), x2: at('x2', '190px', '20px'), x3: at('x3', '230px', '30px'), y1: at('y1', '10px', '20px', 'board') } } as Doc;
    expect(placement(placed, 'card', 'p', 100)).toEqual([['left', '230px'], ['top', '20px']]);
    expect(placement(placed, 'card', 'board', 100)).toEqual([['left', '50px'], ['top', '20px']]);
    expect(placement(placed, 'card', 'plain', 100)).toEqual([['left', '10px'], ['top', '20px']]);
    expect(placement(doc, 'card', 'p', 100)).toBeUndefined();
    expect(placement(placed, 'card', 'p', 100, { x: 150, y: 20 })).toEqual([['left', '230px'], ['top', '20px']]);
    expect(placement(doc, 'card', 'p', 100, { x: 5, y: 6 })).toEqual([['left', '5px'], ['top', '6px']]);
  });
  it('lists a main\'s states in order with change counts, from its root and its own layers', () => {
    const nodes = { ...doc.nodes,
      card: { ...doc.nodes.card, states: { focus: [], zeta: [['opacity', '1']], hover: [['background-color', 'red']] } },
      title: { ...doc.nodes.title, states: { hover: [['color', 'blue'], ['font-weight', '700']], alpha: [['color', 'red']] } },
      i1t: { ...doc.nodes.i1t, states: { copied: [['color', 'red']] } },
    } as Doc['nodes'];
    expect(statesOf(nodes, 'card')).toEqual(['hover', 'focus', 'alpha', 'zeta']);
    expect(stateCount(nodes, 'card', 'hover')).toBe(3);
    expect(stateCount(nodes, 'card', 'focus')).toBe(0);
    expect(mainAt(nodes, 'title')?.id).toBe('card');
    expect(mainAt(nodes, 'i1t')).toBeUndefined();
    expect(mainAt(nodes, 'plain')).toBeUndefined();
    expect([null, 'hover', 'my-state'].map(stateLabel)).toEqual(['Default', 'Hover', 'my-state']);
  });
  it('reads the pairs the canvas draws: an instance\'s pick, or the edited state on the main', () => {
    const hover: [string, string][] = [['background-color', 'blue']];
    const nodes = { ...doc.nodes,
      card: { ...doc.nodes.card, styles: [['background-color', 'grey'], ['width', '10px']], states: { hover } },
      i1: { ...doc.nodes.i1, styles: [['background-color', 'grey']], states: { hover }, state: 'hover' },
    } as Doc['nodes'];
    const at = { ...doc, nodes };
    expect(shownStyles(at, nodes.i1, null)).toEqual([['background-color', 'blue']]);
    expect(shownStyles(at, nodes.card, null)).toBe(nodes.card.styles);
    expect(shownStyles(at, nodes.card, { main: 'card', state: 'hover' })).toEqual([['width', '10px'], ['background-color', 'blue']]);
    expect(shownStyles(at, nodes.i1, { main: 'card', state: 'focus' })).toEqual([['background-color', 'blue']]);
  });
});
