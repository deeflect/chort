import { expect, test } from 'vitest';
import { serialize } from '../src/core/doc/file.ts';
import { emptyDoc, migrate } from '../src/core/doc/migrate.ts';
import type { Comment, Page } from '../src/shared/types.ts';

const page: Page = { id: 'p1', name: 'Empty page', order: 'a', background: '#fff' };
const author = { kind: 'human', id: 'local', name: 'You' } as const;
const thread: Comment = {
  id: 'c2', nodeId: page.id, offset: { x: -80, y: 42 }, status: 'resolved', resolvedBy: author,
  messages: [
    { author, text: 'Canvas pin', at: '2026-11-26', attachments: [{ name: 'Screenshot', url: `assets/${'a'.repeat(64)}.png` }] },
    { author: { kind: 'agent', id: 'codex', name: 'Codex' }, text: 'Fixed', at: '2026-11-27' },
  ],
};
const document = { ...emptyDoc(), nextId: 3, pages: { p1: page }, comments: { c2: thread } };

test('page threads are stored on the owning page and load from either on-disk form', () => {
  const disk = JSON.parse(serialize(document));
  expect(disk).toMatchObject({ nextId: 3, pages: { p1: { pageComments: { c2: thread } } } });
  expect(disk.nodes).toEqual({});
  expect(disk.comments).toEqual({});
  expect(migrate(disk)).toEqual(document);
  expect(migrate(document)).toEqual(document);
});

test('page threads keep node threads intact and reject duplicate IDs or mismatched anchors', () => {
  const node = { id: 'n3', type: 'frame', name: 'Board', parent: page.id, order: 'a', styles: [] } as const;
  const withNode = {
    ...document, nextId: 5, nodes: { n3: { ...node, styles: [] } },
    comments: { ...document.comments, c4: { ...thread, id: 'c4', nodeId: node.id } },
  };
  const disk = JSON.parse(serialize(withNode));
  expect(disk.comments).toEqual({ c4: withNode.comments.c4 });
  expect(migrate(disk)).toEqual(withNode);
  expect(() => migrate({ ...disk, comments: { c2: thread } })).toThrow('Invalid page comment c2');
  disk.pages.p1.pageComments.c2.nodeId = node.id;
  expect(() => migrate(disk)).toThrow('Invalid page comment c2');
});
