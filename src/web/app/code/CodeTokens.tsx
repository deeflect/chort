import { useState } from 'react';
import type { CodeToken } from '../../../shared/code.ts';
import { TokenEditor, TokenPreview } from '../editor/TokenEditor.tsx';
import { TOKEN_TYPES, type TokenType } from '../editor/logic.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { Disclosure, Row, SearchField, SelectTrigger } from '../ui/controls.tsx';
import { shortTokenName } from './TokenField.tsx';
import type { ProjectState } from './useProject.ts';

function typeOf(token: CodeToken): TokenType {
  if (token.group === 'Colors') return 'color';
  if (token.group === 'Radius') return 'radius';
  if (token.group === 'Spacing') return 'spacing';
  if (token.name.startsWith('--font-weight-')) return 'fontWeight';
  return TOKEN_TYPES.find(t => token.name.startsWith(t.prefix))?.type ?? 'other';
}

export function CodeTokens({ state }: { state: ProjectState }) {
  const { tokens, hash, source } = state.theme;
  const [theme, setTheme] = useState<string>();
  const [query, setQuery] = useState('');
  const [opened, setOpened] = useState(new Set<string>());
  const [edit, setEdit] = useState<{ anchor: DOMRect; token: CodeToken }>();
  if (!tokens.length) return null;
  const themes = [...new Set(tokens.flatMap(t => t.theme ? [t.theme] : []))];
  const selected = theme && themes.includes(theme) ? theme : undefined;
  const q = query.toLowerCase().trim();
  const rows = tokens.filter(t => t.theme === selected && (!q || t.name.toLowerCase().includes(q) || t.value.toLowerCase().includes(q)));
  const values = Object.fromEntries([...tokens.filter(t => !t.theme), ...tokens.filter(t => t.theme === selected)].map(t => [t.name, t.value]));
  return <Section title="Tokens">
    {themes.length > 0 && <SelectTrigger label="Theme" className="field-flat"
      lead={<span className="code-meta-key">Theme</span>} value={selected ?? 'Default'}
      items={() => [undefined, ...themes].map(key => ({
        label: key ?? 'Default', checked: key === selected, onSelect: () => setTheme(key),
      }))} />}
    <SearchField className="field-flat" placeholder="Search tokens" aria-label="Search tokens" value={query} onChange={setQuery} />
    {!rows.length && <p className="code-impact-note">No matching tokens</p>}
    {(['Colors', 'Spacing', 'Radius', 'Type', 'Motion', 'Other'] as const).map(group => {
      const items = rows.filter(t => t.group === group);
      if (!items.length) return null;
      const open = !!q || opened.has(group); // a search shows its matches
      const label = group === 'Colors' ? 'Colour' : group;
      return <div key={group} className="code-token-group" role="group" aria-label={label}>
        <Disclosure open={open} label={label} count={items.length} onToggle={() => {
          const next = new Set(opened);
          if (!next.delete(group)) next.add(group);
          setOpened(next);
        }} />
        {open && items.map((t, i) => <Row key={t.name + i} size="small" lead={<TokenPreview type={typeOf(t)} value={t.value} tokens={values} />}
          label={shortTokenName(t.name)} trailing={<span className="code-token-value">{t.value}</span>}
          title={[source, t.name, t.value, t.uses + ' uses'].filter(Boolean).join(' · ')}
          aria-label={'Edit ' + t.name} aria-haspopup="dialog" aria-expanded={edit?.token === t}
          disabled={state.editing} onClick={e => setEdit({ anchor: e.currentTarget.getBoundingClientRect(), token: t })} />)}
      </div>;
    })}
    {edit && <TokenEditor tokens={values} edit={{ name: edit.token.name, prefix: '', short: edit.token.name,
      type: typeOf(edit.token), theme: edit.token.theme ?? null, value: edit.token.value, anchor: edit.anchor }}
      onDone={() => setEdit(undefined)} saveValue={value => state.token(edit.token, value, hash)} />}
  </Section>;
}
