import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { createCode } from '../src/core/code/service.ts';
import { createServer, type AddressInfo } from 'node:net';

async function freeCodePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-areas-')));
  app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

it('stores framed areas with their viewport, keeps unknown thread fields and crops a thread screenshot to its area', async () => {
  const shots: { width: number; height: number; fullPage: boolean; clip?: unknown }[] = [];
  const service = createCode({
    files: app.files,
    state: app.state,
    template: join(process.cwd(), 'templates/code'),
    parents: ['http://127.0.0.1:4117'],
    runtime: {
      start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'test-bundle' }),
      status: () => ({ running: true, origin: 'http://127.0.0.1:49999', error: null, revision: 1 }),
      stop: async () => {}, forget: async () => {}, close: async () => {},
    } as never,
    reviewBoard: async (_url, view, _steps, format, _browser, _thumb, fullPage, _edge, opts) => {
      shots.push({ width: view.width, height: view.height, fullPage: !!fullPage, clip: opts?.clip });
      return { errors: [], findings: [], bytes: format ? Buffer.from('fake') : undefined, thumbnail: undefined, boardThumbnail: undefined };
    },
  });
  try {
    const { file } = await service.call('create', { name: 'Areas' }) as { file: string };
    await service.call('trust', { file });
    const manifest = JSON.parse(await readFile(join(root, file, 'chort.json'), 'utf8'));
    const boardId = manifest.boards[0].id as string, source = 'boards/welcome.board.tsx:4:5';
    const area = { x: 12, y: 30, width: 604, height: 168, page: { x: 40, y: 820 }, viewport: { width: 1440, height: 900 },
      inside: [{ source: 'boards/welcome.board.tsx:6:7', instanceHint: 0 }, { source: 'boards/welcome.board.tsx:6:7', instanceHint: 1 }] };
    const thread = await service.call('comment', { file, boardId, source, instanceHint: 0, offset: { x: 616, y: 30 }, area, text: 'Give these more room', stray: 'dropped' }) as { id: string };
    const pin = await service.call('comment', { file, boardId, source, text: 'Point' }) as { id: string };
    expect(await service.call('comments', { file })).toMatchObject([{ id: thread.id, area }, { id: pin.id }]);
    expect(JSON.stringify(await service.call('comments', { file }))).not.toContain('stray');

    // Bad frames never reach storage.
    for (const bad of [{ ...area, width: -1 }, { ...area, inside: Array(13).fill(area.inside[0]) }, { ...area, viewport: { width: 10, height: 10 } }])
      await expect(service.call('comment', { file, boardId, source, area: bad, text: 'x' })).rejects.toThrow();

    // Fields written by a newer build survive a rewrite by this one.
    const path = join(root, file, 'comments.json');
    const stored = JSON.parse(await readFile(path, 'utf8'));
    stored[0].future = { kept: true };
    stored[0].messages[0].author = 'Dee';
    await writeFile(path, JSON.stringify(stored));
    await service.call('reply', { file, id: thread.id, text: 'More context' });
    const rewritten = JSON.parse(await readFile(path, 'utf8'));
    expect(rewritten[0]).toMatchObject({ future: { kept: true }, messages: [{ author: 'Dee' }, { text: 'More context' }], area });

    expect(await service.call('selection', { file, threadId: thread.id })).toMatchObject({ threadId: thread.id, boardId, source, area });

    // The crop uses the framed viewport and document position, padded, and goes full page when the frame sits below the fold.
    await service.call('capture', { file, boardId, threadId: thread.id, width: 390 });
    expect(shots.at(-1)).toEqual({ width: 1440, height: 900, fullPage: true, clip: { x: 16, y: 796, width: 652, height: 216 } });
    await service.call('capture', { file, boardId, threadId: pin.id });
    expect(shots.at(-1)).toMatchObject({ width: manifest.boards[0].viewports[0].width, fullPage: false, clip: undefined });
    await expect(service.call('capture', { file, boardId, threadId: crypto.randomUUID() })).rejects.toThrow('Unknown comment thread');
  } finally {
    await service.close();
  }
});

it('refuses a thread crop on another board instead of capturing the wrong one', async () => {
  const service = createCode({
    files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: ['http://127.0.0.1:4117'],
    runtime: { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true, origin: null, error: null }), stop: async () => {}, forget: async () => {}, close: async () => {} } as never,
    reviewBoard: async () => { throw Error('should not capture'); },
  });
  try {
    const { file } = await service.call('create', { name: 'Two' }) as { file: string };
    await service.call('trust', { file });
    const path = join(root, file, 'chort.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    manifest.boards.push({ ...manifest.boards[0], id: 'other', name: 'Other' });
    await writeFile(path, JSON.stringify(manifest));
    const thread = await service.call('comment', { file, boardId: 'other', source: 'boards/welcome.board.tsx:4:5', text: 'Here' }) as { id: string };
    const scope = {file,boardId:manifest.boards[0].id};
    await expect(service.call('capture', { ...scope, threadId: thread.id })).rejects.toThrow('is on board "other"');
    await expect(service.call('selection', { ...scope, threadId: thread.id })).rejects.toThrow('another board');
    await expect(service.call('resolve', { ...scope, id:thread.id, note:'Wrong board' })).rejects.toThrow('another board');
    expect(await service.call('comments',{file})).toMatchObject([{id:thread.id,status:'open',messages:[{text:'Here'}]}]);
  } finally {
    await service.close();
  }
});
