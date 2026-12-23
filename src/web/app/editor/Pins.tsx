// Comment pins, Paper board 05: drawn in the canvas overlay, centred on each thread's saved click point (node top-left + offset)
// (active page only, whatever the Comments filter shows; open threads, resolved ones when the filter shows them, and the selected one). The draft pin carries the new-comment composer,
// the selected thread opens in a popover at its pin, and hovering or focusing a pin previews it (PinFloat.tsx).
// An area comment (Review UX p35) also outlines its region while drafted, hovered or open; the draft's corners resize it before posting.
import { useEffect, useMemo, useState, type PointerEvent } from 'react';
import { Check, User } from 'lucide-react';
import type { Operation } from '../../../shared/ops.ts';
import type { Attachment, CommentRegion } from '../../../shared/types.ts';
import { areaBetween, nodeLabel, pageOfNode, type Camera, type Rect } from './logic.ts';
import { client } from '../store.ts';
import { Logo } from '../ui/Logo.tsx';
import { PinCard, pinDescription, PinShell, ThreadPopover } from './PinFloat.tsx';
import { ReplyField } from './right/Comments.tsx';
import { endComment, keepDraft, openThread, run, startArea, useEditor, usePrefs } from './state.ts';

const CORNERS = ['nw', 'ne', 'sw', 'se'] as const;

// Posting collapses the draft to its new pin and keeps the comment tool; a failed post keeps the composer and its text.
function Composer({ anchor }: { anchor: Rect }) {
  const { file, draft } = useEditor();
  const post = async (text: string, attachments: Attachment[]) => {
    if (!draft) return false;
    const created = await run({ name: 'addComment', args: { nodeId: draft.nodeId, offset: draft.offset, ...(draft.region && { region: draft.region }), text, ...(attachments.length && { attachments }) } } as unknown as Operation);
    if (!created) { keepDraft(draft, text, attachments); return false; }
    endComment(draft);
    return true;
  };
  const title = draft?.region ? `Area · ${draft.region.width} × ${draft.region.height}` : 'New comment';
  const close = () => endComment(draft ?? undefined);
  return <PinShell pin={anchor} label={title} onClose={close} head={<span className="pin-shell-title">{title}</span>}>
    <ReplyField file={file} autoFocus initial={draft ?? undefined} onDraft={(text, files) => { if (draft) keepDraft(draft, text, files); }} placeholder="Add a comment" label="Comment" onSubmit={post} onEscape={close} onBlurEmpty={close} />
  </PinShell>;
}

export function Pins({ screen, camera, rev }: { screen: (id: string) => Rect | null; camera: Camera; rev?: number }) {
  const { file, doc, page, thread, draft } = useEditor();
  const prefs = usePrefs();
  const [hover, setHover] = useState<string | null>(null);
  // A wheel pan or zoom moves the pin from under the pointer without a pointerleave.
  useEffect(() => {
    if (!hover) return;
    const leave = () => setHover(null);
    addEventListener('wheel', leave, { capture: true, passive: true });
    return () => removeEventListener('wheel', leave, { capture: true });
  }, [hover]);
  const docRev = rev ?? client.documents.get(file)?.rev;
  const visible = useMemo(
    () => doc ? Object.values(doc.comments).filter(comment => pageOfNode(doc, comment.nodeId) === page && (prefs.comments && (comment.status === 'open' || prefs.threads.resolved) || comment.id === thread)) : [],
    [doc, docRev, page, prefs.comments, prefs.threads.resolved, thread],
  );
  if (!doc) return null;
  // No preview while a button is held (a drag or pan passing over) or space-panning.
  const enter = (id: string, buttons: number) => { if (!buttons && !document.querySelector('.is-panning')) setHover(id); };
  const leave = (id: string) => setHover(current => current === id ? null : current);
  // Screen top-left of a comment's anchor: its node, or the canvas origin for the current page.
  const origin = (id: string) => doc.pages[id] ? (id === page ? camera : null) : screen(id);
  const at = (id: string, offset: { x: number; y: number }) => {
    const o = origin(id);
    return o && { x: o.x + offset.x * camera.zoom - 12, y: o.y + offset.y * camera.zoom - 12, width: 24, height: 24 };
  };
  const areaAt = (id: string, region: CommentRegion) => {
    const o = origin(id);
    return o && { x: o.x + region.x * camera.zoom, y: o.y + region.y * camera.zoom, width: region.width * camera.zoom, height: region.height * camera.zoom };
  };
  const draftPin = draft && at(draft.nodeId, draft.offset);
  const draftArea = draft?.region && areaAt(draft.nodeId, draft.region);
  // A corner drag moves that corner against the opposite one; focus stays in the composer. The captured handle
  // carries the drag, so closing the draft mid-drag (Esc) drops it with the handle.
  const resize = (event: PointerEvent<HTMLElement>, corner: typeof CORNERS[number]) => {
    if (!draft?.region) return;
    event.preventDefault(); event.stopPropagation();
    const { nodeId, region } = draft, zoom = camera.zoom, x0 = event.clientX, y0 = event.clientY;
    const fixed = { x: corner.includes('w') ? region.x + region.width : region.x, y: corner.includes('n') ? region.y + region.height : region.y };
    const from = { x: corner.includes('w') ? region.x : region.x + region.width, y: corner.includes('n') ? region.y : region.y + region.height };
    const handle = event.currentTarget;
    handle.setPointerCapture(event.pointerId);
    handle.onpointermove = next => startArea(nodeId, areaBetween(fixed, { x: from.x + (next.clientX - x0) / zoom, y: from.y + (next.clientY - y0) / zoom }));
    handle.onpointerup = handle.onpointercancel = () => { handle.onpointermove = null; };
  };
  const pins = visible.flatMap(comment => { const pin = (doc.nodes[comment.nodeId] || doc.pages[comment.nodeId]) && at(comment.nodeId, comment.offset); return pin ? [{ comment, pin }] : []; });
  const open = pins.find(({ comment }) => comment.id === thread), card = hover !== thread && pins.find(({ comment }) => comment.id === hover);
  const shown = [!draft && open, card].flatMap(item => item ? [item.comment] : []);
  const place = (rect: Rect) => ({ left: 0, top: 0, transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.width, height: rect.height });
  return <>
    {shown.map(comment => { const rect = comment.region && areaAt(comment.nodeId, comment.region); return rect && <div key={comment.id} className="pin-area" aria-hidden style={place(rect)} />; })}
    {draftArea && <div className="pin-area" aria-hidden style={place(draftArea)}>
      {draft.sizing ? <span className="size-pill">{draft.region!.width} × {draft.region!.height}</span>
        : CORNERS.map(corner => <span key={corner} className={`handle handle-${corner}`} onPointerDown={event => resize(event, corner)} />)}
    </div>}
    {pins.map(({ comment, pin }) => {
      const first = comment.messages[0]?.author, author = first?.name ?? 'Comment';
      const resolved = comment.status === 'resolved', agent = first?.kind === 'agent';
      return <button key={comment.id} type="button" data-thread={comment.id} className={`pin${comment.id === thread ? ' is-selected' : ''}${resolved ? ' is-resolved' : agent ? ' is-agent' : ''}`} style={{ left: 0, top: 0, transform: `translate(${pin.x}px, ${pin.y}px)` }}
        aria-label={`${author} on ${doc.nodes[comment.nodeId]?.name ?? doc.pages[comment.nodeId]?.name ?? 'Canvas'}`} aria-pressed={comment.id === thread} aria-haspopup="dialog" aria-describedby={`pin-${comment.id}`}
        onPointerDown={event => { event.stopPropagation(); setHover(null); }} onClick={() => openThread(comment.id === thread ? null : comment.id)}
        onPointerEnter={event => enter(comment.id, event.buttons)} onPointerLeave={() => leave(comment.id)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setHover(comment.id); }} onBlur={() => leave(comment.id)}>
        {resolved ? <Check size={14} strokeWidth={1.5} aria-hidden /> : agent ? <Logo client={first.id} size={14} /> : <User size={14} strokeWidth={1.5} aria-hidden />}
        <span id={`pin-${comment.id}`} hidden>{pinDescription(comment)}</span>
      </button>;
    })}
    {!draft && open && <ThreadPopover key={open.comment.id} file={file} pin={open.pin} comment={open.comment} label={nodeLabel(doc, open.comment.nodeId)} />}
    {!draft && card && <PinCard pin={card.pin} comment={card.comment} />}
    {draftPin && <>
      <span className="pin is-selected" onPointerDown={event => event.preventDefault()} style={{ left: 0, top: 0, transform: `translate(${draftPin.x}px, ${draftPin.y}px)` }} aria-hidden><User size={14} strokeWidth={1.5} /></span>
      {!draft.sizing && <Composer key={`${page}:${draft.seq ?? 0}`} anchor={draftPin} />}
    </>}
  </>;
}
