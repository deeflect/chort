import type { ComponentProps } from 'react';
import './PreviewTile.css';

// A pick with a picture: a preview stage over its name. stage gets the element to draw the preview into.
export function PreviewTile({ label, stage, className = '', ...props }: ComponentProps<'button'> & { label: string; stage: (el: HTMLElement | null) => void }) {
  return <button type="button" aria-label={label} className={`preview-tile interactive ${className}`} {...props}>
    <span ref={stage} className="preview-stage" aria-hidden />
    <span className="preview-name">{label}</span>
  </button>;
}
