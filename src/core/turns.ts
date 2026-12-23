import { LIVE_IDLE, STOP_HOLD, TURN_GAP } from '../shared/config.ts';
import type { Actor, Commit, Doc, Turn } from '../shared/types.ts';
import { createEvents } from './events.ts';

type Deps = { events: ReturnType<typeof createEvents>; now?: () => number; setTimer?: typeof setTimeout; clearTimer?: typeof clearTimeout; doc?: (file: string) => Doc | undefined };
type Current = { turn: Turn; past: string[]; key: string; observed: number; lastEnd: number; calls: Set<string>; timer?: ReturnType<typeof setTimeout> };
type Call = { actor: Actor; file: string; controller: AbortController; entry: Current };
const STOPPED = 'The user stopped this turn in the editor. Stop and ask what to change.';
const key = (actor: Actor, file: string, sessionId?: string) => sessionId ? `${file}\0${actor.kind}\0${actor.id}\0${sessionId}` : `${file}\0${actor.kind}\0${actor.id}`;

export function createTurns(deps: Deps) {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? setTimeout;
  const clearTimer = deps.clearTimer ?? clearTimeout;
  const current = new Map<string, Current>();
  const calls = new Map<string, Call>();
  const lastCommit = new Map<string, { key: string; seq: number }>();
  const stopped = new Map<string, number>();
  const lastEmitted = new Map<string, string>();
  // Oldest first, so the first one stays first while others start, call and end.
  const running = (file: string) => [...current.values()].map(entry => entry.turn).filter(turn => turn.file === file && turn.actor.kind === 'agent' && turn.state === 'running')
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id)).map(turn => structuredClone(turn));
  function send(file: string, turn: Turn | null) {
    const turns = running(file), json = JSON.stringify([turn, turns]);
    if (lastEmitted.get(file) !== json) { lastEmitted.set(file, json); deps.events.emit('turn', { file, turn: turn ? structuredClone(turn) : null, turns }); }
  }
  function emit(file: string, entry: Current | null) {
    send(file, entry?.turn ?? null);
    // For observers that keep only the last turn sent: when this one settles, another agent still at work stays shown.
    if (entry?.turn.state !== 'running') {
      const live = [...current.values()].reverse().find(other => other !== entry && other.turn.file === file && other.turn.actor.kind === 'agent' && other.turn.state === 'running');
      if (live) send(file, live.turn);
    }
  }
  function idle(entry: Current, by: 'done' | 'stopped') { entry.turn.state = 'idle'; entry.turn.ended = { at: new Date(by === 'done' ? entry.lastEnd : now()).toISOString(), by }; }
  function artboard(file: string, id: string): string | null {
    const doc = deps.doc?.(file);
    if (!doc) return null;
    let node = doc.nodes[id];
    while (node && doc.nodes[node.parent]) node = doc.nodes[node.parent];
    return node && doc.pages[node.parent] ? node.id : null;
  }
  const boardsOf = (file: string, ids: string[]) => [...new Set(ids.map(id => artboard(file, id)).filter((id): id is string => !!id))];
  function newEntry(actor: Actor, file: string, k: string): Current {
    const prev = current.get(k);
    const entry: Current = {
      key: k, past: prev ? [prev.turn.id, ...prev.past].slice(0, 8) : [], observed: lastCommit.get(file)?.seq ?? 0, lastEnd: now(), calls: new Set(),
      turn: { id: crypto.randomUUID(), file, actor, startedAt: new Date(now()).toISOString(), state: 'running', status: 'drawing', artboards: [], targets: [], touched: Object.create(null) },
    };
    current.set(k, entry);
    return entry;
  }
  function split(entry: Current, file: string): boolean {
    const last = lastCommit.get(file);
    return (entry.calls.size === 0 && now() - entry.lastEnd > TURN_GAP) || (!!last && last.seq > entry.observed && last.key !== entry.key);
  }
  function begin(input: { actor: Actor; file: string; kind: 'read' | 'write' | 'check'; targets?: string[]; sessionId?: string }) {
    const k = key(input.actor, input.file, input.sessionId);
    if (input.kind === 'write' && (stopped.get(k) ?? 0) > now()) throw Error(STOPPED);
    let entry = current.get(k);
    if (!entry || split(entry, input.file)) entry = newEntry(input.actor, input.file, k);
    else { current.delete(k); current.set(k, entry); }
    if (entry.timer) { clearTimer(entry.timer); entry.timer = undefined; }
    const callId = crypto.randomUUID();
    const controller = new AbortController();
    calls.set(callId, { actor: input.actor, file: input.file, controller, entry });
    entry.calls.add(callId);
    entry.turn.state = 'running'; delete entry.turn.ended;
    entry.turn.status = input.kind === 'write' ? 'drawing' : input.kind === 'check' ? 'checking' : 'reading';
    entry.turn.targets = input.targets ?? [];
    const boards = boardsOf(input.file, entry.turn.targets);
    if (boards.length) entry.turn.artboards = boards; // a call that names no node keeps the boards the turn is on
    if (input.actor.kind === 'agent') emit(input.file, entry);
    return { callId, get turnId() { return calls.get(callId)?.entry.turn.id ?? entry.turn.id; }, signal: controller.signal };
  }
  function turnFor(callId: string): string {
    const call = calls.get(callId);
    if (!call) throw Error('Unknown call');
    if (split(call.entry, call.file)) {
      const old = call.entry;
      old.calls.delete(callId);
      const latest = current.get(old.key);
      const next = latest && latest !== old && !split(latest, call.file) ? latest : newEntry(call.actor, call.file, old.key);
      next.calls.add(callId); call.entry = next;
      next.turn.targets = old.turn.targets;
      next.turn.artboards = old.turn.artboards;
      if (call.actor.kind === 'agent') emit(call.file, next);
    }
    return call.entry.turn.id;
  }
  function end(actor: Actor, _file: string, callId: string, commit?: Commit, options?: { settle?: boolean }) {
    const call = calls.get(callId);
    if (!call) return;
    const file = call.file; // the caller's name goes stale when the file is renamed mid-call (rekey)
    calls.delete(callId);
    const entry = call.entry;
    entry.calls.delete(callId);
    entry.lastEnd = now();
    if (commit) {
      for (const [id, fields] of Object.entries(commit.touched)) {
        const prior = entry.turn.touched[id];
        entry.turn.touched[id] = prior === '*' || fields === '*' ? '*' : [...new Set([...(prior ?? []), ...fields])];
      }
      const boards = boardsOf(file, [...Object.keys(commit.touched), ...commit.created]);
      if (boards.length) entry.turn.artboards = boards; // a new board lights up once it exists
      const seq = (lastCommit.get(file)?.seq ?? 0) + 1;
      lastCommit.set(file, { key: entry.key, seq });
      entry.observed = seq;
    }
    if (entry.calls.size) { if (actor.kind === 'agent' && current.get(entry.key) === entry) emit(file, entry); return; }
    entry.turn.targets = [];
    if (entry.turn.state === 'idle') return;
    if (options?.settle) {
      if (entry.timer) { clearTimer(entry.timer); entry.timer = undefined; }
      idle(entry, 'done');
      if (actor.kind === 'agent' && current.get(entry.key) === entry) emit(file, entry);
      return;
    }
    entry.turn.status = 'waiting'; // between calls: the agent is thinking, or gone
    entry.timer = setTimer(() => { idle(entry, 'done'); if (actor.kind === 'agent' && current.get(entry.key) === entry) emit(entry.turn.file, entry); }, LIVE_IDLE);
    if (actor.kind === 'agent' && current.get(entry.key) === entry) emit(file, entry);
  }
  function stop(file: string, actorId: string, sessionId?: string, turnId?: string) {
    // The editor names the turn it shows, so Stop reaches that session only, through the session's newer turn if that one was split off.
    // A turn it cannot place stops nothing: guessing would stop the client's other sessions.
    const only = turnId && [...current.values(), ...[...calls.values()].map(call => call.entry)].find(entry => (entry.turn.id === turnId || entry.past.includes(turnId)) && entry.turn.actor.id === actorId)?.key;
    if (turnId && !only) return;
    const matches = (k: string, f: string, id: string) => f === file && id === actorId && (only ? k === only : !sessionId || k.endsWith(`\0${sessionId}`));
    for (const [callId, call] of calls) if (matches(call.entry.key, call.file, call.actor.id)) {
      call.controller.abort(new Error(STOPPED));
      call.entry.calls.delete(callId); calls.delete(callId);
    }
    for (const [k, entry] of current) if (matches(k, entry.turn.file, entry.turn.actor.id)) {
      if (entry.timer) clearTimer(entry.timer);
      idle(entry, 'stopped'); entry.turn.targets = [];
      stopped.set(k, now() + STOP_HOLD);
      emit(file, entry);
    }
  }
  function finish(file: string, actorId: string, nodeIds?: string[], sessionId?: string) {
    const finished = nodeIds && new Set(nodeIds.map(id => artboard(file, id)).filter((id): id is string => !!id));
    for (const entry of current.values()) if (entry.turn.file === file && entry.turn.actor.id === actorId && entry.key === key(entry.turn.actor, file, sessionId)) {
      entry.turn.artboards = finished ? entry.turn.artboards.filter(id => !finished.has(id)) : [];
      entry.turn.targets = nodeIds ? entry.turn.targets.filter(id => !nodeIds.includes(id)) : [];
      if (!entry.turn.artboards.length && entry.turn.state === 'running') { if (entry.timer) { clearTimer(entry.timer); entry.timer = undefined; } idle(entry, 'done'); }
      emit(file, entry);
    }
  }
  function rekey(from: string, to: string) {
    const prefix = `${from}\0`, nextPrefix = `${to}\0`;
    for (const [k, entry] of [...current]) if (entry.turn.file === from) { current.delete(k); entry.turn.file = to; entry.key = k.replace(prefix, nextPrefix); current.set(entry.key, entry); }
    for (const [k, until] of [...stopped]) if (k.startsWith(prefix)) { stopped.delete(k); stopped.set(k.replace(prefix, nextPrefix), until); }
    for (const call of calls.values()) if (call.file === from) call.file = to;
    const last = lastCommit.get(from); if (last) { lastCommit.delete(from); lastCommit.set(to, { ...last, key: last.key.replace(prefix, nextPrefix) }); }
  }
  function close() { for (const entry of current.values()) if (entry.timer) clearTimer(entry.timer); for (const call of calls.values()) call.controller.abort(); current.clear(); calls.clear(); }
  return { begin, turnFor, end, stop, finish, rekey, close, running, get: (file: string) => [...current.values()].filter(x => x.turn.file === file).map(x => structuredClone(x.turn)), forActor: (id: string) => { const live = [...current.values()].filter(x => x.turn.actor.id === id && x.turn.state === 'running'); return ([...live].reverse().find(x => x.calls.size > 0) ?? live.at(-1))?.turn ?? null; }, noteCommit: (file: string, actor: Actor) => lastCommit.set(file, { key: key(actor, file), seq: (lastCommit.get(file)?.seq ?? 0) + 1 }) };
}
