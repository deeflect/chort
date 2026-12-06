import { useState } from 'react';
import { ChevronDown, Minus, Type } from 'lucide-react';
import { IconButton, Swatch } from '../../../ui/controls.tsx';
import type { Doc } from '../../../../../shared/types.ts';
import { tokenGroups, tokenPrefix } from '../../logic.ts';
import { run } from '../../state.ts';
import { ColorField, colorTokens, shortToken } from './ColorField.tsx';
import { ColourPicker } from './ColourPicker.tsx';
import { Section } from './Section.tsx';

export function Page({ doc, page }: { doc: Doc; page: string }) {
  const background = doc.pages[page]?.background || '#0A0A0A';
  const token = /^var\((--[\w-]+)\)$/.exec(background)?.[1];
  const set = (value: string) => void run({ name: 'updatePage', args: { id: page, background: value } });
  return <Section title="Page">
    <ColorField label="Page background" className="is-wide" value={token ? doc.tokens[token] ?? '' : background} token={token} tokens={doc.tokens}
      onCommit={set} onBind={name => set(`var(${name})`)} onDetach={() => token && doc.tokens[token] && set(doc.tokens[token])} />
  </Section>;
}

// Inline token value: Enter or blur sets it, an emptied value removes the token, Escape reverts.
function TokenValue({ name, value, font }: { name: string; value: string; font?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = (text: string) => {
    setDraft(null);
    const next = text.trim();
    if (next === value) return;
    void run({ name: 'setTokens', args: next ? { set: { [name]: next } } : { remove: [name] } });
  };
  return <input className={`mono ins-token-value${font ? ' is-font' : ''}`} aria-label={`${shortToken(name)} value`} value={draft ?? value} spellCheck={false}
    onChange={event => setDraft(event.currentTarget.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.stopPropagation(); setDraft(value); requestAnimationFrame(() => (event.target as HTMLInputElement).blur()); } }}
    onBlur={event => commit(event.currentTarget.value)} />;
}

// Colour token swatch: opens the colour picker; Tokens tab aliases it to another colour token.
export function TokenSwatch({ doc, name, value, theme, children }: { doc: Doc; name: string; value: string; theme?: string | null; children?: React.ReactNode }) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const set = (next: string) => void run({ name: 'setTokens', args: theme ? { themes: { [theme]: { [name]: next } } } : { set: { [name]: next } } });
  return <>
    <button type="button" className="ins-swatch-button" aria-label={`Edit ${shortToken(name)} colour`} aria-haspopup="dialog" aria-expanded={!!anchor}
      onClick={event => { event.stopPropagation(); setAnchor(anchor ? null : (event.currentTarget.parentElement ?? event.currentTarget).getBoundingClientRect()); }}>
      {children ?? <Swatch large background={value} />}
    </button>
    {anchor && <ColourPicker anchor={anchor} label={shortToken(name)} value={value} onClose={() => setAnchor(null)} onCommit={set} onBind={token => set(`var(${token})`)}
      rows={colorTokens(doc.tokens).filter(([key]) => key !== name).map(([key, raw]) => ({ key, label: shortToken(key), detail: raw, swatch: raw, checked: value === `var(${key})` }))} />}
  </>;
}

function TokenName({ name, prefix }: { name: string; prefix: string }) {
  const [editing, setEditing] = useState(false);
  if (!editing) return <span className="ins-token-name" onDoubleClick={() => setEditing(true)}>{name.slice(prefix.length)}</span>;
  const commit = (text: string) => {
    setEditing(false);
    const next = text.trim().replace(/^-+/, '');
    if (next && `${prefix}${next}` !== name && /^[\w-]+$/.test(next)) void run({ name: 'setTokens', args: { rename: { [name]: `${prefix}${next}` } } });
  };
  return <input className="mono ins-token-name ins-name" aria-label="Token name" defaultValue={name.slice(prefix.length)} autoFocus spellCheck={false}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.stopPropagation(); setEditing(false); } }}
    onBlur={event => commit(event.currentTarget.value)} />;
}

export function Tokens({ doc }: { doc: Doc }) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const groups = tokenGroups(doc, '');
  const add = () => {
    let n = 1;
    while (doc.tokens[`--color-${n}`]) n++;
    void run({ name: 'setTokens', args: { set: { [`--color-${n}`]: '#FFFFFF' } } });
  };
  return <Section title="Tokens" onAdd={add} addLabel="Add token" empty={groups.length === 0}>
    {groups.length > 0 && <div className="ins-tokens" style={{ margin: '0 -16px' }}>
      {groups.map(({ type, label: group, rows }) => {
        const open = !closed.has(group);
        const text = type.startsWith('font') || type === 'lineHeight' || type === 'letterSpacing';
        return <div key={group} role="group" aria-label={group}>
          <button type="button" className="ins-group" aria-expanded={open}
            onClick={() => { const next = new Set(closed); if (!next.delete(group)) next.add(group); setClosed(next); }}>
            <span className="ins-chevron-slot"><ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden /></span>
            <span className="ins-group-name">{group}</span>
            <span className="mono ins-count">{rows.length}</span>
          </button>
          {open && rows.map(({ name, value }) => <div key={name} className="ins-token">
            {type === 'color' ? <TokenSwatch doc={doc} name={name} value={value} />
              : text ? <Type size={16} strokeWidth={1.5} className="ins-icon" aria-hidden />
              : <span className="ins-icon" style={{ width: 16 }} aria-hidden />}
            <TokenName name={name} prefix={tokenPrefix(doc, name)} />
            <TokenValue name={name} value={value} font={type === 'fontFamily'} />
            <span className="ins-token-remove"><IconButton icon={Minus} size={14} label={`Delete ${shortToken(name)}`} onClick={() => void run({ name: 'setTokens', args: { remove: [name] } })} /></span>
          </div>)}
        </div>;
      })}
    </div>}
  </Section>;
}
