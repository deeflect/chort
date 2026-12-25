import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Archive, ArchiveRestore, Clock, Code2, Copy, Download, Ellipsis, FolderInput, FolderOpen, LayoutGrid, List, Pencil, Plug, Plus, Trash2 } from 'lucide-react';
import type { FileInfo } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { edited, relativeTime, visibleFiles, type HomeFile } from '../logic.ts';
import { client, openTab, running, setUi, useClient, useUi } from '../store.ts';
import { createFile, newFiles, NewFileMenu } from '../NewFile.tsx';
import { Button, EmptyState, Field, IconButton, Segmented, Skeleton, WorkingOutline } from '../ui/controls.tsx';
import { useRail } from '../ui/useRail.ts';
import { Glyph, useLive } from '../ui/glyph/Glyph.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { openSettings } from '../ui/Settings.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { handoffMenu, handoffReach, type HandoffIntent } from '../editor/handoff.ts';
import { SendToCodeDialog } from '../editor/SendToCodeDialog.tsx';
import { HomeMessage, say } from './HomeMessage.tsx';
import { Sidebar } from './Sidebar.tsx';
import './Home.css';

const TITLES = { recents: 'Recents', all: 'All files', archive: 'Archive' };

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

export async function act(run: () => Promise<unknown>): Promise<void> {
  try { await run(); } catch (error) { client.setError(error); }
  await client.refreshFiles();
}

const inFolder = (file: HomeFile, folder: string) => [file, file.draft].some(item => item?.parent === folder || item?.parent?.startsWith(`${folder}/`));

// What an empty list says, and the one action that fills it.
export const emptyHome = ({ query, folder, archive, agents }: { query: string; folder: boolean; archive: boolean; agents: boolean }): { title: string; draft?: true; connect?: true } =>
  query.trim() ? { title: 'No matches' }
  : folder ? { title: 'Folder is empty', draft: true }
  : archive ? { title: 'Archive is empty' }
  : agents ? { title: 'No files yet', draft: true }
  : { title: 'No agent connected', connect: true };

export function HomeActionsView({ layout, empty, menuOpen, onLayout, onNewFile }: {
  layout: 'grid' | 'list'; empty: boolean; menuOpen: boolean;
  onLayout: (next: 'grid' | 'list') => void; onNewFile: (anchor: DOMRect) => void;
}) {
  return <div className="home-actions">
    {!empty && <Segmented label="Layout" className="home-layout" value={layout} onChange={onLayout}
      options={[{ value: 'grid', icon: LayoutGrid, label: 'Grid' }, { value: 'list', icon: List, label: 'List' }]} />}
    <Button variant="primary" icon={Plus} aria-haspopup="menu" aria-expanded={menuOpen} onClick={e => onNewFile(e.currentTarget.getBoundingClientRect())}>New file</Button>
  </div>;
}

export type FolderState = {
  folders: string[]; counts: Record<string, number>; active: string | null; adding: boolean;
  select: (folder: string | null) => void; add: () => void; create: (name: string) => void; cancel: () => void;
};

export function Home({ searchRequest, onSearchFocused }: { searchRequest: number; onSearchFocused: () => void }) {
  const { files, folders: saved, agents } = useClient();
  const { view, layout } = useUi();
  const [query, setQuery] = useState('');
  const [renaming, setRenaming] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  const [createMenu,setCreateMenu] = useState<DOMRect | null>(null);
  const [handoff, setHandoff] = useState<{ file: FileInfo; intent: HandoffIntent } | null>(null);
  useEffect(() => { if (searchRequest) setFolder(null); }, [searchRequest]);
  const rail = useRail('(max-width: 1023px)');
  const folders = useMemo(() => foldersOf(files, saved), [files, saved]);
  const counts = useMemo(() => Object.fromEntries(folders.map(path => [path, visibleFiles(files, 'all', '').filter(file => inFolder(file, path)).length])), [files, folders]);
  const activeFolder = view !== 'archive' && folder && folders.includes(folder) ? folder : null;
  const list = visibleFiles(files, view, query).filter(file => !activeFolder || inFolder(file, activeFolder));
  useEffect(() => { newFiles.folder = activeFolder; return () => { newFiles.folder = null; }; }, [activeFolder]);
  const empty = !files.some(file => (view === 'archive') === file.archived);

  const none = emptyHome({ query, folder: !!activeFolder, archive: view === 'archive', agents: agents.length > 0 });

  const createFolder = async (raw: string) => {
    setAddingFolder(false);
    const name = raw.trim();
    if (!name) return;
    try {
      const created = await api('folders.create', { name, parent: activeFolder });
      await client.refreshFiles();
      setFolder(created.id);
    } catch (error) { client.setError(error); }
  };
  const canDelete = !!activeFolder && !query.trim() && !counts[activeFolder] && !folders.some(path => path.startsWith(`${activeFolder}/`));
  const deleteFolder = (path: string) => act(async () => { await api('folders.delete', { folder: path }); say(`Deleted folder “${path}”`); });
  const onHandoff: OnHandoff = (file, intent) => setHandoff({ file, intent });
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
        <HomeActionsView layout={layout} empty={empty} menuOpen={!!createMenu} onLayout={next => setUi({ layout: next })} onNewFile={setCreateMenu} />
      </div>
      <NewFileMenu anchor={createMenu} close={() => setCreateMenu(null)} />
      {handoff && (
        <SendToCodeDialog
          key={`${handoff.file.file}:${handoff.intent}`}
          sourceFile={handoff.file.file}
          defaultName={handoff.file.name}
          intent={handoff.intent}
          onClose={() => setHandoff(null)}
        />
      )}
      {!list.length && <EmptyState className="home-empty" glyph={<Glyph state={none.connect ? 'asleep' : 'idle'} size={64} />} title={none.title}
        action={none.draft ? <>
            <Button className="button-chip" icon={Plus} onClick={() => void createFile()}>New draft</Button>
            {canDelete && <Button variant="ghost" icon={Trash2} onClick={() => void deleteFolder(activeFolder!)}>Delete folder</Button>}
          </>
          : none.connect && <Button className="button-chip" icon={Plug} onClick={() => openSettings('agents')}>Connect an agent</Button>} />}
      {!!list.length && <div className={layout === 'grid' ? 'card-grid' : 'file-list'}>
        {layout === 'list' && <ListHead />}
        {list.map((file, order) => layout === 'grid'
          ? <Card key={file.file} file={file} order={order} renaming={renaming === file.file} setRenaming={setRenaming} folders={folders} onHandoff={onHandoff} />
          : <ListRow key={file.file} file={file} order={order} renaming={renaming === file.file} setRenaming={setRenaming} folders={folders} onHandoff={onHandoff} />)}
      </div>}
    </main>
    <HomeMessage />
  </div>;
}

type OnHandoff = (file: FileInfo, intent: HandoffIntent) => void;

const reveal = (label: string, { file }: FileInfo): MenuItem => ({ label, icon: FolderOpen, onSelect: () => void act(() => api('files.reveal', { file })) });
const archiving = new Set<string>(); // a second click while the first is under way does nothing
const setArchived = (archived: boolean, ...files: FileInfo[]) => act(async () => {
  const moved: FileInfo[] = [];
  for (const { file } of files) {
    if (archiving.has(file)) continue;
    archiving.add(file);
    try { moved.push(await api('files.archive', { file, archived })); } finally { archiving.delete(file); }
  }
  if (moved.length) say(`${archived ? 'Archived' : 'Restored'} “${files[0].name}”`, archived ? { label: 'Undo', run: () => void setArchived(false, ...moved) } : undefined);
});

// Rename and Move act on a pair's Code project, whose name the pair shows; the draft keeps its path, which is what links the two.
export function menuItems(file: HomeFile, rename: () => void, onHandoff?: OnHandoff, folders: readonly string[] = []): MenuItem[] {
  if (file.archived) return [reveal('Show in Finder', file), 'separator', { label: 'Restore', icon: ArchiveRestore, onSelect: () => void setArchived(false, file) }];
  const { draft: linked } = file, draft = linked ?? (file.kind === 'code' ? undefined : file);
  const moveTo = (parent: string | null) => { if (parent !== file.parent) void act(async () => { await api('files.move', { file: file.file, parent }); say(parent ? `Moved “${file.name}” to ${parent}` : `Moved “${file.name}” out of its folder`); }); };
  return [
    { label: 'Rename', icon: Pencil, onSelect: rename },
    { label: linked ? 'Duplicate draft' : 'Duplicate', icon: Copy, onSelect: () => void act(async () => { await api('files.duplicate', { file: (linked ?? file).file }); say(`Duplicated “${file.name}”`); }) },
    ...(folders.length ? [{ label: 'Move to folder', icon: FolderInput, submenu: [
      { label: 'No folder', checked: !file.parent, onSelect: () => moveTo(null) },
      'separator' as const,
      ...folders.map(path => ({ label: path, checked: file.parent === path, onSelect: () => moveTo(path) })),
    ] }] : []),
    linked ? { label: 'Show in Finder', icon: FolderOpen, submenu: [reveal('Draft', linked), reveal('Code', file)] } : reveal('Show in Finder', file),
    ...(draft ? [
      ...(onHandoff ? [handoffMenu(intent => onHandoff(draft, intent), false, handoffReach(client.files, draft.file))] : []),
      { label: 'Export JSON', icon: Download, onSelect: () => void exportFileJson(draft) },
    ] : []),
    'separator',
    linked ? { label: 'Move to archive', icon: Archive, submenu: [
      { label: 'Draft and Code', onSelect: () => void setArchived(true, file, linked) },
      { label: 'Code only', onSelect: () => void setArchived(true, file) },
    ] } : { label: 'Move to archive', icon: Archive, onSelect: () => void setArchived(true, file) },
  ];
}

type ItemProps = { file: HomeFile; order: number; renaming: boolean; setRenaming: (file: string | null) => void; folders: readonly string[]; onHandoff?: OnHandoff };

function useItem({ file, setRenaming, folders, onHandoff }: ItemProps) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const open = () => {
    if (file.damaged) void act(() => Promise.reject(Error(`“${file.name}” is damaged and can’t be opened. Its folder is still in your workspace.`)));
    else if (file.archived) say(`Restore “${file.name}” to open it`, { label: 'Restore', run: () => void setArchived(false, file) });
    else openTab((file.draft ?? file).file);
  };
  const kebab = <IconButton icon={Ellipsis} label={`${file.name} options`} className="item-kebab" pressed={!!menu} aria-haspopup="menu" aria-expanded={!!menu}
    onClick={event => { event.stopPropagation(); setMenu(menu ? null : event.currentTarget.getBoundingClientRect()); }} />;
  const popover = menu && <Menu anchor={menu} label={`${file.name} options`} align="end" onClose={() => setMenu(null)} items={menuItems(file, () => setRenaming(file.file), onHandoff, folders)} />;
  return { open, kebab, popover, menuOpen: !!menu, run: running(file.file) ?? (file.draft ? running(file.draft.file) : null), time: file.damaged ? 'Damaged' : relativeTime(new Date(edited(file)).toISOString()) };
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

// words: the agent and its task beside the glyph (the list); they stay until the glyph has left.
function RunGlyph({ run, words }: { run: ReturnType<typeof running>; words?: boolean }) {
  const live = useLive(run?.state), last = useRef(run);
  if (run) last.current = run;
  const shown = last.current;
  if (!live || !shown) return null;
  return <>
    <Tooltip label={shown.agent}><span className="item-glyph" tabIndex={0}><Glyph state={live.state} size={14} label={shown.agent} enter leaving={live.leaving} /></span></Tooltip>
    {words && <><span className="list-agent-name">{shown.agent}</span>{shown.task && <span className="list-task">{shown.task}</span>}</>}
  </>;
}

// The file's thumbnail. A new picture replaces the old one only once it has loaded, so the tile never goes blank.
function Thumb({ file: item, order }: { file: HomeFile; order: number }) {
  const file = item.draft?.thumb ? item.draft : item;
  const src = file.thumb && `${file.thumb}&v=${encodeURIComponent(file.modifiedAt)}`;
  const [shown, setShown] = useState(src);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!src) { setShown(src); setLoaded(false); return; }
    if (src === shown) return;
    let live = true;
    const next = new Image();
    next.src = src;
    next.decode().then(() => { if (live) { setShown(src); setLoaded(true); } }, () => {});
    return () => { live = false; };
  }, [src, shown]);
  if (!shown) return null;
  return <>
    {!loaded && <Skeleton fill />}
    <img src={shown} alt="" draggable={false} onLoad={() => setLoaded(true)} onError={() => setLoaded(true)} style={{ '--order': Math.min(order, 5) } as CSSProperties} />
  </>; // the first six come in one after another
}

// The outline around the whole tile while an agent works on the file, a comet while it draws; it fades out (300ms) when the turn ends.
function CardOutline({ run }: { run: ReturnType<typeof running> }) {
  const on = !!run;
  const [shown, setShown] = useState(on);
  useEffect(() => { if (on) { setShown(true); return; } const timer = setTimeout(() => setShown(false), 300); return () => clearTimeout(timer); }, [on]);
  return shown ? <WorkingOutline status={run?.state} done={!on} radius={11} /> : null; // --radius-lg less the 1px inset (Home.css)
}

// A pair opens on its draft; this opens the Code side.
const OpenCode = ({ file, className }: { file: HomeFile; className: string }) => <Tooltip label="Open Code"><IconButton icon={Code2} label={`Open ${file.name} Code`} className={className}
  onClick={event => { event.stopPropagation(); openTab(file.file); }} /></Tooltip>;

function Card(props: ItemProps) {
  const { file } = props;
  const { open, kebab, popover, menuOpen, run, time } = useItem(props);
  return <div className={`card${menuOpen ? ' is-menu' : ''}`}>
    <div className="card-thumb">
      <button type="button" className="card-open" aria-label={file.name} onClick={open} />
      <div className="card-preview"><Thumb file={file} order={props.order} /></div>
      {file.draft ? <OpenCode file={file} className="card-code" /> : file.kind === 'code' && <span className="card-kind" title="Code (Beta)"><Code2 size={14} /></span>}
      <CardOutline run={run} />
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

// List view (A5.3 board 03): Name, Pages, Edited, Agent activity, options; head and rows share one grid template (Home.css).
function ListHead() {
  return <div className="list-head mono" aria-hidden>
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
      <Name {...props} />
      {file.kind === 'code' && !file.draft && <span className="mono list-kind" title="Code (Beta)">Code</span>}
      {file.draft && <OpenCode file={file} className="list-code" />}
    </span>
    <span className="mono list-pages">{(file.draft ?? (file.kind === 'code' ? null : file))?.pages || null}</span>
    <span className="mono list-edited">{time}</span>
    <span className="mono list-agent">
      <RunGlyph run={run} words />
    </span>
    {kebab}
  </div>
  {popover}</>;
}
