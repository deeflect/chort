import { useRef, useState, type ReactNode } from 'react';
import { formatCss, looseColor, parseCss, parseTyped, shortCss } from '../../../../inspect/color.ts';
import { SwatchButton } from '../../../ui/controls.tsx';
import { ColourPicker, readColour } from './ColourPicker.tsx';
import { formatColor, formatPercent, parseColor, parsePercent } from './logic.ts';

export const shortToken = (name: string) => name.replace(/^--color-/, '').replace(/^--/, '');
export const colorTokens = (tokens: Record<string, string>) => Object.entries(tokens).filter(([name, value]) => name.startsWith('--color-') || parseCss(value));

// Colour row: swatch opens the colour picker, the name or hex is typed, opacity on the right (or `children`, e.g. a stop position), agent dot last.
// onCreate: an unbound single colour offers "Create token" in the picker's Tokens tab; the picker closes and the parent opens the token editor at the row.
export function ColorField({ label, value, token, mixed, dot, tokens, onCommit, onBind, onDetach, onCreate, className = '', children }: {
  label: string; value: string; token?: string; mixed?: boolean; dot?: ReactNode; tokens: Record<string, string>;
  onCommit: (css: string) => void; onBind: (token: string) => void; onDetach?: () => void; onCreate?: (anchor: DOMRect) => void; className?: string; children?: ReactNode;
}) {
  const color = readColour(value);
  const name = mixed ? '' : token ? shortToken(token) : color ? shortCss(color) : value;
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const [draft, setDraft] = useState<{ name?: string; alpha?: string }>({});
  const skip = useRef(false);
  const field = useRef<HTMLDivElement>(null);
  const list = colorTokens(tokens);

  const commitName = (text: string) => {
    setDraft({});
    if (text === name || !text.trim()) return;
    const match = list.find(([key]) => shortToken(key) === text.trim() || key === text.trim());
    if (match) return onBind(match[0]);
    // Written in the typed value's own format; bare hex digits and names go through the platform as Hex.
    const parsed = parseTyped(text) ?? readColour(looseColor(text) ?? '');
    if (parsed) onCommit(formatCss(parsed.rgb, parsed.alpha < 1 ? parsed.alpha : color?.alpha ?? 1, parsed.format, parsed.gamut));
    // A colour the picker cannot model (color-mix(), light-dark(), var() with a fallback) is kept as typed.
    else if (CSS.supports('color', text.trim())) onCommit(text.trim());
  };
  const commitAlpha = (text: string) => {
    setDraft({});
    const alpha = parsePercent(text);
    if (alpha === null || !color || Math.round(alpha * 100) === Math.round(color.alpha * 100)) return;
    onCommit(formatCss(color.rgb, alpha, color.format, color.gamut));
  };
  const keys = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') event.currentTarget.blur();
    if (event.key === 'Escape') { skip.current = true; setDraft({}); event.currentTarget.blur(); event.stopPropagation(); }
  };
  const blur = (commit: (text: string) => void) => (event: React.FocusEvent<HTMLInputElement>) => { if (skip.current) { skip.current = false; return; } commit(event.currentTarget.value); };

  return <div ref={field} className={`field field-row ins-field ins-color${dot ? ' has-dot' : ''} ${className}`}>
    <SwatchButton label={/color/i.test(label) ? label : `${label} color`} background={value} mixed={mixed} aria-haspopup="dialog" aria-expanded={!!anchor}
      onClick={() => setAnchor(anchor ? null : field.current!.getBoundingClientRect())} />
    <input className="mono ins-color-name" aria-label={label} value={draft.name ?? name} placeholder={mixed ? 'Mixed' : undefined} spellCheck={false}
      onChange={event => setDraft({ name: event.currentTarget.value })} onKeyDown={keys} onBlur={blur(commitName)} />
    {children ?? <input className="mono ins-color-alpha" aria-label={`${label} opacity`} value={draft.alpha ?? (mixed ? '' : formatPercent(color?.alpha ?? 1))} spellCheck={false}
      onChange={event => setDraft({ alpha: event.currentTarget.value })} onKeyDown={keys} onBlur={blur(commitAlpha)} />}
    {dot === true ? <span className="mark-dot" role="img" aria-label="Changed by agent" /> : dot}
    {anchor && <ColourPicker anchor={anchor} label={label} value={value} token={token} onClose={() => setAnchor(null)} onBind={onBind} onCommit={onCommit}
      onDetach={token && onDetach ? onDetach : undefined} onCreate={onCreate && !token && !mixed && value ? () => { setAnchor(null); onCreate(anchor); } : undefined}
      rows={list.map(([key, raw]) => {
        const parsed = parseColor(raw);
        return { key, label: shortToken(key), detail: parsed ? formatColor(parsed).toLowerCase() : raw, swatch: raw, checked: key === token };
      })} />}
  </div>;
}
