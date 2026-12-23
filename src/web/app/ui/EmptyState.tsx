import type { ReactNode } from 'react';
import './EmptyState.css';

// What an empty surface says: a faded glyph, a title, one line, and the action that fills it (Button className="button-chip").
export function EmptyState({ glyph, title, line, action, className = '' }: { glyph?: ReactNode; title?: ReactNode; line?: ReactNode; action?: ReactNode; className?: string }) {
  return <div className={`empty-state ${className}`}>
    {glyph}
    {title && <h2 className="empty-state-title">{title}</h2>}
    {line && <p className="empty-state-line">{line}</p>}
    {action}
  </div>;
}
