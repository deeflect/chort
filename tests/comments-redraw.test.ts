import { expect, it } from 'vitest';
import { PNG } from 'pngjs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import type { NewNode, Operation } from '../src/shared/ops.ts';

it('keeps a human thread with the nearest surviving card across a board redraw and page move', async () => {
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const workspace = await mkdtemp(join(tmpdir(), 'chort-redraw-'));
  const app = await createApplication({ workspace, port });
  try {
    const { file } = await app.files.create('Review');
    const { store } = await app.open.get(file);
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const commit = (op: Operation) => store.commit(human, crypto.randomUUID(), op);
    const call = async (name: string, args: Record<string, unknown>, session = 'writer') => {
      const { text } = await app.registry.call(name, { fileId: file, ...args }, 'Codex', undefined, session);
      return JSON.parse(text.slice(text.indexOf('\n') + 1));
    };
    await commit({ name: 'addPage', args: { name: 'Shipping' } });
    const [review, shipping] = Object.keys(store.snapshot().pages);
    const frame = (name: string, x: number, y: number, children: NewNode[] = []): NewNode => ({
      type: 'frame', name, children,
      styles: [['position', 'absolute'], ['left', x + 'px'], ['top', y + 'px'], ['width', '240px'], ['height', '120px']],
    });
    const group: NewNode = {
      type: 'frame', name: 'Price', styles: [['padding', '9px 12px']],
      children: [{ type: 'text', name: 'Label', text: 'Old price', styles: [] }],
    };
    const [board, card, , label] = (await commit({ name: 'insertNodes', args: {
      parent: review, nodes: [frame('Review', 100, 50, [frame('Card', 40, 30, [group])])],
    } })).created;
    const [destination] = (await commit({ name: 'insertNodes', args: { parent: shipping, nodes: [frame('Shipping', 500, 350)] } })).created;
    const at = '2026-12-23T12:00:00Z';
    await commit({ name: 'addComment', args: {
      nodeId: label, offset: { x: 6, y: 7 }, region: { x: 2, y: 3, width: 24, height: 16 }, author: human, text: 'Align price', at,
    } });
    const [id] = Object.keys(store.snapshot().comments);
    await commit({ name: 'replyComment', args: { id, author: human, text: 'Check the cents too', at } });
    const { messages } = store.snapshot().comments[id];

    const result = await call('write_html', {
      targetNodeId: board, mode: 'replace',
      html: `<div id="${card}" style="position:absolute;left:40px;top:30px;width:240px;height:120px"><div>New price</div></div>`,
    });
    expect(result.notices).toContainEqual({ kind: 'commentsReanchored', comments: [{ id, nodeId: card }] });
    await call('move_nodes', { moves: [{ nodeId: card, parentId: destination }] });

    app.focus.set(file, shipping, 'fresh');
    expect(await call('get_basic_info', { pageId: shipping }, 'fresh')).toMatchObject({ openCommentCount: 1 });
    expect(await call('list_comment_threads', { pageId: review }, 'fresh')).toMatchObject({ total: 0 });
    expect(await call('list_comment_threads', { currentPageOnly: true }, 'fresh')).toMatchObject({
      total: 1, threads: [{ id, pageId: shipping, nodeId: card, messageCount: 2 }],
    });
    const region = { x: 14, y: 12, width: 24, height: 16 };
    const thread = await call('get_comment_thread', { commentThreadId: id }, 'fresh');
    expect(thread).toMatchObject({
      nodeId: card, board: { id: destination }, status: 'open', messages, offset: { x: 18, y: 16 }, region,
      screenshot: { tool: 'get_screenshot', args: { fileId: file, nodeId: card, region } },
    });
    const crop = await app.registry.call('get_screenshot', { ...thread.screenshot.args, format: 'png' }, 'Codex');
    expect(PNG.sync.read(Buffer.from(crop.images![0].data, 'base64'))).toMatchObject({ width: 24, height: 16 });
  } finally {
    await app.close();
    await rm(workspace, { recursive: true, force: true });
  }
});
