import { afterEach, describe, expect, it } from 'vitest';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WebSocket } from 'ws';
import { createApplication } from '../src/core/main.ts';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createFocus } from '../src/core/focus.ts';
import { createTurns } from '../src/core/turns.ts';
import { createAgents } from '../src/core/agents.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createAssets } from '../src/core/assets.ts';
import { createExporter } from '../src/core/export.ts';
import { createMcp } from '../src/core/mcp.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

async function rpc(url: string, method: string, params: object, headers: Record<string, string> = {}) {
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'MCP-Protocol-Version': '2025-11-25',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const raw = await response.text();
  const msg = JSON.parse(raw.split('\n').find(s => s.startsWith('data:'))?.slice(5) ?? raw);
  if (msg.error || msg.result?.isError) throw Error(msg.error?.message ?? msg.result.content[0].text);
  return msg.result;
}

function connectWs(port: number) {
  return new Promise<{ ws: WebSocket; messages: Record<string, unknown>[]; close: () => Promise<void> }>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { Origin: `http://127.0.0.1:${port}` } });
    const messages: Record<string, unknown>[] = [];
    ws.on('message', bytes => messages.push(JSON.parse(bytes.toString())));
    ws.once('open', () => resolve({
      ws,
      messages,
      close: () => new Promise<void>(done => { ws.once('close', () => done()); ws.close(); }),
    }));
    ws.once('error', reject);
  });
}

describe('MCP Code opened events and live activity', () => {
  const cleanups: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  it('emits opened on successful creation and project ops via unified and dedicated Code MCP without promoting preview or auto-executing', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-mcp-open-')));
    const port = await freePort();
    const app = await createApplication({ workspace: root, dev: false, port });
    cleanups.push(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

    const fileId = (await app.files.create('Pier')).file;
    const { store } = await app.open.get(fileId);
    await store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), {
      name: 'insertNodes',
      args: {
        parent: Object.keys(store.snapshot().pages)[0],
        nodes: [{ type: 'frame', name: 'Ticket', styles: [['width', '360px'], ['height', '443px']], children: [{ type: 'text', styles: [], text: 'Ticket', name: 'Label' }] }],
      },
    });
    const nodeId = Object.values(store.snapshot().nodes).find(n => n.name === 'Ticket' && n.type === 'frame')!.id;

    const ws = await connectWs(port);
    cleanups.push(ws.close);
    const openedEvents: { file: string; by: string }[] = [];
    app.events.on('opened', ev => openedEvents.push(ev));

    const unifiedUrl = `http://127.0.0.1:${port}/mcp/codex`;
    const codeUrl = `http://127.0.0.1:${port}/mcp/claude-code?profile=code`;

    // 1. Preflight preview must NOT open any tab, persist state.opened, or leave activity.
    const planRes = await rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'preview', fileId, nodeId } });
    const plan = JSON.parse(planRes.content[0].text);
    expect(openedEvents).toEqual([]);
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);

    // 2. Failed create (stale expect) must NOT emit opened or leave activity.
    await expect(rpc(unifiedUrl, 'tools/call', {
      name: 'code_project',
      arguments: { action: 'create', fileId, nodeId, expect: '0'.repeat(64) },
    })).rejects.toThrow(/out of date/i);
    expect(openedEvents).toEqual([]);
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);

    // 3. Successful create emits opened (event + WS + state.opened), leaves project untrusted, and leaves no ghost turn.
    const createdRes = await rpc(unifiedUrl, 'tools/call', {
      name: 'code_project',
      arguments: { action: 'create', fileId, nodeId, expect: plan.id },
    });
    const created = JSON.parse(createdRes.content[0].text);
    expect(openedEvents).toEqual([{ file: created.file, by: 'Codex' }]);
    expect(app.state.get().opened[created.file]).toBeTruthy();
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(ws.messages.some(m => m.type === 'opened' && m.file === created.file && m.by === 'Codex')).toBe(true);

    // 4. Repeat preview (existing project found) must NOT emit opened.
    openedEvents.length = 0;
    const repeatRes = await rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'preview', fileId, nodeId } });
    expect(JSON.parse(repeatRes.content[0].text).existing).toHaveLength(1);
    expect(openedEvents).toEqual([]);

    // 5. Workspace-wide listing (no fileId / file) must NOT emit opened.
    await rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'boards' } });
    await rpc(codeUrl, 'tools/call', { name: 'list_boards', arguments: {} });
    expect(openedEvents).toEqual([]);

    // 6. Failed project ops (untrusted check, unknown board) must NOT emit opened or leave ghost turns.
    await expect(rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'check', fileId: created.file, boardId: created.boardId } })).rejects.toThrow(/trust/i);
    await expect(rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'boards', fileId: created.file, boardId: 'absent' } })).rejects.toThrow(/Unknown board/);
    await expect(rpc(codeUrl, 'tools/call', { name: 'check_board', arguments: { file: created.file, boardId: created.boardId } })).rejects.toThrow(/trust/i);
    expect(openedEvents).toEqual([]);
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);

    // 7. Successful project ops emit opened and stay untrusted (never auto-executes).
    const boardsRes = await rpc(unifiedUrl, 'tools/call', { name: 'code_project', arguments: { action: 'boards', fileId: created.file } });
    expect(JSON.parse(boardsRes.content[0].text).trusted).toBe(false);
    expect(openedEvents).toEqual([{ file: created.file, by: 'Codex' }]);
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);

    // 8. Dedicated Code MCP (?profile=code) also emits opened and settles cleanly.
    openedEvents.length = 0;
    const codeBoardsRes = await rpc(codeUrl, 'tools/call', { name: 'list_boards', arguments: { file: created.file } });
    expect(JSON.parse(codeBoardsRes.content[0].text).trusted).toBe(false);
    expect(openedEvents).toEqual([{ file: created.file, by: 'Claude Code' }]);
    expect(app.agents.list().filter(a => a.turn)).toEqual([]);
  }, 30_000);

  it('exposes live activity for the duration of in-flight MCP Code work and settles cleanly on success, error, concurrency, and Draft->Code handoff', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-mcp-live-')));
    const events = createEvents();
    const state = createWorkspaceState(root);
    await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    const focus = createFocus();
    const turns = createTurns({ events, doc: f => open.current(f) });
    const agents = createAgents({
      events,
      state,
      turn: id => {
        const turn = turns.forActor(id);
        return turn ? { file: turn.file, status: turn.status } : null;
      },
    });
    const registry = createToolRegistry({
      files, open, focus, turns, agents,
      workers: { get: () => undefined } as never,
      assets: createAssets({ root }),
      fonts: { info: async () => ({ family: 'Inter', source: 'local', weights: [400], styles: ['normal'], files: [] }) } as never,
      exporter: createExporter({ capture: async () => ({ bytes: Uint8Array.from([1]), mime: 'image/png' }) }),
    });

    const project = (await files.createCode('Demo', join(process.cwd(), 'templates/code'))).file;
    const draft = (await files.create('Sketch')).file;

    // Deferred controller to observe mid-flight live activity deterministically.
    const gates: { action: string; resolve: (value: unknown) => void; reject: (err: Error) => void }[] = [];
    const code = {
      call: (action: string, args: Record<string, unknown>) => new Promise((resolve, reject) => {
        gates.push({ action, resolve, reject });
        void args;
      }),
    } as never;

    const openedEvents: { file: string; by: string }[] = [];
    const agentSnapshots: ReturnType<typeof agents.list>[] = [];
    events.on('opened', ev => openedEvents.push(ev));
    events.on('agents', ev => agentSnapshots.push(structuredClone(ev.list)));

    const mcp = createMcp({
      registry,
      code,
      agents,
      turns,
      files,
      openCode: async (file, by) => {
        await state.update(s => { s.opened[file] = new Date().toISOString(); });
        events.emit('opened', { file, by });
      },
    });
    const server = createHttpServer(mcp);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    cleanups.push(async () => {
      turns.close();
      await open.close();
      await new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); });
      await rm(root, { recursive: true, force: true });
    });

    // Simulate a prior Draft turn left in `waiting` state by Codex (within LIVE_IDLE).
    const draftTurn = turns.begin({ actor: { kind: 'agent', id: 'codex', name: 'Codex' }, file: draft, kind: 'write', sessionId: 's1' });
    turns.end({ kind: 'agent', id: 'codex', name: 'Codex' }, draft, draftTurn.callId);
    expect(agents.list().find(a => a.id === 'codex')?.turn).toBeUndefined(); // not seen yet until MCP call

    // Start an in-flight unified code_project check on Demo.chort-code.
    const checkReq = rpc(`http://127.0.0.1:${port}/mcp/codex`, 'tools/call', {
      name: 'code_project',
      arguments: { action: 'check', fileId: project, boardId: 'main' },
    }, { 'Mcp-Session-Id': 's1' });
    while (gates.length < 1) await new Promise(resolve => setTimeout(resolve, 5));

    // Mid-flight: live activity must report the Code project (not the waiting Draft turn) with status 'checking'.
    const midCodex = agents.list().find(a => a.id === 'codex');
    expect(midCodex?.turn).toEqual({ file: project, status: 'checking' });
    expect(turns.get(project).some(t => t.state === 'running' && t.status === 'checking')).toBe(true);
    expect(openedEvents).toEqual([]); // not opened until success

    // Finish the Draft turn so only the Code turn can keep Codex active.
    turns.finish(draft, 'codex', undefined, 's1');

    // Concurrent second call (comments) in the same session keeps activity alive until both settle.
    const commentsReq = rpc(`http://127.0.0.1:${port}/mcp/codex`, 'tools/call', {
      name: 'code_project',
      arguments: { action: 'comments', fileId: project },
    }, { 'Mcp-Session-Id': 's1' });
    while (gates.length < 2) await new Promise(resolve => setTimeout(resolve, 5));

    gates[1].resolve([]);
    await commentsReq;
    // Still active because checkReq is still in flight!
    expect(agents.list().find(a => a.id === 'codex')?.turn?.file).toBe(project);
    expect(openedEvents).toEqual([{ file: project, by: 'Codex' }]);

    // Resolve checkReq -> must settle immediately (no 30s ghost status!).
    gates[0].resolve({ ok: true, rev: 'r1', boards: [], diagnostics: '', lint: [], validation: '' });
    await checkReq;
    expect(agents.list().find(a => a.id === 'codex')?.turn).toBeNull();
    expect(turns.get(project).every(t => t.state === 'idle')).toBe(true);
    expect(agentSnapshots.at(-1)?.find(a => a.id === 'codex')?.turn).toBeNull();

    // Dedicated Code MCP (?profile=code) on base /mcp (no path client): active mid-flight, settles on error with no opened.
    openedEvents.length = 0;
    const failReq = rpc(`http://127.0.0.1:${port}/mcp?profile=code`, 'tools/call', {
      name: 'resolve_comment',
      arguments: { file: project, id: 'c1', note: 'Done' },
    }, { 'Mcp-Session-Id': 's2' });
    while (gates.length < 3) await new Promise(resolve => setTimeout(resolve, 5));
    expect(agents.list().find(a => a.id === 'agent')?.turn).toEqual({ file: project, status: 'drawing' });

    gates[2].reject(new Error('Trust this Code project first'));
    await expect(failReq).rejects.toThrow(/Trust this Code project first/);
    expect(openedEvents).toEqual([]);
    expect(agents.list().find(a => a.id === 'agent')?.turn).toBeNull();
    expect(turns.get(project).every(t => t.state === 'idle')).toBe(true);

    // Nonexistent .chort-code file must NOT emit activity or opened.
    const missingReq = rpc(`http://127.0.0.1:${port}/mcp/codex?profile=code`, 'tools/call', {
      name: 'list_boards',
      arguments: { file: 'Missing.chort-code' },
    }, { 'Mcp-Session-Id': 's3' });
    while (gates.length < 4) await new Promise(resolve => setTimeout(resolve, 5));
    expect(agents.list().find(a => a.id === 'codex')?.turn).toBeNull();
    gates[3].reject(new Error('ENOENT'));
    await expect(missingReq).rejects.toThrow(/ENOENT/);
    expect(openedEvents).toEqual([]);
  });
});
