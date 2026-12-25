import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { createApplication } from '../src/core/main.ts';
import type { Doc, Patch, Turn } from '../src/shared/types.ts';

// Several agents on one Draft over real MCP HTTP, watched by an editor socket.
const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const step of cleanup.splice(0).reverse()) await step(); });

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}
const parse = async (response: Response) => {
  const raw = await response.text();
  return JSON.parse(raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw);
};
const body = (text: string) => JSON.parse(text.split('\n').slice(1).join('\n'));

// A 2025-protocol client: initialize, then keep whatever session id the server returned.
async function legacyAgent(port: number, path: string) {
  let session: string | undefined, id = 0;
  const send = async (method: string, params: object) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', ...(session ? { 'Mcp-Session-Id': session } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) });
    session ??= response.headers.get('mcp-session-id') ?? undefined;
    return parse(response);
  };
  await send('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'claude-code', version: '1' } });
  const initialized = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25', 'Mcp-Session-Id': session ?? '' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
  expect(initialized.status).toBe(202);
  return { get session() { return session; }, call: async (name: string, args: object) => (await send('tools/call', { name, arguments: args })).result as { isError?: boolean; content: { text: string }[] } };
}
// A 2026-protocol client names itself on every request and holds no session.
function modernAgent(port: number, name: string, path = '/mcp') {
  let id = 0;
  const meta = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name, version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
  const headers: string[] = [];
  return {
    headers,
    call: async (tool: string, args: object) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': tool }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name: tool, arguments: args, _meta: meta } }) });
      headers.push(response.headers.get('mcp-session-id') ?? '');
      return (await parse(response)).result as { isError?: boolean; content: { text: string }[] };
    },
  };
}

// The editor's view: one snapshot, then commits applied in order, and the file's live turn as the client keeps it.
function applyPatch(doc: Doc, patch: Patch) {
  if (!patch.path.length) { Object.assign(doc, structuredClone(patch.value as Doc)); return; }
  let owner: any = doc;
  for (const key of patch.path.slice(0, -1)) owner = owner[key];
  const key = patch.path.at(-1)!;
  if (patch.op === 'remove') Array.isArray(owner) ? owner.splice(Number(key), 1) : delete owner[key];
  else if (Array.isArray(owner) && patch.op === 'add') owner.splice(Number(key), 0, structuredClone(patch.value));
  else owner[key] = structuredClone(patch.value);
}
async function observe(port: number, file: string) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { origin: `http://127.0.0.1:${port}` } });
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const view = { doc: null as Doc | null, rev: 0, turn: null as Turn | null, gaps: 0, turns: [] as Turn[] };
  let ready!: () => void;
  const loaded = new Promise<void>(resolve => { ready = resolve; });
  const waiting = new Map<string, (result: { ok: boolean; error?: string; created?: string[] }) => void>();
  ws.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (message.type === 'result') waiting.get(message.id)?.(message);
    if (message.file !== file) return;
    if (message.type === 'snapshot') { view.doc = message.doc; view.rev = message.rev; view.turn = message.turn; ready(); }
    if (message.type === 'commit') { if (message.rev !== view.rev + 1) view.gaps++; for (const patch of message.patches) applyPatch(view.doc!, patch); view.rev = message.rev; }
    if (message.type === 'turn') { view.turn = message.turn; if (message.turn) view.turns.push(message.turn); }
  });
  ws.send(JSON.stringify({ type: 'watch', file }));
  await loaded;
  // A manual edit, as the editor sends it, answered by its result.
  const op = (name: string, args: object) => {
    const id = crypto.randomUUID();
    const answered = new Promise<{ ok: boolean; error?: string; created?: string[] }>(resolve => waiting.set(id, resolve));
    ws.send(JSON.stringify({ type: 'op', id, file, name, args }));
    return answered;
  };
  return { view, op, send: (message: object) => ws.send(JSON.stringify(message)), close: () => new Promise<void>(resolve => { if (ws.readyState === ws.CLOSED) return resolve(); ws.once('close', () => resolve()); ws.close(); }) };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 50));
const comparable = (doc: Doc) => JSON.parse(JSON.stringify({ nodes: doc.nodes, pages: doc.pages }));

async function start(workspace: string) {
  const app = await createApplication({ workspace, port: await freePort() });
  let closed = false;
  cleanup.push(async () => { if (!closed) await app.close(); });
  return { app, close: async () => { closed = true; await app.close(); } };
}

describe('agents sharing one Draft', () => {
  it('keeps identity, boards, finish, stop and conflicts per agent session over MCP HTTP', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-multiplayer-'));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));
    const { app, close } = await start(workspace);
    const file = (await app.files.create('Shared')).file;
    const [a, b] = [await legacyAgent(app.port, '/mcp/claude-code'), await legacyAgent(app.port, '/mcp/claude-code')];
    const c = modernAgent(app.port, 'Codex');
    // Two processes of one client must not share a session.
    expect(a.session).toBeTruthy(); expect(b.session).toBeTruthy(); expect(a.session).not.toBe(b.session);
    const editor = await observe(app.port, file);
    cleanup.push(() => editor.close());

    await a.call('get_basic_info',{fileId:file});
    const boards = await Promise.all([a, b, c].map(async (agent, i) => {
      const result = await agent.call('create_artboard', { fileId: file, name: `Board ${i}`, styles: { width: '200px', height: '120px' }, x: i * 300, y: 0 });
      expect(result.isError, result.content[0].text).toBeFalsy();
      return body(result.content[0].text).created[0].id as string;
    }));
    // Each agent writes into its own board, all at once.
    const writes = await Promise.all([a, b, c].map((agent, i) => agent.call('write_html', { fileId: file, targetNodeId: boards[i], html: `<div layer-name="Title ${i}" style="color: #11111${i}">Agent ${i}</div>` })));
    for (const result of writes) expect(result.isError, result.content[0].text).toBeFalsy();
    await settle();
    const turns = app.turns.get(file).filter(turn => turn.state === 'running');
    expect(turns.map(turn => turn.actor.id).sort()).toEqual(['claude-code', 'claude-code', 'codex']);
    expect(turns.map(turn => turn.artboards).sort()).toEqual(boards.map(id => [id]).sort());
    expect(app.agents.list().filter(agent => agent.turn?.file === file).map(agent => agent.id).sort()).toEqual(['claude-code', 'codex']);
    const doc = app.open.current(file)!;
    boards.forEach((board, i) => { const title = Object.values(doc.nodes).find(node => node.parent === board)!; expect(title.name).toBe(`Title ${i}`); });

    // A finishes: only A's turn settles; B and C keep their boards, and the editor still shows an agent at work.
    expect((await a.call('finish_working_on_nodes', { fileId: file })).isError).toBeFalsy();
    await settle();
    expect(app.turns.get(file).filter(turn => turn.state === 'running').flatMap(turn => turn.artboards).sort()).toEqual([boards[1], boards[2]].sort());
    expect(editor.view.turn?.state).toBe('running');

    // Stop B from the editor: B's next write is refused, A and C keep writing.
    const bTurn = app.turns.get(file).find(turn => turn.state === 'running' && turn.artboards.includes(boards[1]))!;
    editor.send({ type: 'stop', file, actorId: bTurn.actor.id, turnId: bTurn.id });
    await settle();
    const stopped = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[1]], styles: { background: '#000' } }] });
    expect(stopped.isError).toBe(true);
    expect(stopped.content[0].text).toContain('stopped');
    const afterStop = await Promise.all([a.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[0]], styles: { background: '#eee' } }] }), c.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[2]], styles: { background: '#ddd' } }] })]);
    for (const result of afterStop) expect(result.isError, result.content[0].text).toBeFalsy();

    // Same revision, two writers: the first wins, the stale one is refused whole.
    const entry = await app.open.get(file);
    const rev = entry.store.rev;
    const before = structuredClone(entry.store.snapshot().nodes[boards[0]].styles);
    const first = await a.call('update_styles', { fileId: file, expectedRev: rev, updates: [{ nodeIds: [boards[0]], styles: { opacity: '0.9' } }] });
    const stale = await c.call('update_styles', { fileId: file, expectedRev: rev, updates: [{ nodeIds: [boards[2]], styles: { opacity: '0.5' } }, { nodeIds: [boards[0]], styles: { opacity: '0.1' } }] });
    expect(first.isError).toBeFalsy();
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toContain('revision conflict');
    expect(entry.store.rev).toBe(rev + 1);
    const nodes = entry.store.snapshot().nodes;
    expect(nodes[boards[2]].styles).not.toContainEqual(['opacity', '0.5']);
    expect(nodes[boards[0]].styles).toEqual([...before, ['opacity', '0.9']]);

    // B created this board after A started. A cannot replace its width unseen, but may add an independent colour.
    const resize = await a.call('update_styles',{fileId:file,updates:[{nodeIds:[boards[1]],styles:{width:'100px'}}]});
    expect(resize.isError).toBe(true);
    expect(resize.content[0].text).toContain(boards[1] + ' width');
    // Unguarded writes to one field: C was refused and has not read since, so its write is held; A's lands.
    const race = await Promise.all([a.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[1]], styles: { color: '#a00' } }] }), c.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[1]], styles: { color: '#00c' } }] })]);
    expect(race.map(result => Boolean(result.isError))).toEqual([false, true]);
    expect(entry.store.snapshot().nodes[boards[1]].styles.find(([key]) => key === 'color')?.[1]).toBe('#a00');

    // The editor saw every commit in order and holds the same document.
    await settle();
    expect(editor.view.gaps).toBe(0);
    expect(editor.view.rev).toBe(entry.store.rev);
    expect(comparable(editor.view.doc!)).toEqual(comparable(entry.store.snapshot()));

    // Every writer finishes: the editor's live turn settles.
    for (const agent of [a, c]) expect((await agent.call('finish_working_on_nodes', { fileId: file })).isError).toBeFalsy();
    await settle();
    expect(app.turns.get(file).filter(turn => turn.state === 'running')).toEqual([]);
    expect(editor.view.turn?.state).toBe('idle');
    expect(app.agents.list().filter(agent => agent.turn)).toEqual([]);

    // Disk and a fresh editor agree after reopening.
    const expected = comparable(entry.store.snapshot());
    await app.open.flush(file);
    await editor.close();
    await close();
    expect(comparable(JSON.parse(await readFile(join(workspace, file, 'doc.json'), 'utf8')))).toEqual(expected);
    const reopened = await start(workspace);
    const fresh = await observe(reopened.app.port, file);
    cleanup.push(() => fresh.close());
    expect(comparable(fresh.view.doc!)).toEqual(expected);
    expect(fresh.view.turn).toBeNull();
  }, 60_000);

  it('keeps two sessionless instances of one client apart by the instance named in their URL', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-instances-'));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));
    const { app } = await start(workspace);
    const file = (await app.files.create('Instances')).file;
    const [x, y] = [modernAgent(app.port, 'Codex', '/mcp?instance=left'), modernAgent(app.port, 'Codex', '/mcp?instance=right')];
    const boards = await Promise.all([x, y].map(async (agent, i) => {
      const result = await agent.call('create_artboard', { fileId: file, name: `Board ${i}`, styles: { width: '200px', height: '120px' }, x: i * 300, y: 0 });
      expect(result.isError, result.content[0].text).toBeFalsy();
      return body(result.content[0].text).created[0].id as string;
    }));
    expect(app.turns.get(file).filter(turn => turn.state === 'running').map(turn => turn.artboards).sort()).toEqual(boards.map(id => [id]).sort());
    // Left finishes; right keeps its board and its writes.
    expect((await x.call('finish_working_on_nodes', { fileId: file })).isError).toBeFalsy();
    expect(app.turns.get(file).filter(turn => turn.state === 'running').map(turn => turn.artboards)).toEqual([[boards[1]]]);
    expect((await y.call('update_styles', { fileId: file, updates: [{ nodeIds: [boards[1]], styles: { background: '#eee' } }] })).isError).toBeFalsy();
    expect((await y.call('finish_working_on_nodes', { fileId: file })).isError).toBeFalsy();
    expect(app.turns.get(file).filter(turn => turn.state === 'running')).toEqual([]);
    // The server hands neither a session.
    expect([...x.headers, ...y.headers].filter(Boolean)).toEqual([]);
    const bad = await fetch(`http://127.0.0.1:${app.port}/mcp?instance=${encodeURIComponent('a b')}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(bad.status).toBe(400);
  }, 60_000);

  it('without an instance, two sessionless calls of one client share a turn as before', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-unlabelled-'));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));
    const { app } = await start(workspace);
    const file = (await app.files.create('Unlabelled')).file;
    const [x, y] = [modernAgent(app.port, 'Codex'), modernAgent(app.port, 'Codex')];
    for (const [i, agent] of [x, y].entries()) expect((await agent.call('create_artboard', { fileId: file, name: `Board ${i}`, styles: { width: '200px', height: '120px' }, x: i * 300, y: 0 })).isError).toBeFalsy();
    expect(app.turns.get(file).filter(turn => turn.state === 'running')).toHaveLength(1);
  }, 60_000);
});

// Unguarded edits: a session may overwrite what it has seen, never a field someone else changed after its last read.
describe('unguarded writes across sessions', () => {
  async function fixture(prefix: string) {
    const workspace = await mkdtemp(join(tmpdir(), prefix));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));
    const { app } = await start(workspace);
    const file = (await app.files.create('Race')).file;
    const [a, b] = [modernAgent(app.port, 'Codex', '/mcp?instance=a'), modernAgent(app.port, 'Codex', '/mcp?instance=b')];
    const made = await a.call('create_artboard', { fileId: file, name: 'Card', styles: { width: '240px', height: '160px' }, x: 0, y: 0 });
    const board = body(made.content[0].text).created[0].id as string;
    expect((await a.call('write_html', { fileId: file, targetNodeId: board, html: '<p layer-name="Price" style="color: #111">$18</p><p layer-name="Note" style="color: #222">Adult</p>' })).isError).toBeFalsy();
    const doc = app.open.current(file)!;
    const [price, note] = ['Price', 'Note'].map(name => Object.values(doc.nodes).find(node => node.name === name)!.id);
    const entry = await app.open.get(file);
    return { app, file, a, b, board, price, note, entry };
  }
  const read = (agent: ReturnType<typeof modernAgent>, file: string, nodeIds: string[]) => agent.call('get_node_info', { fileId: file, nodeIds });
  const style = (doc: Doc, id: string, name: string) => doc.nodes[id].styles.find(([key]) => key === name)?.[1];

  it('accepts file-scoped discovery and literal text from clients without interpreting it as markup', async () => {
    const { file, a, price, entry } = await fixture('chort-plain-text-');
    expect((await a.call('list_resources', { fileId: file })).isError).toBeFalsy();
    const set = (update: object) => a.call('set_text_content', { fileId: file, updates: [{ nodeId: price, ...update }] });
    expect((await set({ text: '<b>$21 & tax</b>' })).isError).toBeFalsy();
    const saved = entry.store.snapshot().nodes[price].text;
    expect(saved).toContain('&lt;b&gt;$21 &amp; tax&lt;/b&gt;');
    expect((await set({ text: 'One', html: 'Two' })).isError).toBe(true);
    expect(entry.store.snapshot().nodes[price].text).toBe(saved);
    expect((await a.call('get_font_family_info', { fileId: file, families:['Inter'] })).isError).toBeFalsy();
  });

  it('refuses a same-field overwrite the writer never saw, before it commits', async () => {
    const { file, a, b, price, entry } = await fixture('chort-race-field-');
    await read(a, file, [price]); await read(b, file, [price]);
    expect((await a.call('set_text_content', { fileId: file, updates: [{ nodeId: price, html: '$21' }] })).isError).toBeFalsy();
    const rev = entry.store.rev;
    const lost = await b.call('set_text_content', { fileId: file, updates: [{ nodeId: price, html: '$19' }] });
    expect(lost.isError).toBe(true);
    expect(lost.content[0].text).toContain(`${price} text`);
    expect(lost.content[0].text).toContain(`expectedRev: ${rev}`);
    expect(entry.store.rev).toBe(rev);
    expect(entry.store.snapshot().nodes[price].text).toContain('$21');
    // Styles too, on the same property only.
    expect((await a.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { color: '#a00' } }] })).isError).toBeFalsy();
    const clash = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { color: '#00c', fontWeight: '700' } }] });
    expect(clash.isError).toBe(true);
    expect(clash.content[0].text).toContain(`${price} color`);
    expect(style(entry.store.snapshot(), price, 'color')).toBe('#a00');
    expect(style(entry.store.snapshot(), price, 'font-weight')).toBeUndefined();
    // Having read the change, B may overwrite it unguarded or guarded.
    await read(b, file, [price]);
    expect((await b.call('set_text_content', { fileId: file, updates: [{ nodeId: price, html: '$19' }] })).isError).toBeFalsy();
    expect((await b.call('update_styles', { fileId: file, expectedRev: entry.store.rev, updates: [{ nodeIds: [price], styles: { color: '#00c' } }] })).isError).toBeFalsy();
    expect(entry.store.snapshot().nodes[price].text).toContain('$19');
  }, 60_000);

  it('lets concurrent writers on other fields, nodes and files through', async () => {
    const { app, file, a, b, price, note, entry } = await fixture('chort-race-disjoint-');
    const other = (await app.files.create('Other')).file;
    const c = modernAgent(app.port, 'Claude', '/mcp?instance=c');
    await Promise.all([read(a, file, [price]), read(b, file, [price]), read(c, file, [note])]);
    const writes = await Promise.all([
      a.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { color: '#a00' } }] }),
      b.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { fontSize: '24px' } }] }),
      c.call('set_text_content', { fileId: file, updates: [{ nodeId: note, html: 'Child' }] }),
      a.call('create_artboard', { fileId: other, name: 'Elsewhere', styles: { width: '100px', height: '100px' } }),
    ]);
    for (const result of writes) expect(result.isError, result.content[0].text).toBeFalsy();
    const doc = entry.store.snapshot();
    expect([style(doc, price, 'color'), style(doc, price, 'font-size')]).toEqual(['#a00', '24px']);
    expect(doc.nodes[note].text).toContain('Child');
    // One session's own writes to one field never conflict, even in parallel.
    const own = await Promise.all(['#101', '#202', '#303'].map(color => a.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { color } }] })));
    for (const result of own) expect(result.isError, result.content[0].text).toBeFalsy();
  }, 60_000);

  it('names what changed on a stale expectedRev and holds the retry until the session reads again', async () => {
    const { file, a, b, price, note, entry } = await fixture('chort-race-retry-');
    await read(a, file, [price]); await read(b, file, [price]);
    const rev = entry.store.rev;
    expect((await a.call('update_styles', { fileId: file, expectedRev: rev, updates: [{ nodeIds: [note], styles: { color: '#0a0' } }] })).isError).toBeFalsy();
    const stale = await b.call('update_styles', { fileId: file, expectedRev: rev, updates: [{ nodeIds: [price], styles: { color: '#00c' } }] });
    expect(stale.isError).toBe(true);
    expect(stale.content[0].text).toContain('revision conflict');
    expect(stale.content[0].text).toContain(`${note} color`);
    expect(stale.content[0].text).toContain(`expectedRev: ${rev + 1}`);
    // Dropping the guard without a fresh read is still stale, even on another field.
    const blind = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { fontSize: '20px' } }] });
    expect(blind.isError).toBe(true);
    expect(blind.content[0].text).toMatch(/re-read/i);
    expect(entry.store.rev).toBe(rev + 1);
    await read(b, file, [price]);
    expect((await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [price], styles: { fontSize: '20px' } }] })).isError).toBeFalsy();
  }, 60_000);

  it('protects a person’s edit from an agent that read before it', async () => {
    const { file, a, price, note, entry } = await fixture('chort-race-human-');
    await read(a, file, [price]);
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'h1', { name: 'setText', args: { id: price, text: '$25' } });
    await read(a, file, [note]);
    await a.call('get_computed_styles',{fileId:file,nodeIds:[price]});
    const other = await a.call('update_styles',{fileId:file,expectedRev:entry.store.rev,updates:[{nodeIds:[note],styles:{color:'#123'}}]});
    expect(other.isError).toBeFalsy();
    const lost = await a.call('set_text_content', { fileId: file, updates: [{ nodeId: price, html: '$21' }] });
    expect(lost.isError).toBe(true);
    expect(lost.content[0].text).toContain('You');
    expect(entry.store.snapshot().nodes[price].text).toBe('$25');
    await read(a, file, [price]);
    expect((await a.call('set_text_content',{fileId:file,updates:[{nodeId:price,text:'$26'}]})).isError).toBeFalsy();
  }, 60_000);

  it('says that root width and flex on a main stay local to its instances', async () => {
    const { file, a, b, board } = await fixture('chort-race-local-');
    const card = body((await a.call('write_html', { fileId: file, targetNodeId: board, html: '<div layer-name="Plan" style="width: 120px; padding: 8px"><p>Week</p></div>' })).content[0].text).created[0].id as string;
    expect(card).toBeTruthy();
    expect((await a.call('create_component', { fileId: file, nodeId: card })).isError).toBeFalsy();
    const made = await a.call('create_instance', { fileId: file, componentId: card, parentId: board });
    const instance = body(made.content[0].text).instance as string;
    const result = await a.call('update_styles', { fileId: file, updates: [{ nodeIds: [card], styles: { width: '200px', flex: '1', color: '#333' } }] });
    expect(result.isError, result.content[0].text).toBeFalsy();
    const notes = body(result.content[0].text).notes as string[];
    expect(notes.join(' ')).toMatch(/width, flex/);
    expect(notes.join(' ')).toContain(instance);
    // Two sessions restyling different properties of one instance do not clash on its override bookkeeping.
    await read(a, file, [instance]); await read(b, file, [instance]);
    const both = await Promise.all([a.call('update_styles', { fileId: file, updates: [{ nodeIds: [instance], styles: { color: '#a00' } }] }), b.call('update_styles', { fileId: file, updates: [{ nodeIds: [instance], styles: { padding: '12px' } }] })]);
    for (const write of both) expect(write.isError, write.content[0].text).toBeFalsy();
  }, 60_000);

  it('refuses a part of a shorthand a person just changed, and the shorthand over a changed part', async () => {
    const { file, a, board, price, entry } = await fixture('chort-race-shorthand-');
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const edit = (id: string, set: [string, string][]) => entry.store.commit(human, crypto.randomUUID(), { name: 'setStyles', args: { ids: [id], set } });
    const write = (id: string, styles: object) => a.call('update_styles', { fileId: file, updates: [{ nodeIds: [id], styles }] });
    await edit(price, [['padding', '4px']]); await read(a, file, [board, price]);
    await edit(price, [['padding', '96px 4px 4px'], ['border-radius', '4px']]);
    expect((await write(price, { paddingTop: '16px' })).content[0].text).toContain(`Write conflict: unseen edits to the same fields: ${price} padding-top by You`);
    expect((await write(price, { border: '1px solid red' })).isError).toBeFalsy();
    await read(a, file, [price]);
    expect((await write(price, { paddingTop: '16px' })).isError).toBeFalsy();
    await edit(price, [['padding-left', '9px']]);
    expect((await write(price, { padding: '0px' })).isError).toBe(true);
  }, 60_000);

  it('refuses a replace, delete or move over an unseen edit to the target or a layer inside it', async () => {
    const { file, a, b, board, price, note, entry } = await fixture('chort-race-replace-');
    await read(a, file, [board, price, note]); await read(b, file, [board, price, note]);
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    const edit = (color: string) => entry.store.commit(human, crypto.randomUUID(), { name: 'setStyles', args: { ids: [price], set: [['color', color]] } });
    await edit('#a00');
    const rev = entry.store.rev;
    const replace = { fileId: file, targetNodeId: board, mode: 'replace', html: '<p>New</p>' };
    for (const [tool, args] of [['write_html', replace], ['delete_nodes', { fileId: file, nodeId: board }]] as const) {
      const refused = await a.call(tool, args);
      expect(refused.isError, tool).toBe(true);
      expect(refused.content[0].text).toContain(`Write conflict: unseen edits to the same fields: ${price} color by You`);
    }
    expect(entry.store.rev).toBe(rev);
    // Moving the parent keeps the edit inside it, and an untouched sibling is free to delete.
    const made = await a.call('create_artboard', { fileId: file, name: 'Other', styles: { width: '100px', height: '100px' }, x: 600, y: 0 });
    const other = body(made.content[0].text).created[0].id as string;
    const moved = await a.call('move_nodes', { fileId: file, moves: [{ nodeId: board, after: other }] });
    expect(moved.isError, moved.content[0].text).toBeFalsy();
    expect((await a.call('delete_nodes', { fileId: file, nodeIds: [note] })).isError).toBeFalsy();
    expect(style(entry.store.snapshot(), price, 'color')).toBe('#a00');
    // The person moved a layer the agent then moves.
    await entry.store.commit(human, crypto.randomUUID(), { name: 'moveNodes', args: { ids: [price], parent: other } });
    const clash = await a.call('move_nodes', { fileId: file, moves: [{ nodeId: price, parentId: board }] });
    expect(clash.isError).toBe(true);
    expect(clash.content[0].text).toContain('Write conflict');
    // Reading the changed layer, or naming the revision, lets the write through.
    await read(a, file, [price]);
    const back = await a.call('move_nodes', { fileId: file, moves: [{ nodeId: price, parentId: board }] });
    expect(back.isError, back.content[0].text).toBeFalsy();
    await edit('#0a0');
    const forced = await a.call('write_html', { ...replace, expectedRev: entry.store.rev, fitToContent: 'height' });
    expect(forced.isError, forced.content[0].text).toBeFalsy();
    expect(forced.content[0].text).not.toContain('fitToContent skipped');
  }, 60_000);

  it('surfaces fitToContent-only conflicts and threads expectedRev into fitOps after styled writes', async () => {
    const { file, a, b, board, entry } = await fixture('chort-race-fit-');
    await read(a, file, [board]); await read(b, file, [board]);
    // A changes board height; B's fitToContent-only call without expectedRev must fail with Write conflict, not swallow it as a warning.
    expect((await a.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], styles: { height: '260px' } }] })).isError).toBeFalsy();
    const fitOnly = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], fitToContent: 'height' }] });
    expect(fitOnly.isError).toBe(true);
    expect(fitOnly.content[0].text).toContain('Write conflict');
    expect(style(entry.store.snapshot(), board, 'height')).toBe('260px');

    // When B explicitly passes expectedRev with both styles and fitToContent, fitOps uses the committed rev instead of triggering a spurious Write conflict.
    const guarded = await b.call('update_styles', { fileId: file, expectedRev: entry.store.rev, updates: [{ nodeIds: [board], styles: { padding: '12px' }, fitToContent: 'height' }] });
    expect(guarded.isError, guarded.content[0].text).toBeFalsy();
    const parsed = body(guarded.content[0].text);
    expect(parsed.warnings ?? []).not.toContainEqual(expect.stringContaining('Write conflict'));
    expect(parsed.fitted?.[board]).toBeTruthy();
  }, 60_000);

  it('clears Write conflict after get_computed_styles even when a property was reset to its initial value', async () => {
    const { file, a, b, board, entry } = await fixture('chort-race-initial-');
    expect((await a.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], styles: { opacity: '0.5', borderRadius: '8px', padding: '12px' } }] })).isError).toBeFalsy();
    await read(a, file, [board]); await read(b, file, [board]);
    // A resets opacity, border-radius, and removes padding back to browser initial values (omitted by default get_computed_styles).
    expect((await a.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], styles: { opacity: '1', borderRadius: '0px' }, remove: ['padding'] }] })).isError).toBeFalsy();
    const clash = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], styles: { opacity: '0.8', borderRadius: '4px', padding: '8px' } }] });
    expect(clash.isError).toBe(true);
    expect(clash.content[0].text).toContain('Write conflict');
    // Re-reading via default get_computed_styles acknowledges all queried design properties, including initial-value ones.
    const computed = await b.call('get_computed_styles', { fileId: file, nodeIds: [board] });
    expect(computed.isError, computed.content[0].text).toBeFalsy();
    const retry = await b.call('update_styles', { fileId: file, updates: [{ nodeIds: [board], styles: { opacity: '0.8', borderRadius: '4px', padding: '8px' } }] });
    expect(retry.isError, retry.content[0].text).toBeFalsy();
    const doc = entry.store.snapshot();
    expect([style(doc, board, 'opacity'), style(doc, board, 'border-radius'), style(doc, board, 'padding')]).toEqual(['0.8', '4px', '8px']);
  }, 60_000);
});

// Seven writers (two sessions and three instances sharing a name) and a person, over several rounds on one Draft.
describe('heavy concurrent editing in one Draft', () => {
  it('commits every write once, refuses stale ones, keeps manual edits, stops one session and settles', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-load-'));
    cleanup.push(() => rm(workspace, { recursive: true, force: true }));
    const { app, close } = await start(workspace);
    const file = (await app.files.create('Load')).file;
    type Writer = { label: string; call: (tool: string, args: object) => Promise<{ isError?: boolean; content: { text: string }[] }> };
    const writers: Writer[] = [
      { label: 'cc-0', ...await legacyAgent(app.port, '/mcp/claude-code') },
      { label: 'cc-1', ...await legacyAgent(app.port, '/mcp/claude-code') },
      ...['w1', 'w2', 'w3'].map(instance => ({ label: `codex-${instance}`, ...modernAgent(app.port, 'Codex', `/mcp?instance=${instance}`) })),
      { label: 'claude-c1', ...modernAgent(app.port, 'Claude', '/mcp?instance=c1') },
      { label: 'gemini', ...modernAgent(app.port, 'Gemini') },
    ].map(({ label, call }) => ({ label, call }));
    const editor = await observe(app.port, file);
    cleanup.push(() => editor.close());
    const entry = await app.open.get(file);
    const ok = (result: { isError?: boolean; content: { text: string }[] }) => { expect(result.isError, result.content[0].text).toBeFalsy(); return result; };

    // The person draws a board of their own.
    const page = Object.keys(editor.view.doc!.pages)[0];
    const drawn = await editor.op('insertNodes', { parent: page, nodes: [{ type: 'frame', name: 'Person', styles: [['width', '200px'], ['height', '120px']], children: [{ type: 'text', name: 'Note', styles: [], text: 'Person 0' }] }] });
    expect(drawn.ok, drawn.error).toBe(true);
    const [personBoard, personNote] = drawn.created!;
    const start0 = entry.store.rev;
    let commits = 0;

    const boards = await Promise.all(writers.map(async (writer, i) => {
      const made = ok(await writer.call('create_artboard', { fileId: file, name: writer.label, styles: { width: '200px', height: '120px' }, x: (i + 1) * 300, y: 0 }));
      return body(made.content[0].text).created[0].id as string;
    }));
    const titles = await Promise.all(writers.map(async (writer, i) => {
      const made = ok(await writer.call('write_html', { fileId: file, targetNodeId: boards[i], html: `<p layer-name="Title" style="color: #000">${writer.label} 0</p>` }));
      return body(made.content[0].text).created[0].id as string;
    }));
    commits += writers.length * 2;
    await settle();
    const running = () => app.turns.get(file).filter(turn => turn.actor.kind === 'agent' && turn.state === 'running');
    expect(running().map(turn => turn.artboards).sort()).toEqual(boards.map(id => [id]).sort());

    const stopped = new Set<number>();
    const last = new Map<number, number>();
    for (let round = 1; round <= 4; round++) {
      const active = writers.map((_, i) => i).filter(i => !stopped.has(i));
      const intruder = active[round % active.length];
      // A writer that read the note before the person changed it cannot overwrite it.
      ok(await writers[intruder].call('get_node_info', { fileId: file, nodeIds: [personNote] }));
      const draft = await editor.op('setText', { id: personNote, text: `Person ${round} draft` });
      expect(draft.ok, draft.error).toBe(true);
      commits++;
      const held = entry.store.rev;
      const lost = await writers[intruder].call('set_text_content', { fileId: file, updates: [{ nodeId: personNote, html: `${writers[intruder].label} took it` }] });
      expect(lost.isError, `${writers[intruder].label} overwrote the person`).toBe(true);
      expect(entry.store.rev).toBe(held);
      expect(entry.store.snapshot().nodes[personNote].text).toBe(`Person ${round} draft`);
      const roundRev = entry.store.rev;
      // Everyone at once: each writer reads, restyles, retitles and adds to its own board; the person edits theirs twice.
      const [human] = await Promise.all([
        Promise.all([
          editor.op('setText', { id: personNote, text: `Person ${round}` }),
          editor.op('setStyles', { ids: [personBoard], set: [['background', `#00000${round}`]] }),
        ]),
        ...active.map(async i => {
          const writer = writers[i];
          ok(await writer.call('get_node_info', { fileId: file, nodeIds: [titles[i]] }));
          ok(await writer.call('update_styles', { fileId: file, updates: [{ nodeIds: [titles[i]], styles: { color: `#${i}${round}${i}${round}${i}${round}` } }] }));
          ok(await writer.call('set_text_content', { fileId: file, updates: [{ nodeId: titles[i], html: `${writer.label} ${round}` }] }));
          ok(await writer.call('write_html', { fileId: file, targetNodeId: boards[i], html: `<p layer-name="Round ${round}">${writer.label} r${round}</p>` }));
          last.set(i, round);
        }),
      ]);
      for (const result of human) expect(result.ok, result.error).toBe(true);
      commits += active.length * 3 + human.length;
      expect(entry.store.rev - start0).toBe(commits);

      // A write guarded by the round's starting revision is refused whole.
      const guarded = active[(round + 1) % active.length];
      const rev = entry.store.rev;
      const stale = await writers[guarded].call('update_styles', { fileId: file, expectedRev: roundRev, updates: [{ nodeIds: [titles[guarded]], styles: { opacity: '0.5' } }] });
      expect(stale.isError).toBe(true);
      expect(stale.content[0].text).toContain('revision conflict');
      expect(entry.store.rev).toBe(rev);
      expect(entry.store.snapshot().nodes[personNote].text).toBe(`Person ${round}`);

      if (round === 2) {
        // Stop one of three Codex instances and one of two claude-code sessions from the editor.
        for (const i of [3, 1]) {
          const turn = running().find(turn => turn.artboards.includes(boards[i]))!;
          expect(turn, writers[i].label).toBeTruthy();
          editor.send({ type: 'stop', file, actorId: turn.actor.id, turnId: turn.id });
          stopped.add(i);
        }
        await settle();
        expect(running().flatMap(turn => turn.artboards).sort()).toEqual(boards.filter((_, i) => !stopped.has(i)).sort());
        for (const i of stopped) {
          const refused = await writers[i].call('update_styles', { fileId: file, updates: [{ nodeIds: [titles[i]], styles: { color: '#fff' } }] });
          expect(refused.isError, writers[i].label).toBe(true);
          expect(refused.content[0].text).toContain('stopped');
        }
        expect(entry.store.rev).toBe(rev);
      }
    }

    // The editor saw every commit in order and holds the same document.
    await settle();
    expect(editor.view.gaps).toBe(0);
    expect(editor.view.rev).toBe(entry.store.rev);
    expect(comparable(editor.view.doc!)).toEqual(comparable(entry.store.snapshot()));
    const doc = entry.store.snapshot();
    writers.forEach((writer, i) => {
      const round = last.get(i)!;
      expect(doc.nodes[titles[i]].text, writer.label).toBe(`${writer.label} ${round}`);
      expect(Object.values(doc.nodes).filter(node => node.parent === boards[i]).map(node => node.name), writer.label).toEqual(['Title', ...Array.from({ length: round }, (_, r) => `Round ${r + 1}`)]);
    });
    expect(doc.nodes[personNote].text).toBe('Person 4');

    // Everyone still writing finishes; the stopped ones finish too, and every mark settles.
    for (const writer of writers) ok(await writer.call('finish_working_on_nodes', { fileId: file }));
    await settle();
    const agents = app.turns.get(file).filter(turn => turn.actor.kind === 'agent');
    expect(agents.filter(turn => turn.state === 'running')).toEqual([]);
    expect(agents.filter(turn => turn.artboards.length).map(turn => turn.artboards)).toEqual([]);
    expect(editor.view.turn?.state).toBe('idle');
    expect(app.agents.list().filter(agent => agent.turn)).toEqual([]);

    const expected = comparable(entry.store.snapshot());
    await app.open.flush(file);
    await editor.close();
    await close();
    expect(comparable(JSON.parse(await readFile(join(workspace, file, 'doc.json'), 'utf8')))).toEqual(expected);
    const reopened = await start(workspace);
    const fresh = await observe(reopened.app.port, file);
    cleanup.push(() => fresh.close());
    expect(comparable(fresh.view.doc!)).toEqual(expected);
    expect(fresh.view.turn).toBeNull();
  }, 120_000);
});
