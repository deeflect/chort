import type { ComponentProps } from 'react';
import './ControlRail.css';

// The floating pill of canvas controls (tools, zoom, undo, playback): 28px round IconButtons 2 apart. A set of tools passes role="toolbar".
export function ControlRail({ label, className = '', ...props }: ComponentProps<'div'> & { label: string }) {
  return <div role="group" aria-label={label} className={`control-rail ${className}`} {...props} />;
}

export const ControlRailDivider = () => <span className="control-rail-divider" aria-hidden />;

// A text value in the rail that acts on click (zoom, speed, flow); tabular figures hold its width.
export function ControlRailValue({ className = '', ...props }: ComponentProps<'button'>) {
  return <button type="button" className={`control-rail-value interactive ${className}`} {...props} />;
}
