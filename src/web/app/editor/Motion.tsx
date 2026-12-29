import { useMemo, useSyncExternalStore } from 'react';
import { Play, Square } from 'lucide-react';
import { boardMotionLengths } from '../../../shared/motion.ts';
import type { Doc } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { Chip } from '../ui/Chip.tsx';
import './Motion.css';

// The one board that is playing, in which file, and where it is. It plays once and stops on the design at rest.
let playing: { file: string; board: string; at: number } | null = null;
let frame = 0;
const listeners = new Set<() => void>();
const set = (next: typeof playing) => { playing = next; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const isMotionPlaying = () => playing !== null;

// A time in hundredths within [min, max]; the top rounds down, so start + duration never passes MAX_MOTION_SECONDS.
export const clampMotionTime = (value: number, min: number, max: number) =>
  Math.min(Math.floor(max * 100 + 1e-9) / 100, Math.max(min, Math.round(value * 100) / 100));

export function stopMotion(): void {
  if (!playing) return;
  cancelAnimationFrame(frame);
  // Unscoped, so a layer moved out of the board mid-play rests too; another file's mirror holds nothing of this play.
  if (client.mirror.file === playing.file) client.mirror.renderer.setMotion(null);
  set(null);
}

const motionLengthsByDoc = new WeakMap<Doc, { rev: number; lengths: Map<string, number> }>();
function boardLengthsFor(doc: Doc, rev: number | undefined): Map<string, number> {
  const cached = motionLengthsByDoc.get(doc);
  if (cached && rev !== undefined && cached.rev === rev) return cached.lengths;
  const lengths = boardMotionLengths(doc);
  if (rev !== undefined) motionLengthsByDoc.set(doc, { rev, lengths });
  return lengths;
}

// Plays to the board's live length, so clearing or shortening its motion mid-play ends it.
export function playMotion(board: string): void {
  stopMotion();
  const { file } = client.mirror;
  let started = 0, rev = -1, seconds = 0;
  const tick = (now: number) => {
    started ||= now;
    const at = (now - started) / 1000, open = client.mirror.file === file ? client.documents.get(file) : undefined;
    if (open && open.rev !== rev) { rev = open.rev; seconds = boardLengthsFor(open.doc, rev).get(board) ?? 0; }
    if (!open || at >= seconds || !client.mirror.renderer.element(board)) return stopMotion();
    client.mirror.renderer.setMotion(at, board);
    set({ file, board, at });
    frame = requestAnimationFrame(tick);
  };
  set({ file, board, at: 0 });
  frame = requestAnimationFrame(tick);
}

const label = (seconds: number) => `${seconds.toFixed(1)} s`;

// The chip needs the board's label room: none when another board's label covers it or the board is narrow, unless it is playing.
export const MOTION_PLAY_MIN_WIDTH = 64;
export const motionPlayShown = (width: number, covered: boolean, isPlaying: boolean) => isPlaying || !covered && width >= MOTION_PLAY_MIN_WIDTH;

// Play and length at the top right of a board, only on boards that move.
export function MotionPlay({ doc, id, rect, covered }: { doc: Doc; id: string; rect: { x: number; y: number; width: number }; covered: boolean }) {
  // The doc is patched in place, so its rev is what changes when motion does.
  const rev = client.documents.get(client.mirror.file)?.rev;
  const seconds = useMemo(() => boardLengthsFor(doc, rev).get(id) ?? 0, [doc, rev, id]);
  const snap = () => playing?.file === client.mirror.file && playing.board === id ? label(playing.at) : null;
  const at = useSyncExternalStore(subscribe, snap, snap);
  if (!seconds || !motionPlayShown(rect.width, covered, at !== null)) return null;
  // Placed with standalone `translate` so `:active { scale: 0.97 }` scales in place instead of multiplying the offset.
  return <Chip icon={at === null ? Play : Square} className="motion-play" aria-label={at === null ? `Play motion, ${label(seconds)}` : 'Stop motion'}
    style={{ left: 0, top: 0, translate: `calc(${rect.x + rect.width}px - 100%) ${rect.y - 26}px` }}
    onPointerDown={event => event.stopPropagation()} onClick={() => at === null ? playMotion(id) : stopMotion()}>
    {at ?? label(seconds)}
  </Chip>;
}
