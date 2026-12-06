// Theme tab (Paper board 22): the document's tokens in ten collapsible groups. Every change is one setTokens op.
import { useState } from 'react';
import { Check, ChevronDown, ChevronRight, File as FileIcon, FileCode2, FolderInput, Pencil, RotateCcw, Trash2, TriangleAlert, X } from 'lucide-react';
import type { Doc } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { useClient } from '../store.ts';
import { Button, Checkbox, Field, IconButton, SearchField, SelectTrigger, TextArea } from '../ui/controls.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Menu } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { newTokenName, TOKEN_TYPES, tokenGroups, tokenName, tokenPrefix, type TokenType } from './logic.ts';
import { run, useEditor } from './state.ts';
import { TokenSwatch } from './right/styles/Document.tsx';

const SHOWN = 5;
type Edit = { name: string | null; prefix: string; type: TokenType; short: string; value: string };

// B-style dialog shell (W4-06): 480 wide, 48 head, 64 foot.
function ImportShell({ title, onClose, onSubmit, children, foot }: { title: string; onClose: () => void; onSubmit: (event: React.FormEvent) => void; children: React.ReactNode; foot: React.ReactNode }) {
  return <Dialog label={title} className="import-dialog" onClose={onClose}>
    <form className="import-dialog-form" onSubmit={onSubmit}>
      <div className="import-dialog-head">
        <h2 className="import-dialog-title">{title}</h2>
        <Tooltip label="Close" keys="Esc"><IconButton icon={X} label="Close" onClick={onClose} /></Tooltip>
      </div>
      <div className="import-dialog-body">{children}</div>
      <div className="import-dialog-foot">{foot}</div>
    </form>
  </Dialog>;
}

function ImportCssDialog({ file, onClose }: { file: string; onClose: () => void }) {
  const [css, setCss] = useState('');
  const [bind, setBind] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ text: string; detail: string } | null>(null);
  const [result, setResult] = useState<{ imported: number; warnings: string[] } | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !css.trim()) return;
    setBusy(true); setError(null);
    try {
      const res = await api('tokens.importCss', { file, css, bind });
      if (res.imported > 0) setResult(res);
      else setError({ text: 'No tokens found', detail: res.warnings.join('\n') });
    } catch (failure) { setError({ text: "Couldn't import", detail: failure instanceof Error ? failure.message : String(failure) }); }
    finally { setBusy(false); }
  };
  return <ImportShell title="Import CSS" onClose={onClose} onSubmit={submit} foot={result
    ? <><span className="import-dialog-meta" /><Button variant="primary" onClick={onClose}>Done</Button></>
    : <>
        {error
          ? <span className="import-dialog-meta is-error" role="alert" title={error.detail || undefined}>{error.text}</span>
          : <span className="import-dialog-meta mono">:root · @theme</span>}
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" aria-busy={busy} disabled={!css.trim()}>Import</Button>
      </>}>
    <TextArea className="import-textarea mono" aria-label="CSS tokens" aria-invalid={!!error} autoFocus disabled={busy}
      placeholder={':root {\n  --color-brand: #3b82f6;\n}'}
      value={css} onChange={event => { setCss(event.currentTarget.value); setResult(null); setError(null); }} />
    <Checkbox label="Bind matching values" checked={bind} disabled={busy} onChange={setBind} />
    {result && <div className="import-result" role="status">
      <p className="import-result-row"><Check size={14} aria-hidden /><span>{result.imported} {result.imported === 1 ? 'token' : 'tokens'} imported</span></p>
      {result.warnings.map((warning, i) => <p key={i} className="import-result-row is-warn" title={warning}><TriangleAlert size={14} aria-hidden /><span>{warning}</span></p>)}
    </div>}
  </ImportShell>;
}

function ImportFromDialog({ file, onClose }: { file: string; onClose: () => void }) {
  const { files } = useClient();
  const candidates = files.filter(item => !item.archived && item.file !== file);
  const [sourceFile, setSourceFile] = useState(candidates[0]?.file ?? '');
  const [tokens, setTokens] = useState(true);
  const [components, setComponents] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const selected = candidates.find(item => item.file === sourceFile);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !sourceFile || (!tokens && !components)) return;
    setBusy(true); setError('');
    try {
      await api('files.importFrom', { file, sourceFile, tokens, components });
      onClose();
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  return <ImportShell title="Import from file" onClose={onClose} onSubmit={submit} foot={<>
    {error ? <span className="import-dialog-meta is-error" role="alert" title={error}>Couldn't import</span> : <span className="import-dialog-meta" />}
    <Button onClick={onClose}>Cancel</Button>
    <Button variant="primary" type="submit" aria-busy={busy} disabled={!sourceFile || (!tokens && !components)}>Import</Button>
  </>}>
    <SelectTrigger label="Source file" className="import-source" value={selected?.name ?? 'No other files'} disabled={!candidates.length || busy}
      lead={<span className="file-tile" aria-hidden><FileIcon size={14} strokeWidth={1.5} /></span>}
      items={() => candidates.map(item => ({ label: item.name, checked: item.file === sourceFile, onSelect: () => setSourceFile(item.file) }))} />
    <div className="import-checks">
      <Checkbox label="Tokens" checked={tokens} disabled={busy} onChange={setTokens} />
      <Checkbox label="Components" checked={components} disabled={busy} onChange={setComponents} />
    </div>
  </ImportShell>;
}

function Preview({ type, value }: { type: TokenType; value: string }) {
  if (type === 'color') return <span className="token-swatch" style={{ background: value }} aria-hidden />;
  if (type === 'radius') return <span className="token-radius" aria-hidden />;
  if (type.startsWith('font') || type === 'lineHeight' || type === 'letterSpacing') return <span className="token-type" aria-hidden>Aa</span>;
  return null;
}

// theme: edits to an existing token's value land in that theme's overrides; names and new tokens stay in the default set.
function EditRow({ doc, edit, theme, onDone }: { doc: Doc; edit: Edit; theme: string | null; onDone: () => void }) {
  const [short, setShort] = useState(edit.short);
  const [value, setValue] = useState(edit.value);
  const name = tokenName(doc, edit.prefix, short, edit.name ?? undefined);
  const bad = name === null || !value.trim();
  const commit = () => {
    if (bad) return;
    const next = value.trim();
    if (edit.name === null) void run({ name: 'setTokens', args: { set: { [name]: next }, meta: { [name]: { type: edit.type } } } });
    else if (name !== edit.name || next !== edit.value) void run({ name: 'setTokens', args: { ...(name !== edit.name && { rename: { [edit.name]: name } }),
      ...(theme ? next !== edit.value && { themes: { [theme]: { [name]: next } } } : { set: { [name]: next } }) } });
    onDone();
  };
  const keys = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === 'Enter') { event.preventDefault(); commit(); }
    else if (event.key === 'Escape') { event.preventDefault(); onDone(); }
  };
  return <div className="token-edit" onKeyDown={keys}>
    <Preview type={edit.type} value={value} />
    <Field className="field-inline token-input" aria-label="Token name" aria-invalid={name === null} value={short} autoFocus
      onFocus={event => event.currentTarget.select()} onChange={event => setShort(event.currentTarget.value)} />
    <Field className="field-inline token-input token-value-input mono" aria-label="Token value" aria-invalid={!value.trim()} value={value}
      onChange={event => setValue(event.currentTarget.value)} />
  </div>;
}

export function Theme({ doc, adding, onAdded }: { doc: Doc; adding: DOMRect | null; onAdded: () => void }) {
  const { file, page, selection } = useEditor();
  const [query, setQuery] = useState('');
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const [full, setFull] = useState<Set<string>>(new Set());
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<{ name: string; anchor: DOMRect } | null>(null);
  const [importCss, setImportCss] = useState(false);
  const [importFrom, setImportFrom] = useState(false);
  const themeNames = Object.keys(doc.themes ?? {}).sort();
  const frameTargets = (() => {
    const picked = selection.filter(id => doc.nodes[id]?.type === 'frame');
    return picked.length ? picked : Object.values(doc.nodes).filter(node => node.type === 'frame' && node.parent === page).map(node => node.id);
  })();
  const activeThemes = new Set(frameTargets.map(id => doc.nodes[id]?.theme ?? 'default'));
  const activeTheme = activeThemes.size === 1 ? [...activeThemes][0] : 'mixed';
  const theme = activeTheme !== 'default' && activeTheme !== 'mixed' ? activeTheme : null;
  const overridden = (name: string) => theme !== null && doc.themes?.[theme]?.[name] !== undefined;
  const shownValue = (name: string, fallback: string) => theme ? doc.themes?.[theme]?.[name] ?? fallback : fallback;
  const groups = tokenGroups(doc, query);
  const toggle = (set: Set<string>, key: string) => { const next = new Set(set); if (!next.delete(key)) next.add(key); return next; };
  const rename = (name: string) => setEdit({ name, prefix: tokenPrefix(doc, name), type: groups.find(group => group.rows.some(row => row.name === name))?.type ?? 'other',
    short: name.slice(tokenPrefix(doc, name).length), value: shownValue(name, doc.tokens[name]) });
  // A new token shows in its group even when the group is empty or filtered out.
  const shown = edit?.name === null && !groups.some(group => group.type === edit.type)
    ? [...groups, { type: edit.type, label: TOKEN_TYPES.find(item => item.type === edit.type)!.label, rows: [] }] : groups;

  return <div className="theme">
    <SearchField className="field-flat theme-search" placeholder="Search tokens" aria-label="Search tokens" value={query} onChange={setQuery} />
    {themeNames.length > 0 && frameTargets.length > 0 && <SelectTrigger label="Theme" className="field-flat theme-select"
      lead={<span className="theme-select-label">Theme</span>} value={activeTheme === 'mixed' ? 'Mixed' : activeTheme === 'default' ? 'Default' : activeTheme}
      items={() => ['default', ...themeNames].map(name => ({
        label: name === 'default' ? 'Default' : name,
        checked: activeTheme === name,
        onSelect: () => void run({ name: 'setTheme', args: { ids: frameTargets, theme: name === 'default' ? null : name } }),
      }))} />}
    <div className="theme-list">
      {shown.map(group => {
        const open = !closed.has(group.type) || edit?.type === group.type && edit.name === null;
        const rows = full.has(group.type) || query ? group.rows : group.rows.slice(0, SHOWN);
        return <div key={group.type} role="group" aria-label={group.label}>
          <button type="button" className="token-group" aria-expanded={open} onClick={() => setClosed(toggle(closed, group.type))}>
            <span className="token-chevron">{open ? <ChevronDown size={14} strokeWidth={1.5} aria-hidden /> : <ChevronRight size={14} strokeWidth={1.5} aria-hidden />}</span>
            <span className="row-label">{group.label}</span>
            <span className="mono token-count">{group.rows.length}</span>
          </button>
          {open && <>
            {rows.map(row => edit?.name === row.name
              ? <EditRow key={row.name} doc={doc} edit={edit} theme={theme} onDone={() => setEdit(null)} />
              : <div key={row.name} className={`token-row interactive${menu?.name === row.name ? ' is-menu' : ''}${overridden(row.name) ? ' is-override' : ''}`} tabIndex={0}
                  title={theme ? `${row.name} · ${overridden(row.name) ? `set in ${theme}` : 'from Default'}` : row.name}
                  onClick={() => rename(row.name)}
                  onContextMenu={event => { event.preventDefault(); setMenu({ name: row.name, anchor: new DOMRect(event.clientX, event.clientY, 0, 0) }); }}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === 'F2') { event.preventDefault(); rename(row.name); }
                    else if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); setMenu({ name: row.name, anchor: event.currentTarget.getBoundingClientRect() }); }
                  }}>
                  {group.type === 'color'
                    ? <TokenSwatch doc={doc} name={row.name} theme={theme} value={shownValue(row.name, row.value)}><Preview type={group.type} value={shownValue(row.name, row.value)} /></TokenSwatch>
                    : <Preview type={group.type} value={shownValue(row.name, row.value)} />}
                  <span className="token-name">{row.short}</span>
                  <span className="mono token-value">{shownValue(row.name, row.value)}</span>
                </div>)}
            {edit?.name === null && edit.type === group.type && <EditRow doc={doc} edit={edit} theme={null} onDone={() => setEdit(null)} />}
            {rows.length < group.rows.length && <button type="button" className="token-more" onClick={() => setFull(toggle(full, group.type))}>
              {group.rows.length - rows.length} more
            </button>}
          </>}
        </div>;
      })}
    </div>
    {adding && <Menu anchor={adding} label="Add token" align="end" onClose={onAdded} items={[
      ...TOKEN_TYPES.map(item => ({
        label: item.label, onSelect: () => setEdit({ name: null, prefix: item.prefix, type: item.type, short: newTokenName(doc, item.prefix).slice(item.prefix.length), value: item.value }),
      })),
      'separator',
      { label: 'Import CSS', icon: FileCode2, onSelect: () => setImportCss(true) },
      { label: 'Import from another file', icon: FolderInput, onSelect: () => setImportFrom(true) },
    ]} />}
    {menu && doc.tokens[menu.name] !== undefined && <Menu anchor={menu.anchor} label="Token" onClose={() => setMenu(null)} items={[
      { label: 'Rename', icon: Pencil, onSelect: () => rename(menu.name) },
      ...(theme && overridden(menu.name) ? [{ label: 'Reset to default', icon: RotateCcw, onSelect: () => void run({ name: 'setTokens', args: { themes: { [theme]: { [menu.name]: null } } } }) }] : []),
      { label: 'Delete', icon: Trash2, onSelect: () => void run({ name: 'setTokens', args: { remove: [menu.name] } }) },
    ]} />}
    {importCss && <ImportCssDialog file={file} onClose={() => setImportCss(false)} />}
    {importFrom && <ImportFromDialog file={file} onClose={() => setImportFrom(false)} />}
  </div>;
}
