// What opens at a comment pin: the shell shared by the draft composer and the thread popover, and the hover preview card.
// All sit beside the pin inside the canvas area (flipped left when there is no room) and re-place on every render, so they
// follow the pin through pan and zoom (the camera re-renders the pins), and on window resize. Hidden while the pin is out of view.
import { useEffect, useLayoutEffect, useReducer, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Trash2, X } from 'lucide-react';
import type { Comment } from '../../../shared/types.ts';
import { relativeTime } from '../logic.ts';
import { client, getUi } from '../store.ts';
import { IconButton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { getCamera, getPanCamera, onCamera } from './camera.ts';
import { replyLabel, type Camera, type Rect } from './logic.ts';
import { canvasBounds } from './Rulers.tsx';
import { Byline, deleteThread, Message, setStatus, ThreadReply } from './right/Comments.tsx';
import { closeMessage, openThread } from './state.ts';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

const EDGE = 12, GAP = 8, MAX_HEIGHT = 420; // a long thread stays a compact popover; its message list scrolls

type FloatBounds = { host: DOMRect; room: DOMRect; width: number; height: number };

function measureBounds(float: HTMLElement): FloatBounds | null {
  const host = document.querySelector('.overlay')?.getBoundingClientRect();
  if (!host) return null;
  const room = canvasBounds() ?? host; // clear of the ruler rails
  const maxHeight = `${Math.min(MAX_HEIGHT, room.height - 2 * EDGE)}px`;
  if (float.style.maxHeight !== maxHeight) float.style.maxHeight = maxHeight;
  return { host, room, width: float.offsetWidth, height: float.offsetHeight };
}

// pin is in overlay space (the canvas area's top-left); the float is fixed in the window but kept inside the canvas area.
// Out of view it is hidden, not unmounted, so the thread stays open and a typed reply survives until the pin returns.
function placeAt(pin: Rect, float: HTMLElement, cached?: FloatBounds | null): void {
  const bounds = cached ?? measureBounds(float);
  if (!bounds) return;
  const { host, room, width, height } = bounds;
  const visible = pin.x + pin.width > 0 && pin.x < host.width && pin.y + pin.height > 0 && pin.y < host.height;
  float.style.visibility = visible ? '' : 'hidden';
  float.inert = !visible; // out of view it takes no focus or typing; a focused reply hands the keyboard back to the canvas
  if (!visible && float.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
  const anchor = new DOMRect(host.left + pin.x, host.top + pin.y, pin.width, pin.height);
  let x = anchor.right + GAP;
  if (x + width > room.right - EDGE) x = anchor.left - GAP - width;
  x = Math.min(Math.max(x, room.left + EDGE), room.right - EDGE - width);
  const y = Math.min(Math.max(anchor.top, room.top + EDGE), room.bottom - EDGE - height);
  float.style.left = '0px';
  float.style.top = '0px';
  float.style.translate = `${Math.round(x)}px ${Math.round(y)}px`;
  float.style.transformOrigin = `${x > anchor.left ? 0 : width}px ${Math.round(Math.min(Math.max(anchor.top - y, 0), height))}px`; // opens from the pin's side
}

const livePin = (pin: Rect, base: Camera | null, cam: Camera | null): Rect =>
  base && cam && cam.zoom === base.zoom
    ? { ...pin, x: pin.x + (cam.x - base.x), y: pin.y + (cam.y - base.y) }
    : pin;

function useFollow(pin: Rect) {
  const ref = useRef<HTMLDivElement>(null);
  const pinRef = useRef(pin);
  const baseCam = useRef<Camera | null>(null);
  const boundsRef = useRef<FloatBounds | null>(null);
  pinRef.current = pin;
  // pin comes from PanFollow (committed pan camera), so offset it against live getCamera() while a pan hasn't settled.
  baseCam.current = getPanCamera();
  const [, resized] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    const onResize = () => { boundsRef.current = null; resized(); };
    addEventListener('resize', onResize);
    const el = ref.current;
    const observer = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => {
      if (!ref.current) return;
      boundsRef.current = measureBounds(ref.current);
      placeAt(livePin(pinRef.current, baseCam.current, getCamera()), ref.current, boundsRef.current);
    }) : null;
    if (el) observer?.observe(el);
    const stopCamera = onCamera(cam => {
      const float = ref.current, from = baseCam.current;
      if (!float || !from || cam.zoom !== from.zoom) return;
      placeAt(livePin(pinRef.current, from, cam), float, boundsRef.current);
    });
    return () => { removeEventListener('resize', onResize); observer?.disconnect(); stopCamera(); };
  }, []);
  useLayoutEffect(() => {
    if (!ref.current) return;
    boundsRef.current = measureBounds(ref.current);
    placeAt(livePin(pin, baseCam.current, getCamera()), ref.current, boundsRef.current);
  });
  return ref;
}

export function PinShell({ pin, label, head, onClose, onKeyDown, className = '', children }: { pin: Rect; label: string; head: ReactNode; onClose: () => void; onKeyDown?: (event: KeyboardEvent) => void; className?: string; children: ReactNode }) {
  const ref = useFollow(pin);
  return createPortal(<div ref={ref} className={`pin-float pin-shell ${className}`} role="dialog" aria-label={label} onKeyDown={onKeyDown}>
    <div className="pin-shell-head">
      {head}
      <Tooltip label="Close" keys="Esc"><IconButton icon={X} label="Close" size={14} onClick={onClose} /></Tooltip>
    </div>
    {children}
  </div>, document.body);
}

const previewText = (message: Comment['messages'][number]) =>
  message.text || (message.attachments?.length ? (message.attachments.length === 1 ? '1 image' : `${message.attachments.length} images`) : '');

// Preview on hover or keyboard focus. Not interactive; the pin's accessible description carries the same text.
export function PinCard({ pin, comment }: { pin: Rect; comment: Comment }) {
  const ref = useFollow(pin);
  const first = comment.messages[0], replies = replyLabel(comment);
  if (!first) return null;
  const body = previewText(first);
  return createPortal(<div ref={ref} className="pin-float pin-card" aria-hidden>
    <Byline message={first} />
    {body && <p className="thread-text">{body}</p>}
    {replies && <span className="pin-card-replies">{replies}</span>}
  </div>, document.body);
}

export const pinDescription = (comment: Comment) => {
  const first = comment.messages[0], replies = replyLabel(comment);
  return first ? `${first.author.name}, ${relativeTime(first.at)}: ${previewText(first)}${replies ? `. ${replies}` : ''}` : '';
};

const pinOf = (id: string) => document.querySelector<HTMLElement>(`.pin[data-thread="${CSS.escape(id)}"]`);

// The open thread at its pin. Esc and Close hand focus back to the pin; a click on the canvas, resolving or deleting closes it.
export function ThreadPopover({ file, pin, comment, label }: { file: string; pin: Rect; comment: Comment; label: string }) {
  const resolved = comment.status === 'resolved';
  const close = () => { pinOf(comment.id)?.focus(); openThread(null); };
  const toggle = () => { void setStatus(comment, resolved ? 'open' : 'resolved'); if (!resolved) close(); };
  useEffect(() => {
    const outside = (event: PointerEvent) => { if ((event.target as Element).closest?.('.viewport')) openThread(null); };
    // Escape with focus outside (the canvas): this runs before the canvas's window listener, which skips a prevented key. Out of view it leaves Esc to the canvas.
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector<HTMLElement>('.pin-thread')?.inert) { event.preventDefault(); close(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [comment.id]);
  // The canvas ignores keys from inside a dialog, so undo / redo is wired here; a field with text keeps its own undo.
  const key = (event: KeyboardEvent) => {
    if (!getUi().manualEditing || !(MAC ? event.metaKey : event.ctrlKey) || event.key.toLowerCase() !== 'z' || (event.target as HTMLTextAreaElement).value) return;
    event.preventDefault();
    closeMessage();
    if (event.shiftKey) client.redo(file); else client.undo(file);
  };
  return <PinShell pin={pin} label={`Comment on ${label}`} onClose={close} onKeyDown={key} className="pin-thread" head={<>
    <span className="mono pin-shell-title">{label}</span>
    <Tooltip label={resolved ? 'Reopen' : 'Resolve'}><IconButton icon={Check} label={resolved ? 'Reopen' : 'Resolve'} size={14} pressed={resolved} onClick={toggle} /></Tooltip>
    <Tooltip label="Delete thread"><IconButton icon={Trash2} label="Delete thread" size={14} onClick={() => { openThread(null); void deleteThread(comment); }} /></Tooltip>
  </>}>
    <div className="pin-thread-messages">{comment.messages.map((message, index) => <Message key={index} file={file} message={message} />)}</div>
    <ThreadReply file={file} comment={comment} autoFocus onEscape={close} />
  </PinShell>;
}
