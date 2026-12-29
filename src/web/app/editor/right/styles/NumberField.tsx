import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Check, type LucideIcon } from 'lucide-react';
import { SelectTrigger } from '../../../ui/controls.tsx';
import { client } from '../../../store.ts';
import { isLocked } from '../../logic.ts';
import type { MenuItem } from '../../../ui/Menu.tsx';
import { formatNumber, parseNumber, scrubDelta, step } from './logic.ts';
import './styles.css';

type Lead = string | LucideIcon;
const LeadMark = ({ lead }: { lead?: Lead }) => !lead ? null
  : typeof lead === 'string' ? <span className="mono ins-letter" aria-hidden>{lead}</span>
  : (() => { const Icon = lead; return <Icon size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />; })();

// Live preview on the rendered elements: set while scrubbing, restored with null before the commit.
export function livePreview(ids: string[], properties: string[]) {
  let saved: [HTMLElement, string][] | null = null;
  return (value: string | null) => {
    const { doc } = client.documents.get(client.mirror.file ?? '') ?? {};
    const els = ids.filter(id => !doc || !isLocked(doc, id)).flatMap(id => client.mirror.renderer.element(id) ?? []);
    if (value === null) { saved?.forEach(([el, css]) => { el.style.cssText = css; }); saved = null; return; }
    saved ??= els.map(el => [el, el.style.cssText]);
    for (const el of els) for (const property of properties) el.style.setProperty(property, value);
  };
}

export type NumberFieldProps = {
  label: string; lead?: Lead; value: string; mixed?: boolean; dot?: ReactNode; trailing?: ReactNode; className?: string; disabled?: boolean;
  format?: (css: string) => string; parse?: (text: string) => string | null; stepBy?: (css: string, delta: number) => string | null;
  min?: number; onCommit: (css: string) => void; onPreview?: (css: string | null) => void;
  // Bound: the token chip shows instead of the input. onToken: the leading mark (and the chip) open the token list.
  token?: string; onToken?: (trigger: HTMLElement) => void; tokenValue?: string;
  // A chip opened for editing: focus the input, and onLeave on blur hands the chip back.
  autoFocus?: boolean; onLeave?: () => void;
};

let scrubActive = false;

// Text field that commits on Enter or blur, reverts on Escape, steps with arrows and scrubs from its leading mark.
export function NumberField({ label, lead, value, mixed, dot, trailing, className = '', disabled, format = formatNumber, parse = text => parseNumber(text), stepBy, min, onCommit, onPreview, token, onToken, tokenValue, autoFocus, onLeave }: NumberFieldProps) {
  const shown = mixed ? '' : format(value);
  const [draft, setDraft] = useState<string | null>(null);
  const skip = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const moved = useRef(false);
  const cancelScrub = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelScrub.current?.(), []);
  const stepped = (css: string, delta: number) => stepBy ? stepBy(css, delta) : step(css, delta, min);

  const commit = (text: string) => {
    setDraft(null);
    if (text === shown || !text.trim()) return;
    const css = parse(text);
    if (css !== null && css !== value) onCommit(css);
  };
  const key = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    else if (event.key === 'Escape') { skip.current = true; setDraft(null); event.currentTarget.blur(); event.stopPropagation(); }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault();
      const base = draft !== null ? parse(draft) : value;
      const next = base !== null && !mixed ? stepped(base, (event.key === 'ArrowUp' ? 1 : -1) * (event.shiftKey ? 10 : 1)) : null;
      if (next) { setDraft(null); onCommit(next); }
    }
  };
  const scrub = (event: React.PointerEvent) => {
    if (event.button !== 0 || disabled || mixed) return;
    event.preventDefault();
    if (scrubActive) return;
    const { clientX: x, pointerId } = event;
    let last: string | null = null;
    moved.current = false;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      moved.current ||= Math.abs(e.clientX - x) > 2;
      last = stepped(value, scrubDelta(e.clientX - x, e.shiftKey));
      if (last === null) return;
      setDraft(format(last));
      onPreview?.(last);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('blur', stop);
      cancelScrub.current = null;
      scrubActive = false;
      document.body.classList.remove('is-scrubbing');
      onPreview?.(null);
      setDraft(null);
    };
    const end = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      stop();
      if (e.type === 'pointerup' && last !== null && last !== value) onCommit(last);
    };
    cancelScrub.current = stop;
    scrubActive = true;
    document.body.classList.add('is-scrubbing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('blur', stop);
  };

  // A label would forward clicks on its padding to the lead button, so a token field is a plain box.
  const Box = onToken || token ? 'div' : 'label';
  return <Box className={`field field-row ins-field${dot ? ' has-dot' : ''}${disabled ? ' is-disabled' : ''}${token ? ' is-bound' : ''} ${className}`}>
    {lead && (onToken
      ? <button type="button" className="ins-lead" aria-label={`${label} token`} aria-haspopup="dialog" onPointerDown={scrub}
          onClick={event => { if (!moved.current) onToken(event.currentTarget); }}><LeadMark lead={lead} /></button>
      : <span className="ins-lead" onPointerDown={scrub}><LeadMark lead={lead} /></span>)}
    {token
      ? <button type="button" className="ins-token-chip" aria-label={`${label}: ${token}`} title={tokenValue ?? token} aria-haspopup="dialog" disabled={disabled}
          onClick={event => onToken?.(event.currentTarget)}><span className="mono">{token}</span></button>
      : <input ref={input} className="mono" aria-label={label} value={draft ?? shown} placeholder={mixed ? 'Mixed' : undefined} disabled={disabled} spellCheck={false} autoFocus={autoFocus}
          onChange={event => setDraft(event.currentTarget.value)} onKeyDown={key}
          onBlur={event => { if (skip.current) skip.current = false; else if (!cancelScrub.current) commit(event.currentTarget.value); onLeave?.(); }} />}
    {dot === true ? <span className="mark-dot" role="img" aria-label="Changed by agent" /> : dot}
    {trailing}
  </Box>;
}

// The inspector's select: the shared trigger with a scrubless lead mark, 120 wide.
export const Select = ({ lead, className = '', ...props }: { label: string; lead?: Lead; value: string; items: () => MenuItem[]; dot?: ReactNode; className?: string; disabled?: boolean }) =>
  <SelectTrigger {...props} dot={props.dot === true} className={`ins-field ins-select ${className}`} lead={lead && <span className="ins-lead"><LeadMark lead={lead} /></span>} />;

// Menu row with a check when it is the current value.
// more: a preview sample or label style for the row (see Menu's preview slot).
export const choice = (label: string, current: boolean, onSelect: () => void, icon?: LucideIcon, more?: { preview?: ReactNode; style?: CSSProperties }): MenuItem =>
  ({ label, icon, onSelect, trailing: <span className="menu-check">{current && <Check size={12} strokeWidth={1.5} aria-hidden />}</span>, ...more });
