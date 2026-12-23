// Who works in an open Code project, and where. The pure parts (stepWork, changedBoards) are tested in tests/live-presence.test.ts.
import { useRef } from 'react';
import type { Manifest, Status, SystemUsage } from '../../../shared/code.ts';
import type { AgentRecord } from '../ui/Agents.tsx';
import { useMarks, useWake } from '../editor/live.ts';
import { useClient } from '../store.ts';

export type WorkState = 'working' | 'drawing' | 'reading' | 'checking' | 'waiting';
type Call = { agent: string; name: string; target: string | null; state: WorkState; running: boolean; at: number };
// A Code call is over in milliseconds and the agent is on its way to the next, so what it named stays marked this long after it.
export const LINGER = 2500;

// The calls to show at `now`, first agent first, and when to look again. `calls` is what the last step returned.
export function stepWork(calls: Call[], agents: readonly AgentRecord[], file: string, now: number): { calls: Call[]; wake: number | null } {
  const live = agents.flatMap(({ id, name, turn }): Call[] => turn?.file !== file ? [] :
    (turn.targets?.length ? turn.targets : [null]).map(target => ({ agent: id, name, target, state: turn.status ?? 'working', running: true, at: now })));
  const same = (a: Call) => (b: Call) => a.agent === b.agent && a.target === b.target;
  const kept = calls.flatMap(call => {
    const again = live.find(same(call));
    if (again) return [again];
    const ended = call.running ? { ...call, running: false, at: now } : call;
    return now - ended.at < LINGER ? [ended] : [];
  });
  const next = [...kept, ...live.filter(call => !kept.some(same(call)))];
  const ends = next.filter(call => !call.running).map(call => call.at + LINGER);
  return { calls: next, wake: ends.length ? Math.min(...ends) : null };
}

export type CodeWork = {
  lead: Pick<Call, 'name' | 'target' | 'state'> | null; // the first agent's latest call
  others: number;
  on: Record<string, WorkState>; // per board or System item a call named
  marks: { shown: string[]; leaving: string[] }; // the same, and those fading out
};
export function useCodeWork(file: string): CodeWork {
  const last = useRef<Call[]>([]);
  const { calls, wake } = stepWork(last.current, useClient().agents, file, Date.now());
  last.current = calls;
  useWake(wake);
  const on: CodeWork['on'] = {};
  for (const { target, state } of calls) if (target) on[target] ??= state;
  const own = calls.filter(({ agent }) => agent === calls[0].agent);
  return {
    lead: own.find(({ running }) => running) ?? own.sort((a, b) => b.at - a.at)[0] ?? null,
    others: Math.max(0, new Set(calls.map(({ agent }) => agent)).size - 1),
    on, marks: useMarks(Object.keys(on), 0),
  };
}

// The boards that show a changed source file: their own module, a file they share, or a System item or repeated component they use.
export function changedBoards(paths: readonly string[], manifest: Manifest, usage?: SystemUsage): string[] {
  const hit = (source?: string) => !!source && paths.includes(source.split(':')[0]);
  const ids = new Set([
    ...manifest.boards.filter(board => hit(board.module)).map(board => board.id),
    ...(manifest.shared ?? []).filter(shared => hit(shared.path)).flatMap(shared => shared.boards),
    ...[...manifest.system?.elements ?? [], ...manifest.system?.components ?? []]
      .filter(item => hit(item.module) || hit(item.source)).flatMap(item => usage?.items[item.id]?.usedBy ?? []),
    ...(usage?.unregisteredRepeats ?? []).filter(repeat => hit(repeat.source)).flatMap(repeat => repeat.usedBy),
  ]);
  return manifest.boards.filter(board => ids.has(board.id)).map(board => board.id);
}

// The source files changed since the last poll. A restarted preview counts revisions from one again.
export const changesSince = (revision: number | undefined, status: Status): string[] =>
  revision === undefined ? [] : [...new Set((status.changes ?? []).filter(change => change.revision > ((status.revision ?? 0) < revision ? 0 : revision)).map(change => change.path))];
