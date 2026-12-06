import { expect, it } from 'vitest';
import { manifestSchema, type Board } from '../src/shared/code.ts';
import { isCodePath } from '../src/shared/document-path.ts';
import { directEdit, flows, layout, sameAnchor, warmBoards, zoomAt, type Pick } from '../src/web/app/code/model.ts';
import { buildOutlineTree } from '../src/web/app/code/OutlineTree.tsx';

const board = (id: string, group?: string): Board => ({
  id,
  name: id,
  group,
  module: 'hero.tsx',
  export: 'Hero',
  viewports: [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ],
});
it('routes only Code bundles and lays out one switchable frame per board in its flow', () => {
  expect(['X.chort', 'F/X.chort-code', 'X.aiui'].map(isCodePath)).toEqual([false, true, false]);
  const boards = [board('a', 'Shop'), board('b', 'Shop'), board('c')];
  expect([...flows(boards)].map(([name, bs]) => [name, bs.length])).toEqual([
    ['Shop', 2],
    ['Boards', 1],
  ]);
  const rows = layout(boards, { a: '390' }, 0.5);
  expect(rows).toHaveLength(3);
  const tall = {
    ...boards[0],
    viewports: [
      { width: 390, height: 640 },
      { width: 390, height: 844 },
    ],
  };
  expect(layout([tall], { a: '390×640' }, 1)[0].size.height).toBe(640);
  expect(layout([tall], { a: '390×844' }, 1)[0].size.height).toBe(844);
  expect(rows[0]).toMatchObject({ width: 195, height: 422, size: { width: 390, height: 844 } });
  expect(warmBoards(rows, { scale: 0.5, x: 0, y: 0 }, 800, 360, 'c')).toEqual(['c', 'a']);
  expect(warmBoards(rows, { scale: 0.3, x: 0, y: 0 }, 800, 360, null)).toEqual([]);
  expect(zoomAt({ x: 10, y: 10, scale: 1 }, 50, 50, 0.5)).toEqual({ x: 30, y: 30, scale: 0.5 });
});
it('opens guarded literal editing or a composer on the same repeated source instance', () => {
  const pick: Pick = {
    boardId: 'b',
    source: 'Hero.tsx:2:3',
    instanceHint: 2,
    rect: { x: 2, y: 1, width: 3, height: 4 },
    tokens: {},
    styles: {},
  };
  expect(directEdit(pick, { editable: true, text: 'Hi', hash: 'abc' })).toEqual({ kind: 'text', text: 'Hi', hash: 'abc', pick });
  expect(directEdit(pick, { editable: false, text: 'Hi' })).toEqual({ kind: 'comment', pick });
  expect(sameAnchor(pick, { ...pick, instanceHint: 1 })).toBe(false);
});

it('builds component-first outline trees, supports full-height board overrides, and validates system elements', () => {
  const tree = buildOutlineTree([
    { source: 'boards/overview.board.tsx:10:5', tag: 'div', label: 'div', depth: 0, instanceHint: 0 },
    { source: 'ui/Button.tsx:18:5', tag: 'button', label: 'Lock forecast', depth: 1, instanceHint: 0 },
    { source: 'ui/Button.tsx:19:7', tag: 'span', label: 'Lock forecast', depth: 2, instanceHint: 0 },
  ]);
  expect(tree).toHaveLength(1);
  expect(tree[0].children[0]).toMatchObject({ isComponent: true, label: 'Button' });
  expect(tree[0].children[0].children[0]).toMatchObject({ isComponent: false, label: 'Lock forecast' });

  const expanded = layout([board('a', 'Runway')], {}, 1, { a: 2200 });
  expect(expanded[0].size.height).toBe(2200);

  const ok = manifestSchema.parse({
    version: 1,
    boards: [board('overview', 'Runway')],
    system: { elements: [{ id: 'button', name: 'Button', module: 'system/elements.tsx', export: 'ButtonElement', source: 'ui/Button.tsx' }] },
  });
  expect(ok.system?.elements).toHaveLength(1);
  expect(() =>
    manifestSchema.parse({
      version: 1,
      boards: [board('overview', 'Runway')],
      system: {
        elements: [
          { id: 'dup', name: 'A', module: 'system/elements.tsx', export: 'A' },
          { id: 'dup', name: 'B', module: 'system/elements.tsx', export: 'B' },
        ],
      },
    }),
  ).toThrow(/Duplicate system element ID/);
});
