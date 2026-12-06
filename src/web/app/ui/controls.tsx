import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent, type ReactElement, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Check, ChevronDown, Image as ImageIcon, RotateCcw, Search, type LucideIcon } from 'lucide-react';
import { Menu, type MenuItem } from './Menu.tsx';
import { Tooltip } from './Tooltip.tsx';
import './ui.css';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// copy(value) copies value, copy() the text the hook was made with.
export function useCopy(text = ''): [boolean, (value?: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(timer); }, [copied]);
  return [copied, (value = text) => { void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {}); }];
}


// keys: the action's shortcut as a keycap after the label.
export function Button({ variant = 'quiet', icon: Icon, keys, children, className = '', ...props }: ButtonProps & { variant?: 'primary' | 'quiet'; icon?: LucideIcon; keys?: string }) {
  return <button type="button" className={`button button-${variant} interactive ${className}`} {...props}>
    {Icon && <Icon size={variant === 'primary' ? 16 : 14} strokeWidth={1.5} aria-hidden />}
    <span>{children}</span>
    {keys && <Keycap>{keys}</Keycap>}
  </button>;
}

export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & { icon: LucideIcon; label: string; size?: number; stroke?: number; pressed?: boolean }>(
  function IconButton({ icon: Icon, label, size = 16, stroke = 1.5, pressed, className = '', ...props }, ref) {
    return <button ref={ref} type="button" aria-label={label} aria-pressed={pressed} className={`icon-button interactive ${pressed ? 'is-pressed ' : ''}${className}`} {...props}>
      <Icon size={size} strokeWidth={stroke} aria-hidden />
    </button>;
  });

// Override mark (board 37): a 6px ring that turns into a reset button on hover and focus.
export function ResetRing({ label, className = '', ...props }: ButtonProps & { label: string }) {
  return <button type="button" aria-label={label} className={`reset-ring interactive ${className}`} {...props}>
    <RotateCcw size={12} strokeWidth={1.5} aria-hidden />
  </button>;
}

// Picker row (board 37, component row): a lead (thumbnail or icon), the label, and a trailing count or keycap.
export function ItemRow({ lead, label, trailing, className = '', ...props }: ButtonProps & { lead?: ReactNode; label: string; trailing?: ReactNode }) {
  return <button type="button" className={`item-row interactive ${className}`} {...props}>
    {lead}
    <span className="item-row-label">{label}</span>
    {trailing}
  </button>;
}

type Option<T> = { value: T; icon?: LucideIcon; label: string; count?: number };

// One choice of a few, shared by Segmented (radiogroup) and Tabs (tablist). Arrow keys move and choose.
function Choices<T extends string>({ value, options, onChange, label, fill, small, row, plain, tabs, panel, className = '' }: { value: T; options: Option<T>[]; onChange: (value: T) => void; label: string; fill?: boolean; small?: boolean; row?: boolean; plain?: boolean; tabs?: boolean; panel?: string; className?: string }) {
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = options.findIndex(option => option.value === value);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = options[(at + step + options.length) % options.length];
    onChange(next.value);
    (event.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus();
  };
  // A mixed value matches no option; the first one then takes the tab stop.
  const stop = options.some(option => option.value === value) ? value : options[0]?.value;
  return <div className={`segmented${fill ? ' segmented-fill' : ''}${small ? ' segmented-small' : ''}${row ? ' segmented-row' : ''}${plain ? ' segmented-plain' : ''} ${className}`} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} onKeyDown={key}>
    {options.map(({ value: option, icon: Icon, label: name, count }) => tip(Icon && row ? name : '', option,
      <button key={option} type="button" role={tabs ? 'tab' : 'radio'} aria-checked={tabs ? undefined : option === value} aria-selected={tabs ? option === value : undefined}
        aria-label={Icon ? name : undefined} data-value={option} id={panel && `${panel}-${option}`} aria-controls={panel}
        tabIndex={option === stop ? 0 : -1} className={`segment interactive${option === value ? ' is-active' : ''}`} onClick={() => onChange(option)}>
        {!Icon ? name : row ? <Icon size={14} strokeWidth={1.5} aria-hidden /> : <CountIcon icon={Icon} count={count} />}
      </button>))}
  </div>;
}

// An icon-only inspector segment names itself in the shared tooltip.
const tip = (label: string, key: string, button: ReactElement) => label ? <Tooltip key={key} label={label}>{button}</Tooltip> : button;

// Options without an icon show their label (the small text variant in menus). Row: the 28-high inspector variant with 14px icons.
export const Segmented = <T extends string>(props: { value: T; options: Option<T>[]; onChange: (value: T) => void; label: string; fill?: boolean; small?: boolean; row?: boolean; className?: string }) =>
  <Choices {...props} />;

// Same look as Segmented, with tab roles: switches what a panel shows. Plain: text tabs with no track (the left panel's Layers | Theme).
// Panel: the tabpanel's id; each tab is then `${panel}-${value}`, for the panel's aria-labelledby.
export const Tabs = <T extends string>(props: { value: T; options: Option<T>[]; onChange: (value: T) => void; label: string; fill?: boolean; plain?: boolean; panel?: string; className?: string }) =>
  <Choices {...props} tabs />;

type Toggle = { icon?: LucideIcon; label: string; pressed?: boolean | 'mixed'; disabled?: boolean; onClick: () => void };

// Segmented row look, but each button is on or off by itself (aria-pressed; 'mixed' when the selection disagrees). An item without
// `pressed` is a plain action (rotate 90°). One tab stop; arrow keys move between buttons without writing, Space and Enter toggle.
export function ToggleGroup({ label, items, className = '' }: { label: string; items: Toggle[]; className?: string }) {
  const [at, setAt] = useState(0);
  const enabled = items.flatMap((item, index) => item.disabled ? [] : [index]);
  const stop = enabled.includes(at) ? at : enabled[0];
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step || !enabled.length) return;
    event.preventDefault();
    const next = enabled[(enabled.indexOf(stop) + step + enabled.length) % enabled.length];
    setAt(next);
    (event.currentTarget.children[next] as HTMLElement).focus();
  };
  return <div className={`segmented segmented-row ${className}`} role="group" aria-label={label} onKeyDown={key}>
    {items.map(({ icon: Icon, label: name, pressed, disabled, onClick }, index) => tip(Icon ? name : '', name,
      <button key={name} type="button" aria-label={Icon ? name : undefined} aria-pressed={pressed} disabled={disabled} tabIndex={index === stop ? 0 : -1}
        className={`segment interactive${pressed === true ? ' is-active' : pressed === 'mixed' ? ' is-mixed' : ''}`} onFocus={() => setAt(index)} onClick={onClick}>
        {Icon ? <Icon size={14} strokeWidth={1.5} aria-hidden /> : name}
      </button>))}
  </div>;
}

// A 16px icon with its red count over the top-right corner; nothing at zero.
export function CountIcon({ icon: Icon, count }: { icon: LucideIcon; count?: number }) {
  return <span className="count-icon">
    <Icon size={16} strokeWidth={1.5} aria-hidden />
    {!!count && <span className="count-badge" aria-hidden>{count > 99 ? '99+' : count}</span>}
  </span>;
}

// The field family: one shell (.field) for text, search, number and multi-line. Sizes: control (32) and row (28, .field-row).
export const Field = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: LucideIcon; lead?: ReactNode; trailing?: ReactNode }>(
  function Field({ icon: Icon, lead, trailing, className = '', ...props }, ref) {
    return <label className={`field ${className}`}>
      {lead ?? (Icon && <Icon size={16} strokeWidth={1.5} aria-hidden />)}
      <input ref={ref} {...props} />
      {trailing}
    </label>;
  });

// Search: leading icon; Escape clears the query, and keys stay in the field.
export function SearchField({ value, onChange, className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onChange: (value: string) => void }) {
  return <Field icon={Search} type="search" className={className} value={value} {...props}
    onChange={event => onChange(event.currentTarget.value)} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') onChange(''); }} />;
}

// Multi-line: grows with its text up to the max-height its caller sets, then scrolls.
export const TextArea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement> & { trailing?: ReactNode }>(
  function TextArea({ trailing, className = '', ...props }, ref) {
    return <div className={`field field-area ${className}`}>
      <textarea ref={ref} rows={1} {...props} />
      {trailing}
    </div>;
  });

// Picker field: lead, value and a chevron. With items it opens the Menu; without, onOpen opens the caller's own popup (the font picker).
export function SelectTrigger({ label, lead, value, items, onOpen, open, dot, className = '', disabled }: { label: string; lead?: ReactNode; value: string; items?: () => MenuItem[]; onOpen?: (trigger: HTMLElement) => void; open?: boolean; dot?: boolean; className?: string; disabled?: boolean }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return <>
    <button type="button" className={`field field-row select${dot ? ' has-dot' : ''} ${className}`} aria-label={label} aria-haspopup={items ? 'menu' : 'dialog'} aria-expanded={items ? !!anchor : !!open} disabled={disabled}
      onClick={event => items ? setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect()) : onOpen?.(event.currentTarget)}>
      {lead}
      <span className="select-value">{value}</span>
      {dot && <span className="mark-dot" aria-hidden />}
      <ChevronDown size={12} strokeWidth={2} className="select-chevron" aria-hidden />
    </button>
    {items && anchor && <Menu anchor={anchor} label={label} items={items()} onClose={() => setAnchor(null)} />}
  </>;
}

export function Checkbox({ label, checked, onChange, dot, hint, disabled }: { label: string; checked: boolean; onChange: (next: boolean) => void; dot?: boolean; hint?: string; disabled?: boolean }) {
  return <button type="button" role="checkbox" aria-checked={checked} className="checkbox interactive" disabled={disabled} onClick={() => onChange(!checked)}>
    <span className="checkbox-box">{checked && <Check size={12} strokeWidth={2} aria-hidden />}</span>
    <span className="checkbox-label">{label}</span>
    {hint && <span className="mono checkbox-hint" aria-hidden>{hint}</span>}
    {dot && <span className="mark-dot" aria-hidden />}
  </button>;
}

export function Switch({ label, checked, onChange, disabled }: { label: string; checked: boolean; onChange: (next: boolean) => void; disabled?: boolean }) {
  return <button type="button" role="switch" aria-checked={checked} aria-label={label} className="switch interactive" disabled={disabled} onClick={() => onChange(!checked)}>
    <span className="switch-thumb" />
  </button>;
}

// Track and thumb for one number in [min, max]. Drag previews through onPreview and commits once on release; arrow keys step (Shift: ×10)
// and commit each press. Sits in a row beside a number field.
export function Slider({ label, value, min, max, step = 1, onCommit, onPreview, disabled, className = '' }: {
  label: string; value: number; min: number; max: number; step?: number; onCommit: (value: number) => void; onPreview?: (value: number | null) => void; disabled?: boolean; className?: string;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  // Released but not yet echoed: the thumb holds the committed value until `value` moves off `from`, so it never snaps back meanwhile.
  const [held, setHeld] = useState<{ value: number; from: number } | null>(null);
  const fit = (n: number) => Math.min(max, Math.max(min, Math.round((n - min) / step) * step + min));
  useEffect(() => setHeld(null), [value]);
  const shown = drag ?? (held?.from === value ? held.value : Math.min(max, Math.max(min, value)));
  // The thumb's centre travels between half a thumb in from each end, so the pointer maps over that span.
  const at = (event: { clientX: number; currentTarget: Element }) => {
    const box = event.currentTarget.getBoundingClientRect(), thumb = event.currentTarget.querySelector('.slider-thumb')?.getBoundingClientRect().width ?? 0;
    return fit(min + (max - min) * Math.min(1, Math.max(0, (event.clientX - box.left - thumb / 2) / (box.width - thumb || 1))));
  };
  const down = (event: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || event.button !== 0) return;
    const el = event.currentTarget;
    el.setPointerCapture(event.pointerId);
    el.focus();
    let last = at(event);
    setDrag(last); onPreview?.(last);
    const move = (e: PointerEvent) => { last = at({ clientX: e.clientX, currentTarget: el }); setDrag(last); onPreview?.(last); };
    const up = () => {
      el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
      setDrag(null); onPreview?.(null);
      setHeld(last !== value ? { value: last, from: value } : null);
      if (last !== value) onCommit(last);
    };
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
  };
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    const next = delta ? fit(shown + delta * step * (event.shiftKey ? 10 : 1)) : event.key === 'Home' ? min : event.key === 'End' ? max : null;
    if (next === null) return;
    event.preventDefault(); event.stopPropagation();
    if (next !== value) onCommit(next);
  };
  return <div role="slider" tabIndex={disabled ? -1 : 0} aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={shown} aria-disabled={disabled || undefined}
    className={`slider interactive ${className}`} style={{ '--at': (shown - min) / (max - min || 1) } as CSSProperties} onPointerDown={down} onKeyDown={key}>
    <span className="slider-track"><span className="slider-fill" /></span>
    <span className="slider-thumb" />
  </div>;
}

// Paint chip: a colour or gradient as `background`; an image layer shows the image icon; mixed is the split chip.
export function Swatch({ background, mixed, image, large, className = '' }: { background?: string; mixed?: boolean; image?: boolean; large?: boolean; className?: string }) {
  if (image) return <ImageIcon size={large ? 16 : 14} strokeWidth={1.5} className="swatch-image" aria-hidden />;
  return <span className={`swatch${large ? ' swatch-16' : ''}${mixed ? ' is-mixed' : ''} ${className}`} style={mixed ? undefined : { background }} aria-hidden />;
}

export const Keycap = ({ children }: { children: ReactNode }) => <kbd className="keycap">{children}</kbd>;

export function PlainButton({ className = '', ...props }: ButtonProps) {
  return <button type="button" className={className} {...props} />;
}

export function FilePickButton({ accept, disabled, icon, children, onFile }: { accept?: string; disabled?: boolean; icon?: LucideIcon; children: ReactNode; onFile: (file: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input ref={ref} type="file" accept={accept} hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onFile(file); }} />
    <Button icon={icon} disabled={disabled} onClick={() => ref.current?.click()}>{children}</Button>
  </>;
}

// Sidebar/list row: 28 high, icon slot, label. Selected = chip.
export function Row({ icon: Icon, label, selected, disabled, onClick, compact }: { icon: LucideIcon; label: string; selected?: boolean; disabled?: boolean; onClick?: () => void; compact?: boolean }) {
  return <button type="button" className={`row interactive${selected ? ' is-selected' : ''}${compact ? ' row-compact' : ''}`} aria-current={selected ? 'page' : undefined}
    aria-label={compact ? label : undefined} disabled={disabled} onClick={onClick}>
    <Icon size={16} strokeWidth={1.5} aria-hidden />
    {!compact && <span className="row-label">{label}</span>}
  </button>;
}

// Comet layers, back to front: [length in % of the outline, stroke width, opacity]. Dashes of falling length and growing width stack into
// a tail that brightens and thickens towards the head; every dash ends at the same point.
const COMET = Array.from({ length: 16 }, (_, index) => [40 * (1 - index / 16), 1.5 + index * 0.14, 0.14]);

// The mark on a board an agent is writing in. The comet is dashes on the outline's own path, so it bends with the corners and never leaves the edge.
export function WorkingOutline({ done, radius = 0, style }: { done?: boolean; radius?: number; style?: CSSProperties }) {
  const rect = { width: '100%', height: '100%', rx: radius };
  return <span className={`working-outline${done ? ' is-done' : ''}`} style={style} aria-hidden>
    <svg>
      <rect className="working-base" {...rect} />
      {COMET.map(([length, width, opacity], index) => <rect key={index} className="working-runner" {...rect} pathLength={100}
        style={{ '--len': length, strokeWidth: width, strokeOpacity: opacity } as CSSProperties} />)}
      <rect className="working-runner working-head" {...rect} pathLength={100} style={{ '--len': 2.5 } as CSSProperties} />
    </svg>
  </span>;
}
