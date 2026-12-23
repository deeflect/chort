import type { ComponentProps, ReactNode } from 'react';
import './FieldButton.css';

// A 28 high field that opens an editor instead of taking text (a paint, an effect, a mask): lead swatch, name, value, and the agent's mark.
// Set aria-haspopup="dialog" and aria-expanded; the ring stays on while its popover is open.
export function FieldButton({ lead, label, value, dot, className = '', ...props }: Omit<ComponentProps<'button'>, 'value'> & { lead?: ReactNode; label: ReactNode; value?: ReactNode; dot?: boolean }) {
  return <button type="button" className={`field field-row field-button${dot ? ' has-dot' : ''} ${className}`} {...props}>
    {lead}
    <span className="field-button-label">{label}</span>
    {value !== undefined && <span className="mono field-button-value">{value}</span>}
    {dot && <span className="mark-dot" aria-hidden />}
  </button>;
}
