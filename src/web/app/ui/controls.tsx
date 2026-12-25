import { forwardRef, useEffect, useRef, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { Check, ChevronDown, RotateCcw, Search, type LucideIcon } from 'lucide-react';
import { Menu, type MenuItem } from './Menu.tsx';
import './ui.css';

// Every shared control is imported from here; the larger ones live beside their own sheet. Dialog, Popover, Menu, Tooltip and ResizeHandle keep their own files.
export { Chip } from './Chip.tsx';
export { CountIcon, keepFocus, Segmented, Tabs, ToggleGroup } from './Choices.tsx';
export { ControlRail, ControlRailDivider, ControlRailValue } from './ControlRail.tsx';
export { Disclosure } from './Disclosure.tsx';
export { EmptyState } from './EmptyState.tsx';
export { FieldButton } from './FieldButton.tsx';
export { Row } from './Row.tsx';
export { Skeleton, SkeletonShell } from './Skeleton.tsx';
export { Slider } from './Slider.tsx';
export { IconTile, StopButton, Swatch, SwatchButton } from './Tiles.tsx';
export { WorkingOutline } from './WorkingOutline.tsx';

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement>;

// copy(value) copies value, copy() the text the hook was made with.
export function useCopy(text = ''): [boolean, (value?: string) => void] {
  const [copied, setCopied] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 1500); return () => clearTimeout(timer); }, [copied]);
  return [copied, (value = text) => { void navigator.clipboard.writeText(value).then(() => setCopied(true), () => {}); }];
}

// Primary: the one main action. Quiet: a filled secondary. Ghost: the way out beside a primary (Cancel), as tall as it, no fill until hover.
// keys: the action's shortcut as a keycap after the label.
export function Button({ variant = 'quiet', icon: Icon, keys, children, className = '', ...props }: ButtonProps & { variant?: 'primary' | 'quiet' | 'ghost'; icon?: LucideIcon; keys?: string }) {
  return <button type="button" className={`button button-${variant} interactive ${className}`} {...props}>
    {Icon && <Icon size={14} strokeWidth={1.5} aria-hidden />}
    <span>{children}</span>
    {keys && <Keycap>{keys}</Keycap>}
  </button>;
}

export const IconButton = forwardRef<HTMLButtonElement, ButtonProps & { icon: LucideIcon; label: string; size?: number; stroke?: number; pressed?: boolean }>(
  function IconButton({ icon: Icon, label, size = 14, stroke = 1.5, pressed, className = '', ...props }, ref) {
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

// The field family: one shell (.field) for text, search, number and multi-line. Sizes: control (32) and row (28, .field-row).
export const Field = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { icon?: LucideIcon; lead?: ReactNode; trailing?: ReactNode }>(
  function Field({ icon: Icon, lead, trailing, className = '', ...props }, ref) {
    return <label className={`field ${className}`}>
      {lead ?? (Icon && <span className="icon-slot"><Icon size={14} strokeWidth={1.5} aria-hidden /></span>)}
      <input ref={ref} {...props} />
      {trailing}
    </label>;
  });

// Search: leading icon; Escape clears the query, and keys stay in the field. The caller's onKeyDown runs first and keeps Escape by preventing it.
export function SearchField({ value, onChange, onKeyDown, className = '', ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onChange: (value: string) => void }) {
  return <Field icon={Search} type="search" className={className} value={value} {...props}
    onChange={event => onChange(event.currentTarget.value)} onKeyDown={event => { onKeyDown?.(event); event.stopPropagation(); if (event.key === 'Escape' && !event.defaultPrevented) onChange(''); }} />;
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
    {items && anchor && <Menu anchor={anchor} minWidth={anchor.width} label={label} items={items()} onClose={() => setAnchor(null)} />}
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

export const Keycap = ({ children }: { children: ReactNode }) => <kbd className="keycap">{children}</kbd>;

export function PlainButton({ className = '', ...props }: ButtonProps) {
  return <button type="button" className={className} {...props} />;
}

export function FilePickButton({ accept, disabled, icon, className, children, onFile }: { accept?: string; className?: string; disabled?: boolean; icon?: LucideIcon; children: ReactNode; onFile: (file: File) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  return <>
    <input ref={ref} type="file" accept={accept} hidden onChange={event => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; if (file) onFile(file); }} />
    <Button className={className} icon={icon} disabled={disabled} onClick={() => ref.current?.click()}>{children}</Button>
  </>;
}
