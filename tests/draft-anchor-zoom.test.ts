import { expect, it } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { resolveDraftAnchor, snapshotDraft } from '../src/web/app/editor/draftAnchor.ts';

it('keeps the draft pin and region at the same client pixels after a redraw at 800% zoom', () => {
  const doc = emptyDoc();
  doc.pages.p1 = { id: 'p1', name: 'Page', order: 'a', background: '#fff' };
  doc.nodes.n1 = { id: 'n1', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] };
  doc.nodes.n2 = { id: 'n2', type: 'frame', name: 'Card', parent: 'n1', order: 'a', styles: [] };
  const board = { left: 100, top: 80 }, card = { left: 360, top: 340 };
  const zoom = 8;
  const snap = snapshotDraft(doc, 'p1', 'n2', id => id === 'n2' ? card : board, zoom)!;
  delete doc.nodes.n2;
  const moved = resolveDraftAnchor(snap, doc, { x: 20, y: 5 }, { x: 4, y: 5, width: 16, height: 12 })!;
  expect(moved.nodeId).toBe('n1');
  expect(board.left + moved.offset.x * zoom).toBe(card.left + 20 * zoom);
  expect(board.top + moved.offset.y * zoom).toBe(card.top + 5 * zoom);
  expect(moved.region).toEqual({ x: 36.5, y: 37.5, width: 16, height: 12 });
});
