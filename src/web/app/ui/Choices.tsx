import { useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactElement } from 'react';
import type { LucideIcon } from 'lucide-react';
import { Tooltip } from './Tooltip.tsx';
import './Choices.css';

type Option<T> = { value: T; disabled?: boolean; icon?: LucideIcon; label: string; tip?: string; count?: number };

// One choice of a few, shared by Segmented (radiogroup) and Tabs (tablist). Arrow keys move and choose.
function Choices<T extends string>({ value, options, onChange, label, fill, size, iconLabels, row, plain, pill, tabs, panel, className = '' }: { value: T; options: Option<T>[]; onChange: (value: T) => void; label: string; fill?: boolean; size?: 'small'; iconLabels?: boolean; row?: boolean; plain?: boolean; pill?: boolean; tabs?: boolean; panel?: string; className?: string }) {
  const key = (event: KeyboardEvent<HTMLDivElement>) => {
    const enabled = options.filter(option => !option.disabled);
    if (enabled.length < 2) return;
    const at = enabled.findIndex(option => option.value === value);
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = enabled[(at + step + enabled.length) % enabled.length];
    onChange(next.value);
    (event.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus();
  };
  // A mixed value matches no option; the first one then takes the tab stop.
  const stop = options.some(option => !option.disabled && option.value === value) ? value : options.find(option => !option.disabled)?.value;
  return <div className={`segmented${fill ? ' segmented-fill' : ''}${size === 'small' ? ' segmented-small' : ''}${row ? ' segmented-row' : ''}${plain ? ' segmented-plain' : ''}${pill ? ' segmented-pill' : ''} ${className}`} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label} onKeyDown={key}
    style={pill ? { '--at': Math.max(0, options.findIndex(option => option.value === value)) } as CSSProperties : undefined}>
    {options.map(({ value: option, icon: Icon, label: name, tip: hint, count, disabled }) => tip(hint ?? (Icon && !iconLabels && (row || tabs) ? name.replace(/,.*/, '') : ''), option,
      <button key={option} disabled={disabled} type="button" role={tabs ? 'tab' : 'radio'} aria-checked={tabs ? undefined : option === value} aria-selected={tabs ? option === value : undefined}
        aria-label={Icon && !iconLabels ? name : undefined} data-value={option} id={panel && `${panel}-${option}`} aria-controls={panel}
        tabIndex={option === stop ? 0 : -1} className={`segment interactive${option === value ? ' is-active' : ''}`} onClick={() => onChange(option)} onMouseDown={pill ? keepFocus : undefined}>
        {!Icon ? name : iconLabels ? <><Icon size={size === 'small' ? 12 : 14} strokeWidth={1.5} aria-hidden />{name}</> : row ? <Icon size={14} strokeWidth={1.5} aria-hidden /> : <CountIcon icon={Icon} count={count} />}
      </button>))}
  </div>;
}

// Commit the active field before returning shortcuts to the canvas. Pointer picks leave no ring on the rail.
export const keepFocus = (event: MouseEvent) => {
  if (event.defaultPrevented || event.button !== 0 || !(event.target as Element).closest('button')) return;
  event.preventDefault();
  const active = document.activeElement;
  if (active instanceof HTMLElement && active.matches('input, textarea, select, [contenteditable], [role="slider"], button, iframe')) active.blur();
};

// An icon-only inspector segment or tab names itself in the shared tooltip (a tab without its count).
const tip = (label: string, key: string, button: ReactElement) => label ? <Tooltip key={key} label={label}>{button}</Tooltip> : button;

// Options without an icon show their label (the small text variant in menus). Row: the 28-high inspector variant with 14px icons.
// size="small": 24 high, 12px labels (menus, state and width strips). iconLabels: an option's icon sits beside its label instead of replacing it.
// Pill: the A5.3 rail switch (Agent / Manual, Canvas / Interact), two 64 x 28 text segments on a rounded track whose raised thumb
// slides to the chosen one (--at); put it in a .control-rail.
export const Segmented = <T extends string>(props: { value: T; options: Option<T>[]; onChange: (value: T) => void; label: string; fill?: boolean; size?: 'small'; iconLabels?: boolean; row?: boolean; pill?: boolean; className?: string }) =>
  <Choices {...props} />;

// Same look as Segmented, with tab roles: switches what a panel shows. Plain: text tabs with no track.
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

// A 14px icon with its red count over the top-right corner; nothing at zero.
export function CountIcon({ icon: Icon, count }: { icon: LucideIcon; count?: number }) {
  return <span className="count-icon">
    <Icon size={14} strokeWidth={1.5} aria-hidden />
    {!!count && <span className="count-badge" aria-hidden>{count > 99 ? '99+' : count}</span>}
  </span>;
}
