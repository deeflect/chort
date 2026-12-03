import { describe, expect, it } from 'vitest';
import type { Actor, Doc, Guide } from '../src/shared/types.ts';
import { emptyDoc, migrate } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { badGrids, badGuides, validate } from '../src/core/doc/validate.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { serialize } from '../src/core/doc/file.ts';
import { label } from '../src/shared/labels.ts';
import { deleteKey, gridLines, rulerOrigin, rulerStep, snapGuide, snapMove, worldLines } from '../src/web/app/editor/logic.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };

async function board() {
  const store = createStore({ file: 'test.chort', doc: emptyDoc() });
  await store.commit(human, 't1', { name: 'addPage', args: { name: 'Page' } });
  const page = Object.keys(store.snapshot().pages)[0];
  await store.commit(human, 't2', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [], children: [{ type: 'frame', name: 'Box', styles: [] }] }] } });
  const [artboard, child] = Object.keys(store.snapshot().nodes);
  return { store, page, artboard, child };
}

describe('rulers', () => {
  it('steps labels by 1, 2 or 5 × 10ⁿ at least 56 screen px apart', () => {
    expect(rulerStep(1)).toBe(100);
    expect(rulerStep(0.5)).toBe(200);
    expect(rulerStep(2)).toBe(50);
    expect(rulerStep(8)).toBe(10);
    expect(rulerStep(64)).toBe(1);
    expect(rulerStep(0.05)).toBe(2000);
  });
  it('puts zero at the selected board, else the first board, else world zero', async () => {
    const { store, artboard, child } = await board();
    const doc = store.snapshot(), boards = [{ id: 'other', x: 5, y: 6 }, { id: artboard, x: 100, y: 200 }];
    expect(rulerOrigin(doc, [child], boards)).toEqual({ x: 100, y: 200 });
    expect(rulerOrigin(doc, [], boards)).toEqual({ x: 5, y: 6 });
    expect(rulerOrigin(doc, [], [])).toEqual({ x: 0, y: 0 });
  });
});

describe('guides and layout grids', () => {
  it('snaps to the nearest guide position within six screen pixels at every zoom', () => {
    expect(snapGuide(13, [10, 15, 25], 2)).toBe(15);
    expect(snapGuide(13, [10, 20], 2)).toBe(10);
    expect(snapGuide(13.1, [10, 20], 2)).toBe(13);
    expect(snapGuide(19, [10], 0.5)).toBe(10);
    expect(snapGuide(10.4, [11], 32)).toBe(10);
    expect(snapGuide(-10.6, [], 1)).toBe(-11);
  });
  it('splits columns into start and end edges inside the margins', () => {
    expect(gridLines([{ kind: 'columns', count: 2, gutter: 20, margin: 10 }], 230, 50).x).toEqual([10, 105, 125, 220]);
    expect(gridLines([{ kind: 'rows', count: 1, gutter: 0, margin: 5 }, { kind: 'grid', size: 8 }], 10, 100)).toEqual({ x: [], y: [5, 95] });
    const twelve = gridLines([{ kind: 'columns', count: 12, gutter: 24, margin: 24 }], 1440, 900).x;
    expect(twelve).toHaveLength(24);
    expect(twelve[0]).toBe(24); expect(twelve[23]).toBeCloseTo(1416);
    expect(gridLines([{ kind: 'columns', count: 4, gutter: 40, margin: 60 }], 200, 50)).toEqual({ x: [], y: [] });
  });
  it('snaps a moved box to a guide and to a column edge, on one axis each', () => {
    const toGuide = snapMove({ x: 97, y: 0, width: 10, height: 10 }, [], 6, undefined, { x: [100], y: [] });
    expect(toGuide.dx).toBe(-2); expect(toGuide.dy).toBe(0);
    expect(toGuide.guides[0]).toMatchObject({ x1: 100, x2: 100 });
    const doc = migrate(JSON.parse(JSON.stringify({ ...emptyDoc(), pages: { p1: { id: 'p1', name: 'P', order: 'a', background: '#fff', guides: [{ axis: 'y', at: 40 }] } },
      nodes: { n1: { id: 'n1', type: 'frame', name: 'B', parent: 'p1', order: 'a', styles: [], grids: [{ kind: 'columns', count: 2, gutter: 20, margin: 10 }], guides: [{ axis: 'x', at: 3 }] } }, nextId: 10 })));
    const lines = worldLines(doc, 'p1', [{ id: 'n1', x: 1000, y: 0, width: 230, height: 50 }], { guides: true, grids: true });
    expect(lines).toEqual({ x: [1003, 1010, 1105, 1125, 1220], y: [40] });
    const toColumn = snapMove({ x: 1128, y: 300, width: 10, height: 10 }, [], 6, undefined, lines);
    expect(toColumn.dx).toBe(-3);
    expect(worldLines(doc, 'p1', [{ id: 'n1', x: 1000, y: 0, width: 230, height: 50 }], { guides: false, grids: false })).toEqual({ x: [], y: [] });
  });
  it('round-trips through the file and loads an old file without the fields', async () => {
    const { store, page, artboard } = await board();
    await store.commit(human, 't3', { name: 'setGuides', args: { id: page, guides: [{ axis: 'x', at: -20 }] } });
    await store.commit(human, 't4', { name: 'setGuides', args: { id: artboard, guides: [{ axis: 'y', at: 64 }] } });
    await store.commit(human, 't5', { name: 'setGrids', args: { id: artboard, grids: [{ kind: 'columns', count: 12, gutter: 24, margin: 80 }] } });
    const loaded = migrate(JSON.parse(serialize(store.snapshot())));
    validate(loaded);
    expect(loaded.pages[page].guides).toEqual([{ axis: 'x', at: -20 }]);
    expect(loaded.nodes[artboard]).toMatchObject({ guides: [{ axis: 'y', at: 64 }], grids: [{ kind: 'columns', count: 12, gutter: 24, margin: 80 }] });
    const old = migrate(JSON.parse(serialize(emptyDoc())));
    validate(old);
    expect(Object.values(old.pages).some(item => 'guides' in item)).toBe(false);
  });
  it('rejects malformed guides and grids in ops and in files', async () => {
    const op = (name: string, args: unknown) => () => parseOperation(name, args, human);
    expect(op('setGuides', { id: 'p1', guides: [{ axis: 'z', at: 1 }] })).toThrow();
    expect(op('setGuides', { id: 'p1', guides: [{ axis: 'x', at: 1.5 }] })).toThrow();
    expect(op('setGrids', { id: 'n1', grids: [{ kind: 'columns', count: 0, gutter: 0, margin: 0 }] })).toThrow();
    expect(op('setGrids', { id: 'n1', grids: [{ kind: 'grid', size: 8, count: 2 }] })).toThrow();
    expect(op('setGrids', { id: 'n1', grids: [{ kind: 'columns', count: 2, gutter: 0, margin: 0 }] })).not.toThrow();
    const insert = (fields: object) => op('insertNodes', { parent: 'p1', nodes: [{ type: 'frame', name: 'Board', styles: [], ...fields }] });
    expect(insert({ guides: [] })).toThrow();
    expect(insert({ grids: [{ kind: 'grid', size: 0 }] })).toThrow();
    expect(badGuides([{ axis: 'x', at: 'a' }])).toBe(true);
    expect(badGuides([])).toBe(true);
    expect(badGuides([{ axis: 'y', at: 4 }])).toBe(false);
    expect(badGrids([{ kind: 'rows', count: 1, gutter: -1, margin: 0 }])).toBe(true);
    expect(badGrids([{ kind: 'grid', size: 8 }])).toBe(false);
    const { store, child } = await board();
    await expect(store.commit(human, 't3', { name: 'setGrids', args: { id: child, grids: [{ kind: 'grid', size: 8 }] } })).rejects.toThrow();
    const broken = JSON.parse(serialize(store.snapshot())) as Doc;
    (broken.nodes[child] as unknown as Record<string, unknown>).grids = [{ kind: 'grid' }];
    expect(() => validate(broken)).toThrow(/guides or grids/);
  });
  it('labels and undoes add, move and delete of a guide', async () => {
    const { store, artboard } = await board();
    const guides = (doc: Doc) => doc.nodes[artboard].guides;
    const steps: Guide[][] = [[{ axis: 'x', at: 10 }], [{ axis: 'x', at: 30 }], []];
    const labels: string[] = [], states: unknown[] = [guides(store.snapshot())];
    for (const [i, next] of steps.entries()) {
      const op = { name: 'setGuides' as const, args: { id: artboard, guides: next } };
      labels.push(label(op, store.snapshot()));
      await store.commit(human, `g${i}`, op);
      states.push(guides(store.snapshot()));
    }
    expect(labels).toEqual(['Added guide', 'Moved guide', 'Removed guide']);
    expect(states).toEqual([undefined, [{ axis: 'x', at: 10 }], [{ axis: 'x', at: 30 }], undefined]);
    for (let i = 2; i >= 0; i--) { await store.undo(); expect(guides(store.snapshot())).toEqual(states[i]); }
    await store.commit(human, 'g9', { name: 'setGrids', args: { id: artboard, grids: [{ kind: 'grid', size: 8 }] } });
    await store.commit(human, 'g10', { name: 'duplicateNodes', args: { ids: [artboard] } });
    const copy = Object.values(store.snapshot().nodes).find(node => node.id !== artboard && node.parent === store.snapshot().nodes[artboard].parent);
    expect(copy?.grids).toEqual([{ kind: 'grid', size: 8 }]);
  });
  it('duplicates a page and a board with their guides and grids', async () => {
    const { store, page, artboard } = await board();
    await store.commit(human, 'd1', { name: 'setGuides', args: { id: page, guides: [{ axis: 'x', at: -20 }] } });
    await store.commit(human, 'd2', { name: 'setGuides', args: { id: artboard, guides: [{ axis: 'y', at: 64 }] } });
    await store.commit(human, 'd3', { name: 'setGrids', args: { id: artboard, grids: [{ kind: 'columns', count: 2, gutter: 20, margin: 10 }] } });
    await store.commit(human, 'd4', { name: 'duplicatePage', args: { id: page } });
    const doc = store.snapshot(), copy = Object.values(doc.pages).find(item => item.id !== page)!;
    expect(copy.guides).toEqual([{ axis: 'x', at: -20 }]);
    expect(Object.values(doc.nodes).find(node => node.parent === copy.id)).toMatchObject({ guides: [{ axis: 'y', at: 64 }], grids: [{ kind: 'columns', count: 2, gutter: 20, margin: 10 }] });
    await store.commit(human, 'd5', { name: 'duplicateNodes', args: { ids: [artboard] } });
    expect(Object.values(store.snapshot().nodes).filter(node => node.parent === page && node.id !== artboard)[0]).toMatchObject({ guides: [{ axis: 'y', at: 64 }], grids: [{ kind: 'columns', count: 2, gutter: 20, margin: 10 }] });
    validate(store.snapshot());
  });
  it('keeps board guides, grids, note and lock when a write replaces the board', async () => {
    const { store, artboard } = await board();
    await store.commit(human, 'r1', { name: 'setGuides', args: { id: artboard, guides: [{ axis: 'y', at: 64 }] } });
    await store.commit(human, 'r2', { name: 'setGrids', args: { id: artboard, grids: [{ kind: 'grid', size: 8 }] } });
    await store.commit(human, 'r3', { name: 'setNote', args: { id: artboard, note: 'hand off' } });
    await store.commit(human, 'r5', { name: 'lockNodes', args: { ids: [artboard], locked: true } });
    await store.commit(human, 'r4', { name: 'replaceNodes', args: { target: artboard, nodes: [{ id: artboard, type: 'frame', name: 'Board', styles: [], children: [] }] } });
    expect(store.snapshot().nodes[artboard]).toMatchObject({ guides: [{ axis: 'y', at: 64 }], grids: [{ kind: 'grid', size: 8 }], note: 'hand off', locked: true });
  });
  it('lets Delete remove only when the canvas owns the key', () => {
    expect(deleteKey({ key: 'Delete' }, true)).toBe(true);
    expect(deleteKey({ key: 'Backspace' }, true)).toBe(true);
    expect(deleteKey({ key: 'Backspace' }, false)).toBe(false);
    expect(deleteKey({ key: 'a' }, true)).toBe(false);
  });
});
