import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronRight } from 'lucide-react';
import { beside, place } from './float.ts';
import { Keycap } from './controls.tsx';
import './Menu.css';

// checked: a check row (role menuitemcheckbox); the check shows in the trailing slot when there is no keycap.
// submenu: opens to the right on hover, click, Enter or →; ← and Escape close it. content: a custom row (controls), not navigable.
// icon: a lucide icon or any component taking the same size props (an agent Logo).
// preview: a tiny sample of what the option does (a Sample below), in the icon's slot. style: the label set in the option itself (a font weight).
export type MenuItem = { label: string; icon?: ComponentType<{ size?: number; strokeWidth?: number }>; preview?: ReactNode; style?: CSSProperties; keycap?: string; trailing?: ReactNode; disabled?: boolean; checked?: boolean; submenu?: MenuItem[]; onSelect?: () => void }
  | { content: ReactNode; label: string } | 'separator';
type Row = Exclude<MenuItem, 'separator' | { content: ReactNode }>;
const row = (item: MenuItem | undefined): item is Row => !!item && item !== 'separator' && !('content' in item);

// The one popover recipe: anchored to a rect, Escape and outside click close, arrows move, Enter picks.
// A submenu is a nested Menu (onBack set): it lives inside the parent's element, so outside clicks and keys stay with the root.
// minWidth: a select's menu is as wide as its trigger instead of the 180 default.
export function Menu({ anchor, items, align = 'start', onClose, onBack, label, className = '', minWidth }: { anchor: DOMRect; items: MenuItem[]; align?: 'start' | 'end'; onClose: () => void; onBack?: () => void; label: string; className?: string; minWidth?: number }) {
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  const enabled = items.flatMap((item, index) => row(item) && !item.disabled ? [index] : []);
  const custom = items.some(item => item !== 'separator' && 'content' in item);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(-1);
  useLayoutEffect(() => { if (onBack) beside(anchor, root.current!, 4); else place(anchor, root.current!, 4, align); }, [anchor, align]);
  useLayoutEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const menu = root.current!;
    menu.focus();
    // Hand focus back to the opener unless the picked item moved it somewhere (rename field).
    return () => { if (menu.contains(document.activeElement) || document.activeElement === document.body) previous?.focus(); };
  }, []);
  useEffect(() => {
    if (onBack) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) onClose(); };
    const resize = () => onClose();
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', resize);
    return () => { document.removeEventListener('pointerdown', outside, true); window.removeEventListener('resize', resize); };
  }, [onClose, onBack]);
  const pick = (index: number) => {
    const item = items[index];
    if (!row(item) || item.disabled) return;
    if (item.submenu) { setActive(index); setOpen(index); return; }
    onClose();
    item.onSelect?.();
  };
  // Keyboard moves keep the highlighted row in view when the menu is capped and scrolls.
  const move = (index: number) => { setActive(index); document.getElementById(`${id}-${index}`)?.scrollIntoView({ block: 'nearest' }); };
  const key = (event: React.KeyboardEvent) => {
    if (onBack) event.stopPropagation();
    // Focus inside a custom row's control: it keeps its keys, Escape still closes.
    if (event.target !== root.current && event.key !== 'Escape') return;
    const at = enabled.indexOf(active);
    if (event.key === 'Escape') { event.stopPropagation(); if (onBack) onBack(); else onClose(); }
    else if (!enabled.length && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return event.preventDefault();
    else if (event.key === 'ArrowDown') move(enabled[(at + 1) % enabled.length]);
    else if (event.key === 'ArrowUp') move(enabled[at <= 0 ? enabled.length - 1 : at - 1]);
    else if (event.key === 'Home') move(enabled[0]);
    else if (event.key === 'End') move(enabled[enabled.length - 1]);
    else if (event.key === 'Enter' || event.key === ' ') pick(active);
    else if (event.key === 'ArrowRight' && row(items[active]) && (items[active] as Row).submenu) setOpen(active);
    else if (event.key === 'ArrowLeft' && onBack) onBack();
    else if (event.key === 'Tab') { if (custom) return; onClose(); }
    else return;
    event.preventDefault();
  };
  const sub = row(items[open]) ? items[open] as Row : null;
  const icons = items.some(item => row(item) && item.icon); // rows without one keep the slot, so labels line up
  const menu = <div ref={root} className={`menu ${className}`} style={minWidth === undefined ? undefined : { minWidth }} role="menu" aria-label={label} tabIndex={-1} onKeyDown={key}
    onPointerLeave={() => { if (open < 0) setActive(-1); }}
    onBlur={onBack ? undefined : event => { if (custom && !root.current!.contains(event.relatedTarget as Node | null)) onClose(); }}
    aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}>
    {items.map((item, index) => item === 'separator'
      ? <div key={index} className="menu-separator" role="separator" />
      : !row(item)
        ? <div key={index} className="menu-custom" role="group" aria-label={item.label} onPointerEnter={() => { setActive(-1); setOpen(-1); }}>{item.content}</div>
        : <div key={index} id={`${id}-${index}`} role={item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'} aria-checked={item.checked}
            aria-disabled={item.disabled || undefined} aria-haspopup={item.submenu ? 'menu' : undefined} aria-expanded={item.submenu ? open === index : undefined}
            className={`menu-row interactive${index === active ? ' is-active' : ''}`}
            onPointerEnter={() => { setActive(item.disabled ? -1 : index); setOpen(item.submenu && !item.disabled ? index : -1); }} onClick={() => pick(index)}>
            {item.icon && <span className="menu-icon"><item.icon size={14} strokeWidth={1.5} /></span>}
            {!item.icon && !item.preview && icons && <span className="menu-icon" aria-hidden />}
            {item.preview && <span className="menu-icon menu-preview" aria-hidden>{item.preview}</span>}
            <span className="menu-label" style={item.style}>{item.label}</span>
            {item.keycap && <Keycap>{item.keycap}</Keycap>}
            {item.checked !== undefined && !item.keycap && <span className="menu-trail">{item.checked && <Check size={14} strokeWidth={1.5} />}</span>}
            {item.submenu && <span className="menu-trail"><ChevronRight size={14} strokeWidth={1.5} /></span>}
            {item.trailing}
          </div>)}
    {sub?.submenu && <Menu key={open} label={sub.label} items={sub.submenu} onClose={onClose}
      onBack={() => { setOpen(-1); root.current?.focus(); }}
      anchor={(() => { const menuBox = root.current!.getBoundingClientRect(), rowBox = document.getElementById(`${id}-${open}`)!.getBoundingClientRect(); return new DOMRect(menuBox.left, rowBox.top - 4, menuBox.width, rowBox.height); })()} />}
  </div>;
  return onBack ? menu : createPortal(menu, document.body);
}

// Option previews drawn in CSS for a menu row's preview slot; each shows the option's real effect, never decoration.
// A line in a border or outline style.
export const LineSample = ({ style }: { style: string }) => <span className={`sample-line${style === 'double' ? ' is-double' : ''}`} style={{ borderTopStyle: style as CSSProperties['borderTopStyle'] }} />;
// Text with the option applied (a decoration, a case).
export const TextSample = ({ style, text = 'Ag' }: { style: CSSProperties; text?: string }) => <span className="sample-text" style={style}>{text}</span>;
// A fade towards transparent at a CSS angle (180 = top to bottom).
export const FadeSample = ({ angle }: { angle: number }) => <span className="sample-chip" style={{ background: `linear-gradient(${angle}deg, currentColor, transparent)` }} />;
// A box with the given sides drawn.
export const SideSample = ({ sides }: { sides: 'all' | 'top' | 'right' | 'bottom' | 'left' }) => <span className={`sample-box is-${sides}`} />;
