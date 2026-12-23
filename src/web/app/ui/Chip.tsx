import type { ComponentProps, ReactNode } from 'react';
import type { LucideIcon } from 'lucide-react';
import './Chip.css';

// A small pill button, 24 high: a filter, a link to a related item, or a menu trigger. active makes it a toggle (aria-pressed); a trigger
// passes aria-expanded instead and takes the same look while open.
export function Chip({ icon: Icon, active, trailing, children, className = '', ...props }: ComponentProps<'button'> & { icon?: LucideIcon; active?: boolean; trailing?: ReactNode }) {
  return <button type="button" aria-pressed={active} className={`chip interactive${active ? ' is-active' : ''} ${className}`} {...props}>
    {Icon && <Icon size={12} strokeWidth={1.5} aria-hidden />}
    <span className="chip-label">{children}</span>
    {trailing}
  </button>;
}
