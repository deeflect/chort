import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, User } from 'lucide-react';
import { useAgent } from './agent.ts';
import { PINS, type PinId } from './mischief.ts';

const GAP = 8; // the card's gap to the pin and to the viewport edge

type Box = { left: number; top: number; right: number; bottom: number };

// Where the card goes, as the app's PinFloat places it: right of the pin and top-aligned with it, flipped left when there is no room, kept inside `area`.
export function placeCard(pin: Box, w: number, h: number, area: Box): { x: number; y: number } {
  let x = pin.right + GAP;
  if (x + w > area.right) x = pin.left - GAP - w;
  return { x: Math.min(Math.max(x, area.left), area.right - w), y: Math.min(Math.max(pin.top, area.top), area.bottom - h) };
}

// Dee's comment pin, as the app draws a person's pin, centred on the top-right corner of its parent (the piece it is about; `style` nudges the corner).
// Hover or keyboard focus opens the read-only card beside it, flipped to stay in the viewport; Esc or leaving closes it. `land` lands it with a row it is not inside of.
export function Pin({ id, land, style }: { id: PinId; land?: string; style?: CSSProperties }) {
  const pin: { time: string; text: string; resolved?: boolean } = PINS[id];
  const resolved = useAgent().resolved.includes(id) || pin.resolved;
  const [open, setOpen] = useState(false);
  const [spot, setSpot] = useState<CSSProperties>({ visibility: 'hidden' });
  const at = useRef<HTMLSpanElement>(null), card = useRef<HTMLDivElement>(null);
  const show = () => { setSpot({ visibility: 'hidden' }); setOpen(true); };
  useLayoutEffect(() => {
    if (!open || !at.current || !card.current) return;
    const pin = at.current.getBoundingClientRect();
    const { x, y } = placeCard(pin, card.current.offsetWidth, card.current.offsetHeight, { left: GAP, top: GAP, right: innerWidth - GAP, bottom: innerHeight - GAP });
    setSpot({ left: x - pin.left, top: y - pin.top });
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    addEventListener('keydown', escape);
    return () => removeEventListener('keydown', escape);
  }, [open]);
  return <span className="pin-at" ref={at} style={style} data-land={land} data-bare={land !== undefined || undefined}>
    <button type="button" className={`pin${resolved ? ' is-resolved' : ''}`} aria-label="Comment from Dee" aria-describedby={`pin-${id}`}
      onPointerEnter={show} onPointerLeave={() => setOpen(false)} onFocus={event => { if (event.currentTarget.matches(':focus-visible')) show(); }} onBlur={() => setOpen(false)}>
      {resolved ? <Check size={12} strokeWidth={2} aria-hidden /> : <User size={12} strokeWidth={2} aria-hidden />}
      <span id={`pin-${id}`} hidden>{`Dee, ${pin.time}: ${pin.text}${resolved ? '. Resolved' : ''}`}</span>
    </button>
    {open && <div className="pin-card" ref={card} style={spot} aria-hidden>
      <div className="thread-head">
        <span className="author-tile"><img src="/dee.jpg" alt="" width={20} height={20} /></span>
        <span className="thread-author">Dee</span>
        <span className="mono thread-time">{pin.time}</span>
      </div>
      <p className="thread-text">{pin.text}</p>
    </div>}
  </span>;
}
