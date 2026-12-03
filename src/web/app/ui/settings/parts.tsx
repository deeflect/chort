import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, type LucideIcon } from 'lucide-react';
import { useCopy } from '../Agents.tsx';
import { IconButton } from '../controls.tsx';
import { beside } from '../float.ts';
import { Tooltip } from '../Tooltip.tsx';

// Shared pieces of the Settings panes (styles in settings.css).
export const Group = ({ title, children }: { title: string; children: ReactNode }) =>
  <section className="set-group" aria-label={title}><h3 className="set-group-title">{title}</h3>{children}</section>;

export const Tile = ({ icon: Icon, danger }: { icon: LucideIcon; danger?: boolean }) =>
  <span className={`set-tile${danger ? ' is-danger' : ''}`}><Icon size={16} strokeWidth={1.5} aria-hidden /></span>;

// One setting: optional icon tile, name over a description (or a mono path), control on the right.
export function Line({ icon, danger, name, description, path, className = '', children }: { icon?: LucideIcon; danger?: boolean; name: ReactNode; description?: string; path?: string; className?: string; children?: ReactNode }) {
  return <div className={`set-line ${className}`}>
    <div className="set-label">
      {icon && <Tile icon={icon} danger={danger} />}
      <div className="set-text">
        <span className="set-name">{name}</span>
        {description && <span className="set-description">{description}</span>}
        {path && <span className="set-path mono" title={path}>{path}</span>}
      </div>
    </div>
    {children && <div className="set-control">{children}</div>}
  </div>;
}

// Copy icon button; after a copy it shows a check and a "Copied" pill to its right for 1.5 s.
export function CopyButton({ text, label, small }: { text: string; label: string; small?: boolean }) {
  const [copied, copy] = useCopy(text);
  const button = useRef<HTMLButtonElement>(null), pill = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!copied || !pill.current || !button.current) return;
    const box = button.current.getBoundingClientRect();
    beside(new DOMRect(box.left, box.top + box.height / 2 - pill.current.offsetHeight / 2, box.width, box.height), pill.current, 8);
  }, [copied]);
  return <>
    <Tooltip label={label}><IconButton ref={button} className={small ? 'set-copy-small' : ''} icon={copied ? Check : Copy} size={small ? 14 : 16} label={label} onClick={() => copy()} /></Tooltip>
    {copied && createPortal(<div ref={pill} className="set-copied" role="status">Copied</div>, document.body)}
  </>;
}

// A command or address to paste elsewhere, with its copy button.
export const Command = ({ text, label }: { text: string; label: string }) =>
  <div className="set-command"><code className="set-command-text mono">{text}</code><CopyButton small text={text} label={label} /></div>;
