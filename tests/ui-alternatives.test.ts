import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import type { Actor, Doc } from '../src/shared/types.ts';
import { keepOption, optionSet, parseOption } from '../src/web/app/editor/alternatives.ts';

const optionName = (base: string, letter: string, layout: string) => `${base} · Option ${letter}: ${layout}`;
const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const board = (name: string) => ({ type: 'frame' as const, name, styles: [['width', '1200px']] as [string, string][], children: [{ type: 'text' as const, name: 'Title', styles: [], text: 'Account' }] });

async function setup() {
  const store = createStore({ file: 'test.chort', doc: emptyDoc() });
  await store.commit(human, 'p', { name: 'addPage', args: { name: 'Settings' } });
  await store.commit(human, 'q', { name: 'addPage', args: { name: 'Other' } });
  const [main, other] = Object.keys(store.snapshot().pages);
  const names = ['Settings', optionName('Settings', 'A', 'Single page'), optionName('Settings', 'B', 'Grouped sections'), optionName('Settings', 'C', 'Sidebar'), 'Billing', optionName('Billing', 'A', 'Table')];
  const ids = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: main, nodes: names.map(board) } })).created;
  const byName = (doc: Doc, name: string) => Object.values(doc.nodes).find(node => node.name === name)!.id;
  const doc = store.snapshot();
  const [source, a, b, c, billing, billingA] = names.map(name => byName(doc, name));
  // Same base name on another page: a different set.
  await store.commit(human, 'o', { name: 'insertNodes', args: { parent: other, nodes: [board(optionName('Settings', 'A', 'Elsewhere'))] } });
  return { store, main, ids, source, a, b, c, billing, billingA };
}

describe('draft alternatives', () => {
  it('parses option names, nesting into the innermost set', () => {
    expect(parseOption('Settings · Option B: Grouped sections')).toEqual({ base: 'Settings', letter: 'B', layout: 'Grouped sections' });
    expect(parseOption('Settings · Option B: Sidebar · Option A: Compact')?.base).toBe('Settings · Option B: Sidebar');
    expect(parseOption('Settings')).toBeNull();
    expect(parseOption('Settings · Option b: lower')).toBeNull();
  });

  it('keeps one option and archives only the rest of its set, in one undoable step', async () => {
    const { store, main, source, a, b, c, billing, billingA } = await setup();
    const before = store.snapshot();
    expect(optionSet(before, b).map(node => node.id)).toEqual([a, b, c]);
    expect(optionSet(before, source)).toEqual([]);
    const keep = keepOption(before, b)!;
    expect(keep).toEqual({ name: 'moveToPage', args: { ids: [a, c], page: 'archive' } });
    await store.commit(human, 'keep', keep);
    const after = store.snapshot();
    const archive = Object.values(after.pages).find(page => page.archive)!.id;
    expect([a, c].map(id => after.nodes[id].parent)).toEqual([archive, archive]);
    expect([source, b, billing, billingA].map(id => after.nodes[id].parent)).toEqual([main, main, main, main]);
    expect(Object.values(after.nodes).filter(node => node.name.endsWith('Elsewhere'))[0].parent).not.toBe(archive);
    // Archived options leave the set; the kept one has nothing left to archive.
    expect(keepOption(after, b)).toBeNull();
    expect(optionSet(after, a)).toEqual([]);
    await store.undo();
    expect([a, c].map(id => store.snapshot().nodes[id].parent)).toEqual([main, main]);
  });

  it('keeps earlier rounds and locked alternatives out of the archive action', async () => {
    const { store, main, b, c } = await setup();
    const nodes = ['D', 'E', 'F'].map(letter => board(optionName('Settings', letter, 'Round two')));
    await store.commit(human, 'more', { name: 'insertNodes', args: { parent: main, nodes } });
    await store.commit(human, 'lock', { name: 'lockNodes', args: { ids: [c], locked: true } });
    const doc = store.snapshot();
    expect(optionSet(doc, b)).toHaveLength(3);
    const e = Object.values(doc.nodes).find(n => n.name === nodes[1].name)!;
    expect(optionSet(doc, e.id).map(n => n.name)).toEqual(nodes.map(n => n.name));
    await store.commit(human, 'keep', keepOption(doc, b)!);
    const after = store.snapshot();
    expect(after.nodes[e.id].parent).toBe(main);
    expect(after.nodes[c].parent).toBe(main);
    expect(keepOption(after, b)).toBeNull();
  });

  it('refuses ambiguous legacy sets', async () => {
    const { store, main, b } = await setup();
    await store.commit(human, 'more', { name: 'insertNodes', args: { parent: main, nodes: [board('Settings · Option B: Duplicate')] } });
    expect(keepOption(store.snapshot(), b)).toBeNull();
  });

  it('keeps the chosen board from five renamed layouts without touching other batches, duplicates, locked boards or other pages', async () => {
    const { store, main, source } = await setup();
    const group = crypto.randomUUID(), second = crypto.randomUUID();
    const create = (parent: string, layoutSet: string, count: number) => store.commit(human, 'add', { name: 'insertNodes', args: {
      parent, nodes: Array.from({ length: count }, (_, i) => ({ ...board('Idea ' + i), layoutSet })),
    } });
    await create(main, group, 5);
    await create(main, second, 2);
    await create(Object.keys(store.snapshot().pages)[1], group, 1);
    const nodes = Object.values(store.snapshot().nodes).filter(n => n.parent === main && n.layoutSet === group);
    const ids = nodes.map(n => n.id);
    await store.commit(human, 'rename', { name: 'renameNodes', args: { ids: [ids[4]], name: 'Approved' } });
    await store.commit(human, 'duplicate', { name: 'duplicateNodes', args: { ids: [ids[2]] } });
    await store.commit(human, 'lock', { name: 'lockNodes', args: { ids: [ids[1]], locked: true } });
    const doc = store.snapshot();
    expect(optionSet(doc, ids[4]).map(n => n.id)).toEqual(ids);
    const keep = keepOption(doc, ids[4])!;
    expect(keep.args.ids).toEqual([ids[0], ids[2], ids[3]]);
    await store.commit(human, 'keep', keep);
    expect(store.snapshot().nodes[source].parent).toBe(main);
    await store.undo();
    expect(optionSet(store.snapshot(), ids[4])).toHaveLength(5);
  });

  it('does not direct agents to create a fixed number or delete other variants by default', () => {
    expect(readFileSync('skills/chort-code/SKILL.md', 'utf8')).not.toMatch(/explore 2-3|delete losers/);
    expect(readFileSync('skills/chort/SKILL.md', 'utf8')).not.toContain('Settings · Option A');
  });
});
