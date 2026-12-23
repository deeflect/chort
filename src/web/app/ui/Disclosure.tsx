import type { ComponentProps, CSSProperties, ReactNode } from 'react';
import { ChevronDown, type LucideIcon } from 'lucide-react';
import './Disclosure.css';

// Opens and closes a section or group: 28 high, a chevron that turns, the label, a count and a trailing mark. The caller renders the content
// and may point aria-controls at it. chevron="end" puts it after the label (inspector sections). Trailing sits inside the button: never a control.
export function Disclosure({ open, onToggle, label, icon: Icon, count, trailing, indent, chevron = 'start', className = '', style, ...props }: Omit<ComponentProps<'button'>, 'onToggle'> & {
  open: boolean; onToggle: () => void; label: ReactNode; icon?: LucideIcon; count?: number; trailing?: ReactNode; indent?: number; chevron?: 'start' | 'end';
}) {
  const mark = <span className="icon-slot disclosure-chevron"><ChevronDown size={12} strokeWidth={2} aria-hidden /></span>;
  return <button type="button" aria-expanded={open} className={`disclosure interactive ${className}`} style={indent ? { '--indent': indent, ...style } as CSSProperties : style} onClick={onToggle} {...props}>
    {chevron === 'start' && mark}
    {Icon && <span className="icon-slot"><Icon size={14} strokeWidth={1.5} aria-hidden /></span>}
    <span className="disclosure-label">{label}</span>
    {count !== undefined && <span className="mono disclosure-count">{count}</span>}
    {trailing}
    {chevron === 'end' && mark}
  </button>;
}
