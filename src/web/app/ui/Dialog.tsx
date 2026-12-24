import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { IconButton } from './controls.tsx';
import { leaveFade } from './motion.ts';
import { Tooltip } from './Tooltip.tsx';
import './Dialog.css';

// The one modal shell: Escape and a scrim click close, Tab stays inside,
// focus goes back to the opener unless the closer moved it somewhere. size draws the panel, sm 480, md 640, lg 760 wide, for a DialogHead,
// DialogBody and DialogFoot (a form around them takes className="dialog-form"); without it className draws the whole panel.
export function Dialog({ label, size, className = '', busy = false, onClose, children }: { label: string; size?: 'sm' | 'md' | 'lg'; className?: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  // Read while rendering: an autoFocus field inside takes focus before any effect runs.
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useLayoutEffect(() => {
    const dialog = root.current!;
    if (!dialog.contains(document.activeElement)) dialog.focus();
    return () => { if (dialog.contains(document.activeElement) || document.activeElement === document.body) previous?.focus(); };
  }, []);
  return createPortal(<div ref={leaveFade} className="dialog-scrim" onPointerDown={event => { if (event.target === event.currentTarget && !busy) onClose(); }}>
    <div ref={root} className={size ? `dialog is-${size} ${className}` : className} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
      // A field that blurs itself to commit (nudge) would drop focus to the body, out of reach of Escape and Tab.
      onBlur={event => { if (!event.relatedTarget && root.current?.contains(event.target as Node)) setTimeout(() => { if (document.activeElement === document.body) root.current?.focus(); }); }}
      onKeyDown={event => {
        // Keys from a dialog or menu opened over this one arrive through the React tree; they are not ours.
        if (!root.current!.contains(event.target as Node)) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); if (!busy) onClose(); }
        if (event.key !== 'Tab') return;
        const focusable = [...root.current!.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
          .filter(element => element.tabIndex >= 0 && !element.matches(':disabled, [hidden], [aria-hidden="true"]') && !element.closest('[inert], [hidden], [aria-hidden="true"]') && getComputedStyle(element).visibility !== 'hidden' && element.getClientRects().length > 0);
        if (!focusable.length) { event.preventDefault(); root.current!.focus(); return; }
        const at = focusable.indexOf(document.activeElement as HTMLElement), next = at < 0 ? event.shiftKey ? focusable.length - 1 : 0 : (at + (event.shiftKey ? -1 : 1) + focusable.length) % focusable.length;
        event.preventDefault();
        focusable[next]?.focus();
      }}>
      {children}
    </div>
  </div>, document.body);
}

// Title left, close right; children (a search, a switch) sit between them.
export function DialogHead({ title, busy = false, onClose, children }: { title: ReactNode; busy?: boolean; onClose: () => void; children?: ReactNode }) {
  return <div className="dialog-head">
    <h2 className="dialog-title">{title}</h2>
    {children}
    <Tooltip label="Close" keys="Esc"><IconButton icon={X} label="Close" disabled={busy} onClick={() => { if (!busy) onClose(); }} /></Tooltip>
  </div>;
}

export function DialogBody({ className = '', children }: { className?: string; children: ReactNode }) {
  return <div className={`dialog-body ${className}`}>{children}</div>;
}

// A line of meta left, or the error in its place, then the buttons: a ghost Button before the primary one.
export function DialogFoot({ meta, error, children }: { meta?: ReactNode; error?: string; children: ReactNode }) {
  return <div className="dialog-foot">
    {error ? <span className="dialog-meta is-error" role="alert" title={error}>{error}</span> : <span className="dialog-meta">{meta}</span>}
    {children}
  </div>;
}
