import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { aside } from './float.ts';

// Detail popover: opened from the right panel it sits left of the panel, top-aligned with its anchor; elsewhere under the anchor.
// Escape and outside click close it, and focus goes back to whatever opened it.
export function Popover({ anchor, label, onClose, children, className = '' }: { anchor: DOMRect; label: string; onClose: () => void; children: ReactNode; className?: string }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    return () => { if (opener?.isConnected) opener.focus(); };
  }, []);
  useLayoutEffect(() => { aside(anchor, root.current!, 8); root.current!.querySelector<HTMLElement>('input, button')?.focus(); }, [anchor]);
  useLayoutEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as globalThis.Node) && !(event.target as HTMLElement).closest?.('.menu, .colour, .picker')) onClose(); };
    // Escape with focus outside closes this first; the canvas skips a prevented key.
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) { event.preventDefault(); onClose(); } };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside, true); document.removeEventListener('keydown', escape); };
  }, [onClose]);
  return createPortal(<div ref={root} className={`ins-pop ${className}`} role="dialog" aria-label={label} onKeyDown={event => {
    if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); }
    else if (event.key === 'Enter' && (event.target as HTMLElement).matches('input')) { (event.target as HTMLElement).blur(); onClose(); } // the field commits on blur
  }}>{children}</div>, document.body);
}
