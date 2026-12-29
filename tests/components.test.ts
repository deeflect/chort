import { describe, expect, it } from 'vitest';
import { create } from 'mutative';
import type { Actor, Doc, Motion, Node } from '../src/shared/types.ts';
import type { Operation } from '../src/shared/ops.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { syncComponents } from '../src/core/doc/components.ts';
import { validate } from '../src/core/doc/validate.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import type { NewNode } from '../src/shared/ops.ts';
import { defaultLayer } from '../src/shared/shader.ts';
import { shownState, stateStyles } from '../src/shared/states.ts';
import { getJsx } from '../src/shared/jsx.ts';
import { createRequire } from 'node:module';
import ts from 'typescript';
import { renderToStaticMarkup } from 'react-dom/server';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const style = (node: Node, name: string) => node.styles.find(([p]) => p === name)?.[1];
const REFUSED = /^n\w+ belongs to an instance of component n\w+ "Button"\. Edit the component \(n\w+\) or detach the instance \(n\w+\)\.$/;

// Page > Button (main: Label text, Icon frame) and three instances beside it.
async function setup(count = 3) {
  const store = createStore({ file: 't.chort', doc: emptyDoc() });
  const commit = (op: Operation) => store.commit(human, 't', op);
  await commit({ name: 'addPage', args: { name: 'Page' } });
  const page = Object.keys(store.snapshot().pages)[0];
  const made = await commit({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Button', styles: [['position', 'absolute'], ['left', '0px'], ['width', '120px'], ['background', 'red'], ['padding', '8px']], children: [
    { type: 'text', name: 'Label', styles: [['color', 'black'], ['font-size', '14px']], text: 'Buy' }, { type: 'frame', name: 'Icon', styles: [['width', '16px']] },
  ] }] } });
  const [main, label, icon] = made.created;
  await commit({ name: 'createComponent', args: { id: main } });
  const roots: string[] = [];
  for (let i = 0; i < count; i++) roots.push((await commit({ name: 'insertInstance', args: { component: main, parent: page, styles: { set: [['left', `${200 * (i + 1)}px`]] } } })).created[0]);
  const doc = () => store.snapshot();
  const under = (d: Doc, id: string, root: string) => { for (let n: Node | undefined = d.nodes[id]; n; n = d.nodes[n.parent]) if (n.id === root) return true; return false; };
  const part = (root: string, source: string) => { const d = doc(); return Object.values(d.nodes).find(n => n.source === source && under(d, n.id, root))!; };
  return { store, commit, page, main, label, icon, roots, doc, part };
}

describe('local components', () => {
  it('builds instances that mirror the main', async () => {
    const t = await setup();
    for (const root of t.roots) {
      expect(t.doc().nodes[root]).toMatchObject({ source: t.main, name: 'Button' });
      expect(t.part(root, t.label)).toMatchObject({ text: 'Buy', parent: root, order: t.doc().nodes[t.label].order });
      expect(t.part(root, t.icon).parent).toBe(root);
    }
    validate(t.doc());
  });

  it('mirrors imported input attributes and preserves them in component copies', async () => {
    const t = await setup(1);
    await t.commit({ name: 'replaceNodes', args: { target: t.main, nodes: [{ id: t.main, type: 'frame', name: 'Button', component: true, styles: [], children: [
      { id: t.label, type: 'text', name: 'Email', tag: 'input', inputType: 'email', placeholder: 'Your email', styles: [] },
      { id: t.icon, type: 'image', name: 'Kite', src: 'assets/a.png', alt: 'A red kite', styles: [] },
    ] }] } });
    expect(t.part(t.roots[0], t.label)).toMatchObject({ tag: 'input', inputType: 'email', placeholder: 'Your email' });
    expect(t.part(t.roots[0], t.icon)).toMatchObject({ alt: 'A red kite' });
    const copy = (await t.commit({ name: 'duplicateNodes', args: { ids: [t.main] } })).created[0];
    expect(t.part(copy, t.label).placeholder).toBe('Your email');
    validate(t.doc());
  });

  it('moves a pin on a copy whose main layer was deleted to the instance, and back on undo', async () => {
    const t = await setup(2);
    const copy = t.part(t.roots[1], t.label);
    await t.commit({ name: 'addComment', args: { nodeId: copy.id, offset: { x: 4, y: 5 }, author: human, text: 'Shorter', at: '2026-01-01T00:00:00Z' } });
    const [id] = Object.keys(t.doc().comments);
    const { notices } = await t.commit({ name: 'removeNodes', args: { ids: [t.label] } });
    expect(t.doc().nodes[copy.id]).toBeUndefined();
    expect(t.doc().comments[id]).toMatchObject({ nodeId: t.roots[1], offset: { x: 4, y: 5 } });
    expect(notices).toContainEqual({ kind: 'commentsReanchored', comments: [{ id, nodeId: t.roots[1] }] });
    validate(t.doc());
    await t.store.undo();
    expect(t.doc().comments[id].nodeId).toBe(copy.id);
  });

  it('keeps a label override through a shared style edit on the main', async () => {
    const t = await setup();
    const copy = t.part(t.roots[0], t.label);
    await t.commit({ name: 'setText', args: { id: copy.id, text: 'Sell' } });
    expect(t.doc().nodes[copy.id].over).toEqual(['@text']);
    const edit = await t.store.commit(human, 't', { name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']] } });
    expect(edit.notices).toEqual([{ kind: 'instancesUpdated', component: t.main, name: 'Button', instances: 3, roots: t.roots }]);
    expect(t.doc().nodes[copy.id]).toMatchObject({ text: 'Sell' });
    for (const root of t.roots) expect(style(t.part(root, t.label), 'color')).toBe('blue');
  });

  it('keeps the override on a child when the main child is renamed and reordered', async () => {
    const t = await setup();
    const copy = t.part(t.roots[1], t.label);
    await t.commit({ name: 'setStyles', args: { ids: [copy.id], set: [['color', 'green']] } });
    await t.commit({ name: 'renameNodes', args: { ids: [t.label], name: 'Caption' } });
    await t.commit({ name: 'moveNodes', args: { ids: [t.label], parent: t.main } });
    const d = t.doc();
    expect(d.nodes[copy.id]).toMatchObject({ name: 'Caption', order: d.nodes[t.label].order, over: ['color'] });
    expect(style(d.nodes[copy.id], 'color')).toBe('green');
    expect(d.nodes[copy.id].order > t.part(t.roots[1], t.icon).order).toBe(true);
  });

  it('never moves or resizes instance roots with the main root', async () => {
    const t = await setup();
    const before = t.roots.map(root => t.doc().nodes[root].styles);
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['width', '300px'], ['left', '50px'], ['background', 'blue']] } });
    t.roots.forEach((root, i) => {
      const node = t.doc().nodes[root];
      expect([style(node, 'width'), style(node, 'left'), style(node, 'background')]).toEqual([style({ styles: before[i] } as Node, 'width'), `${200 * (i + 1)}px`, 'blue']);
      expect(node.over).toBeUndefined();
    });
  });

  it('adds a main child to every instance in the same position', async () => {
    const t = await setup();
    const added = (await t.commit({ name: 'insertNodes', args: { parent: t.main, before: t.icon, nodes: [{ type: 'text', name: 'Price', styles: [], text: '$5' }] } })).created[0];
    for (const root of t.roots) {
      const kids = Object.values(t.doc().nodes).filter(n => n.parent === root).sort((a, b) => a.order < b.order ? -1 : 1).map(n => n.source);
      expect(kids).toEqual([t.label, added, t.icon]);
    }
  });

  it('removes a deleted main child everywhere and reports lost overrides', async () => {
    const t = await setup();
    for (const root of t.roots.slice(0, 2)) await t.commit({ name: 'setText', args: { id: t.part(root, t.label).id, text: 'Mine' } });
    const commit = await t.store.commit(human, 't', { name: 'removeNodes', args: { ids: [t.label] } });
    expect(Object.values(t.doc().nodes).some(n => n.source === t.label)).toBe(false);
    expect(commit.notices).toContainEqual({ kind: 'overridesLost', component: t.main, name: 'Button', instances: 2, roots: t.roots.slice(0, 2), layers: ['Label'] });
  });

  it('detaches every instance when the main is deleted and keeps their nodes', async () => {
    const t = await setup();
    const count = Object.keys(t.doc().nodes).length;
    const commit = await t.store.commit(human, 't', { name: 'removeNodes', args: { ids: [t.main] } });
    expect(commit.notices).toEqual([{ kind: 'instancesDetached', component: t.main, name: 'Button', instances: 3, roots: t.roots }]);
    const d = t.doc();
    expect(Object.keys(d.nodes)).toHaveLength(count - 3);
    expect(Object.values(d.nodes).some(n => n.source || n.over)).toBe(false);
  });

  it('undoes a main edit across main and instances in one step, and redoes it', async () => {
    const t = await setup();
    const before = t.doc();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']] } });
    const after = t.doc();
    await t.store.undo();
    expect(t.doc().nodes).toEqual(before.nodes);
    await t.store.redo();
    expect(t.doc().nodes).toEqual(after.nodes);
  });

  it('marks nothing on a token rename', async () => {
    const t = await setup();
    await t.commit({ name: 'setTokens', args: { set: { '--ink': '#000' } } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'var(--ink)']] } });
    await t.commit({ name: 'setTokens', args: { rename: { '--ink': '--text' } } });
    const d = t.doc();
    expect(Object.values(d.nodes).some(n => n.over)).toBe(false);
    for (const root of t.roots) expect(style(t.part(root, t.label), 'color')).toBe('var(--text)');
  });

  it('marks only the fill on an instance fill edit that sends an empty off list', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { updates: [{ id: t.roots[0], set: [['background', 'blue']], off: [] }] } });
    expect(t.doc().nodes[t.roots[0]].over).toEqual(['background']);
  });

  it('clears an override set back to the main value, and resetOverrides restores the main', async () => {
    const t = await setup();
    const [a, b] = [t.part(t.roots[0], t.label).id, t.part(t.roots[1], t.label).id];
    await t.commit({ name: 'setStyles', args: { ids: [a, b], set: [['color', 'pink']] } });
    expect(t.doc().nodes[a].over).toEqual(['color']);
    await t.commit({ name: 'setStyles', args: { ids: [a], set: [['color', 'black']] } });
    expect(t.doc().nodes[a].over).toBeUndefined();
    await t.commit({ name: 'resetOverrides', args: { id: t.roots[1], deep: true } });
    expect(t.doc().nodes[b].over).toBeUndefined();
    expect(style(t.doc().nodes[b], 'color')).toBe('black');
  });

  it('refuses structural edits inside an instance with the ids to act on', async () => {
    const t = await setup();
    const [root] = t.roots;
    const label = t.part(root, t.label).id, icon = t.part(root, t.icon).id;
    const refused: Operation[] = [
      { name: 'insertNodes', args: { parent: root, nodes: [{ type: 'text', name: 'X', styles: [], text: 'x' }] } },
      { name: 'removeNodes', args: { ids: [label] } },
      { name: 'moveNodes', args: { ids: [label], parent: root } },
      { name: 'groupNodes', args: { ids: [label], name: 'G', styles: [] } },
      { name: 'replaceNodes', args: { target: root, nodes: [] } },
      { name: 'moveNodes', args: { ids: [label], parent: icon } },
    ];
    const before = t.doc();
    for (const op of refused) await expect(t.commit(op), op.name).rejects.toThrow(REFUSED);
    await expect(t.commit({ name: 'removeNodes', args: { ids: [label] } })).rejects.toThrow(`${label} belongs to an instance of component ${t.main} "Button". Edit the component (${t.label}) or detach the instance (${root}).`);
    expect(t.doc()).toEqual(before);
    await t.commit({ name: 'removeNodes', args: { ids: [root] } });
    expect(t.doc().nodes[label]).toBeUndefined();
  });

  it('refuses createComponent on an instance node and refuses cycles', async () => {
    const t = await setup(1);
    await expect(t.commit({ name: 'createComponent', args: { id: t.part(t.roots[0], t.label).id } })).rejects.toThrow('Only a frame');
    await expect(t.commit({ name: 'createComponent', args: { id: t.part(t.roots[0], t.icon).id } })).rejects.toThrow(REFUSED);
    await expect(t.commit({ name: 'createComponent', args: { id: t.roots[0] } })).rejects.toThrow(REFUSED);
    await expect(t.commit({ name: 'insertInstance', args: { component: t.main, parent: t.icon } })).rejects.toThrow(/placed inside component/);
    // Indirect: Card holds a Button instance; a Card instance inside Button would contain Button again.
    const card = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Card', styles: [] }] } })).created[0];
    await t.commit({ name: 'createComponent', args: { id: card } });
    await t.commit({ name: 'insertInstance', args: { component: t.main, parent: card } });
    await expect(t.commit({ name: 'insertInstance', args: { component: card, parent: t.main } })).rejects.toThrow(/placed inside component/);
  });

  it('carries edits through nested components and keeps overrides on the nested copy', async () => {
    const t = await setup(0);
    const card = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Card', styles: [], children: [{ type: 'text', name: 'Title', styles: [], text: 'Hi' }] }] } })).created[0];
    await t.commit({ name: 'createComponent', args: { id: card } });
    const inner = (await t.commit({ name: 'insertInstance', args: { component: t.main, parent: card } })).created[0];
    const outer = (await t.commit({ name: 'insertInstance', args: { component: card, parent: t.page } })).created[0];
    const innerLabel = t.part(inner, t.label).id;
    const deep = t.part(outer, innerLabel);
    expect(deep.text).toBe('Buy');
    await t.commit({ name: 'setText', args: { id: deep.id, text: 'Deep' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'teal']] } });
    expect(t.doc().nodes[deep.id]).toMatchObject({ text: 'Deep', over: ['@text'] });
    expect(style(t.doc().nodes[deep.id], 'color')).toBe('teal');
    validate(t.doc());
  });

  it('copies: a main gives an instance, an instance gives an instance with overrides, an instance child gives plain nodes', async () => {
    const t = await setup(1);
    const label = t.part(t.roots[0], t.label).id;
    await t.commit({ name: 'setText', args: { id: label, text: 'Own' } });
    const fromMain = (await t.commit({ name: 'duplicateNodes', args: { ids: [t.main] } })).created[0];
    expect(t.doc().nodes[fromMain]).toMatchObject({ source: t.main });
    expect(t.doc().nodes[fromMain].component).toBeUndefined();
    const fromInstance = (await t.commit({ name: 'duplicateNodes', args: { ids: [t.roots[0]] } })).created[0];
    expect(t.part(fromInstance, t.label)).toMatchObject({ text: 'Own', over: ['@text'] });
    const board = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Plain', styles: [] }] } })).created[0];
    const out = await t.commit({ name: 'duplicateNodes', args: { ids: [t.part(t.roots[0], t.icon).id], parent: board } });
    expect(out.created.map(id => t.doc().nodes[id]).some(n => n.source || n.over)).toBe(false);
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'olive']] } });
    expect(style(t.part(fromMain, t.label), 'color')).toBe('olive');
  });

  it('restoreCheckpoint leaves links valid and marks nothing', async () => {
    const t = await setup();
    const saved = t.doc();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']] } });
    await t.commit({ name: 'removeNodes', args: { ids: [t.icon] } });
    await t.commit({ name: 'restoreCheckpoint', args: { doc: saved } });
    expect(t.doc().nodes).toEqual(saved.nodes);
  });

  it('detachInstance turns an instance into plain layers', async () => {
    const t = await setup();
    await t.commit({ name: 'detachInstance', args: { ids: [t.roots[0]] } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']] } });
    const kids = Object.values(t.doc().nodes).filter(n => n.parent === t.roots[0]);
    expect(kids.some(n => n.source)).toBe(false);
    expect(kids.map(n => style(n, 'color'))).toContain('black');
    await expect(t.commit({ name: 'detachInstance', args: { ids: [t.part(t.roots[1], t.label).id] } })).rejects.toThrow('Not an instance root');
  });

  it('strips canvas position/left/top when instantiating a page-level component main into a flow frame', async () => {
    const t = await setup(0);
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['position', 'absolute'], ['left', '800px'], ['top', '40px'], ['padding', '16px']] } });
    const flex = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Row', styles: [['display', 'flex']] }] } })).created[0];
    const inFlow = (await t.commit({ name: 'insertInstance', args: { component: t.main, parent: flex } })).created[0];
    expect(style(t.doc().nodes[inFlow], 'position')).toBeUndefined();
    expect(style(t.doc().nodes[inFlow], 'left')).toBeUndefined();
    expect(style(t.doc().nodes[inFlow], 'top')).toBeUndefined();
    expect(style(t.doc().nodes[inFlow], 'padding')).toBe('16px');
    // Explicit positioning still works when requested, and page-level instances keep canvas coordinates.
    const placed = (await t.commit({ name: 'insertInstance', args: { component: t.main, parent: flex, styles: { set: [['left', '12px']] } } })).created[0];
    expect(style(t.doc().nodes[placed], 'left')).toBe('12px');
    const onPage = (await t.commit({ name: 'insertInstance', args: { component: t.main, parent: t.page } })).created[0];
    expect(style(t.doc().nodes[onPage], 'left')).toBe('800px');
  });

  // The editor's paste sends trees like NodeMenu's tree(): a main gives source ids, other nodes keep their links.
  describe('paste over the wire', () => {
    const wire = (t: Awaited<ReturnType<typeof setup>>, parent: string, nodes: NewNode[]) => t.commit(parseOperation('insertNodes', { parent, nodes }, human));
    const tree = (d: Doc, id: string, ofMain = false): NewNode => { const { type, name, styles, text, component, source, over } = d.nodes[id]; const main = ofMain || !!component; return { type, name, styles, text, ...(main ? { source: id } : { source, over }), children: Object.values(d.nodes).filter(n => n.parent === id).sort((a, b) => a.order < b.order ? -1 : 1).map(n => tree(d, n.id, main)) }; };

    it('keeps an instance with its overrides and turns a main into an instance', async () => {
      const t = await setup(1);
      await t.commit({ name: 'setText', args: { id: t.part(t.roots[0], t.label).id, text: 'Own' } });
      const pasted = (await wire(t, t.page, [tree(t.doc(), t.roots[0])])).created[0];
      expect(t.part(pasted, t.label)).toMatchObject({ text: 'Own', over: ['@text'] });
      const fromMain = (await wire(t, t.page, [tree(t.doc(), t.main)])).created[0];
      expect(t.doc().nodes[fromMain]).toMatchObject({ source: t.main });
      await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'navy']] } });
      for (const root of [pasted, fromMain]) expect(style(t.part(root, t.label), 'color')).toBe('navy');
      validate(t.doc());
    });

    it('makes a missing source plain, rejects component, and refuses a paste inside an instance', async () => {
      const t = await setup(1);
      const ghost = (await wire(t, t.page, [{ type: 'frame', name: 'Ghost', styles: [], source: 'n999', over: ['color'], children: [{ type: 'text', name: 'T', styles: [], text: 'x', source: 'n998' }] }])).created;
      expect(ghost.map(id => t.doc().nodes[id]).some(n => n.source || n.over)).toBe(false);
      expect(() => parseOperation('insertNodes', { parent: t.page, nodes: [{ type: 'frame', name: 'M', styles: [], component: true }] }, human)).toThrow();
      await expect(wire(t, t.roots[0], [tree(t.doc(), t.part(t.roots[0], t.icon).id)])).rejects.toThrow(REFUSED);
    });
  });

  it('costs little on commits far from components', async () => {
    const t = await setup(20);
    const boards = Array.from({ length: 50 }, (_, b): NewNode => ({ type: 'frame', name: `B${b}`, styles: [], children: Array.from({ length: 99 }, (_, i) => ({ type: 'text', name: `T${i}`, styles: [], text: 'x' })) }));
    const plain = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: boards } })).created[1];
    const unlinked = structuredClone(t.doc());
    for (const node of Object.values(unlinked.nodes)) { delete node.component; delete node.source; delete node.over; }
    const bare = createStore({ file: 'b.chort', doc: unlinked });
    const median = async (store: typeof bare, id: string) => {
      const times: number[] = [];
      for (let i = 0; i < 200; i++) { const at = performance.now(); await store.commit(human, 't', { name: 'setStyles', args: { ids: [id], set: [['padding', `${i}px`]] } }); times.push(performance.now() - at); }
      return times.sort((a, b) => a - b)[100];
    };
    expect(Object.keys(t.doc().nodes).length).toBeGreaterThan(5_000);
    const none = await median(bare, plain), far = await median(t.store, plain), near = await median(t.store, t.label), nearBare = await median(bare, t.label);
    console.log(`median ms: no components ${none.toFixed(2)}, far ${far.toFixed(2)}, main child with 20 instances ${near.toFixed(2)}, same node unlinked ${nearBare.toFixed(2)}`);
    expect(far - none).toBeLessThan(3);
  }, 60_000);

  it('a document without components takes the early exit', () => {
    const base = emptyDoc();
    base.pages.p1 = { id: 'p1', name: 'Page', order: 'a0', background: '#000' };
    base.nodes.n2 = { id: 'n2', type: 'frame', name: 'Board', parent: 'p1', order: 'a0', styles: [] };
    base.nextId = 3;
    const op: Operation = { name: 'insertNodes', args: { parent: 'n2', nodes: [{ type: 'text', name: 'T', styles: [], text: 'x' }] } };
    const [, plain] = create(base, draft => { applyOperation(draft, op); }, { enablePatches: true });
    const [, hooked] = create(base, draft => { syncComponents(base, draft, op, applyOperation(draft, op)); }, { enablePatches: true });
    expect(hooked).toEqual(plain);
  });

  it('tracks setImage overrides on instances and propagates main image edits to non-overridden instances', async () => {
    const t = await setup(2);
    const img = (await t.commit({ name: 'insertNodes', args: { parent: t.main, nodes: [{ type: 'image', name: 'Photo', styles: [['width', '40px']], src: 'assets/a.png', alt: 'First' }] } })).created[0];
    const [first, second] = t.roots.map(root => t.part(root, img).id);
    expect([t.doc().nodes[first].src, t.doc().nodes[second].src]).toEqual(['assets/a.png', 'assets/a.png']);

    // Swap image on instance 0 -> marks @src override, leaves instance 1 and main untouched.
    await t.commit(parseOperation('setImage', { updates: [{ id: first, src: 'assets/override.png', alt: 'Custom' }] }, human));
    expect(t.doc().nodes[first]).toMatchObject({ src: 'assets/override.png', alt: 'Custom', over: ['@src', '@alt'] });
    expect(t.doc().nodes[second]).toMatchObject({ src: 'assets/a.png', alt: 'First' });

    // Edit main image -> propagates to non-overridden instance 1, preserves instance 0 override.
    await t.commit(parseOperation('setImage', { updates: [{ id: img, src: 'assets/b.png', alt: 'Second' }] }, human));
    expect(t.doc().nodes[first]).toMatchObject({ src: 'assets/override.png', alt: 'Custom', over: ['@src', '@alt'] });
    expect(t.doc().nodes[second]).toMatchObject({ src: 'assets/b.png', alt: 'Second' });

    // Resetting @src override restores main's src while keeping @alt override.
    await t.commit({ name: 'resetOverrides', args: { id: first, keys: ['@src'] } });
    expect(t.doc().nodes[first]).toMatchObject({ src: 'assets/b.png', alt: 'Custom', over: ['@alt'] });
    validate(t.doc());
  });
});

describe('component states', () => {
  const text = (d: Doc) => Object.fromEntries(Object.values(d.nodes).filter(n => n.type === 'text').map(n => [n.id, { text: n.text }]));

  it('merges a state over the base: delta properties win and move last', () => {
    expect(stateStyles([['color', 'black'], ['padding', '8px']], { hover: [['color', 'blue']] }, 'hover')).toEqual([['padding', '8px'], ['color', 'blue']]);
    expect(stateStyles([['color', 'black']], { hover: [['color', 'blue']] }, 'open')).toEqual([['color', 'black']]);
  });

  it('writes a state style on the main label that reaches every instance and survives a label override', async () => {
    const t = await setup();
    const copy = t.part(t.roots[0], t.label);
    await t.commit({ name: 'setStyles', args: { ids: [copy.id], set: [['color', 'green']] } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue'], ['text-decoration', 'underline']], state: 'hover' } });
    expect(t.doc().nodes[t.label].states).toEqual({ hover: [['color', 'blue'], ['text-decoration', 'underline']] });
    for (const root of t.roots) expect(t.part(root, t.label).states).toEqual({ hover: [['color', 'blue'], ['text-decoration', 'underline']] });
    expect(t.doc().nodes[copy.id]).toMatchObject({ over: ['color'] });
    expect(style(t.doc().nodes[copy.id], 'color')).toBe('green');
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', '']], remove: ['text-decoration'], state: 'hover' } });
    expect(t.doc().nodes[t.label].states).toBeUndefined();
    expect(t.part(t.roots[1], t.label).states).toBeUndefined();
    validate(t.doc());
  });

  it('refuses states on a copy, on a plain node, with off, and with a bad name', async () => {
    const t = await setup();
    const copy = t.part(t.roots[0], t.label).id;
    await expect(t.commit({ name: 'setStyles', args: { ids: [copy], set: [['color', 'blue']], state: 'hover' } })).rejects.toThrow(`${copy} belongs to an instance. States are edited on the main component ${t.main} "Button" (${t.label}).`);
    await expect(t.commit({ name: 'setStyles', args: { ids: [t.roots[0]], set: [['color', 'blue']], state: 'hover' } })).rejects.toThrow(`${t.roots[0]} belongs to an instance. States are edited on the main component ${t.main} "Button" (${t.main}).`);
    const plain = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Box', styles: [] }] } })).created[0];
    await expect(t.commit({ name: 'setStyles', args: { ids: [plain], set: [['color', 'blue']], state: 'hover' } })).rejects.toThrow('States live on components. Make this a component first.');
    expect(() => parseOperation('setStyles', { ids: [t.label], off: [], state: 'hover' }, human)).toThrow(/off cannot be combined with state/);
    expect(() => parseOperation('setStyles', { ids: [t.label], set: [['color', 'red']], state: 'default' }, human)).toThrow();
    expect(() => parseOperation('pickState', { ids: [t.roots[0]], state: 'Hover' }, human)).toThrow();
    await expect(t.commit({ name: 'pickState', args: { ids: [t.main], state: 'hover' } })).rejects.toThrow('Only an instance can pick a state.');
  });

  it('declares and removes states: remove clears the keys everywhere and the picked state on instances', async () => {
    const t = await setup();
    await t.commit({ name: 'editStates', args: { id: t.main, add: ['hover', 'open'] } });
    expect(t.doc().nodes[t.main].states).toEqual({ hover: [], open: [] });
    expect(t.doc().nodes[t.roots[0]].states).toEqual({ hover: [], open: [] });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'open' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background', 'pink']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.main], remove: ['background'], state: 'hover' } });
    expect(t.doc().nodes[t.main].states).toEqual({ hover: [], open: [] }); // a declared state on the root keeps its key
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0], t.roots[1]], state: 'open' } });
    expect(t.doc().nodes[t.roots[0]].state).toBe('open');
    expect(Object.values(t.doc().nodes).some(n => n.over?.some(key => key.includes('state')))).toBe(false);
    await expect(t.commit({ name: 'editStates', args: { id: t.label, remove: ['open'] } })).rejects.toThrow(`Not a component: ${t.label}`);
    await t.commit({ name: 'editStates', args: { id: t.main, remove: ['open'] } });
    const d = t.doc();
    expect(d.nodes[t.main].states).toEqual({ hover: [] });
    expect(Object.values(d.nodes).some(n => n.state || n.states?.open)).toBe(false);
    validate(d);
  });

  it('detaches an instance with its picked state baked in, and undo restores it', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'pressed' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background', 'navy']], state: 'pressed' } });
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'pressed' } });
    const before = t.doc(), label = t.part(t.roots[0], t.label).id;
    await t.commit({ name: 'detachInstance', args: { ids: [t.roots[0]] } });
    const d = t.doc();
    expect([style(d.nodes[t.roots[0]], 'background'), style(d.nodes[label], 'color'), style(d.nodes[label], 'font-size')]).toEqual(['navy', 'blue', '14px']);
    expect([d.nodes[t.roots[0]].state, d.nodes[t.roots[0]].states, d.nodes[label].states]).toEqual([undefined, undefined, undefined]);
    expect(d.nodes[t.roots[1]].states).toEqual({ pressed: [['background', 'navy']] });
    await t.store.undo();
    expect(t.doc().nodes).toEqual(before.nodes);
  });

  it('carries states through a duplicate of an instance', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'hover' } });
    const [copy] = (await t.commit({ name: 'duplicateNodes', args: { ids: [t.roots[0]] } })).created;
    expect(t.doc().nodes[copy]).toMatchObject({ source: t.main, state: 'hover' });
    expect(t.part(copy, t.label).states).toEqual({ hover: [['color', 'blue']] });
  });

  it('exports Tailwind variants: hover on the root, group-hover on the child, picked state as base', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background', 'blue']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'white']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'gray']], state: 'disabled' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.icon], set: [['width', '20px']], state: 'open' } });
    const jsx = getJsx(t.doc(), t.main, text(t.doc()), { format: 'tailwind' });
    expect(jsx).toContain(`group/c${t.main}`);
    expect(jsx).toContain('hover:[background:blue]!');
    expect(jsx).toContain(`group-hover/c${t.main}:[color:white]!`);
    expect(jsx).toContain(`group-disabled/c${t.main}:[color:gray]! group-aria-disabled/c${t.main}:[color:gray]!`);
    expect(jsx).toContain(`group-data-[state=open]/c${t.main}:[width:20px]!`);
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'hover' } });
    const picked = getJsx(t.doc(), t.roots[0], text(t.doc()), { format: 'tailwind' });
    expect(picked).toContain('data-state="hover"');
    expect(picked).toContain('[color:white]');
    expect(picked).not.toContain('group-hover/');
    expect(getJsx(t.doc(), t.roots[1], text(t.doc()), { format: 'tailwind' })).toContain(`group-hover/c${t.roots[1]}:[color:white]!`);
  });

  it('exports inline styles with one <style> rule set that compiles and renders', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background', 'blue']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'white']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'x;}body{color:red']], state: 'focus' } });
    const jsx = getJsx(t.doc(), t.main, text(t.doc()));
    expect(jsx).toContain(`data-c="${t.main}"`);
    expect(jsx).toContain(`data-n="${t.label}"`);
    expect(jsx).toContain(`<style>{\`[data-c="${t.main}"]:hover{background:blue !important}[data-c="${t.main}"]:hover [data-n="${t.label}"]{color:white !important}\`}</style>`);
    expect(jsx).not.toContain('body{');
    const compiled = ts.transpileModule(`module.exports = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true });
    expect(compiled.diagnostics).toHaveLength(0);
    const mod = { exports: {} as unknown };
    new Function('require', 'module', 'exports', compiled.outputText)(createRequire(import.meta.url), mod, mod.exports);
    expect(renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0])).toContain(`<style>[data-c="${t.main}"]:hover{background:blue !important}`);
  });

  // Card main holding a Button instance, and one Card instance; returns the nested Button root (in Card) and its copy in the Card instance.
  async function nested() {
    const t = await setup(0);
    const card = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Card', styles: [['background', 'white']] }] } })).created[0];
    await t.commit({ name: 'createComponent', args: { id: card } });
    const button = (await t.commit({ name: 'insertInstance', args: { component: t.main, parent: card } })).created[0];
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    await t.commit({ name: 'setStyles', args: { ids: [card], set: [['background', 'gray']], state: 'hover' } });
    const outer = (await t.commit({ name: 'insertInstance', args: { component: card, parent: t.page } })).created[0];
    const copy = t.part(outer, button).id;
    return { ...t, card, button, outer, copy, labelIn: (root: string) => Object.values(t.doc().nodes).find(n => n.parent === root && n.type === 'text')!.id };
  }

  it('shows a state only inside its own component boundary', async () => {
    const t = await nested();
    await t.commit({ name: 'pickState', args: { ids: [t.outer], state: 'hover' } });
    const d = t.doc();
    expect([shownState(d.nodes, t.outer), shownState(d.nodes, t.copy), shownState(d.nodes, t.labelIn(t.copy))]).toEqual(['hover', undefined, undefined]);
    expect(getJsx(d, t.outer, text(d), { format: 'tailwind' })).toContain(`[color:black] [font-size:14px] group-hover/c${t.copy}:[color:blue]!`); // the card's hover is not the button's
    await t.commit({ name: 'pickState', args: { ids: [t.copy], state: 'hover' } });
    expect(shownState(t.doc().nodes, t.labelIn(t.copy))).toBe('hover');
    expect(shownState(t.doc().nodes, t.labelIn(t.copy), { root: t.outer, name: 'open' })).toBe('hover'); // a preview of the card does not reach the nested button
  });

  it('mirrors a nested pick to every card, keeps a card override as @state, and resets it', async () => {
    const t = await nested();
    await t.commit({ name: 'editStates', args: { id: t.main, add: ['disabled', 'pressed', 'focus'] } });
    await t.commit({ name: 'pickState', args: { ids: [t.outer], state: 'hover' } });
    await t.commit({ name: 'pickState', args: { ids: [t.button], state: 'disabled' } });
    expect(t.doc().nodes[t.copy]).toMatchObject({ state: 'disabled' });
    expect(t.doc().nodes[t.copy].over).toBeUndefined();
    await t.commit({ name: 'pickState', args: { ids: [t.copy], state: 'pressed' } });
    expect(t.doc().nodes[t.copy].over).toEqual(['@state']);
    await t.commit({ name: 'pickState', args: { ids: [t.button], state: 'focus' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.card], set: [['padding', '4px']] } });
    expect([t.doc().nodes[t.copy].state, t.doc().nodes[t.outer].state]).toEqual(['pressed', 'hover']);
    await t.commit({ name: 'resetOverrides', args: { id: t.copy, keys: ['@state'] } });
    expect(t.doc().nodes[t.copy]).toMatchObject({ state: 'focus' });
    expect(t.doc().nodes[t.copy].over).toBeUndefined();
    validate(t.doc());
  });

  it('drops stray states outside a component and a pick on a non-instance, in the same commit', async () => {
    const t = await setup();
    const [plain, inner] = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Box', styles: [], states: { hover: [['color', 'red']] }, state: 'hover', children: [{ type: 'frame', name: 'In', styles: [], states: { hover: [['color', 'red']] } }] }] } })).created;
    const kept = (await t.commit({ name: 'insertNodes', args: { parent: t.main, nodes: [{ type: 'frame', name: 'Dot', styles: [], states: { hover: [['color', 'red']] }, state: 'hover' }] } })).created[0];
    const d = t.doc();
    expect([d.nodes[plain].states, d.nodes[plain].state, d.nodes[inner].states]).toEqual([undefined, undefined, undefined]);
    expect([d.nodes[kept].states, d.nodes[kept].state]).toEqual([{ hover: [['color', 'red']] }, undefined]); // inside a main a state delta is valid; a pick is not
    validate(d);
    const jsx = getJsx(d, plain, {});
    expect(jsx).not.toContain('style>');
    expect(jsx).not.toContain('data-c');
  });

  it('bakes the shown state into former instances when their main is deleted, then makes a clean main of one', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'hover' } });
    const label = t.part(t.roots[0], t.label).id, other = t.part(t.roots[1], t.label).id;
    await t.commit({ name: 'removeNodes', args: { ids: [t.main] } });
    const d = t.doc();
    expect([d.nodes[t.roots[0]].source, d.nodes[t.roots[0]].state, d.nodes[t.roots[0]].states, d.nodes[label].states]).toEqual([undefined, undefined, undefined, undefined]);
    expect([style(d.nodes[label], 'color'), style(d.nodes[other], 'color')]).toEqual(['blue', 'black']);
    validate(d);
    await t.commit({ name: 'createComponent', args: { id: t.roots[0] } });
    expect([t.doc().nodes[t.roots[0]].state, shownState(t.doc().nodes, label)]).toEqual([undefined, undefined]);
  });

  it('bakes a nested instance whose main is deleted, so the outer main\'s state does not reach its layers', async () => {
    const t = await nested();
    await t.commit({ name: 'pickState', args: { ids: [t.outer], state: 'hover' } });
    await t.commit({ name: 'removeNodes', args: { ids: [t.main] } });
    const d = t.doc();
    expect(Object.values(d.nodes).filter(n => n.states).map(n => n.id).sort()).toEqual([t.card, t.outer].sort()); // the Card instance was re-mirrored in the same commit
    expect(style(d.nodes[t.labelIn(t.copy)], 'color')).toBe('black');
    validate(d);
  });

  it('detaching a nested instance root inside a main leaves no pick or @state on the copies', async () => {
    const t = await nested();
    await t.commit({ name: 'editStates', args: { id: t.main, add: ['pressed', 'disabled'] } });
    await t.commit({ name: 'pickState', args: { ids: [t.button], state: 'disabled' } });
    await t.commit({ name: 'pickState', args: { ids: [t.copy], state: 'pressed' } });
    expect(t.doc().nodes[t.copy].over).toEqual(['@state']);
    await t.commit({ name: 'detachInstance', args: { ids: [t.button] } });
    expect([t.doc().nodes[t.copy].state, t.doc().nodes[t.copy].over, t.doc().nodes[t.copy].states]).toEqual([undefined, undefined, undefined]);
    validate(t.doc());
  });

  // Outer main holding a Badge main (a main nested in a main, not an instance) whose text has a hover.
  async function inMain() {
    const t = await setup(0);
    const [outer, badge, label] = (await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Outer', styles: [], children: [{ type: 'frame', name: 'Badge', styles: [], children: [{ type: 'text', name: 'T', styles: [['color', 'black']], text: 'x' }] }] }] } })).created;
    await t.commit({ name: 'createComponent', args: { id: outer } });
    await t.commit({ name: 'createComponent', args: { id: badge } });
    await t.commit({ name: 'setStyles', args: { ids: [label], set: [['color', 'green']], state: 'hover' } });
    return { ...t, outer, badge, label };
  }

  it('removing a state from a main stops at a main nested inside it', async () => {
    const t = await inMain();
    await t.commit({ name: 'editStates', args: { id: t.outer, add: ['hover'] } });
    await t.commit({ name: 'editStates', args: { id: t.outer, remove: ['hover'] } });
    expect([t.doc().nodes[t.outer].states, t.doc().nodes[t.label].states, t.doc().nodes[t.badge].states]).toEqual([undefined, { hover: [['color', 'green']] }, { hover: [] }]);
  });

  it('keeps a pick on a copy of a nested main inside an outer instance', async () => {
    const t = await inMain();
    const instance = (await t.commit({ name: 'insertInstance', args: { component: t.outer, parent: t.page } })).created[0];
    const copy = t.part(instance, t.badge).id;
    await t.commit({ name: 'pickState', args: { ids: [copy], state: 'hover' } });
    expect([t.doc().nodes[copy].state, t.doc().nodes[copy].over]).toEqual(['hover', undefined]);
    await t.commit({ name: 'setStyles', args: { ids: [t.outer], set: [['padding', '2px']] } });
    expect(t.doc().nodes[copy].state).toBe('hover');
    validate(t.doc());
  });

  it('declares a state name on the main when a layer gets it, and refuses a pick of an unknown name', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'open' } });
    expect(t.doc().nodes[t.main].states).toEqual({ open: [] });
    await expect(t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'nope' } })).rejects.toThrow(`Component ${t.main} "Button" has no state "nope". Its states: open.`);
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'open' } });
    expect(t.doc().nodes[t.roots[0]].state).toBe('open');
  });

  it('exports a layer inside a picked instance in the picked state', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'hover' } });
    const label = t.part(t.roots[0], t.label).id;
    const jsx = getJsx(t.doc(), label, text(t.doc()), { format: 'tailwind' });
    expect(jsx).toContain('[color:blue]');
    expect(jsx).not.toContain('[color:black]');
  });

  it('a base !important does not beat a state rule in either export format', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'black !important'], ['font-size', '14px !important']] } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    for (const format of ['inline-styles', 'tailwind'] as const) {
      const jsx = getJsx(t.doc(), t.main, text(t.doc()), { format });
      expect(jsx).not.toContain('setProperty("color"');
      expect(jsx).toContain('setProperty("font-size", "14px", "important")'); // no state sets it
    }
  });

  it('emits inline state rules in a fixed order whatever the creation order', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'red']], state: 'pressed' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'gray']], state: 'zeta' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'navy']], state: 'alpha' } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['color', 'blue']], state: 'hover' } });
    const jsx = getJsx(t.doc(), t.main, text(t.doc()));
    const at = (needle: string) => jsx.indexOf(needle);
    expect([at(':hover'), at(':active'), at('"alpha"'), at('"zeta"')].every((index, i, all) => index > 0 && (i === 0 || index > all[i - 1]))).toBe(true);
  });

  it('exports state values with quotes and brackets, and names the ones it cannot write', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['background-image', 'url("a.png")'], ['font-family', "'Inter', sans-serif"], ['color', 'red/*'], ['content', '"it\'s"'], ['quotes', '"a']], state: 'hover' } });
    const inline = getJsx(t.doc(), t.main, text(t.doc()));
    expect(inline).toContain(`[data-n="${t.label}"]{background-image:url("a.png") !important;font-family:'Inter', sans-serif !important;content:"it's" !important}`);
    expect(inline).toContain(`{/* state hover of "Label" (${t.label}): color is not exported */}{/* state hover of "Label" (${t.label}): quotes is not exported */}`); // a comment opener, an open string
    const compiled = ts.transpileModule(`module.exports = (${inline});`, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS }, reportDiagnostics: true });
    expect(compiled.diagnostics).toHaveLength(0);
    const mod = { exports: {} as unknown };
    new Function('require', 'module', 'exports', compiled.outputText)(createRequire(import.meta.url), mod, mod.exports);
    expect(renderToStaticMarkup(mod.exports as Parameters<typeof renderToStaticMarkup>[0])).toContain(`font-family:'Inter', sans-serif !important`);
    const tailwind = getJsx(t.doc(), t.main, text(t.doc()), { format: 'tailwind' });
    expect(tailwind).toContain(`group-hover/c${t.main}:[background-image:url('a.png')]!`);
    expect(tailwind).toContain(`group-hover/c${t.main}:[font-family:'Inter',_sans-serif]!`);
    expect(tailwind).toContain(`(${t.label}): content is not exported */}`); // both quote kinds: no className can hold it
    expect(tailwind).toContain(`(${t.label}): color is not exported */}`);
  });

  it('resolves shorthand/longhand background conflicts on state instances and keeps non-overlapping longhands in Tailwind classes', async () => {
    const t = await setup();
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background', '#e94560'], ['border-radius', '12px'], ['border-color', '#111']] } });
    await t.commit({ name: 'setStyles', args: { ids: [t.label], set: [['font-family', 'Inter'], ['font-size', '18px'], ['font-weight', '600'], ['color', '#ffffff']] } });
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['background-color', '#3B82F6']], state: 'hover' } });
    await t.commit({ name: 'pickState', args: { ids: [t.roots[0]], state: 'hover' } });

    const inline = getJsx(t.doc(), t.roots[0], text(t.doc()), { format: 'inline-styles' });
    expect(inline).toContain('"backgroundColor": "#3B82F6"');
    expect(inline).not.toContain('"background":');

    const tailwind = getJsx(t.doc(), t.roots[0], text(t.doc()), { format: 'tailwind' });
    expect(tailwind).toContain('[background-color:#3B82F6]');
    expect(tailwind).toContain('[font-family:Inter]');
    expect(tailwind).toContain('[font-size:18px]');
    expect(tailwind).toContain('[font-weight:600]');
    expect(tailwind).not.toContain('style={{');
    expect(tailwind).not.toContain('#e94560');

    // A multi-part gradient background is NOT dropped by a background-color override; functional colors are; true shorthand/longhand overlap keeps inline order.
    expect(stateStyles([['background', 'rgba(233, 69, 96, 0.9)']], { hover: [['background-color', '#3B82F6']] }, 'hover')).toEqual([['background-color', '#3B82F6']]);
    expect(stateStyles([['background', 'oklch(0.6 0.2 250 / 0.5)']], { hover: [['background-color', '#3B82F6']] }, 'hover')).toEqual([['background-color', '#3B82F6']]);
    expect(stateStyles([['background', 'linear-gradient(red, blue)']], { hover: [['background-color', '#3B82F6']] }, 'hover')).toEqual([
      ['background', 'linear-gradient(red, blue)'],
      ['background-color', '#3B82F6'],
    ]);
    // A token may hold a gradient, which a hover color does not replace; a color token cannot.
    expect(stateStyles([['background', 'var(--hero)']], { hover: [['background-color', '#3B82F6']] }, 'hover')).toHaveLength(2);
    expect(stateStyles([['background', 'var(--color-ink)']], { hover: [['background-color', '#3B82F6']] }, 'hover')).toHaveLength(1);
    await t.commit({ name: 'setStyles', args: { ids: [t.main], set: [['padding', '16px'], ['padding-top', '24px']] } });
    const overlap = getJsx(t.doc(), t.main, text(t.doc()), { format: 'tailwind' });
    expect(overlap).toContain('style={{"padding": "16px", "paddingTop": "24px"}}');
  });
});

it('keeps exposed properties on the main and preserves overridden values through rename and reset', async () => {
  const t = await setup(2);
  const label = t.label, copy = t.part(t.roots[0], label).id;
  const define = (id: string, name: string | null) => t.commit(parseOperation('setComponentProperty', { id, name }, human));
  await expect(define(copy, 'Label')).rejects.toThrow(/main component/);
  await expect(define(t.icon, 'Icon')).rejects.toThrow(/text or an icon/);
  await define(label, ' Label ');
  expect(t.doc().nodes[label].propertyName).toBe('Label');
  expect(t.doc().nodes[copy].propertyName).toBeUndefined();
  const { created: [icon] } = await t.commit({ name: 'insertNodes', args: { parent: t.main, nodes: [{ type: 'svg', name: 'Plus', svg: '<svg/>', styles: [] }] } });
  await expect(define(icon, 'label')).rejects.toThrow(/already in use/);
  await define(icon, 'Icon');
  await t.commit({ name: 'setText', args: { id: copy, text: 'Checkout' } });
  await define(label, 'Caption');
  await t.commit({ name: 'setText', args: { id: label, text: 'Get started' } });
  expect(t.doc().nodes[copy].text).toBe('Checkout');
  expect(t.part(t.roots[1], label).text).toBe('Get started');
  await t.commit({ name: 'resetOverrides', args: { id: copy, keys: ['@text'] } });
  expect(t.doc().nodes[copy].text).toBe('Get started');
  await define(label, null);
  expect(t.doc().nodes[label].propertyName).toBeUndefined();
  validate(t.doc());
});

it('gives an exposed layer the next free name when it arrives in a main already using its name', async () => {
  const t = await setup(1);
  const { created: [card, title] } = await t.commit({ name: 'insertNodes', args: { parent: t.page, nodes: [{ type: 'frame', name: 'Card', styles: [], children: [{ type: 'text', name: 'Title', styles: [], text: 'Hi' }] }] } });
  await t.commit({ name: 'createComponent', args: { id: card } });
  for (const id of [title, t.label]) await t.commit({ name: 'setComponentProperty', args: { id, name: 'Label' } });
  await t.commit({ name: 'moveNodes', args: { ids: [title], parent: t.main } });
  expect(t.doc().nodes[t.label].propertyName).toBe('Label');
  expect(t.doc().nodes[title].propertyName).toBe('Label 2');
  validate(t.doc());
});

describe('motion on components', () => {
  const move = (effect: Motion['effect'], more: Partial<Motion> = {}): Motion => ({ effect, start: 0, duration: 1, ease: 'out', ...more });
  const setMotion = (id: string, motion: Motion[] | null): Operation => ({ name: 'setMotion', args: { ids: [id], motion } });

  it('mirrors the main, keeps an override apart, and resets it', async () => {
    const t = await setup(2);
    await t.commit(setMotion(t.label, [move('fade')]));
    const [mine, other] = t.roots.map(root => t.part(root, t.label).id);
    expect(t.doc().nodes[mine].motion).toEqual([move('fade')]);
    await t.commit(setMotion(mine, [move('rise')]));
    expect(t.doc().nodes[mine].over).toEqual(['@motion']);
    await t.commit(setMotion(t.label, [move('grow')]));
    expect(t.doc().nodes[mine].motion).toEqual([move('rise')]);
    expect(t.doc().nodes[other].motion).toEqual([move('grow')]);
    await t.commit({ name: 'resetOverrides', args: { id: mine, keys: ['@motion'] } });
    expect(t.doc().nodes[mine].motion).toEqual([move('grow')]);
    expect(t.doc().nodes[mine].over).toBeUndefined();
    validate(t.doc());
  });

  // Swaps the main's icon for another type while an instance holds its own moves on it.
  const swap = async (from: Partial<NewNode> & Pick<NewNode, 'type'>, motion: Motion[], to: NewNode['type']) => {
    const t = await setup(1);
    const icon = (node: Partial<NewNode> & Pick<NewNode, 'type'>) => t.commit({ name: 'replaceNodes', args: { target: t.icon, nodes: [{ id: t.icon, name: 'Icon', styles: [], ...node }] } });
    await icon(from);
    const copy = t.part(t.roots[0], t.icon).id;
    await t.commit(setMotion(copy, motion));
    expect(t.doc().nodes[copy].over).toEqual(['@motion']);
    await icon({ type: to, ...(to === 'text' ? { text: 'New' } : {}) });
    validate(t.doc());
    expect(t.doc().nodes[copy].type).toBe(to);
    return t.doc().nodes[copy];
  };

  it('drops overridden moves the new type of a main layer cannot play', async () => {
    const svg = { type: 'svg' as const, svg: '<svg/>' };
    for (const to of ['text', 'frame'] as const) {
      const gone = await swap(svg, [move('draw')], to);
      expect(gone.motion).toBeUndefined();
      expect(gone.over).toBeUndefined();
      const left = await swap(svg, [move('draw'), move('fade')], to);
      expect(left.motion).toEqual([move('fade')]);
      expect(left.over).toEqual(['@motion']);
    }
    expect((await swap({ type: 'frame', shader: defaultLayer('glass-ribbon') }, [move('control', { control: 'twist', from: 0 })], 'text')).motion).toBeUndefined();
  });

  it('strips incompatible @shader, @video, @theme, and @depthSrc overrides when a main layer changes type, and restores on undo', async () => {
    const t = await setup(1);
    await t.commit({ name: 'setTokens', args: { set: { '--bg': '#ffffff' }, themes: { dark: { '--bg': '#111111' } } } });
    const depthAsset = `assets/${'c'.repeat(64)}.png`;
    const replaceIcon = (node: Partial<NewNode> & Pick<NewNode, 'type'>) =>
      t.commit({ name: 'replaceNodes', args: { target: t.icon, nodes: [{ id: t.icon, name: 'Media', styles: [], ...node }] } });

    // 1. Frame with @theme + @shader on instance -> main changes to 'text' -> both @theme and @shader stripped.
    const copyId = t.part(t.roots[0], t.icon).id;
    await t.commit({ name: 'setTheme', args: { ids: [copyId], theme: 'dark' } });
    await t.commit({ name: 'setShader', args: { ids: [copyId], shader: defaultLayer('aurora') } });
    expect(t.doc().nodes[copyId].over).toEqual(expect.arrayContaining(['@theme', '@shader']));
    await replaceIcon({ type: 'text', text: 'Caption' });
    validate(t.doc());
    expect(t.doc().nodes[copyId]).toMatchObject({ type: 'text', text: 'Caption' });
    expect(t.doc().nodes[copyId].theme).toBeUndefined();
    expect(t.doc().nodes[copyId].shader).toBeUndefined();
    expect(t.doc().nodes[copyId].over).toBeUndefined();
    await t.store.undo();
    expect(t.doc().nodes[copyId].theme).toBe('dark');
    expect(t.doc().nodes[copyId].shader).toBeDefined();

    // 2. Video with @video + @shader on instance -> main changes to 'image' -> @video stripped, compatible @shader kept; then 'svg' -> @shader stripped.
    await replaceIcon({ type: 'video', src: `assets/${'d'.repeat(64)}.mp4`, video: { loop: true, muted: true, autoplay: false } });
    await t.commit({ name: 'setVideo', args: { ids: [copyId], video: { loop: false, muted: true, autoplay: true } } });
    await t.commit({ name: 'setShader', args: { ids: [copyId], shader: defaultLayer('mesh') } });
    expect(t.doc().nodes[copyId].over).toEqual(expect.arrayContaining(['@video', '@shader']));
    await replaceIcon({ type: 'image', src: `assets/${'e'.repeat(64)}.png` });
    validate(t.doc());
    expect(t.doc().nodes[copyId].type).toBe('image');
    expect(t.doc().nodes[copyId].video).toBeUndefined();
    expect(t.doc().nodes[copyId].shader).toBeDefined();
    expect(t.doc().nodes[copyId].over).toEqual(['@shader']);

    // 3. Image with @depthSrc + @shader on instance -> main changes to 'svg' -> both @depthSrc and @shader stripped.
    await t.commit({ name: 'setDepth', args: { id: copyId, depthSrc: depthAsset } });
    expect(t.doc().nodes[copyId].over).toEqual(expect.arrayContaining(['@depthSrc', '@shader']));
    await replaceIcon({ type: 'svg', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>' });
    validate(t.doc());
    expect(t.doc().nodes[copyId].type).toBe('svg');
    expect(t.doc().nodes[copyId].depthSrc).toBeUndefined();
    expect(t.doc().nodes[copyId].shader).toBeUndefined();
    expect(t.doc().nodes[copyId].over).toBeUndefined();
  });
});
