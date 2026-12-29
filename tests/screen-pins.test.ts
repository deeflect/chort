import { expect, test } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { createStore } from '../src/core/doc/store.ts';
import { planScreenSync } from '../src/core/screens.ts';
import type { Actor, CommentRegion } from '../src/shared/types.ts';

const actor: Actor = { kind: 'human', id: 'local', name: 'You' };
const screen = { key: 'ios', name: 'Home', src: 'assets/' + '1'.repeat(64) + '.png', width: 590, height: 1278 };
const corrected = { ...screen, width: 393, height: 852 };

function fixture() {
  const doc = emptyDoc();
  const edit = (name: string, args: unknown) => applyOperation(doc, parseOperation(name, args, actor));
  edit('addPage', { name: 'Page 1' });
  const plan = planScreenSync(doc, [screen, { ...screen, key: 'other' }], { actor });
  applyOperation(doc, { name: 'batch', args: { operations: plan.operations } });
  const board = plan.boards[0].id;
  const image = Object.values(doc.nodes).find(n => n.parent === board)!.id;
  const pin = (nodeId: string, region?: CommentRegion) => {
    const offset = region ? { x: region.x + region.width, y: region.y } : { x: 540, y: 1200 };
    edit('addComment', { nodeId, offset, region, text: 'Move button' });
    return Object.keys(doc.comments).at(-1)!;
  };
  const point = pin(image);
  const region = { x: 520, y: 1180, width: 40, height: 40 };
  const area = pin(board, region);
  const resolved = pin(image, region);
  edit('setCommentStatus', { id: resolved, status: 'resolved' });
  pin(plan.pageId);
  pin(plan.boards[1].id);
  return { doc, edit, board, image, point, area, resolved };
}

test('a scale correction keeps screen pins and crops on the same pixels through undo and redo', async () => {
  const { doc, point, area, resolved } = fixture();
  const store = createStore({ file: 'pins.chort', doc });
  const plan = () => planScreenSync(store.snapshot(), [corrected], { actor });
  const before = store.snapshot();
  const { operations } = plan();
  expect(operations.map(op => op.name)).toEqual(['setStyles']);
  await store.commit(actor, 'resize', operations[0]);
  const after = store.snapshot();
  const x = (value: number) => expect.closeTo(value * 393 / 590, 8);
  const y = (value: number) => expect.closeTo(value * 852 / 1278, 8);
  const crop = {
    offset: { x: x(560), y: y(1180) },
    region: { x: x(520), y: y(1180), width: x(40), height: y(40) },
  };
  expect(after.comments).toEqual({
    ...before.comments,
    [point]: { ...before.comments[point], offset: { x: x(540), y: y(1200) } },
    [area]: { ...before.comments[area], ...crop },
    [resolved]: { ...before.comments[resolved], ...crop },
  });
  expect(plan().operations).toEqual([]);
  await store.undo();
  expect(store.snapshot()).toEqual(before);
  await store.redo();
  expect(store.snapshot()).toEqual(after);
});

test.each(['asset', 'unknown size', 'zero size', 'board padding', 'image fit', 'extra child'])(
  'leaves pins alone for a different asset or custom layout (%s)', change => {
    const { doc, edit, board, image } = fixture();
    const before = structuredClone(doc.comments);
    if (change === 'unknown size') edit('setStyles', { ids: [board], set: [['width', 'auto']] });
    if (change === 'zero size') edit('setStyles', { ids: [board], set: [['height', '0px']] });
    if (change === 'board padding') edit('setStyles', { ids: [board], set: [['padding', '8px']] });
    if (change === 'image fit') edit('setStyles', { ids: [image], set: [['object-fit', 'contain']] });
    if (change === 'extra child') edit('insertNodes', { parent: board, nodes: [{ type: 'frame', name: 'Overlay', styles: [] }] });
    const next = change === 'asset' ? { ...corrected, src: 'assets/' + '2'.repeat(64) + '.png' } : corrected;
    const { operations } = planScreenSync(doc, [next], { actor });
    applyOperation(doc, { name: 'batch', args: { operations } });
    expect(doc.comments).toEqual(before);
  },
);
