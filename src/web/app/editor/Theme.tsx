import { useContext, useEffect, useState } from 'react';
import { Check, File as FileIcon, FileCode2, FolderInput, Pencil, Plus, RotateCcw, Trash2, TriangleAlert } from 'lucide-react';
import type { ApiMethods } from '../../../shared/api.ts';
import type { Doc } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { useClient } from '../store.ts';
import { Button, Checkbox, Disclosure, PlainButton, SearchField, SelectTrigger, TextArea } from '../ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { Menu } from '../ui/Menu.tsx';
import { newTokenName, TOKEN_TYPES, tokenGroups, tokenPrefix, tokenType } from './logic.ts';
import { editLayers } from './editLayers.ts';
import { run, useEditor } from './state.ts';
import { Locked, Section } from './right/styles/Section.tsx';
import { TokenEditor, TokenPreview, type Edit } from './TokenEditor.tsx';
import './Theme.css';

function ImportShell({ title, onClose, onSubmit, children, meta, error, foot }: { title: string; onClose: () => void; onSubmit: (event: React.FormEvent) => void; children: React.ReactNode; meta?: React.ReactNode; error?: string; foot: React.ReactNode }) {
  return <Dialog label={title} size="sm" onClose={onClose}>
    <form className="dialog-form" onSubmit={onSubmit}>
      <DialogHead title={title} onClose={onClose} />
      <DialogBody>{children}</DialogBody>
      <DialogFoot meta={meta} error={error}>{foot}</DialogFoot>
    </form>
  </Dialog>;
}

function ImportCssDialog({ file, onClose }: { file: string; onClose: () => void }) {
  const [css, setCss] = useState('');
  const [bind, setBind] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ imported: number; warnings: string[] } | null>(null);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !css.trim()) return;
    setBusy(true); setError('');
    try {
      const res = await api('tokens.importCss', { file, css, bind });
      if (res.imported > 0) setResult(res);
      else setError(['No tokens found', ...res.warnings].join('. '));
    } catch (failure) { setError(`Couldn't import: ${failure instanceof Error ? failure.message : String(failure)}`); }
    finally { setBusy(false); }
  };
  return <ImportShell title="Import CSS" onClose={onClose} onSubmit={submit} error={error || undefined}
    meta={!result && <span className="code-sample">:root · @theme</span>} foot={result
      ? <Button variant="primary" onClick={onClose}>Done</Button>
      : <>
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" type="submit" aria-busy={busy} disabled={!css.trim()}>Import</Button>
        </>}>
    <TextArea className="import-textarea code-sample" aria-label="CSS tokens" aria-invalid={!!error} autoFocus disabled={busy}
      placeholder={':root {\n  --color-brand: #3b82f6;\n}'}
      value={css} onChange={event => { setCss(event.currentTarget.value); setResult(null); setError(''); }} />
    <Checkbox label="Bind matching values" checked={bind} disabled={busy} onChange={setBind} />
    {result && <div className="import-result" role="status">
      <p className="import-result-row"><Check size={14} aria-hidden /><span>{result.imported} {result.imported === 1 ? 'token' : 'tokens'} imported</span></p>
      {result.warnings.map((warning, i) => <p key={i} className="import-result-row is-warn" title={warning}><TriangleAlert size={14} aria-hidden /><span>{warning}</span></p>)}
    </div>}
  </ImportShell>;
}

function ImportFromDialog({ file, onClose }: { file: string; onClose: () => void }) {
  const { files } = useClient();
  const candidates = files.filter(item => item.kind !== 'code' && !item.archived && item.file !== file);
  const [sourceFile, setSourceFile] = useState(candidates[0]?.file ?? '');
  const [tokens, setTokens] = useState(true);
  const [components, setComponents] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  type Summary = ApiMethods['files.importFrom']['result'];
  const [preview, setPreview] = useState<Summary>();
  const [result, setResult] = useState<Summary>();
  const selected = candidates.find(item => item.file === sourceFile);
  const ready = !!selected && (tokens || components);
  useEffect(() => {
    setPreview(undefined); setError('');
    if (!ready) return;
    let cancelled = false;
    api('files.importFrom', { file, sourceFile, tokens, components, preview: true })
      .then(value => { if (!cancelled) setPreview(value); })
      .catch(e => { if (!cancelled) setError(e.message); });
    return () => { cancelled = true; };
  }, [file, sourceFile, tokens, components, ready]);
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !ready || !preview || result || !(preview.componentsImported + preview.tokensImported)) return;
    setBusy(true); setError('');
    try { setResult(await api('files.importFrom', { file, sourceFile, tokens, components })); }
    catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)); }
    finally { setBusy(false); }
  };
  const summary = result ?? preview;
  const disabled = busy || !!result;
  return <ImportShell title="Copy components and tokens" onClose={onClose} onSubmit={submit} error={error || undefined} foot={<>
    <Button variant={result ? 'quiet' : 'ghost'} onClick={onClose}>{result ? 'Done' : 'Cancel'}</Button>
    {!result && <Button variant="primary" type="submit" aria-busy={busy} disabled={busy || !ready || !preview || !(preview.componentsImported + preview.tokensImported)}>Copy</Button>}
  </>}>
    <SelectTrigger label="Source file" className="import-source" value={selected?.name ?? 'No other drafts'} disabled={!candidates.length || disabled}
      lead={<span className="file-tile" aria-hidden><FileIcon size={14} strokeWidth={1.5} /></span>}
      items={() => candidates.map(item => ({ label: item.name, checked: item.file === sourceFile, onSelect: () => setSourceFile(item.file) }))} />
    <div className="import-checks">
      <Checkbox label="Tokens" checked={tokens} disabled={disabled} onChange={setTokens} />
      <Checkbox label="Components" checked={components} disabled={disabled} onChange={setComponents} />
    </div>
    {summary && <div className="import-result" role="status">
      <p>{result ? 'Copied' : 'One-time copy of'} {summary.componentsImported} component{summary.componentsImported === 1 ? '' : 's'} and {summary.tokensImported} token{summary.tokensImported === 1 ? '' : 's'}.</p>
      {!!summary.tokensSkipped && <p>{result ? 'Skipped' : 'Will skip'} {summary.tokensSkipped} existing token{summary.tokensSkipped === 1 ? '' : 's'}.{summary.conflicts && ' ' + summary.conflicts.join(', ')}</p>}
    </div>}
  </ImportShell>;
}

function commonTheme(doc: Doc, frames: string[]) {
  const themes = new Set(frames.map(id => doc.nodes[id]?.theme ?? null));
  return themes.size > 1 ? undefined : [...themes][0] ?? null;
}

export function ThemeSelect({ doc, frames, selected }: { doc: Doc; frames: string[]; selected?: boolean }) {
  const locked = useContext(Locked);
  const names = Object.keys(doc.themes ?? {}).sort();
  if (!names.length || !frames.length) return null;
  const active = commonTheme(doc, frames);
  const control = <SelectTrigger label={selected ? 'Theme' : 'Theme for all boards on this page'} className="field-flat theme-select" disabled={locked}
    lead={<span className="theme-select-label">{selected ? 'Theme' : 'All boards'}</span>} value={active === undefined ? 'Mixed' : active ?? 'Default'}
    items={() => [null, ...names].map(theme => ({
      label: theme ?? 'Default', checked: active === theme,
      onSelect: () => void editLayers({ name: 'setTheme', args: { ids: frames, theme } }),
    }))} />;
  return selected ? <div className="frame-theme">{control}</div> : control;
}

// Session-wide, so a selection and back keeps the token groups you opened.
let openGroups = new Set<string>();

export function Tokens({ doc }: { doc: Doc }) {
  const { file, page } = useEditor();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(openGroups);
  const [searchClosed, setSearchClosed] = useState<Set<string>>(new Set());
  const searching = !!query.trim();
  const toggle = (type: string) => {
    const next = new Set(searching ? searchClosed : openGroups);
    if (!next.delete(type)) next.add(type);
    if (searching) setSearchClosed(next);
    else setOpen(openGroups = next);
  };
  const [adding, setAdding] = useState<DOMRect | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<{ name: string; anchor: DOMRect; row: DOMRect } | null>(null);
  const [importCss, setImportCss] = useState(false);
  const [importFrom, setImportFrom] = useState(false);
  const frames = Object.values(doc.nodes).filter(n => n.type === 'frame' && n.parent === page).map(n => n.id);
  const theme = commonTheme(doc, frames);
  const overrides = theme ? doc.themes?.[theme] : undefined;
  const values = overrides ? { ...doc.tokens, ...overrides } : doc.tokens;
  const groups = tokenGroups({ ...doc, tokens: values }, query);
  const editToken = (name: string, anchor: DOMRect) => {
    const prefix = tokenPrefix(doc, name);
    setEdit({ name, anchor, prefix, type: tokenType(doc, name), short: name.slice(prefix.length), value: values[name], theme: theme ?? null });
  };
  return <Section title="Tokens" onAdd={setAdding} addLabel="Add token">
    {Object.keys(doc.tokens).length > 0 && <SearchField className="field-flat theme-search" placeholder="Search tokens" aria-label="Search tokens" value={query} onChange={value => { setQuery(value); setSearchClosed(new Set()); }} />}
    <ThemeSelect doc={doc} frames={frames} />
    {query && !groups.length && <span className="token-empty">No matching tokens</span>}
    {groups.map(group => {
      const expanded = searching ? !searchClosed.has(group.type) : open.has(group.type);
      return <div key={group.type} role="group" aria-label={group.label}>
        <Disclosure className="token-fold" open={expanded} onToggle={() => toggle(group.type)} label={group.label} count={group.rows.length} />
        {expanded && group.rows.map(({ name, short, value }) => <PlainButton key={name}
          className={`token-row interactive${overrides?.[name] !== undefined ? ' is-override' : ''}`}
          title={`${name} · ${value}${theme ? ' · ' + (overrides?.[name] !== undefined ? theme : 'Default') : ''}`}
          aria-label={`Edit ${short}`} aria-haspopup="dialog" aria-expanded={edit?.name === name}
          onClick={event => editToken(name, event.currentTarget.getBoundingClientRect())}
          onContextMenu={event => { event.preventDefault(); setMenu({ name, anchor: new DOMRect(event.clientX, event.clientY), row: event.currentTarget.getBoundingClientRect() }); }}
          onKeyDown={event => {
            if (event.key === 'F2') { event.preventDefault(); editToken(name, event.currentTarget.getBoundingClientRect()); }
          }}>
          <TokenPreview type={group.type} value={value} tokens={values} />
          <span className="token-name">{short}</span>
          <span className="mono token-value">{value}</span>
        </PlainButton>)}
      </div>;
    })}
    {adding && <Menu anchor={adding} label="Add token" align="end" onClose={() => setAdding(null)} items={[
      { label: 'New token', icon: Plus, submenu: TOKEN_TYPES.map(item => ({
        // Its group opens, so the new token is in view once it is saved.
        label: item.label, onSelect: () => { setOpen(openGroups = new Set(openGroups).add(item.type)); setEdit({ name: null, anchor: adding, prefix: item.prefix, type: item.type,
          short: newTokenName(doc, item.prefix).slice(item.prefix.length), value: item.value, theme: null }); },
      })) },
      'separator',
      { label: 'Import CSS', icon: FileCode2, onSelect: () => setImportCss(true) },
      { label: 'Copy components and tokens', icon: FolderInput, onSelect: () => setImportFrom(true) },
    ]} />}
    {menu && doc.tokens[menu.name] !== undefined && <Menu anchor={menu.anchor} label="Token" onClose={() => setMenu(null)} items={[
      { label: 'Rename', icon: Pencil, onSelect: () => editToken(menu.name, menu.row) },
      ...(theme && overrides?.[menu.name] !== undefined ? [{ label: 'Reset to default', icon: RotateCcw, onSelect: () => void run({ name: 'setTokens', args: { themes: { [theme]: { [menu.name]: null } } } }) }] : []),
      { label: 'Delete', icon: Trash2, onSelect: () => void run({ name: 'setTokens', args: { remove: [menu.name] } }) },
    ]} />}
    {edit && <TokenEditor key={JSON.stringify([edit.name ?? edit.type, Object.keys(doc.themes ?? {})])} doc={doc} page={page ?? undefined} edit={edit} onDone={() => setEdit(null)} />}
    {importCss && <ImportCssDialog file={file} onClose={() => setImportCss(false)} />}
    {importFrom && <ImportFromDialog file={file} onClose={() => setImportFrom(false)} />}
  </Section>;
}
