import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Search, Unlink, type LucideIcon } from 'lucide-react';
import { Field, Swatch } from '../../../ui/controls.tsx';
import { place } from '../../../ui/float.ts';

const USE = '\0use';
export type PickerRow = { key: string; label: string; detail?: string; swatch?: string; icon?: LucideIcon; checked?: boolean };

// Searchable list popover (token picker, font family): the input keeps focus, arrows move, Enter picks, Escape closes.
// Inline: rendered in place (the colour picker's Tokens tab), no placement or outside click of its own.
// parse + onUse: a query that is a valid value for the field adds a last row "Use <query>" that sets it as a literal.
export function Picker({ anchor, rows, label, onPick, onDetach, detachDetail, onClose, limit = 200, plain, inline, parse, onUse }: {
  anchor?: DOMRect; rows: PickerRow[]; label: string; onPick: (key: string) => void; onDetach?: () => void; detachDetail?: string; onClose: () => void; limit?: number; plain?: boolean; inline?: boolean;
  parse?: (text: string) => string | null; onUse?: (css: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(-1);
  const literal = query.trim() && onUse ? parse?.(query) ?? null : null;
  const shown = [...rows.filter(row => row.label.toLowerCase().includes(query.trim().toLowerCase())).slice(0, limit), ...(literal ? [{ key: USE, label: `Use ${query.trim()}` }] : [])];
  useLayoutEffect(() => { if (anchor && !inline) place(anchor, root.current!, 4, 'start'); }, [anchor, inline]);
  useEffect(() => {
    if (inline) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onClose(); };
    document.addEventListener('pointerdown', outside, true);
    return () => document.removeEventListener('pointerdown', outside, true);
  }, [onClose, inline]);
  useEffect(() => { list.current?.querySelector('.is-active')?.scrollIntoView({ block: 'nearest' }); }, [active]);
  const pick = (key: string) => { onClose(); if (key === USE) onUse!(literal!); else onPick(key); };
  const key = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') { event.stopPropagation(); onClose(); }
    else if (event.key === 'ArrowDown') setActive(Math.min(shown.length - 1, active + 1));
    else if (event.key === 'ArrowUp') setActive(Math.max(0, active - 1));
    else if (event.key === 'Enter') { const row = shown[active] ?? (shown.length === 1 ? shown[0] : null); if (row) pick(row.key); }
    else if (event.key === 'Tab') onClose();
    else return;
    event.preventDefault();
  };
  const mark = (row: PickerRow): ReactNode => row.swatch !== undefined
    ? <Swatch large background={row.swatch} />
    : row.icon ? <row.icon size={16} strokeWidth={1.5} className="ins-icon" aria-hidden /> : null;
  const body = (
    <div ref={root} className={`picker${inline ? ' is-inline' : ''}`} role="dialog" aria-label={label} onKeyDown={key}>
      <Field className="field-menu" icon={Search} autoFocus placeholder="Search" aria-label="Search" value={query} spellCheck={false}
          role="combobox" aria-expanded aria-controls="picker-list" aria-activedescendant={active >= 0 ? `picker-row-${active}` : undefined}
          onChange={event => { setQuery(event.currentTarget.value); setActive(0); }} />
      <div ref={list} id="picker-list" className="picker-list" role="listbox" aria-label={label}>
        {shown.map((row, index) => <div key={row.key} id={`picker-row-${index}`} role="option" aria-selected={!!row.checked}
          className={`picker-row interactive${index === active ? ' is-active' : ''}`} onPointerEnter={() => setActive(index)} onClick={() => pick(row.key)}>
          {mark(row)}
          <span className={`${plain ? '' : 'mono '}picker-label`}>{row.label}</span>
          {row.detail && <span className="mono picker-detail">{row.detail}</span>}
          <span className="picker-check">{row.checked && <Check size={16} strokeWidth={1.5} aria-hidden />}</span>
        </div>)}
      </div>
      {onDetach && <>
        <div className="menu-separator" role="separator" />
        <button type="button" className="picker-row picker-detach interactive" onClick={() => { onClose(); onDetach(); }}>
          <Unlink size={14} strokeWidth={1.5} aria-hidden />
          <span className="picker-label">Detach</span>
          {detachDetail && <span className="mono picker-detail">{detachDetail}</span>}
        </button>
      </>}
    </div>
  );
  return inline ? body : createPortal(body, document.body);
}
