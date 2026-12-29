import { useRef, useState, type ReactNode } from 'react';
import { formatCss, looseColor, parseCss, parseTyped, shortCss } from '../../../../inspect/color.ts';
import { SwatchButton } from '../../../ui/controls.tsx';
import { ColourPicker, readColour } from './ColourPicker.tsx';
import { formatColor, formatPercent, parseColor, parsePercent } from './logic.ts';

export const shortToken = (name: string) => name.replace(/^--color-/, '').replace(/^--/, '');
export const colorTokens = (tokens: Record<string, string>) => Object.entries(tokens).filter(([name, value]) => name.startsWith('--color-') || parseCss(value));

const ALPHA_COLOR_FNS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color']);
const COMMA_ALPHA_FNS = new Set(['rgb', 'rgba', 'hsl', 'hsla']);

function stripCssComments(value: string): string {
  let out = '', quote = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < value.length) out += value[++i];
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      out += ch;
    } else if (ch === '/' && value[i + 1] === '*') {
      const end = value.indexOf('*/', i + 2);
      out += ' ';
      if (end === -1) break;
      i = end + 1;
    } else {
      out += ch;
    }
  }
  return out;
}

export function hasExplicitAlpha(value: string): boolean {
  const clean = stripCssComments(value).trim();
  if (!clean) return false;
  if (/^transparent$/i.test(clean) || /^#?(?:[0-9a-f]{4}|[0-9a-f]{8})$/i.test(clean)) return true;
  const fnMatch = /^([a-z][\w-]*)\(/i.exec(clean);
  if (!fnMatch) return false;
  const fn = fnMatch[1].toLowerCase();
  if (!ALPHA_COLOR_FNS.has(fn)) return false;
  const openIdx = fnMatch[0].length - 1;
  const slashes: number[] = [], commas: number[] = [];
  let depth = 1, closeIdx = -1, quote = '';
  for (let i = openIdx + 1; i < clean.length; i++) {
    const ch = clean[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')') {
      if (--depth === 0) { closeIdx = i; break; }
    } else if (depth === 1) {
      if (ch === '/') slashes.push(i);
      else if (ch === ',') commas.push(i);
    }
  }
  if (depth !== 0 || closeIdx !== clean.length - 1) return false;
  if (slashes.length === 1 && commas.length === 0) {
    return Boolean(clean.slice(openIdx + 1, slashes[0]).trim() && clean.slice(slashes[0] + 1, closeIdx).trim());
  }
  if (slashes.length === 0 && commas.length === 3 && COMMA_ALPHA_FNS.has(fn)) {
    const stops = [openIdx, ...commas, closeIdx];
    return stops.slice(0, -1).every((pos, idx) => Boolean(clean.slice(pos + 1, stops[idx + 1]).trim()));
  }
  return false;
}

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
    if (parsed) onCommit(formatCss(parsed.rgb, hasExplicitAlpha(text) || parsed.alpha < 1 ? parsed.alpha : color?.alpha ?? 1, parsed.format, parsed.gamut));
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
