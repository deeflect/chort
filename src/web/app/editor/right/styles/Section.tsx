import type { ReactNode } from 'react';
import { ChevronDown, Minus, Plus } from 'lucide-react';
import { IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import './styles.css';

// One inspector section. Empty = a single dimmed 40px row with the plus; collapsible = chevron and count.
export function Section({ title, onAdd, addLabel, addDisabled, onRemove, removeLabel, empty, count, open, onToggle, actions, children }: {
  title: string; onAdd?: (anchor: DOMRect) => void; addLabel?: string; addDisabled?: boolean; onRemove?: () => void; removeLabel?: string; empty?: boolean; count?: number;
  open?: boolean; onToggle?: () => void; actions?: ReactNode; children?: ReactNode;
}) {
  const add = onAdd && <Tooltip label={addLabel ?? `Add ${title.toLowerCase()}`}>
    <IconButton icon={Plus} label={addLabel ?? `Add ${title.toLowerCase()}`} disabled={addDisabled} onClick={event => onAdd(event.currentTarget.getBoundingClientRect())} />
  </Tooltip> || onRemove && <Tooltip label="Remove"><IconButton icon={Minus} label={removeLabel ?? `Remove ${title.toLowerCase()}`} onClick={onRemove} /></Tooltip>;
  // The whole empty row adds (pointer); the plus stays the keyboard stop.
  const rowAdd = onAdd && !addDisabled ? (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target as Element).closest('button')) onAdd(event.currentTarget.querySelector('button')!.getBoundingClientRect()); } : undefined;
  if (empty) return <section className="ins-section is-empty" aria-label={title}>
    <div className={`ins-head${rowAdd ? ' interactive' : ''}`} onClick={rowAdd}><h3 className="ins-title">{title}</h3>{actions}{add}</div>
  </section>;
  const collapsible = !!onToggle;
  return <section className={`ins-section${collapsible && !open ? ' is-closed' : ''}`} aria-label={title}>
    <div className={`ins-head${add ? ' has-add' : ''}`}>
      {collapsible
        ? <button type="button" className="ins-toggle" aria-expanded={open} onClick={onToggle}>
            <h3 className="ins-title">{title}</h3>
            {count !== undefined && <span className="mono ins-count">{count}</span>}
            <ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden />
          </button>
        : <h3 className="ins-title">{title}</h3>}
      {actions}
      {add}
    </div>
    {(!collapsible || open) && <div className="ins-body">{children}</div>}
  </section>;
}
