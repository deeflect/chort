import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

// The one modal shell (scrim and surface styles in Editor.css): Escape and a scrim click close, Tab stays inside,
// focus goes back to the opener unless the closer moved it somewhere.
export function Dialog({ label, className, onClose, children }: { label: string; className: string; onClose: () => void; children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  // Read while rendering: an autoFocus field inside takes focus before any effect runs.
  const [previous] = useState(() => document.activeElement as HTMLElement | null);
  useLayoutEffect(() => {
    const dialog = root.current!;
    if (!dialog.contains(document.activeElement)) dialog.focus();
    return () => { if (dialog.contains(document.activeElement) || document.activeElement === document.body) previous?.focus(); };
  }, []);
  return createPortal(<div className="shortcuts-scrim" onPointerDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={root} className={className} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}
      // A field that blurs itself to commit (nudge) would drop focus to the body, out of reach of Escape and Tab.
      onBlur={event => { if (!event.relatedTarget && root.current?.contains(event.target as Node)) setTimeout(() => { if (document.activeElement === document.body) root.current?.focus(); }); }}
      onKeyDown={event => {
        // Keys from a dialog or menu opened over this one arrive through the React tree; they are not ours.
        if (!root.current!.contains(event.target as Node)) return;
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); }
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
