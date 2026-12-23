import { useEffect, useState } from 'react';
import { ArrowLeftRight, Blend, ChevronDown, ChevronRight, Layers2, Radius, RotateCcw, Trash2, Type, X } from 'lucide-react';
import type { Operation } from '../../../shared/ops.ts';
import type { Doc } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { Button, Field, IconButton, Row, SelectTrigger, SwatchButton, TextArea } from '../ui/controls.tsx';
import { Popover } from '../ui/Popover.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { tokenName, TOKEN_TYPES, type TokenType } from './logic.ts';
import { run } from './state.ts';
import { setTokenFilter, tokenUses } from './layerFilter.ts';
import { colorTokens, shortToken } from './right/styles/ColorField.tsx';
import { ColourPicker } from './right/styles/ColourPicker.tsx';
import { Picker } from './right/styles/Picker.tsx';
import './Theme.css';

export type Edit = { anchor: DOMRect; name: string | null; prefix: string; type: TokenType; short: string; value: string; theme: string | null };
const icon = (type: TokenType) => type === 'radius' ? Radius : type === 'spacing' || type === 'breakpoint' || type === 'container' ? ArrowLeftRight : type === 'shadow' ? Layers2 : type === 'opacity' ? Blend : Type;
function colour(value: string, tokens: Doc['tokens']) {
  const seen = new Set<string>();
  while (!seen.has(value)) {
    seen.add(value);
    const key = /^var\((--[\w-]+)\)$/.exec(value)?.[1];
    if (!key || !tokens[key]) break;
    value = tokens[key];
  }
  return value;
}

export function TokenPreview({ type, value, tokens }: { type: TokenType; value: string; tokens: Doc['tokens'] }) {
  const Icon = icon(type);
  return <span className="icon-slot" aria-hidden>{type === 'color'
    ? <span className="token-swatch" style={{ backgroundColor: colour(value, tokens) }} />
    : <Icon size={14} strokeWidth={1.5} />}</span>;
}

const lengths = ['spacing', 'radius', 'fontSize', 'letterSpacing', 'lineHeight', 'breakpoint', 'container'];
const properties: Record<TokenType, string> = { spacing: 'margin', radius: 'border-radius', color: 'color', fontSize: 'font-size', fontWeight: 'font-weight',
  letterSpacing: 'letter-spacing', lineHeight: 'line-height', opacity: 'opacity', shadow: 'box-shadow', fontFamily: 'font-family', breakpoint: 'width', container: 'width', other: '' };

type EditorProps = { edit: Edit; onDone: () => void } & (
  | { doc: Doc; page?: string; create?: (name: string, value: string) => Promise<boolean> } // create: a new token saved by the caller (made and bound in one step); page: count and show its uses there
  | { tokens: Doc['tokens']; saveValue: (value: string) => Promise<string | null> }
);

type Text = { text: string; unit: string };
const split = (type: TokenType, value: string): Text => {
  const dimension = lengths.includes(type) && /^(-?(?:\d+\.?\d*|\.\d+))(px|em|rem|%|vw|vh)$/.exec(value);
  return dimension ? { text: dimension[1], unit: dimension[2] } : { text: value, unit: '' };
};
const joined = ({ text, unit }: Text) => text.trim() ? text.trim() + unit : '';

// One value: text with its unit, colour or font picker and preview. An empty theme value inherits the default, shown as its placeholder.
function ValueField({ type, label, active, field, invalid, inherited, tokens, exclude, onChange }: {
  type: TokenType; label: string; active: boolean; field: Text; invalid: boolean; inherited?: string; tokens: Doc['tokens']; exclude: string | null; onChange: (field: Text) => void;
}) {
  const [picker, setPicker] = useState<DOMRect | null>(null);
  const [fonts, setFonts] = useState<{ family: string }[]>([]);
  const value = joined(field), shown = value || inherited || '';
  useEffect(() => {
    if (picker && type === 'fontFamily') void (api('fonts.list', {}) as Promise<{ family: string }[]>).then(setFonts).catch(() => setPicker(null));
  }, [picker, type]);
  const show = (event: React.MouseEvent<HTMLButtonElement>) => setPicker(event.currentTarget.getBoundingClientRect());
  const setText = (text: string) => onChange({ ...field, text });
  const preview = <TokenPreview type={type} value={shown} tokens={tokens} />;
  const name = (thing: string) => active ? `Choose ${thing}` : `Choose ${label} ${thing}`;
  const fieldProps = { 'aria-label': active ? 'Token value' : `${label} value`, 'aria-invalid': invalid, value: field.text, spellCheck: false,
    placeholder: inherited === undefined ? undefined : split(type, inherited).text,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const input = event.currentTarget.value;
      onChange({ text: input, unit: field.unit && /[a-z%]/i.test(input) ? '' : field.unit });
    } };
  return <>
    {type === 'shadow' ? <TextArea {...fieldProps} /> : <Field className="field-row" {...fieldProps}
      lead={type === 'color' ? <SwatchButton label={name('colour')} background={colour(shown, tokens)} onClick={show} /> : preview}
      trailing={field.unit ? <SelectTrigger label="Unit" className="token-unit" value={field.unit} items={() => ['px', 'rem', 'em', '%', 'vw', 'vh'].map(label => ({
        label, checked: field.unit === label, onSelect: () => onChange({ ...field, unit: label }),
      }))} /> : type === 'fontFamily' ? <IconButton icon={ChevronDown} label={name('font')} onClick={show} /> : undefined} />}
    {picker && type === 'color' && <ColourPicker anchor={picker} label={name('colour')} value={colour(shown, tokens)} onCommit={setText}
      onBind={key => setText(`var(${key})`)} onClose={() => setPicker(null)}
      rows={colorTokens(tokens).filter(([key]) => key !== exclude).map(([key, raw]) => ({ key, label: shortToken(key), detail: raw, swatch: colour(raw, tokens), checked: shown === `var(${key})` }))} />}
    {picker && type === 'fontFamily' && <Picker anchor={picker} label={name('font')} onClose={() => setPicker(null)} onPick={setText}
      rows={fonts.map(({ family }) => ({ key: family, label: family, checked: family === shown }))} />}
  </>;
}

export function TokenEditor(props: EditorProps) {
  const { edit, onDone } = props;
  const doc = 'doc' in props ? props.doc : undefined;
  const { type, theme, name: original } = edit;
  // An existing token in a themed document shows its default and every theme together; otherwise one value, the one it opened on.
  const themes = doc && original ? Object.keys(doc.themes ?? {}).sort() : [];
  const scopes = themes.length ? ['', ...themes] : [theme ?? ''];
  const initial = (scope: string) => !themes.length ? edit.value : scope ? doc!.themes?.[scope]?.[original!] ?? '' : doc!.tokens[original!] ?? '';
  const [short, setShort] = useState(edit.short);
  const [fields, setFields] = useState<Record<string, Text>>(() => Object.fromEntries(scopes.map(scope => {
    const value = initial(scope);
    return [scope, value || !scope ? split(type, value) : { text: '', unit: split(type, initial('')).unit }];
  })));
  const [saving, setSaving] = useState(false);
  const name = doc ? tokenName(doc, edit.prefix, short, original ?? undefined) : original;
  const values = Object.fromEntries(scopes.map(scope => [scope, joined(fields[scope])]));
  const value = values[scopes[0]];
  const title = (original ? 'Edit ' : 'Add ') + (TOKEN_TYPES.find(item => item.type === type)?.label.toLowerCase() ?? 'token');
  const tokensFor = (scope: string | null) => 'tokens' in props ? props.tokens : scope ? { ...props.doc.tokens, ...props.doc.themes?.[scope] } : props.doc.tokens;
  const inheriting = (scope: string) => themes.length > 0 && !!scope;
  // An inheriting theme may be empty; a value that changed must be valid CSS for its kind.
  const bad = (scope: string) => values[scope] ? values[scope] !== initial(scope) && !!properties[type] && !CSS.supports(properties[type], values[scope]) : !inheriting(scope);
  const invalid = scopes.some(bad);
  const page = 'page' in props ? props.page : undefined;
  const uses = doc && original && page ? tokenUses(doc, page, original).matches.length : null;
  const commit = async (args: Extract<Operation, { name: 'setTokens' }>['args']) => {
    if (saving) return;
    setSaving(true);
    if (await run({ name: 'setTokens', args })) onDone();
    else setSaving(false);
  };
  const changed = scopes.filter(scope => values[scope] !== initial(scope));
  const save = () => {
    if (!name || invalid || saving) return;
    if ('saveValue' in props) {
      setSaving(true);
      void props.saveValue(value).then(hash => { if (hash) onDone(); else setSaving(false); });
      return;
    }
    if (!original && 'create' in props && props.create) {
      setSaving(true);
      void props.create(name, value).then(ok => { if (ok) onDone(); else setSaving(false); }, () => setSaving(false));
      return;
    }
    if (!original) return commit({ set: { [name]: value }, meta: { [name]: { type } } });
    if (original === name && !changed.length) return onDone();
    const scoped = changed.filter(scope => scope);
    return commit({
      ...(original !== name && { rename: { [original]: name } }),
      ...(changed.includes('') && { set: { [name]: values[''] } }),
      ...(scoped.length && { themes: Object.fromEntries(scoped.map(scope => [scope, { [name]: values[scope] || null }])) }),
    });
  };
  const fieldFor = (scope: string, label: string) => <ValueField type={type} label={label} active={scope === (theme ?? '')} field={fields[scope]} invalid={bad(scope)}
    inherited={inheriting(scope) ? values[''] : undefined} tokens={tokensFor(scope)} exclude={original}
    onChange={field => setFields(current => ({ ...current, [scope]: field }))} />;
  return <Popover anchor={edit.anchor} label={title} onClose={onDone} className="token-editor" centered initialFocus={doc ? 'input' : '[aria-label="Token value"]'}>
    <form onSubmit={event => { event.preventDefault(); void save(); }} onKeyDown={event => { if (event.key === 'Enter') event.stopPropagation(); }}>
      <div className="ins-pop-head"><h3 className="ins-title">{title}</h3><IconButton icon={X} label="Close" onClick={onDone} /></div>
      <div className="token-attribute">Name
        <Field aria-label="Token name" readOnly={!doc} aria-invalid={!name} value={short} spellCheck={false} onChange={event => setShort(event.currentTarget.value)}
          onFocus={event => { if (!original) event.currentTarget.select(); }} />{/* a new token opens with its placeholder name selected, so typing replaces it */}
      </div>
      {themes.length
        ? <div className="token-attribute" role="group" aria-label="Values">
          {scopes.map(scope => <div key={scope} className="token-scope">
            <span className="token-scope-label" title={scope || 'Default'}>{scope || 'Default'}</span>
            {fieldFor(scope, scope || 'Default')}
            {scope && (fields[scope].text
              ? <Tooltip label={`Reset ${scope} to default`}><IconButton icon={RotateCcw} label={`Reset ${scope} to default`} onClick={() => setFields(current => ({ ...current, [scope]: { text: '', unit: current[''].unit } }))} /></Tooltip>
              : null)}
          </div>)}
        </div>
        : <div className="token-attribute">{theme ? `Value · ${theme}` : 'Value'}{fieldFor(scopes[0], theme ?? 'Default')}</div>}
      {uses !== null && <Row size="small" className="token-uses" label="On this page" trailing={<>{uses} {uses === 1 ? 'layer' : 'layers'}<ChevronRight size={12} strokeWidth={2} aria-hidden /></>}
        disabled={!uses || saving || original !== name || !!changed.length} aria-label={`Show ${uses} ${uses === 1 ? 'layer' : 'layers'} on this page`} onClick={() => {
        setTokenFilter({ doc: doc!, page: page!, token: original! });
        onDone();
      }} />}
      <div className="token-actions">
        {doc && original && <Tooltip label="Delete token"><IconButton icon={Trash2} label="Delete token" onClick={() => void commit({ remove: [original] })} /></Tooltip>}
        <span className="header-spacer" /><Button variant="ghost" onClick={onDone}>Cancel</Button><Button type="submit" variant="primary" disabled={!name || Boolean(invalid) || saving}>Save</Button>
      </div>
    </form>
  </Popover>;
}
