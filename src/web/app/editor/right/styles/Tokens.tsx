import { useRef, useState, type ReactNode } from 'react';
import type { Doc } from '../../../../../shared/types.ts';
import { tokenPrefix, tokenType, type TokenType } from '../../logic.ts';
import { formatNumber } from './logic.ts';
import { Picker } from './Picker.tsx';

// Tokens a number field can bind: by type (spacing, radius) or by name prefix (--container-, which has no type).
export const tokensOf = (doc: Doc, kind: TokenType | `--${string}`) =>
  Object.entries(doc.tokens).filter(([name]) => kind.startsWith('--') ? name.startsWith(kind) : tokenType(doc, name) === kind).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
// One var() hop, so an alias shows the value it lands on.
export const resolved = (doc: Doc, value: string) => { const alias = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1]; return formatNumber(alias && doc.tokens[alias] ? doc.tokens[alias] : value); };
// What a bound field detaches to: the token's own value through one alias hop, '' when that is still a var().
export const tokenLiteral = (doc: Doc, token: string) => { const value = doc.tokens[token] ?? '', alias = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1], own = alias ? doc.tokens[alias] ?? '' : value; return own.includes('var(') ? '' : own.trim(); };
// The name as the Theme tab lists it: without the type's prefix (or the list's own prefix).
const chip = (doc: Doc, kind: string, token: string) => token.slice((kind.startsWith('--') && token.startsWith(kind) ? kind : tokenPrefix(doc, token)).length);

// The token dropdown behind a number field: NumberField props to open it, and the popup to render next to the field.
export function useTokenField(doc: Doc, kind: TokenType | `--${string}`, { label, token, literal, onBind, onDetach, parse, onUse }: {
  label: string; token?: string; literal: string; onBind: (token: string) => void; onDetach: () => void; parse?: (text: string) => string | null; onUse?: (css: string) => void;
}): { token?: string; onToken?: (trigger: HTMLElement) => void; tokenValue?: string; popup: ReactNode } {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const list = tokensOf(doc, kind);
  // The chip or lead that opened the list gets focus back on close; a bind swaps chip for input, so fall back to the field.
  const close = () => { setAnchor(null); const at = trigger.current; requestAnimationFrame(() => (at?.isConnected ? at : document.querySelector<HTMLElement>(`.ins-field [aria-label^="${label}"]`))?.focus()); };
  return {
    token: token && chip(doc, kind, token),
    tokenValue: token && `${token}: ${resolved(doc, doc.tokens[token] ?? '')}`,
    onToken: list.length || token ? at => { trigger.current = at; setAnchor(at.closest('.ins-field')!.getBoundingClientRect()); } : undefined,
    popup: anchor && <Picker anchor={anchor} label={`${label} token`} onClose={close} onPick={onBind}
      rows={list.map(([name, value]) => ({ key: name, label: chip(doc, kind, name), detail: resolved(doc, value), checked: name === token }))}
      onDetach={token ? onDetach : undefined} detachDetail={formatNumber(literal)} parse={parse} onUse={onUse} />,
  };
}
