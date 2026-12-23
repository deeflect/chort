import { createContext, useContext, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import '../gallery.css';

// Shared by the gallery sections. States come from data-force (tokens.css), set on the control after render.
export const STATES = ['', 'hover', 'pressed', 'focus'] as const;
export const FIELD = ['', 'hover', 'focus'] as const;
export const noop = () => {};

// True inside the whole /#gallery page. A section mounted alone (a Chort element) is live: it opens its overlay at once
// and drops its title, its forced-state cells and the rest label, since the pointer and the card's state strip show those.
export const Whole = createContext(false);
export const useWhole = () => useContext(Whole);

export function Cell({ force, label, children }: { force?: string; label: string; children: ReactNode }) {
  const cell = useRef<HTMLDivElement>(null), whole = useWhole();
  useLayoutEffect(() => { if (force) cell.current?.querySelector('.interactive, .field')?.setAttribute('data-force', force); });
  if (force && !whole) return null;
  return <div ref={cell} className="gallery-cell"><div className="gallery-sample">{children}</div>{(whole || label !== 'rest') && <span className="gallery-label">{label}</span>}</div>;
}

export function States({ render, disabled, selected, states = STATES }: { render: (props: { disabled?: boolean; selected?: boolean }) => ReactNode; disabled?: boolean; selected?: boolean; states?: readonly string[] }) {
  const whole = useWhole();
  return <>
    {states.map(state => <Cell key={state} force={state} label={state || 'rest'}>{render({})}</Cell>)}
    {disabled && whole && <Cell label="disabled">{render({ disabled: true })}</Cell>}
    {selected && <Cell label="selected">{render({ selected: true })}</Cell>}
  </>;
}

export function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="gallery-group">{useWhole() && <h2 className="gallery-title">{title}</h2>}<div className="gallery-grid">{children}</div></section>;
}

// Menus and popovers are fixed to the window; on the whole page each sits over its slot while the slot is in view.
export function Floating({ tall, wide, children }: { tall?: boolean; wide?: boolean; children: (anchor: DOMRect) => ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const scroller = slot.current!.closest('.gallery');
    const update = () => { const box = slot.current!.getBoundingClientRect(); setAnchor(!scroller || box.top >= 0 && box.bottom <= innerHeight ? new DOMRect(box.left, box.top - 4, 0, 0) : null); };
    update();
    scroller?.addEventListener('scroll', update);
    return () => scroller?.removeEventListener('scroll', update);
  }, []);
  return <div ref={slot} className={`gallery-slot${tall ? ' gallery-slot-tall' : ''}${wide ? ' gallery-slot-wide' : ''}`}>{anchor && children(anchor)}</div>;
}
