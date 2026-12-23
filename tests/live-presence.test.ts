import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Manifest, SystemUsage } from '../src/shared/code.ts';
import type { Actor, Doc, Turn } from '../src/shared/types.ts';
import { createEvents, type Events } from '../src/core/events.ts';
import { createTurns } from '../src/core/turns.ts';

vi.mock('../src/web/client/mirror.ts', () => ({ ClientMirror: class {} }));
vi.stubGlobal('document', { createElement: () => ({}), documentElement: {} });
vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {} }));
const { shownTurn, WorkspaceClient } = await import('../src/web/client/state.ts');
const { liveTurns } = await import('../src/web/app/logic.ts');
const { targetLabel, workingPages } = await import('../src/web/app/editor/turns.ts');
const { changedBoards, changesSince, LINGER, stepWork } = await import('../src/web/app/code/presence.ts');
const { durationMs } = await import('../src/web/app/ui/motion.ts');

const agent = (id: string): Actor => ({ kind: 'agent', id, name: id });
const turn = (id: string, extra: Partial<Turn> = {}): Turn => ({ id, file: 'a.chort', actor: agent(id), startedAt: '2026-12-22T10:00:00.000Z', state: 'running', status: 'drawing', artboards: [], targets: [], touched: {}, ...extra });

describe('duration tokens', () => {
  it('reads milliseconds and the seconds the built stylesheet writes', () => {
    const tokens: Record<string, string> = { '--a': '.3s', '--b': ' 300ms', '--c': '0s', '--d': '0ms' };
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: (name: string) => tokens[name] ?? '' }));
    expect(['--a', '--b', '--c', '--d', '--none'].map(durationMs)).toEqual([300, 300, 0, 0, 0]);
  });
});

describe('several agents in one file', () => {
  it('sends every running turn oldest first, whoever called last', () => {
    let time = 0;
    const events = createEvents(), seen: Events['turn'][] = [];
    events.on('turn', event => seen.push(event));
    const turns = createTurns({ events, now: () => time });
    const begin = (id: string) => turns.begin({ actor: agent(id), file: 'a.chort', kind: 'write' });
    const ids = () => seen.at(-1)!.turns!.map(({ actor }) => actor.id);
    begin('codex'); time = 5; const second = begin('grok'); time = 9; begin('codex');
    expect(ids()).toEqual(['codex', 'grok']);
    expect(turns.running('a.chort').map(({ actor }) => actor.id)).toEqual(['codex', 'grok']);
    turns.stop('a.chort', 'codex');
    expect(ids()).toEqual(['grok']);
    turns.end(agent('grok'), 'a.chort', second.callId, undefined, { settle: true });
    expect(seen.at(-1)).toMatchObject({ turn: { state: 'idle' }, turns: [] });
    turns.close();
  });

  it('keeps the turn on show while it runs, then the oldest one running, then the one that ended', () => {
    const [a, b] = [turn('a'), turn('b')], ended = turn('b', { state: 'idle' });
    expect(shownTurn(b, a, [a, b])).toBe(b);
    expect(shownTurn(b, ended, [a])).toBe(a);
    expect(shownTurn(b, ended, [])).toBe(ended);
    expect(shownTurn(null, a)).toBe(a);
    expect(liveTurns(a, [a, b])).toEqual([a, b]);
    expect(liveTurns(ended)).toEqual([]);
  });

  it('marks each page an agent is on and names a layer on another page with its page', () => {
    const doc = { pages: { p: { id: 'p', name: 'Home' }, q: { id: 'q', name: 'Pricing' } }, nodes: { x: { id: 'x', name: 'Hero', parent: 'p' }, y: { id: 'y', name: 'Plans', parent: 'q' }, z: { id: 'z', name: 'Title', parent: 'y' } } } as unknown as Doc;
    const [a, b] = [turn('a', { artboards: ['x'] }), turn('b', { targets: ['z'] })];
    expect([...workingPages(doc, [a, b])].map(([page, { id }]) => [page, id])).toEqual([['p', 'a'], ['q', 'b']]);
    expect([targetLabel(doc, 'z', 'p'), targetLabel(doc, 'z', 'q'), targetLabel(doc, 'z'), targetLabel(doc, 'gone', 'p')]).toEqual(['Pricing / Title', 'Title', 'Title', null]);
  });
});

it('takes the agent list from the message, so a call shorter than a refetch still shows', () => {
  const list = [{ id: 'codex', name: 'Codex', firstSeen: '', lastSeen: '', turn: { file: 'site.chort-code', status: 'checking' as const, targets: ['home'] } }];
  const client = { agents: [], refreshAgents: vi.fn(), emit: vi.fn() };
  (WorkspaceClient.prototype as any).message.call(client, { type: 'agents', list });
  expect(client.agents).toBe(list);
  expect(client.refreshAgents).not.toHaveBeenCalled();
});

describe('Code presence', () => {
  const file = 'site.chort-code';
  const at = (id: string, targets: string[], status: Turn['status'] = 'checking', where = file) => ({ id, name: id, firstSeen: '', lastSeen: '', turn: { file: where, status, targets } });

  it('keeps what a call named for LINGER after it, and the first agent first', () => {
    let step = stepWork([], [at('codex', ['home']), at('grok', [], 'reading'), at('other', ['home'], 'drawing', 'else.chort')], file, 1000);
    expect(step.calls.map(({ agent, target, state }) => [agent, target, state])).toEqual([['codex', 'home', 'checking'], ['grok', null, 'reading']]);
    expect(step.wake).toBeNull();
    step = stepWork(step.calls, [at('grok', [], 'reading')], file, 5000);
    expect(step.calls.map(({ agent, running }) => [agent, running])).toEqual([['codex', false], ['grok', true]]);
    expect(step.wake).toBe(5000 + LINGER); // from the end of the call, however long it ran
    // Named again while it lingers: it never left.
    step = stepWork(step.calls, [at('codex', ['home'], 'reading')], file, 6000);
    expect(step.calls[0]).toMatchObject({ target: 'home', state: 'reading', running: true });
    step = stepWork(step.calls, [], file, 6100);
    expect(stepWork(step.calls, [], file, 6100 + LINGER)).toEqual({ calls: [], wake: null });
  });

  it('maps a changed source file to the boards that show it', () => {
    const manifest = { version: 1, boards: ['home', 'price', 'about'].map(id => ({ id, name: id, module: `boards/${id}.board.tsx`, export: 'B', viewports: [] })),
      shared: [{ key: 'k', path: 'src/layouts/Page.astro', boards: ['about'] }],
      system: { elements: [{ id: 'button', name: 'Button', module: 'boards/button.tsx', export: 'B', source: 'src/ui/button.tsx' }] } } as unknown as Manifest;
    const usage = { items: { button: { usedBy: ['price', 'home'] } }, unregisteredRepeats: [{ source: 'src/card.tsx', usedBy: ['price'] }], unusedItems: [] } as unknown as SystemUsage;
    const on = (...paths: string[]) => changedBoards(paths, manifest, usage);
    expect(on('boards/price.board.tsx')).toEqual(['price']);
    expect(on('src/ui/button.tsx')).toEqual(['home', 'price']);
    expect(on('src/layouts/Page.astro', 'src/card.tsx')).toEqual(['price', 'about']);
    expect(on('src/globals.css')).toEqual([]);
  });

  it('reports each change once, not what was there at the first poll, and starts over with a restarted preview', () => {
    const changes = [{ revision: 1, path: 'a.tsx' }, { revision: 2, path: 'b.tsx' }, { revision: 3, path: 'b.tsx' }];
    const status = { running: true, origin: null, error: null, revision: 3, changes };
    expect(changesSince(undefined, status)).toEqual([]);
    expect(changesSince(1, status)).toEqual(['b.tsx']);
    expect(changesSince(3, status)).toEqual([]);
    expect(changesSince(9, { ...status, revision: 1, changes: changes.slice(0, 1) })).toEqual(['a.tsx']);
  });
});

afterEach(() => { vi.stubGlobal('getComputedStyle', undefined); });
