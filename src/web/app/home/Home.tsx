import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { Archive, ArchiveRestore, ChevronDown, Clock, Code2, Copy, Download, Ellipsis, FileCode, FolderOpen, LayoutDashboard, LayoutGrid, List, PanelTop, Pencil, Plug, Plus, Smartphone, Square, TriangleAlert, Upload, X, type LucideIcon } from 'lucide-react';
import type { FileInfo } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { relativeTime, touched, visibleFiles } from '../logic.ts';
import { client, openTab, running, setUi, useClient, useUi } from '../store.ts';
import { NewFileMenu } from '../TabBar.tsx';
import { Button, Field, IconButton, Segmented, WorkingOutline } from '../ui/controls.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Glyph, useLive } from '../ui/glyph/Glyph.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { openSettings } from '../ui/Settings.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { SendToCodeDialog } from '../editor/SendToCodeDialog.tsx';
import { Sidebar } from './Sidebar.tsx';
import './Home.css';

const TITLES = { recents: 'Recents', all: 'All files', archive: 'Archive' };

export type FileTemplate = 'blank' | 'landing' | 'dashboard' | 'mobile';
export const TEMPLATES: { value: FileTemplate; label: string; icon: LucideIcon }[] = [
  { value: 'blank', label: 'Blank', icon: Square },
  { value: 'landing', label: 'Landing page', icon: PanelTop },
  { value: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { value: 'mobile', label: 'Mobile app', icon: Smartphone },
];

export async function createFromTemplate(template: FileTemplate): Promise<void> {
  try {
    const info = await api('files.create', { template });
    await client.refreshFiles();
    openTab(info.file);
  } catch (error) { client.setError(error); }
}

// Board W4-01: the New file split menu, templates then Import from Paper.
export function templateMenuItems(create = createFromTemplate, onImport?: () => void): MenuItem[] {
  const items: MenuItem[] = TEMPLATES.map(item => ({ label: item.label, icon: item.icon, onSelect: () => void create(item.value) }));
  return onImport ? [...items, 'separator', { label: 'Import from Paper…', icon: Download, onSelect: onImport }] : items;
}

const PAPER_TYPES = /\.(?:json|jsx|tsx|html|htm)$/i;
const kb = (bytes: number) => bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
type Picked = { name: string; size: number; content: string; error: string };

// Board W4-02: drop, paste or pick an export; the picked file shows as one row, a bad one in red with the reason in the footer.
export function ImportPaperDialog({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState('');
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const choose = () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.jsx,.tsx,.html,.htm';
    input.onchange = () => { const file = input.files?.[0]; if (file) void take(file); };
    input.click();
  };

  const take = async (file: File) => {
    const ok = PAPER_TYPES.test(file.name);
    const content = ok ? await file.text().catch(() => '') : '';
    setPicked({ name: file.name, size: file.size, content, error: ok && content.trim() ? '' : 'Not a Paper export' });
    if (ok && !name.trim()) setName(file.name.replace(PAPER_TYPES, ''));
  };
  const paste = (event: React.ClipboardEvent) => {
    if ((event.target as HTMLElement).closest('input')) return;
    const file = event.clipboardData.files[0];
    const text = event.clipboardData.getData('text');
    if (!file && !text.trim()) return;
    event.preventDefault();
    if (file) void take(file);
    else setPicked({ name: 'Pasted text', size: new Blob([text]).size, content: text, error: '' });
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (busy || !picked || picked.error) return;
    setBusy(true);
    try {
      const trimmed = name.trim();
      const res = await api('files.importPaper', { ...(trimmed ? { name: trimmed } : {}), content: picked.content });
      await client.refreshFiles();
      openTab(res.file);
      onClose();
    } catch (failure) { setPicked({ ...picked, error: failure instanceof Error ? failure.message : String(failure) }); }
    finally { setBusy(false); }
  };

  return <Dialog label="Import from Paper" className="paper-import" onClose={onClose}>
    <form className="paper-import-form" onSubmit={submit} onPaste={paste}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); const file = event.dataTransfer.files[0]; if (file && !busy) void take(file); }}>
      <div className="paper-import-head">
        <h2 className="paper-import-title">Import from Paper</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      <div className="paper-import-body">
        {picked
          ? <div className={`paper-import-picked${picked.error ? ' is-error' : ''}`}>
            {picked.error ? <TriangleAlert size={16} strokeWidth={1.5} aria-hidden /> : <FileCode size={16} strokeWidth={1.5} aria-hidden />}
            <span className="mono paper-import-file" title={picked.name}>{picked.name}</span>
            {!picked.error && <span className="mono paper-import-size">{kb(picked.size)}</span>}
            <IconButton icon={X} size={14} label="Clear" disabled={busy} onClick={() => setPicked(null)} />
          </div>
          : <div className="paper-import-drop">
            <Upload size={20} strokeWidth={1.5} aria-hidden />
            <span>Drop an export or paste it</span>
            <Button className="button-chip" onClick={choose}>Choose file</Button>
          </div>}
        <Field className="paper-import-name" aria-label="File name" placeholder="File name" value={name} disabled={busy} onChange={event => setName(event.currentTarget.value)} />
      </div>
      <div className="paper-import-foot">
        {picked?.error
          ? <span className="paper-import-error" role="alert" title={picked.error}>{picked.error}</span>
          : <span className="mono paper-import-formats">JSX · HTML · JSON</span>}
        <Button className="paper-import-cancel" onClick={onClose}>Cancel</Button>
        <Button variant="primary" type="submit" className="paper-import-submit" disabled={busy || !picked || !!picked.error} aria-busy={busy}>Import</Button>
      </div>
    </form>
  </Dialog>;
}

export function foldersOf(files: readonly FileInfo[], extra: readonly string[] = []): string[] {
  const set = new Set<string>(extra);
  for (const file of files) {
    if (file.archived || !file.parent) continue;
    const parts = file.parent.split('/').filter(Boolean);
    for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join('/'));
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

async function exportFileJson(file: FileInfo): Promise<void> {
  try {
    const doc = await api('files.export', { file: file.file });
    const url = URL.createObjectURL(new Blob([`${JSON.stringify(doc, null, 2)}\n`], { type: 'application/json' }));
    const link = Object.assign(document.createElement('a'), { href: url, download: `${file.name}.chort.json` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { client.setError(error); }
}

function useRail(): boolean {
  const query = '(max-width: 1023px)';
  const [rail, setRail] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const media = matchMedia(query);
    const change = () => setRail(media.matches);
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);
  return rail;
}

export async function act(run: () => Promise<unknown>): Promise<void> {
  try { await run(); } catch (error) { client.setError(error); }
  await client.refreshFiles();
}

export const inFolder = (file: FileInfo, folder: string) => file.parent === folder || !!file.parent?.startsWith(`${folder}/`);

export function HomeActionsView({ layout, empty, templateMenuOpen, onLayout, onNewFile, onTemplateMenu }: {
  layout: 'grid' | 'list'; empty: boolean; templateMenuOpen: boolean;
  onLayout: (next: 'grid' | 'list') => void; onNewFile: (anchor: DOMRect) => void; onTemplateMenu: (anchor: DOMRect) => void;
}) {
  return <div className="home-actions">
    {!empty && <Segmented label="Layout" value={layout} onChange={onLayout}
      options={[{ value: 'grid', icon: LayoutGrid, label: 'Grid' }, { value: 'list', icon: List, label: 'List' }]} />}
    <div className="new-file-split">
      <Button variant="primary" icon={Plus} className="new-file-main" aria-haspopup="menu" onClick={e => onNewFile(e.currentTarget.getBoundingClientRect())}>New file</Button>
      <span className="new-file-divider" aria-hidden />
      <Tooltip label="New from template">
        <IconButton icon={ChevronDown} size={14} label="New from template" className="new-file-more" pressed={templateMenuOpen}
          aria-haspopup="menu" aria-expanded={templateMenuOpen}
          onClick={event => onTemplateMenu(event.currentTarget.closest('.new-file-split')!.getBoundingClientRect())} />
      </Tooltip>
    </div>
  </div>;
}

export type FolderState = {
  folders: string[]; counts: Record<string, number>; active: string | null; adding: boolean;
  select: (folder: string | null) => void; add: () => void; create: (name: string) => void; cancel: () => void;
};

export function Home({ searchRequest, onSearchFocused }: { searchRequest: number; onSearchFocused: () => void }) {
  const { files, agents } = useClient();
  const { view, layout } = useUi();
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [extraFolders, setExtraFolders] = useState<string[]>([]);
  const [addingFolder, setAddingFolder] = useState(false);
  const [createMenu,setCreateMenu] = useState<DOMRect | null>(null);
  const [templateMenu, setTemplateMenu] = useState<DOMRect | null>(null);
  const [importPaper, setImportPaper] = useState(false);
  const [promoteFile, setPromoteFile] = useState<FileInfo | null>(null);
  useEffect(() => { if (searchRequest) setFolder(null); }, [searchRequest]);
  const rail = useRail();
  const folders = useMemo(() => foldersOf(files, extraFolders), [files, extraFolders]);
  const counts = useMemo(() => Object.fromEntries(folders.map(path => [path, files.filter(file => !file.archived && inFolder(file, path)).length])), [files, folders]);
  const activeFolder = view !== 'archive' && folder && folders.includes(folder) ? folder : null;
  const list = visibleFiles(files, view, query).filter(file => !activeFolder || inFolder(file, activeFolder));
  const empty = !files.some(file => (view === 'archive') === file.archived);

  const createFolder = async (raw: string) => {
    setAddingFolder(false);
    const name = raw.trim();
    if (!name) return;
    try {
      const created = await api('folders.create', { name, parent: activeFolder });
      setExtraFolders(prev => prev.includes(created.id) ? prev : [...prev, created.id]);
      setFolder(created.id);
    } catch (error) { client.setError(error); }
  };
  const folderState: FolderState = {
    folders, counts, active: activeFolder, adding: addingFolder,
    select: next => { setFolder(next); if (next && view === 'archive') setUi({ view: 'all' }); },
    add: () => setAddingFolder(true), create: raw => void createFolder(raw), cancel: () => setAddingFolder(false),
  };

  return <div className="home">
    <Sidebar query={query} setQuery={setQuery} rail={rail} folders={folderState} searchRequest={searchRequest} onSearchFocused={onSearchFocused} />
    <main className="home-main">
      <div className="home-header">
        <h1 className="home-title">{activeFolder ?? TITLES[view]}</h1>
        <HomeActionsView layout={layout} empty={empty} templateMenuOpen={!!templateMenu}
          onLayout={next => setUi({ layout: next })} onNewFile={setCreateMenu}
          onTemplateMenu={anchor => setTemplateMenu(templateMenu ? null : anchor)} />
      </div>
      {createMenu && <NewFileMenu anchor={createMenu} close={() => setCreateMenu(null)} />}
      {templateMenu && <Menu anchor={templateMenu} label="New file" align="end" className="template-menu" onClose={() => setTemplateMenu(null)} items={templateMenuItems(createFromTemplate, () => setImportPaper(true))} />}
      {importPaper && <ImportPaperDialog onClose={() => setImportPaper(false)} />}
      {promoteFile && (
        <SendToCodeDialog
          sourceFile={promoteFile.file}
          defaultName={promoteFile.name}
          summary={`All artboards on the first page of ${promoteFile.name}`}
          onClose={() => setPromoteFile(null)}
        />
      )}
      {empty && (agents.length ? <div className="empty-state home-empty">
        <Glyph state="idle" size={64} />
        <div className="empty-state-copy"><h2 className="empty-state-title">No files yet</h2><p className="empty-state-line">Make one, or ask your agent to</p></div>
      </div> : <div className="empty-state home-empty">
        <Glyph state="asleep" size={64} />
        <div className="empty-state-copy"><h2 className="empty-state-title">No agent connected</h2><p className="empty-state-line">chort works by hand. It's more fun with an agent</p></div>
        <Button className="button-chip" icon={Plug} onClick={() => openSettings('agents')}>Connect an agent</Button>
      </div>)}
      {!empty && <div className={layout === 'grid' ? 'card-grid' : 'file-list'}>
        {layout === 'list' && <ListHead />}
        {list.map((file, order) => layout === 'grid'
          ? <Card key={file.file} file={file} order={order} renaming={renaming === file.file} setRenaming={setRenaming} onPromote={setPromoteFile} />
          : <ListRow key={file.file} file={file} order={order} renaming={renaming === file.file} setRenaming={setRenaming} onPromote={setPromoteFile} />)}
      </div>}
    </main>
  </div>;
}

export function menuItems(file: FileInfo, rename: () => void, onPromote?: (file: FileInfo) => void): MenuItem[] {
  const reveal: MenuItem = { label: 'Show in Finder', icon: FolderOpen, onSelect: () => void act(() => api('files.reveal', { file: file.file })) };
  if (file.archived) return [reveal, 'separator', { label: 'Restore', icon: ArchiveRestore, onSelect: () => void act(() => api('files.archive', { file: file.file, archived: false })) }];
  return [
    { label: 'Rename', icon: Pencil, onSelect: rename },
    { label: 'Duplicate', icon: Copy, onSelect: () => void act(() => api('files.duplicate', { file: file.file })) },
    reveal,
    ...(file.kind === 'code' ? [] : [
      ...(onPromote ? [{ label: 'Open in Code…', icon: Code2, onSelect: () => onPromote(file) }] : []),
      { label: 'Export JSON', icon: Download, onSelect: () => void exportFileJson(file) },
    ]),
    'separator',
    { label: 'Move to archive', icon: Archive, onSelect: () => void act(() => api('files.archive', { file: file.file, archived: true })) },
  ];
}

type ItemProps = { file: FileInfo; order: number; renaming: boolean; setRenaming: (file: string | null) => void; onPromote?: (file: FileInfo) => void };

function useItem({ file, setRenaming, onPromote }: ItemProps) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const open = () => { if (!file.archived) openTab(file.file); };
  const kebab = <IconButton icon={Ellipsis} label={`${file.name} options`} className="item-kebab" pressed={!!menu} aria-haspopup="menu" aria-expanded={!!menu}
    onClick={event => { event.stopPropagation(); setMenu(menu ? null : event.currentTarget.getBoundingClientRect()); }} />;
  const popover = menu && <Menu anchor={menu} label={`${file.name} options`} align="end" onClose={() => setMenu(null)} items={menuItems(file, () => setRenaming(file.file), onPromote)} />;
  return { open, kebab, popover, menuOpen: !!menu, run: running(file.file), time: relativeTime(new Date(touched(file)).toISOString()) };
}

function Name({ file, renaming, setRenaming }: ItemProps) {
  if (!renaming) return <span className="item-name">{file.name}</span>;
  const commit = (value: string) => {
    setRenaming(null);
    const name = value.trim();
    if (name && name !== file.name) void act(() => api('files.rename', { file: file.file, name }));
  };
  return <Field className="field-inline item-rename" aria-label="Name" defaultValue={file.name} autoFocus onFocus={event => event.currentTarget.select()}
    onClick={event => event.stopPropagation()}
    onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') commit(event.currentTarget.value); if (event.key === 'Escape') setRenaming(null); }}
    onBlur={event => commit(event.currentTarget.value)} />;
}

function RunGlyph({ run }: { run: ReturnType<typeof running> }) {
  const live = useLive(run?.state);
  if (!live) return null;
  return <Tooltip label={run?.agent ?? ''}><span className="item-glyph" tabIndex={0}><Glyph state={live.state} size={16} label={run?.agent} enter leaving={live.leaving} /></span></Tooltip>;
}

// The file's thumbnail. A new picture replaces the old one only once it has loaded, so the tile never goes blank.
function Thumb({ file, order }: { file: FileInfo; order: number }) {
  const src = file.thumb && `${file.thumb}&v=${encodeURIComponent(file.modifiedAt)}`;
  const [shown, setShown] = useState(src);
  useEffect(() => {
    if (!src) { setShown(src); return; }
    if (src === shown) return;
    let live = true;
    const next = new Image();
    next.src = src;
    next.decode().then(() => { if (live) setShown(src); }, () => {});
    return () => { live = false; };
  }, [src]);
  return shown ? <img src={shown} alt="" draggable={false} style={{ '--order': Math.min(order, 12) } as CSSProperties} /> : null; // first dozen come in one after another
}

// The comet around the whole tile while an agent works on the file; it fades out (300ms) when the turn ends.
function CardOutline({ on }: { on: boolean }) {
  const [shown, setShown] = useState(on);
  useEffect(() => { if (on) { setShown(true); return; } const timer = setTimeout(() => setShown(false), 300); return () => clearTimeout(timer); }, [on]);
  return shown ? <WorkingOutline done={!on} radius={11} /> : null; // --radius-lg less the 1px inset (Home.css)
}

function Card(props: ItemProps) {
  const { file } = props;
  const { open, kebab, popover, menuOpen, run, time } = useItem(props);
  return <div className={`card${menuOpen ? ' is-menu' : ''}`}>
    <div className="card-thumb">
      <button type="button" className="card-open" aria-label={file.name} onClick={open} />
      <div className="card-preview"><Thumb file={file} order={props.order} /></div>
      {file.kind === 'code' && <span className="card-kind" title="Code (Beta)"><Code2 size={14} /></span>}
      <CardOutline on={!!run} />
      {kebab}
    </div>
    <div className="card-meta" onClick={open}>
      <div className="card-text">
        <Name {...props} />
        <Time time={time} className="mono item-time" />
      </div>
      <RunGlyph run={run} />
    </div>
    {popover}
  </div>;
}

const Time = ({ time, className }: { time: string; className: string }) => <span className={className}><Clock size={12} strokeWidth={1.5} aria-hidden />{time}</span>;

// List view (board 22): Name, Pages, Edited, Agent activity, kebab; head and rows share one grid template (Home.css).
function ListHead() {
  return <div className="list-head" aria-hidden>
    <span className="list-name">Name</span><span className="list-pages">Pages</span><span className="list-edited">Edited</span><span className="list-agent">Agent activity</span><span />
  </div>;
}

function ListRow(props: ItemProps) {
  const { file } = props;
  const { open, kebab, popover, menuOpen, run, time } = useItem(props);
  return <><div className={`list-row interactive${menuOpen ? ' is-menu' : ''}`} onClick={open}>
    <button type="button" className="list-open" aria-label={file.name} onClick={event => { event.stopPropagation(); open(); }} />
    <span className="list-name">
      <span className="list-thumb"><Thumb file={file} order={props.order} /></span>
      {file.kind === 'code' && <Code2 size={14} aria-label="Code (Beta)" />}
      <Name {...props} />
    </span>
    <span className="list-pages">{file.pages || null}</span>
    <Time time={time} className="item-time list-edited" />
    <span className="list-agent">
      <RunGlyph run={run} />{run && <><span className="list-agent-name">{run.agent}</span>{run.task && <span className="mono list-task">{run.task}</span>}</>}
    </span>
    {kebab}
  </div>
  {popover}</>;
}
