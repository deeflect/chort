import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import './Row.css';

// Sidebar and list row: a 14px icon in a 16px slot, the label, and an optional trailing value or mark. 32 high in Home and Settings;
// size="small" is the 28 high panel row, where indent steps it 16px per level. Selected = chip and aria-current="page"; a row that toggles
// passes aria-pressed and aria-current={undefined}. Compact: the icon alone, for a narrow rail. Trailing sits inside the button: never a control.
export function Row({ icon: Icon, lead, label, selected, compact, size, indent, trailing, className = '', style, ...props }: ComponentProps<'button'> & {
  icon?: LucideIcon; lead?: ReactNode; label: string; selected?: boolean; compact?: boolean; size?: 'small'; indent?: number; trailing?: ReactNode;
}) {
  return <button type="button" className={`row interactive${selected ? ' is-selected' : ''}${compact ? ' row-compact' : ''}${size === 'small' ? ' row-small' : ''} ${className}`}
    aria-current={selected ? 'page' : undefined} aria-label={compact ? label : undefined} style={indent ? { '--indent': indent, ...style } as CSSProperties : style} {...props}>
    {lead ?? (Icon && <span className="icon-slot"><Icon size={14} strokeWidth={1.5} aria-hidden /></span>)}
    {!compact && <span className="row-label">{label}</span>}
    {!compact && trailing != null && <span className="row-trailing">{trailing}</span>}
  </button>;
}
