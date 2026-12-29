import { plainError } from '../shared/plain-error.ts';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import type { Server } from 'node:http';
import type { ServerMessage } from '../shared/wire.ts';
import { commitMessage } from '../shared/wire.ts';
import { MAX_MESSAGE_BYTES } from '../shared/config.ts';
import type { Actor } from '../shared/types.ts';
import { parseOperation } from './doc/parse.ts';
import { createEvents } from './events.ts';
import { createOpenDocuments } from './workspace/open.ts';
import { createTurns } from './turns.ts';
import { createFocus } from './focus.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const file = z.string().min(1).max(500);
const simple = z.discriminatedUnion('type', [
  z.object({ type: z.literal('watch'), file }).strict(),
  z.object({ type: z.literal('unwatch'), file }).strict(),
  z.object({ type: z.literal('focus'), file: file.nullable(), page: z.string().nullable() }).strict(),
  z.object({ type: z.literal('select'), file, ids: z.array(z.string().min(1)) }).strict(),
  z.object({ type: z.literal('undo'), file }).strict(),
  z.object({ type: z.literal('redo'), file }).strict(),
  z.object({ type: z.literal('undoTurn'), file }).strict(),
  z.object({ type: z.literal('restore'), file, turnId: z.string().min(1) }).strict(),
  z.object({ type: z.literal('stop'), file, actorId: z.string().min(1), turnId: z.string().min(1).optional() }).strict(),
  z.object({ type: z.literal('retrySave'), file }).strict(),
  z.object({ type: z.literal('op'), id: z.string().min(1), file, name: z.string().min(1), args: z.unknown() }).strict(),
]);
type Deps = { server: Server; open: ReturnType<typeof createOpenDocuments>; events: ReturnType<typeof createEvents>; turns: ReturnType<typeof createTurns>; focus: ReturnType<typeof createFocus>; guard: (headers: Record<string, string | string[] | undefined>) => boolean };

export function createSocket(deps: Deps) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  wss.on('error', () => {});
  const clients = new Map<WebSocket, { watched: Map<string, number>; snapshot: (file: string, expectedToken?: number) => Promise<void> }>();
  const broadcast = (message: ServerMessage, filter?: (watched: Map<string, number>) => boolean) => {
    let payload: string | undefined;
    for (const [ws, client] of clients) {
      if (ws.readyState !== ws.OPEN || (filter && !filter(client.watched))) continue;
      ws.send(payload ??= JSON.stringify(message));
    }
  };
  const subscriptions = [
    deps.events.on('commit', ({ file, commit }) => broadcast(commitMessage(file, commit), watched => watched.has(file))),
    deps.events.on('reloaded', ({ file }) => { for (const client of clients.values()) if (client.watched.has(file)) client.snapshot(file).catch(() => {}); /* the workspace is closing or the file is gone */ }),
    deps.events.on('turn', ({ file, turn, turns }) => broadcast({ type: 'turn', file, turn, turns }, watched => watched.has(file))),
    deps.events.on('agents', ({ list }) => broadcast({ type: 'agents', list })),
    deps.events.on('files', () => broadcast({ type: 'files' })),
    deps.events.on('fileMoved', ({ from, to }) => {
      for (const client of clients.values()) {
        const token = client.watched.get(from);
        if (token !== undefined) {
          client.watched.delete(from);
          if (to) { if (!client.watched.has(to)) client.watched.set(to, token); }
          else deps.open.release(from);
        }
      }
      broadcast({ type: 'fileMoved', from, to });
    }),
    deps.events.on('history', ({ file, undo, redo }) => broadcast({ type: 'history', file, undo, redo }, watched => watched.has(file))),
    deps.events.on('opened', ({ file, by }) => broadcast({ type: 'opened', file, by })),
    deps.events.on('saveError', ({ file, state }) => broadcast({ type: 'saveError', file, state })),
  ];
  deps.server.on('upgrade', (req, socket, head) => {
    if (req.url !== '/ws' || !deps.guard(req.headers)) { socket.destroy(); return; }
    wss.handleUpgrade(req, socket, head, ws => wss.emit('connection', ws));
  });
  wss.on('connection', ws => {
    ws.on('error', () => ws.terminate());
    const watched = new Map<string, number>();
    let nextWatchToken = 0;
    let closed = false;
    const send = (message: ServerMessage) => { if (!closed && ws.readyState === ws.OPEN) ws.send(JSON.stringify(message)); };
    async function snapshot(file: string, expectedToken?: number) {
      const entry = await deps.open.get(file);
      if (closed || !watched.has(file) || (expectedToken !== undefined && watched.get(file) !== expectedToken)) return;
      const turns = deps.turns.running(file);
      send({ type: 'snapshot', file, doc: entry.store.snapshot(), rev: entry.store.rev, turn: turns[0] ?? deps.turns.get(file).at(-1) ?? null, turns });
      // Also follows a watch and an external reload, which clears the stacks without a commit.
      send({ type: 'history', file, ...entry.store.can() });
      send({ type: 'saveError', file, state: deps.open.saveError(file) });
    }
    clients.set(ws, { watched, snapshot });
    send({ type: 'saveErrors', list: deps.open.saveErrors() });
    ws.on('message', bytes => {
      void (async () => {
        if (closed) return;
        let message: z.infer<typeof simple>;
        try { message = simple.parse(JSON.parse(bytes.toString())); }
        catch { send({ type: 'result', id: '', ok: false, error: 'Invalid message' }); return; }
        try {
          switch (message.type) {
            case 'watch': {
              if (closed) break;
              const existing = watched.get(message.file);
              const added = existing === undefined;
              const token = added ? ++nextWatchToken : existing;
              if (added) { watched.set(message.file, token); deps.open.retain(message.file); }
              try {
                await snapshot(message.file, token);
              } catch (error) {
                if (added && watched.get(message.file) === token) {
                  watched.delete(message.file);
                  deps.open.release(message.file);
                }
                throw error;
              }
              break;
            }
            case 'unwatch': if (watched.delete(message.file)) deps.open.release(message.file); break;
            case 'focus': {
              // A file counts as opened when it is shown, not when a background tab watches it.
              const shown = message.file && deps.focus.get().file !== message.file;
              deps.focus.set(message.file, message.page);
              if (shown) (await deps.open.get(message.file!, 'editor')).warm();
              break;
            }
            case 'select': deps.focus.select(ws, message.file, message.ids); break;
            case 'op': {
              const op = parseOperation(message.name, message.args, human);
              const entry = await deps.open.get(message.file);
              const turn = deps.turns.begin({ actor: human, file: message.file, kind: 'write', targets: 'ids' in op.args ? op.args.ids : 'id' in op.args ? [op.args.id] : [] });
              try {
                const commit = await entry.store.commit(human, () => deps.turns.turnFor(turn.callId), op, turn.signal);
                deps.turns.end(human, message.file, turn.callId, commit);
                send({ type: 'result', id: message.id, ok: true, created: commit.created, ...(commit.notices && { notices: commit.notices }) });
              } catch (error) { deps.turns.end(human, message.file, turn.callId); throw error; }
              break;
            }
            // Undo / redo run in the person's turn, like an op, so they join its History row.
            case 'undo': case 'redo': {
              const entry = await deps.open.get(message.file);
              const turn = deps.turns.begin({ actor: human, file: message.file, kind: 'write' });
              let commit: Awaited<ReturnType<typeof entry.store.undo>> = null;
              try { commit = await entry.store[message.type](() => deps.turns.turnFor(turn.callId)); }
              finally { deps.turns.end(human, message.file, turn.callId, commit ?? undefined); }
              break;
            }
            case 'undoTurn': {
              const entry = await deps.open.get(message.file);
              const undone = await entry.store.undoTurn();
              if (undone.length) deps.turns.noteCommit(message.file, human);
              if (!undone.length) {
                const latest = entry.history.list()[0];
                if (latest) { await entry.store.commit(human, crypto.randomUUID(), { name: 'restoreCheckpoint', args: { doc: await entry.history.before(latest.id) } }); deps.turns.noteCommit(message.file, human); }
              }
              break;
            }
            case 'restore': {
              // Same result as the restore_checkpoint tool: the document as it was after that turn.
              const entry = await deps.open.get(message.file);
              await entry.store.commit(human, crypto.randomUUID(), async doc => ({ name: 'restoreCheckpoint', args: { doc: await entry.history.after(message.turnId, doc) } }));
              deps.turns.noteCommit(message.file, human);
              break;
            }
            case 'stop': deps.turns.stop(message.file, message.actorId, undefined, message.turnId); break;
            case 'retrySave': await deps.open.retrySave(message.file); break;
          }
        // A failed undo / redo / undoTurn (a refusal) answers with its type as id, so the editor footer shows it.
        } catch (error) { send({ type: 'result', id: message.type === 'op' ? message.id : ['undo', 'redo', 'undoTurn'].includes(message.type) ? message.type : '', ok: false, error: plainError(error) }); }
      })();
    });
    ws.on('close', () => {
      closed = true;
      clients.delete(ws);
      deps.focus.clearSelection(ws);
      const openFiles = [...watched.keys()];
      watched.clear();
      for (const file of openFiles) deps.open.release(file);
    });
  });
  return { wss, getFocus: deps.focus.get, close: () => new Promise<void>(resolve => { for (const off of subscriptions) off(); for (const client of wss.clients) client.terminate(); clients.clear(); wss.close(() => resolve()); }) };
}
