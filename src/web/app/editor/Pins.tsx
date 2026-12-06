// Comment pins, Paper board 05: drawn in the canvas overlay, centred on each thread's saved click point (node top-left + offset)
// (current page only; open threads, resolved ones when the filter shows them, and the selected one). The draft pin carries the new-comment composer,
// the selected thread opens in a popover at its pin, and hovering or focusing a pin previews it (PinFloat.tsx).
import { useEffect, useMemo, useState } from 'react';
import { Check, User } from 'lucide-react';
import type { Operation } from '../../../shared/ops.ts';
import type { Attachment } from '../../../shared/types.ts';
import type { Camera, Rect } from './logic.ts';
import { client } from '../store.ts';
import { Logo } from '../ui/Logo.tsx';
import { nodeLabel } from './logic.ts';
import { PinCard, pinDescription, PinShell, ThreadPopover } from './PinFloat.tsx';
import { ReplyField } from './right/Comments.tsx';
import { endComment, openThread, run, selectThread, setTool, showTab, useEditor, usePrefs } from './state.ts';

// addComment's result does not carry the thread id, so wait for the new comment to arrive in the doc.
function newThread(file: string, before: Set<string>, nodeId: string): Promise<string | null> {
  const find = () => Object.values(client.documents.get(file)?.doc.comments ?? {}).find(comment => !before.has(comment.id) && comment.nodeId === nodeId)?.id;
  return new Promise(resolve => {
    const found = find();
    if (found) return resolve(found);
    const stop = client.onChange(() => { const id = find(); if (id) { stop(); clearTimeout(timer); resolve(id); } });
    const timer = setTimeout(() => { stop(); resolve(null); }, 2000);
  });
}

function Composer({ anchor }: { anchor: Rect }) {
  const { file, doc, draft } = useEditor();
  const post = async (text: string, attachments: Attachment[]) => {
    if (!draft || !doc) return;
    const before = new Set(Object.keys(doc.comments));
    const created = await run({ name: 'addComment', args: { nodeId: draft.nodeId, offset: draft.offset, text, ...(attachments.length && { attachments }) } } as unknown as Operation);
    endComment();
    if (!created) return;
    setTool('select');
    showTab('comments');
    const id = await newThread(file, before, draft.nodeId);
    if (id) selectThread(id);
  };
  return <PinShell pin={anchor} label="New comment" onClose={endComment} head={<span className="pin-shell-title">New comment</span>}>
    <ReplyField file={file} autoFocus placeholder="Add a comment" label="Comment" onSubmit={(text, attachments) => void post(text, attachments)} onEscape={endComment} onBlurEmpty={endComment} />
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
    () => doc ? Object.values(doc.comments).filter(comment => prefs.comments && (comment.status === 'open' || prefs.threads.resolved) || comment.id === thread) : [],
    [doc, docRev, prefs.comments, prefs.threads.resolved, thread],
  );
  if (!doc) return null;
  // No preview while a button is held (a drag or pan passing over) or space-panning.
  const enter = (id: string, buttons: number) => { if (!buttons && !document.querySelector('.is-panning')) setHover(id); };
  const leave = (id: string) => setHover(current => current === id ? null : current);
  const at = (id: string, offset: { x: number; y: number }) => {
    if (doc.pages[id]) {
      return id === page ? { x: offset.x * camera.zoom + camera.x - 12, y: offset.y * camera.zoom + camera.y - 12, width: 24, height: 24 } : null;
    }
    const rect = screen(id);
    return rect && { x: rect.x + offset.x * camera.zoom - 12, y: rect.y + offset.y * camera.zoom - 12, width: 24, height: 24 };
  };
  const draftPin = draft && at(draft.nodeId, draft.offset);
  const pins = visible.flatMap(comment => { const pin = (doc.nodes[comment.nodeId] || doc.pages[comment.nodeId]) && at(comment.nodeId, comment.offset); return pin ? [{ comment, pin }] : []; });
  const open = pins.find(({ comment }) => comment.id === thread), card = hover !== thread && pins.find(({ comment }) => comment.id === hover);
  return <>
    {pins.map(({ comment, pin }) => {
      const first = comment.messages[0]?.author, author = first?.name ?? 'Comment';
      const resolved = comment.status === 'resolved', agent = first?.kind === 'agent';
      return <button key={comment.id} type="button" data-thread={comment.id} className={`pin${comment.id === thread ? ' is-selected' : ''}${resolved ? ' is-resolved' : agent ? ' is-agent' : ''}`} style={{ left: 0, top: 0, transform: `translate(${pin.x}px, ${pin.y}px)` }}
        aria-label={`${author} on ${doc.nodes[comment.nodeId]?.name ?? doc.pages[comment.nodeId]?.name ?? 'Canvas'}`} aria-pressed={comment.id === thread} aria-haspopup="dialog" aria-describedby={`pin-${comment.id}`}
        onPointerDown={event => { event.stopPropagation(); setHover(null); }} onClick={() => openThread(comment.id === thread ? null : comment.id)}
        onPointerEnter={event => enter(comment.id, event.buttons)} onPointerLeave={() => leave(comment.id)}
        onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setHover(comment.id); }} onBlur={() => leave(comment.id)}>
        {resolved ? <Check size={12} strokeWidth={2} aria-hidden /> : agent ? <Logo client={first.id} size={14} /> : <User size={12} strokeWidth={2} aria-hidden />}
        <span id={`pin-${comment.id}`} hidden>{pinDescription(comment)}</span>
      </button>;
    })}
    {!draft && open && <ThreadPopover key={open.comment.id} file={file} pin={open.pin} comment={open.comment} label={nodeLabel(doc, open.comment.nodeId)} />}
    {!draft && card && <PinCard pin={card.pin} comment={card.comment} />}
    {draftPin && <>
      <span className="pin is-selected" style={{ left: 0, top: 0, transform: `translate(${draftPin.x}px, ${draftPin.y}px)` }} aria-hidden><User size={12} strokeWidth={2} /></span>
      <Composer anchor={draftPin} />
    </>}
  </>;
}
