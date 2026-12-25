import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleUserRound } from 'lucide-react';
import type { FrameRect, Thread } from '../../../shared/code.ts';
import { Composer } from './BoardView.tsx';
import { PIN, ThreadPin } from './ThreadPin.tsx';
import { draftKey, sameAnchor, type Draft, type Pick, type Position } from './model.ts';
import { ThreadCard } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';
import './SystemComments.css';

type Frame = { id: string; mountId: string; el: HTMLIFrameElement };
type Box = { left: number; top: number; width: number; height: number; scale: number };
const WIDTH = 280;

// Comments over System's live cards: pins, the outline under the pointer, the composer and an open thread.
// It scrolls with the cards, so only a layout change moves it.
export function SystemComments({ frames, positions, state, draft, setDraft, hover, thread, openThread, onPosted, shown }: {
  shown: Record<string, string>;
  frames: Map<string, Frame>;
  positions: Record<string, Position[]>; // by mount: a split card shows one item in two frames
  state: ProjectState;
  draft: Draft | null;
  setDraft: (d: Draft | null) => void;
  hover: Pick | null;
  thread?: Thread;
  openThread: (id: string | null) => void;
  onPosted: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState<{ width: number; boxes: Record<string, Box>; host?: Box }>({ width: 0, boxes: {} });
  const host = draft?.kind === 'comment' ? draft.host : undefined;
  const measure = () => {
    const at = root.current!.getBoundingClientRect();
    const box = (el: HTMLElement): Box => {
      const r = el.getBoundingClientRect();
      return { left: r.left - at.left, top: r.top - at.top, width: r.width, height: r.height, scale: r.width / (el.offsetWidth || 1) };
    };
    const next = {
      width: root.current!.parentElement!.clientWidth,
      boxes: Object.fromEntries([...frames.values()].filter((f) => f.el.offsetWidth && root.current!.parentElement!.contains(f.el)).map((f) => [f.mountId, box(f.el)])),
      host: host?.isConnected ? box(host) : undefined,
    };
    setLayout((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
  };
  useLayoutEffect(measure);
  const mounted = [...frames.keys()].join();
  useEffect(() => {
    const seen = new ResizeObserver(measure);
    for (const el of root.current!.parentElement!.children) if (el !== root.current) seen.observe(el);
    for (const f of frames.values()) seen.observe(f.el);
    return () => seen.disconnect();
  }, [mounted, host]);

  const find = (mountId: string, a: { id?: string; source: string; instanceHint?: number }) =>
    positions[mountId]?.find((n) => (a.id ? n.id === a.id : sameAnchor(a, n)))?.rect;
  const point = (box: Box, rect: FrameRect, at: { x: number; y: number }) => ({ left: box.left + (rect.x + at.x) * box.scale, top: box.top + (rect.y + at.y) * box.scale });
  const outline = (box: Box, rect: FrameRect) => ({ left: box.left + rect.x * box.scale, top: box.top + rect.y * box.scale, width: rect.width * box.scale, height: rect.height * box.scale });
  const beside = ({ left, top }: { left: number; top: number }) => {
    const width = Math.min(WIDTH, layout.width - 16), room = layout.width - width - 8;
    return { left: Math.max(8, left + 14 > room ? Math.min(left - width - 14, room) : left + 14), top: Math.max(8, top - 12), width };
  };
  const cards = [...frames.values()].flatMap((f) => (layout.boxes[f.mountId] ? [{ ...f, box: layout.boxes[f.mountId] }] : []));

  const drafted = draft && layout.host && {
    box: layout.host,
    rect: find([...frames.values()].find((f) => f.el === host)?.mountId ?? '', draft.pick) ?? draft.pick.rect,
  };
  const pin = drafted && point(drafted.box, drafted.rect, draft!.pick.offset ?? { x: 0, y: drafted.rect.height });
  // The comment's element can be missing, such as a closed pop-up. The thread then opens at the card's corner.
  const on = thread && cards.filter((c) => c.id === thread.boardId);
  const card = on?.find((c) => find(c.mountId, thread!)) ?? on?.[0];
  const opened = card && find(card.mountId, thread!);
  return (
    <div ref={root} className="code-system-comments">
      {hover && !draft && cards.filter((c) => c.id === hover.boardId).map((c) => <div key={c.mountId} className="code-selection" style={outline(c.box, hover.rect)} />)}
      {drafted && <div className="code-selection" style={outline(drafted.box, drafted.rect)} />}
      {cards.flatMap((c) => state.threads.filter((t) => t.boardId === c.id && t.status === 'open').map((t) => {
        const rect = find(c.mountId, t), at = rect && point(c.box, rect, t.offset);
        if (!at || at.left < c.box.left || at.top < c.box.top || at.left > c.box.left + c.box.width || at.top > c.box.top + c.box.height) return null;
        return (
          <ThreadPin key={c.mountId + t.id} thread={t} at={at} below={at.top - c.box.top < PIN} open={() => openThread(thread?.id === t.id ? null : t.id)} />
        );
      }))}
      {pin && <>
        <span className={'code-pin code-draft-pin' + (pin.top - drafted.box.top < PIN ? ' is-below' : '')} style={pin}><CircleUserRound size={14} /></span>
        <Composer key={draftKey(draft!)} draft={draft!} state={state} style={beside(pin)} close={() => setDraft(null)} shown={shown[draft!.pick.boardId]} onPosted={onPosted} fallback={() => {}} />
      </>}
      {thread && card && (
        <div className="code-thread-pop" role="dialog" aria-label="Comment thread"
          style={beside(opened ? point(card.box, opened, thread.offset) : card.box)}
          onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); openThread(null); } }}>
          <ThreadCard state={state} thread={thread} onResolved={() => openThread(null)} close={() => openThread(null)} />
        </div>
      )}
    </div>
  );
}
