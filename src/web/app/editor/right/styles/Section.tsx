import type { ReactNode } from 'react';
import { Minus, Plus } from 'lucide-react';
import { Disclosure, IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import './styles.css';

// One inspector section. Empty = a single dimmed 40px row with the plus; collapsible = chevron and count.
export function Section({ title, tag, onAdd, addLabel, addDisabled, onRemove, removeLabel, empty, count, open, onToggle, actions, children }: {
  title: string; tag?: ReactNode; onAdd?: (anchor: DOMRect) => void; addLabel?: string; addDisabled?: boolean; onRemove?: () => void; removeLabel?: string; empty?: boolean; count?: number;
  open?: boolean; onToggle?: () => void; actions?: ReactNode; children?: ReactNode;
}) {
  const add = onAdd && <Tooltip label={addLabel ?? `Add ${title.toLowerCase()}`}>
    <IconButton icon={Plus} label={addLabel ?? `Add ${title.toLowerCase()}`} disabled={addDisabled} onClick={event => onAdd(event.currentTarget.getBoundingClientRect())} />
  </Tooltip> || onRemove && <Tooltip label="Remove"><IconButton icon={Minus} label={removeLabel ?? `Remove ${title.toLowerCase()}`} onClick={onRemove} /></Tooltip>;
  // The whole empty row adds (pointer); the plus stays the keyboard stop.
  const rowAdd = onAdd && !addDisabled ? (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target as Element).closest('button')) onAdd(event.currentTarget.querySelector('button')!.getBoundingClientRect()); } : undefined;
  const heading = <h3 className="ins-title">{title}{tag}</h3>;
  if (empty) return <section className="ins-section is-empty" aria-label={title}>
    <div className={`ins-head${rowAdd ? ' interactive' : ''}`} onClick={rowAdd}>{heading}{actions}{add}</div>
  </section>;
  const collapsible = !!onToggle;
  return <section className={`ins-section${collapsible && !open ? ' is-closed' : ''}`} aria-label={title}>
    <div className={`ins-head${add ? ' has-add' : ''}`}>
      {collapsible
        ? <Disclosure className="ins-toggle" chevron="end" open={!!open} onToggle={onToggle} label={<h3>{title}</h3>} count={count} />
        : heading}
      {actions}
      {add}
    </div>
    {(!collapsible || open) && <div className="ins-body">{children}</div>}
  </section>;
}
