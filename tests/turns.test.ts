import { describe, expect, it, vi } from 'vitest';
import { createEvents } from '../src/core/events.ts';
import { createTurns } from '../src/core/turns.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createAgents } from '../src/core/agents.ts';
import { createApi } from '../src/core/api.ts';
import type { Actor, Commit } from '../src/shared/types.ts';

const agent: Actor = { kind: 'agent', id: 'codex', name: 'Codex' };
const other: Actor = { kind: 'agent', id: 'claude-code', name: 'Claude Code' };
const commit = (turn: string, actor: Actor): Commit => ({ id: crypto.randomUUID(), rev: 1, actor, turn, label: 'Wrote', patches: [], inverse: [], touched: { n2: ['color'] }, created: [] });

describe('turn tracking', () => {
  it('groups calls at 10s, splits at 61s, and idles at 30s', () => {
    vi.useFakeTimers();
    try {
      let time = 0;
      const events = createEvents(); const seen: string[] = [];
      events.on('turn', event => seen.push(event.turn?.state ?? 'none'));
      const turns = createTurns({ events, now: () => time, setTimer: setTimeout, clearTimer: clearTimeout });
      const a = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' }); turns.end(agent, 'a.chort', a.callId, commit(a.turnId, agent));
      time = 10_000;
      const b = turns.begin({ actor: agent, file: 'a.chort', kind: 'read' }); expect(b.turnId).toBe(a.turnId); expect(turns.get('a.chort')[0].status).toBe('reading'); turns.end(agent, 'a.chort', b.callId);
      expect(turns.get('a.chort')[0].status).toBe('waiting');
      vi.advanceTimersByTime(30_000); expect(turns.get('a.chort')[0].state).toBe('idle');
      expect(turns.get('a.chort')[0].ended).toEqual({ at: new Date(10_000).toISOString(), by: 'done' });
      time = 71_000;
      const c = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' }); expect(c.turnId).not.toBe(a.turnId);
      expect(seen).toContain('idle'); turns.close();
    } finally { vi.useRealTimers(); }
  });

  it('a file renamed mid-turn gets the turn end and the idle under its new name', () => {
    vi.useFakeTimers();
    try {
      const events = createEvents(); const seen: string[] = [];
      events.on('turn', event => seen.push(`${event.file} ${event.turn?.status} ${event.turn?.state}`));
      const turns = createTurns({ events, now: () => 0, setTimer: setTimeout, clearTimer: clearTimeout });
      const a = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' });
      turns.rekey('a.chort', 'b.chort');
      turns.end(agent, 'a.chort', a.callId, commit(a.turnId, agent));
      vi.advanceTimersByTime(30_000);
      expect(seen.slice(-2)).toEqual(['b.chort waiting running', 'b.chort waiting idle']);
      turns.close();
    } finally { vi.useRealTimers(); }
  });

  it('reopens a finished turn on a read within 60s and idles 30s after that read ends', () => {
    vi.useFakeTimers();
    try {
      let time = 0;
      const turns = createTurns({ events: createEvents(), now: () => time, setTimer: setTimeout, clearTimer: clearTimeout });
      const a = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' }); turns.end(agent, 'a.chort', a.callId, commit(a.turnId, agent));
      turns.finish('a.chort', agent.id);
      expect(turns.get('a.chort')[0].state).toBe('idle');
      time = 40_000;
      const b = turns.begin({ actor: agent, file: 'a.chort', kind: 'read' });
      expect(b.turnId).toBe(a.turnId); expect(turns.get('a.chort')[0].state).toBe('running');
      turns.end(agent, 'a.chort', b.callId);
      vi.advanceTimersByTime(29_999); expect(turns.get('a.chort')[0].state).toBe('running');
      vi.advanceTimersByTime(1); expect(turns.get('a.chort')[0].state).toBe('idle');
      turns.close();
    } finally { vi.useRealTimers(); }
  });

  it('keeps the board of a turn across calls that name no node, and takes it from a commit', () => {
    const doc = { pages: { p1: {} }, nodes: { n1: { id: 'n1', parent: 'p1' }, n2: { id: 'n2', parent: 'n1' } } } as any;
    const turns = createTurns({ events: createEvents(), doc: () => doc });
    const a = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' });
    expect(turns.get('a.chort')[0].artboards).toEqual([]);
    turns.end(agent, 'a.chort', a.callId, commit(a.turnId, agent)); // the commit touched n2
    expect(turns.get('a.chort')[0].artboards).toEqual(['n1']);
    const b = turns.begin({ actor: agent, file: 'a.chort', kind: 'read' });
    expect(turns.get('a.chort')[0].artboards).toEqual(['n1']);
    turns.end(agent, 'a.chort', b.callId); turns.close();
  });

  it('splits an in-flight actor after another actor commits and stop aborts both calls', () => {
    let time = 0;
    const events = createEvents();
    const turns = createTurns({ events, now: () => time });
    const first = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' });
    const b = turns.begin({ actor: other, file: 'a.chort', kind: 'write' });
    turns.end(other, 'a.chort', b.callId, commit(b.turnId, other));
    const second = turns.begin({ actor: agent, file: 'a.chort', kind: 'write' });
    expect(second.turnId).not.toBe(first.turnId);
    const rekeyed = turns.turnFor(first.callId);
    expect(rekeyed).toBe(second.turnId);
    turns.stop('a.chort', agent.id);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    expect(turns.get('a.chort').map(turn => turn.ended?.by)).toContain('stopped');
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'write' })).toThrow('stopped this turn');
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'read' })).not.toThrow();
    time = 15_001;
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'write' })).not.toThrow();
    turns.close();
  });

  it('isolates turns and STOP_HOLD by sessionId while letting reads proceed after Stop', () => {
    let time = 0;
    const turns = createTurns({ events: createEvents(), now: () => time });
    const s1 = turns.begin({ actor: agent, file: 'a.chort', kind: 'write', sessionId: 'sess-1' });
    const s2 = turns.begin({ actor: agent, file: 'a.chort', kind: 'write', sessionId: 'sess-2' });
    expect(s1.turnId).not.toBe(s2.turnId);
    turns.stop('a.chort', agent.id, 'sess-1');
    expect(s1.signal.aborted).toBe(true);
    expect(s2.signal.aborted).toBe(false);
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'write', sessionId: 'sess-1' })).toThrow('stopped this turn');
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'read', sessionId: 'sess-1' })).not.toThrow();
    expect(() => turns.begin({ actor: agent, file: 'a.chort', kind: 'write', sessionId: 'sess-2' })).not.toThrow();
    turns.rekey('a.chort', 'renamed.chort');
    expect(() => turns.begin({ actor: agent, file: 'renamed.chort', kind: 'write', sessionId: 'sess-1' })).toThrow('stopped this turn');
    time = 15_001;
    expect(() => turns.begin({ actor: agent, file: 'renamed.chort', kind: 'write', sessionId: 'sess-1' })).not.toThrow();
    turns.close();
  });
});

describe('API imports and turns (CORE-2)', () => {
  it('a CSS token import between two agent writes splits the agent turn', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-turns-import-'));
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    const turns = createTurns({ events, now: () => 0 });
    const api = createApi({ root, port: 0, files, open, agents: createAgents({ events, state }), turns });
    try {
      const file = (await files.create('Import')).file;
      await open.get(file);
      const a = turns.begin({ actor: agent, file, kind: 'write' }); turns.end(agent, file, a.callId, commit(a.turnId, agent));
      await api('tokens.importCss', { file, css: ':root { --brand: #f00; }' });
      const b = turns.begin({ actor: agent, file, kind: 'write' });
      expect(b.turnId).not.toBe(a.turnId);
      turns.end(agent, file, b.callId);
    } finally { turns.close(); await open.close(); await rm(root, { recursive: true, force: true }); }
  });
});
