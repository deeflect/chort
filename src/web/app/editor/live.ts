// Live state of an agent turn as the person sees it: the footer word and the changed dots.
// The pure parts (footerState, changedDots, pageColor, stepMarks) live in logic.ts, tested in tests/ui-editor.test.ts.
import { useEffect, useRef, useState } from 'react';
import type { Turn } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { changedDots, DOT_LIFE, stepMarks, type Marks } from './logic.ts';

export { END_SHOWN, footerState, pageColor, WORDS } from './logic.ts';

// Relative luminance above the point where black text beats white; any CSS colour, read back from a 1px canvas.
let probe: CanvasRenderingContext2D | null | undefined;
export function isLight(color: string): boolean {
  if (!color) return false;
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probe) return false;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = '#000';
  probe.fillStyle = color;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  const lin = (c: number) => (c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return a > 127 && 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.18;
}

// Session-only client state. endSeen: when a turn's end arrived while this client watched it run.
// cleared: per ended turn, the nodes whose dots the person cleared by selecting or editing them.
const runningSeen = new Set<string>(), endSeen = new Map<string, number>(), cleared = new Map<string, Set<string>>();
const endKey = (turn: Turn | null | undefined) => turn?.ended ? `${turn.id} ${turn.ended.at}` : '';
const noteTurn = (turn: Turn | null | undefined) => {
  if (turn?.actor.kind !== 'agent') return;
  if (!turn.ended) runningSeen.add(turn.id);
  else if (runningSeen.has(turn.id) && !endSeen.has(endKey(turn))) endSeen.set(endKey(turn), Date.now());
};
client.socket.onMessage(message => { if (message.type === 'turn' || message.type === 'snapshot') noteTurn(message.turn); });
export const endSeenAt = (turn: Turn | null) => endSeen.get(endKey(turn));

// True when a dot was cleared.
export function clearDots(turn: Turn | null | undefined, ids: string[]): boolean {
  const key = endKey(turn), set = cleared.get(key) ?? new Set<string>();
  const fresh = key ? ids.filter(id => turn!.touched[id] && !set.has(id)) : [];
  fresh.forEach(id => set.add(id));
  if (fresh.length) cleared.set(key, set);
  return fresh.length > 0;
}
client.onCommit(commit => { if (commit.actor.kind === 'human') clearDots(client.documents.get(commit.file)?.turn, Object.keys(commit.touched)); });

// Re-renders the caller at `at` (ms epoch), for states that expire.
export function useWake(at: number | null | undefined): void {
  const [, wake] = useState(0);
  useEffect(() => {
    if (!at || at <= Date.now()) return;
    const timer = setTimeout(() => wake(n => n + 1), at - Date.now() + 20);
    return () => clearTimeout(timer);
  }, [at]);
}

// The one read of the changed dots, for the layer rows and the Styles fields.
export function useDots(turn: Turn | null): Turn['touched'] {
  useWake(turn?.ended ? Date.parse(turn.ended.at) + DOT_LIFE : null);
  return changedDots(turn, cleared.get(endKey(turn)) ?? new Set(), Date.now());
}

// Live marks over `ids` (stepMarks): every id still shown, and those fading out.
export function useMarks(ids: readonly string[], hold?: number): { shown: string[]; leaving: string[] } {
  const marks = useRef<Marks>({});
  const step = stepMarks(marks.current, ids, Date.now(), hold);
  marks.current = step.marks;
  useWake(step.wake);
  return { shown: Object.keys(step.marks), leaving: step.leaving };
}

// useMarks over what running turns name, with the turn that named each: a mark that outlives its call keeps that call's status.
export function useTurnMarks(turns: Turn[], key: 'targets' | 'artboards', hold?: number): { shown: string[]; leaving: string[]; by: Map<string, Turn> } {
  const by = useRef(new Map<string, Turn>()).current;
  const ids = [...new Set(turns.flatMap(turn => turn[key]))];
  for (const id of ids) by.set(id, turns.find(turn => turn[key].includes(id))!);
  const marks = useMarks(ids, hold);
  for (const id of by.keys()) if (!marks.shown.includes(id)) by.delete(id);
  return { ...marks, by };
}

