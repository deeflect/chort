import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { bind, read, write } from '../src/web/inspect/model.ts';
import type { Doc, Patch } from '../src/shared/types.ts';
import { imageSize } from './image-size.ts';

async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}

async function run() {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-e2e-'));
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  let ws: WebSocket | undefined;
  try {
    app = await createApplication({ workspace, port: await freePort() });
    const base = `http://127.0.0.1:${app.port}`;
    const api = async <T>(name: string, args: unknown): Promise<T> => {
      const response = await fetch(`${base}/api/${name}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
      if (response.status !== 200) throw Error(`${name}: ${await response.text()}`);
      return response.json() as Promise<T>;
    };
    const mcpRaw = async (client: 'codex' | 'claude-code', name: string, args: Record<string, unknown> = {}) => {
      const response = await fetch(`${base}/mcp/${client}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      assert.equal(response.status, 200);
      const raw = await response.text();
      const line = raw.startsWith('event:') ? raw.split('\n').find(part => part.startsWith('data:'))?.slice(5).trim() : raw;
      const result = JSON.parse(line ?? '{}') as { result?: { isError?: boolean; content: { type: string; text?: string }[] } };
      return result.result;
    };
    const mcp = async (client: 'codex' | 'claude-code', name: string, args: Record<string, unknown> = {}) => {
      const result = await mcpRaw(client, name, args);
      assert.ok(result && !result.isError, `${name}: ${JSON.stringify(result)}`);
      return result.content;
    };
    const parseTool = (content: { type: string; text?: string }[]) => JSON.parse(content[0].text!.split('\n').slice(1).join('\n')) as Record<string, any>;
    const messages: Record<string, any>[] = [];
    const mirrors = new Map<string, Doc>();
    const applyPatch = (doc: Doc, patch: Patch): Doc => {
      if (!patch.path.length) return structuredClone(patch.value as Doc);
      let target: any = doc;
      for (const segment of patch.path.slice(0, -1)) target = target[segment];
      const key = patch.path.at(-1)!;
      if (patch.op === 'remove') delete target[key]; else target[key] = structuredClone(patch.value);
      return doc;
    };
    ws = new WebSocket(`${base.replace('http', 'ws')}/ws`);
    ws.addEventListener('message', event => {
      const message = JSON.parse(String(event.data)) as Record<string, any>;
      if (message.type === 'snapshot') mirrors.set(message.file, message.doc as Doc);
      if (message.type === 'commit' && mirrors.has(message.file)) {
        let doc = mirrors.get(message.file)!;
        for (const patch of message.patches as Patch[]) doc = applyPatch(doc, patch);
        mirrors.set(message.file, doc);
      }
      messages.push(message);
    });
    await new Promise<void>((resolve, reject) => { ws!.addEventListener('open', () => resolve(), { once: true }); ws!.addEventListener('error', reject, { once: true }); });
    const wait = async (match: (message: Record<string, any>) => boolean) => {
      for (let i = 0; i < 1000; i++) {
        const at = messages.findIndex(match);
        if (at >= 0) return messages.splice(at, 1)[0];
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw Error('Socket message timeout');
    };
    const send = (message: Record<string, unknown>) => ws!.send(JSON.stringify(message));
    const op = async (file: string, name: string, args: Record<string, unknown>) => {
      const id = crypto.randomUUID(); send({ type: 'op', id, file, name, args });
      const result = await wait(message => message.type === 'result' && message.id === id);
      assert.equal(result.ok, true, `${name}: ${result.error}`);
      return result.created as string[];
    };

    const file = (await api<{ file: string }>('files.create', { name: 'Manual' })).file;
    send({ type: 'watch', file });
    const first = await wait(message => message.type === 'snapshot' && message.file === file);
    const page = Object.keys(first.doc.pages)[0];
    const [board] = await op(file, 'insertNodes', { parent: page, nodes: [{ type: 'frame', name: 'Hand board', styles: [['width', '320px'], ['height', '200px']], children: [{ type: 'frame', name: 'Box', styles: [['width', '100px'], ['height', '50px']] }, { type: 'text', name: 'Label', text: 'Hand made', styles: [] }] }] });
    assert.ok(board);
    const entry = await app.open.get(file);
    assert.deepEqual(mirrors.get(file), entry.store.snapshot());
    const text = Object.values(entry.store.snapshot().nodes).find(node => node.name === 'Label')!.id;
    const [comment] = await op(file, 'addComment', { nodeId: text, offset: { x: 3, y: 4 }, text: 'Check this' });
    assert.equal(comment, undefined);
    const commentId = Object.keys(entry.store.snapshot().comments)[0];
    await op(file, 'replyComment', { id: commentId, text: 'Looks right' });
    await op(file, 'setCommentStatus', { id: commentId, status: 'resolved' });
    assert.deepEqual(mirrors.get(file), entry.store.snapshot());
    send({ type: 'undo', file }); await wait(message => message.type === 'commit' && message.file === file && message.label.startsWith('Undo'));
    send({ type: 'redo', file }); await wait(message => message.type === 'commit' && message.file === file && message.label.startsWith('Redo'));
    const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lXcAAAAASUVORK5CYII=', 'base64');
    const upload = await fetch(`${base}/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: image });
    assert.equal(upload.status, 200);
    const asset = await upload.json() as { url: string };
    await op(file, 'insertNodes', { parent: board, nodes: [{ type: 'image', name: 'Pasted image', styles: [['width', '1px'], ['height', '1px']], src: asset.url }] });
    assert.deepEqual(mirrors.get(file), entry.store.snapshot());
    const humanRows = await api<any[]>('history.list', { file });
    assert.ok(humanRows.some(row => row.actor.kind === 'human' && row.summary && row.nodeCount > 0 && Date.parse(row.startedAt) <= Date.parse(row.endedAt)));
    assert.equal(humanRows[0].current, true);
    assert.equal((await api<any[]>('agents.list', {})).length, 0);
    const exported = await fetch(`${base}/api/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file, nodeId: board, format: 'png' }) });
    assert.equal(exported.status, 200); assert.ok((await exported.arrayBuffer()).byteLength > 100);

    const agentFile = (await api<{ file: string }>('files.create', { name: 'Agents' })).file;
    assert.equal((await api<any[]>('agents.list', {})).length, 0);
    send({ type: 'watch', file: agentFile });
    await wait(message => message.type === 'snapshot' && message.file === agentFile);
    const created = parseTool(await mcp('codex', 'create_artboard', { fileId: agentFile, styles: { width: '800px', height: '600px' }, name: 'Agent board' }));
    const agentBoard = created.created[0].id as string;
    assert.deepEqual(mirrors.get(agentFile), (await app.open.get(agentFile)).store.snapshot());
    const written = parseTool(await mcp('codex', 'write_html', { fileId: agentFile, targetNodeId: agentBoard, mode: 'insert-children', html: '<div style="display:flex"><span>Recipe cards</span></div>' }));
    assert.ok(written.created.length);
    const drawing = messages.find(message => message.type === 'turn' && message.file === agentFile && message.turn?.state === 'running' && message.turn?.status === 'drawing' && message.turn?.targets.includes(agentBoard));
    assert.ok(drawing, 'agent drawing turn was visible before its commit');
    assert.ok(drawing.turn.artboards.includes(agentBoard));
    assert.deepEqual(mirrors.get(agentFile), (await app.open.get(agentFile)).store.snapshot());
    const thumbPath = await app.thumbs.create(agentFile, agentBoard);
    assert.ok(thumbPath);
    const thumbList = await api<{ file: string; thumb: string | null }[]>('files.list', {});
    assert.ok(thumbList.find(item => item.file === agentFile)?.thumb);
    const thumb = await fetch(`${base}/api/thumb?file=${encodeURIComponent(agentFile)}`);
    assert.equal(thumb.status, 200);
    assert.ok((await thumb.arrayBuffer()).byteLength > 100);
    assert.deepEqual(await imageSize(await readFile(thumbPath!), 'image/webp'), [480, 300]);
    assert.equal((await mcp('claude-code', 'get_screenshot', { fileId: agentFile, nodeId: agentBoard }))[1].type, 'image');
    const agentEntry = await app.open.get(agentFile);
    const [svgId] = await op(agentFile, 'insertNodes', { parent: agentBoard, nodes: [{ type: 'svg', name: 'Untrusted SVG', styles: [], svg: '<svg viewBox="0 0 10 10" onload="alert(1)"><defs><linearGradient id="fade"><stop offset="0" stop-color="red"/></linearGradient><mask id="clip"><rect width="10" height="10" fill="white"/></mask></defs><rect width="10" height="10" fill="url(#fade)"/><foreignObject><script>alert(2)</script></foreignObject></svg>' }] });
    const safeJsx = (await mcp('codex', 'get_jsx', { fileId: agentFile, nodeId: svgId }))[0].text!;
    assert.ok(safeJsx.includes('linearGradient') && safeJsx.includes('mask'));
    assert.ok(!/onload|<script|foreignObject/i.test(safeJsx));
    const boardNode = agentEntry.store.snapshot().nodes[agentBoard];
    await op(agentFile, 'setStyles', write('width', '420px', [boardNode]));
    assert.equal(read('width', [agentEntry.store.snapshot().nodes[agentBoard]]).value, '420px');
    await op(agentFile, 'setTokens', { set: { '--card-color': '#f00' } });
    await op(agentFile, 'setStyles', bind('fill', '--card-color', [agentEntry.store.snapshot().nodes[agentBoard]]));
    const agentInfo = parseTool(await mcp('claude-code', 'get_node_info', { fileId: agentFile, nodeId: agentBoard }));
    assert.ok(agentInfo.node.styles.some(([name, value]: [string, string]) => name === 'width' && value === '420px'));
    assert.ok(agentInfo.node.styles.some(([name, value]: [string, string]) => name === 'background-color' && value === 'var(--card-color)'));
    assert.equal(parseTool(await mcp('claude-code', 'get_tokens', { fileId: agentFile })).some((token: { name: string; value: string }) => token.name === '--card-color' && token.value === '#f00'), true);
    assert.deepEqual(mirrors.get(agentFile), agentEntry.store.snapshot());
    const childId = parseTool(await mcp('codex', 'get_children', { fileId: agentFile, nodeId: written.created[0].id }))[0].id as string; // write_html echoes only top-level and named nodes
    await op(agentFile, 'addComment', { nodeId: childId, offset: { x: 1, y: 1 }, text: 'Agent follow-up' });
    const agentComment = Object.keys(agentEntry.store.snapshot().comments)[0];
    await mcp('codex', 'set_comment_thread_status', { fileId: agentFile, commentThreadId: agentComment, status: 'resolved' });
    assert.equal(agentEntry.store.snapshot().comments[agentComment].resolvedBy?.id, 'codex');
    const forbiddenReply = await mcpRaw('codex', 'reply_to_comment', { file: agentFile, commentId: agentComment, text: 'No' });
    assert.ok(!forbiddenReply || forbiddenReply.isError);
    const rows = parseTool(await mcp('codex', 'list_checkpoints', { fileId: agentFile })) as unknown as { id: string; actor: { kind: string; id: string }; summary: string; nodeCount: number; startedAt: string; endedAt: string; current: boolean }[];
    assert.ok(rows.length);
    assert.ok(rows.some(row => row.actor.kind === 'agent' && row.actor.id === 'codex' && row.summary && row.nodeCount > 0 && Date.parse(row.startedAt) <= Date.parse(row.endedAt)));
    assert.ok(rows.some(row => row.actor.kind === 'human'));
    assert.equal(rows[0].current, true);
    const beforeRestore = agentEntry.store.snapshot();
    const expectedRestore = await agentEntry.history.after(rows.at(-1)!.id, beforeRestore);
    await mcp('codex', 'restore_checkpoint', { fileId: agentFile, turnId: rows.at(-1)!.id });
    const semantic = (doc: Doc) => ({ ...doc, nextId: 0 });
    assert.deepEqual(semantic(agentEntry.store.snapshot()), semantic(expectedRestore));
    // ⌘Z only undoes the person: their comment is under the agent's resolve of it, so undo is refused and nothing changes.
    const restored = agentEntry.store.snapshot();
    send({ type: 'undo', file: agentFile });
    await wait(message => message.type === 'result' && message.id === 'undo' && message.ok === false);
    assert.deepEqual(agentEntry.store.snapshot(), restored);
    assert.deepEqual(mirrors.get(agentFile), agentEntry.store.snapshot());
    const artifact = parseTool(await mcp('codex', 'export', { fileId: agentFile, nodes: { [agentBoard]: [{ format: 'pdf', scale: '1x' }] } }));
    assert.ok((await readFile(artifact[0].path as string)).subarray(0, 4).toString() === '%PDF');
    await agentEntry.disk.flush();
    const beforeStop = await readFile(join(workspace, agentFile, 'doc.json'));
    let entered!: () => void;
    const requested = new Promise<void>(resolve => { entered = resolve; });
    let release!: () => void;
    const blocked = new Promise<void>(resolve => { release = resolve; });
    const stage = app.workers.get(agentFile)!;
    const normalize = stage.normalize;
    stage.normalize = async (...args) => { entered(); await blocked; return normalize(...args); };
    try {
      const pending = mcpRaw('codex', 'write_html', { fileId: agentFile, targetNodeId: agentBoard, mode: 'insert-children', html: '<div>Cancelled write</div>' });
      await Promise.race([requested, new Promise((_, reject) => setTimeout(() => reject(Error('HTML normalization did not start')), 10000))]);
      send({ type: 'stop', file: agentFile, actorId: 'codex' });
      await wait(message => message.type === 'turn' && message.file === agentFile && message.turn?.actor?.id === 'codex' && message.turn?.ended?.by === 'stopped');
      release();
      const cancelled = await pending;
      assert.ok(cancelled?.isError, 'stopped write must fail');
      assert.match(cancelled.content[0].text ?? '', /Stop|Abort|cancel/i);
      await agentEntry.disk.flush();
      assert.deepEqual(await readFile(join(workspace, agentFile, 'doc.json')), beforeStop);
      assert.deepEqual(mirrors.get(agentFile), agentEntry.store.snapshot());
      const readAfterStop = await mcpRaw('codex', 'get_basic_info', { fileId: agentFile });
      assert.ok(readAfterStop && !readAfterStop.isError, 'reads should continue after Stop');
      const held = await mcpRaw('codex', 'rename_nodes', { fileId: agentFile, updates: [{ nodeId: agentBoard, name: 'Blocked' }] });
      assert.ok(held?.isError);
      assert.match(held.content[0].text ?? '', /stopped/i);
    } finally {
      release(); stage.normalize = normalize;
    }
    const renamed = await api<{ file: string }>('files.rename', { file: agentFile, name: 'Renamed' });
    const copy = await api<{ file: string }>('files.duplicate', { file: renamed.file });
    assert.ok(copy.file.includes('copy'));
    const archived = await api<{ file: string }>('files.archive', { file: renamed.file, archived: true });
    assert.ok(archived.file.startsWith('archive/'));
    const agents = await api<any[]>('agents.list', {});
    assert.ok(agents.some(agent => agent.id === 'codex') && agents.some(agent => agent.id === 'claude-code'));
    ws.close(); ws = undefined;
    await app.close(); app = undefined;
    app = await createApplication({ workspace, port: await freePort() });
    assert.ok((await app.files.list()).some(item => item.file === archived.file));
    assert.ok(app.agents.list().some(agent => agent.id === 'codex'));
    const reopened = await app.open.get(archived.file);
    assert.ok(reopened.history.list().length);
    const beforeTurn = await reopened.history.before(reopened.history.list()[0].id);
    const restartedSocket = new WebSocket(`ws://127.0.0.1:${app.port}/ws`);
    await new Promise<void>((resolve, reject) => { restartedSocket.addEventListener('open', () => resolve(), { once: true }); restartedSocket.addEventListener('error', reject, { once: true }); });
    try {
      restartedSocket.send(JSON.stringify({ type: 'undoTurn', file: archived.file }));
      for (let i = 0; i < 1000 && JSON.stringify(semantic(reopened.store.snapshot())) !== JSON.stringify(semantic(beforeTurn)); i++) await new Promise(resolve => setTimeout(resolve, 10));
      assert.deepEqual(semantic(reopened.store.snapshot()), semantic(beforeTurn));
    } finally { restartedSocket.close(); }
    console.log('chort end-to-end: manual editor, image upload, MCP transport, two agents, history, export, move and restart passed');
  } finally {
    ws?.close();
    await app?.close();
    await rm(workspace, { recursive: true, force: true });
  }
}

async function runPaperFlow() {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-paper-e2e-'));
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  let socket: WebSocket | undefined;
  try {
    app = await createApplication({ workspace, port: await freePort() });
    const base = `http://127.0.0.1:${app.port}`;
    const call = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(`${base}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
      assert.equal(response.status, 200, `${name} transport`);
      const raw = await response.text();
      const line = raw.startsWith('event:') ? raw.split('\n').find(part => part.startsWith('data:'))?.slice(5).trim() : raw;
      const result = JSON.parse(line ?? '{}') as { result?: { isError?: boolean; content: { text?: string }[] } };
      assert.ok(result.result && !result.result.isError, `${name}: ${JSON.stringify(result)}`);
      const text = result.result.content[0].text ?? '';
      return JSON.parse(text.split('\n').slice(1).join('\n')) as Record<string, any>;
    };
    const seed = await call('manage_resources', { action: 'create_file', name: 'Paper Flow' });
    const opened = await call('open_file', { fileId: seed.file });
    const firstPage = opened.pages[0].id as string;
    const folder = await call('manage_resources', { action: 'create_folder', name: 'Designs' });
    const moved = await call('manage_resources', { action: 'move', resourceIds: [seed.file], parentId: folder.id });
    const file = moved.moved[0] as string;
    assert.equal(file, 'Designs/Paper Flow.chort');
    assert.ok((await call('list_resources', { parentId: folder.id })).items.some((item: { id: string }) => item.id === file));
    const secondPage = (await call('create_page', { fileId: file, name: 'Components', icon: 'design' })).pageId as string;
    await call('update_pages', { fileId: file, updates: [{ pageId: secondPage, name: 'UI', icon: 'paper' }] });
    await call('arrange_pages', { fileId: file, order: [secondPage, firstPage, { type: 'divider' }] });
    const info = await call('get_basic_info', { fileId: file });
    assert.deepEqual(info.pages.map((page: { id: string }) => page.id), [secondPage, firstPage]);
    assert.equal(info.dividers.length, 1);
    const boardA = (await call('create_artboard', { fileId: file, pageId: secondPage, name: 'Alpha', styles: { width: '200px', height: '100px', backgroundColor: 'red', left: '0px', top: '0px' } })).created[0].id as string;
    const boardB = (await call('create_artboard', { fileId: file, pageId: secondPage, name: 'Beta', styles: { width: '200px', height: '100px', backgroundColor: 'blue', left: '250px', top: '0px' } })).created[0].id as string;
    assert.ok((await call('write_html', { fileId: file, targetNodeId: boardA, mode: 'insert-children', html: '<div style="padding:8px">Paper flow</div>' })).created.length);
    socket = new WebSocket(`${base.replace('http', 'ws')}/ws`);
    await new Promise<void>((resolve, reject) => { socket!.addEventListener('open', () => resolve(), { once: true }); socket!.addEventListener('error', reject, { once: true }); });
    socket.send(JSON.stringify({ type: 'watch', file }));
    await new Promise<void>((resolve, reject) => { const timer = setTimeout(() => reject(Error('Selection watch timeout')), 10000); socket!.addEventListener('message', event => { const message = JSON.parse(String(event.data)); if (message.type === 'snapshot' && message.file === file) { clearTimeout(timer); resolve(); } }); });
    socket.send(JSON.stringify({ type: 'select', file, ids: [boardA] }));
    let selected: Record<string, any>[] = [];
    for (let attempt = 0; attempt < 20; attempt++) { selected = await call('get_selection', { fileId: file }) as unknown as Record<string, any>[]; if (selected[0]?.id === boardA) break; await new Promise(resolve => setTimeout(resolve, 10)); }
    assert.equal(selected[0]?.id, boardA);
    const pdf = await call('export', { fileId: file, combinedPdf: [boardB, boardA] });
    assert.deepEqual(pdf.nodeIds, [boardA, boardB]);
    assert.equal(pdf.pages, 2);
    const bytes = await readFile(pdf.path as string);
    assert.equal(bytes.subarray(0, 4).toString(), '%PDF');
    assert.equal((bytes.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length, 2);
    await call('finish_working_on_nodes', { fileId: file });
    console.log('Paper-only MCP flow: folders, pages, selection and combined PDF passed');
  } finally { socket?.close(); await app?.close(); await rm(workspace, { recursive: true, force: true }); }
}

await run();
await runPaperFlow();
await runPaperFlow();
