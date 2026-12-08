import { useEffect, useRef, useState } from 'react';
import { Archive, ArrowUpRight, ChartColumn, ChartLine, ChartPie, Check, ChevronDown, CircleHelp, CopyPlus, Ellipsis, File, FileText, Image, Info, LayoutTemplate, Lock, PanelLeft, Pencil, PenTool, Plus, Presentation, SeparatorHorizontal, Smile, Spline, StickyNote, SwatchBook, Table, Trash2, X, type LucideIcon } from 'lucide-react';
import type { Doc, Turn } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { act, menuItems } from '../home/Home.tsx';
import { client, useClient } from '../store.ts';
import { fileName } from '../TabBar.tsx';
import { Field, IconButton, PlainButton, Tabs } from '../ui/controls.tsx';
import { Glyph, LiveGlyph, useHeld } from '../ui/glyph/Glyph.tsx';
import { Menu } from '../ui/Menu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { addDividerArgs, childrenOf, pageItems, pageOfNode, removeDividerArgs } from './logic.ts';
import { Layers, type RenameRequest } from './Layers.tsx';
import { END_SHOWN, endSeenAt, footerState, useWake } from './live.ts';
import { jumpToNode, run, setAgentHover, setPage, useEditor } from './state.ts';
import { Theme } from './Theme.tsx';

// Page icons: the fixed names core accepts (src/core/doc/validate.ts), each drawn as one lucide icon. No icon = File.
export const PAGE_ICONS: Record<string, LucideIcon> = {
  paper: FileText, design: PenTool, vector: Spline, blueprint: LayoutTemplate, swatches: SwatchBook, images: Image,
  presentation: Presentation, table: Table, 'bar-chart': ChartColumn, 'line-chart': ChartLine, 'pie-chart': ChartPie, arrow: ArrowUpRight,
  check: Check, cross: X, info: Info, question: CircleHelp, padlock: Lock,
};
const pageIcon = (name?: string) => (name && PAGE_ICONS[name]) || File;

// Change icon submenu: the default plus the 17 icons in a 6-column grid.
function IconGrid({ current, onPick }: { current?: string; onPick: (icon: string | null) => void }) {
  return <div className="icon-grid">
    {[null, ...Object.keys(PAGE_ICONS)].map(name => { const Icon = pageIcon(name ?? undefined); return <IconButton key={name ?? 'default'} icon={Icon}
      className={`icon-cell${(name ?? undefined) === current ? ' is-current' : ''}`} label={name ?? 'Default'} aria-pressed={(name ?? undefined) === current}
      onClick={() => onPick(name)} />; })}
  </div>;
}

// File name with the file menu (Home's actions) and inline rename; used by the panel header and the closed chip.
function FileName({ file }: { file: string }) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [renaming, setRenaming] = useState(false);
  const info = client.files.find(row => row.file === file);
  const name = fileName(file);
  if (renaming) {
    const commit = (value: string) => {
      setRenaming(false);
      const next = value.trim();
      if (next && next !== name) void act(() => api('files.rename', { file, name: next }));
    };
    return <Field className="field-inline file-rename" aria-label="Name" defaultValue={name} autoFocus onFocus={event => event.currentTarget.select()}
      onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') commit(event.currentTarget.value); if (event.key === 'Escape') setRenaming(false); }}
      onBlur={event => commit(event.currentTarget.value)} />;
  }
  return <>
    <button type="button" className="file-name interactive" aria-haspopup="menu" aria-expanded={!!menu} disabled={!info}
      onClick={event => setMenu(menu ? null : event.currentTarget.getBoundingClientRect())}>
      <span className="file-name-text">{name}</span>
      <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
    </button>
    {menu && info && <Menu anchor={menu} label={`${name} options`} onClose={() => setMenu(null)} items={menuItems(info, () => setRenaming(true))} />}
  </>;
}

function useTimer(since: string | null): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!since) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [since]);
  if (!since) return '';
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

export function agentTargetInfo(doc: Doc | null, turn: Turn | null): { ids: string[]; jumpId: string | null; label: string | null } {
  if (!doc || !turn) return { ids: [], jumpId: null, label: null };
  const raw = turn.state === 'running'
    ? (turn.targets.length || turn.artboards.length ? [...turn.targets, ...turn.artboards] : Object.keys(turn.touched))
    : [...Object.keys(turn.touched), ...turn.artboards];
  const ids: string[] = [];
  for (const id of raw) if (doc.nodes[id] && !ids.includes(id)) ids.push(id);
  const jumpId = ids[0] ?? null;
  const label = jumpId ? doc.nodes[jumpId]?.name ?? null : null;
  return { ids, jumpId, label };
}

export function StatusView({ file, doc, turn, error, noAgent }: { file: string; doc: Doc | null; turn: Turn | null; error: string; noAgent: boolean }) {
  const live = turn?.state === 'running' ? turn : null;
  const timer = useTimer(live?.startedAt ?? null);
  const status = useHeld(live?.status ?? 'working');
  const endAt = endSeenAt(turn) ?? (turn?.ended ? Date.parse(turn.ended.at) : null);
  useWake(endAt && endAt + END_SHOWN);
  const shown = footerState({ error, turn, status, endSeenAt: endSeenAt(turn), noAgent, now: Date.now() });
  const target = agentTargetInfo(doc, turn);
  const canJump = target.ids.length > 0 && !error;
  useEffect(() => () => setAgentHover([]), []);
  useEffect(() => { if (!canJump) setAgentHover([]); }, [canJump]);
  const text = `${shown.word}${live && target.label ? ` · ${target.label}` : ''}`;
  const content = <>
    <Glyph state={live && !error ? live.status : shown.glyph} size={20} />{/* the raw status: Glyph holds it the same way as the word */}
    <span className={`status-word${live ? ' is-live' : ''}${error ? ' is-error' : ''}`} role="status" title={error || (target.label ? `${shown.word} — ${target.label}` : undefined)}>
      {text}
    </span>
  </>;
  return <div className="panel-footer">
    {canJump
      ? <PlainButton className="interactive" aria-label={target.label ? `${shown.word}: ${target.label}` : shown.word}
          style={{ display: 'flex', alignItems: 'center', gap: 'var(--spacing-2)', flex: 1, minWidth: 0, textAlign: 'left', padding: '4px var(--spacing-1)', margin: '0 calc(-1 * var(--spacing-1))', borderRadius: 'var(--radius-md)' }}
          onPointerEnter={() => setAgentHover(target.ids)} onPointerLeave={() => setAgentHover([])}
          onClick={() => { if (target.jumpId) jumpToNode(target.jumpId); }}>
          {content}
        </PlainButton>
      : content}
    {live && <>
      {live.status !== 'waiting' && <span className="mono status-timer">{timer}</span>}
      <Tooltip label="Stop"><button type="button" className="stop-button interactive" aria-label={`Stop ${live.actor.name}`} onClick={() => client.stop(file, live.actor.id)}><span aria-hidden /></button></Tooltip>
    </>}
  </div>;
}

export function Status({ file, doc, turn, error }: { file: string; doc: Doc | null; turn: Turn | null; error: string }) {
  useClient();
  return <StatusView file={file} doc={doc} turn={turn} error={error} noAgent={!client.agents.length} />;
}

function Pages({ doc, page, turn }: { doc: Doc; page: string; turn: Turn | null }) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ id: string; anchor: DOMRect } | null>(null);
  const { pagesHeight } = usePanelLayout();
  const sectionRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const items = pageItems(doc);
  // Drag positions and the last-page guard count normal pages only; the Archive page sits last and never moves.
  const pages = items.flatMap(item => item.kind === 'page' && !item.page.archive ? [item.page] : []);
  const count = (id: string) => childrenOf(doc, id).length;
  const open = (id: string, anchor: DOMRect) => setMenu({ id, anchor });
  const live = turn?.state === 'running' ? turn : null;
  const working = new Set(live ? [...live.artboards, ...live.targets].map(id => pageOfNode(doc, id)) : []);

  // Reorder by dragging; arrangePages needs every page and divider id in their new order.
  function down(event: React.PointerEvent, id: string) {
    if (event.button !== 0 || renaming || doc.pages[id]?.archive) return;
    const startY = event.clientY;
    let at: number | null = null, dragging = false;
    const move = (e: PointerEvent) => {
      if (!dragging && Math.abs(e.clientY - startY) < 4) return;
      dragging = true;
      const row = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-page]');
      if (!row) return;
      const box = row.getBoundingClientRect();
      at = Number(row.dataset.page) + (e.clientY > box.top + box.height / 2 ? 1 : 0);
      setOver(at);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setOver(null);
      if (!dragging || at === null) return;
      const ids = items.map(item => item.kind === 'page' ? item.page.id : item.id);
      const before = pages[at]?.id ?? Object.values(doc.pages).find(item => item.archive)?.id;
      const order = ids.filter(item => item !== id);
      order.splice(before ? order.indexOf(before) : order.length, 0, id);
      if (order.join() !== ids.join()) void run({ name: 'arrangePages', args: { order } });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  const target = menu && doc.pages[menu.id];
  const maxListHeight = () => {
    const body = sectionRef.current?.parentElement;
    return body ? Math.min(PANEL_BOUNDS.pages.max, Math.max(PANEL_BOUNDS.pages.default, body.clientHeight - 140)) : PANEL_BOUNDS.pages.max;
  };
  return <section ref={sectionRef} className="panel-section pages" aria-labelledby="pages-title">
    <div className="section-head">
      <h2 id="pages-title" className="section-title">Pages</h2>
      <Tooltip label="Add page"><IconButton icon={Plus} label="Add page" onClick={async () => {
        const before = new Set(Object.keys(doc.pages));
        const names = new Set(pages.map(item => item.name));
        let n = pages.length + 1;
        while (names.has(`Page ${n}`)) n++;
        if (await run({ name: 'addPage', args: { name: `Page ${n}` } })) {
          const added = Object.keys(client.documents.get(client.current ?? '')?.doc.pages ?? {}).find(id => !before.has(id));
          if (added) { setPage(added); setRenaming(added); }
        }
      }} /></Tooltip>
    </div>
    <div ref={listRef} className="page-list" style={pagesHeight !== null ? { maxHeight: pagesHeight } : undefined}>
      {items.map(entry => {
        if (entry.kind === 'divider') return <div key={entry.id} className="page-divider" role="separator" tabIndex={0} aria-label="Divider"
          onContextMenu={event => { event.preventDefault(); open(entry.id, new DOMRect(event.clientX, event.clientY, 0, 0)); }}
          onKeyDown={event => { if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); open(entry.id, event.currentTarget.getBoundingClientRect()); } }} />;
        const item = entry.page, index = pages.indexOf(item), Icon = item.archive ? Archive : pageIcon(item.icon);
        const rename = () => { if (!item.archive) setRenaming(item.id); };
        return <div key={item.id} data-page={item.archive ? undefined : index}
          className={`page-row interactive${item.id === page ? ' is-selected' : ''}${menu?.id === item.id ? ' is-menu' : ''}${over === index ? ' drop-before' : ''}${over === index + 1 && index === pages.length - 1 ? ' drop-after' : ''}`}>
          {renaming === item.id
            ? <><Icon size={16} strokeWidth={1.5} aria-hidden />
              <Field className="field-inline layer-rename" aria-label="Page name" defaultValue={item.name} autoFocus onFocus={event => event.currentTarget.select()}
                onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = item.name; event.currentTarget.blur(); } }}
                onBlur={event => { setRenaming(null); const name = event.currentTarget.value.trim(); if (name && name !== item.name) void run({ name: 'updatePage', args: { id: item.id, name } }); }} /></>
            : <>
              <Tooltip label={`${count(item.id)} artboard${count(item.id) === 1 ? '' : 's'}`}><button type="button" className="page-button" aria-current={item.id === page ? 'page' : undefined}
                onPointerDown={event => down(event, item.id)} onClick={() => setPage(item.id)} onDoubleClick={rename}
                onContextMenu={event => { event.preventDefault(); open(item.id, new DOMRect(event.clientX, event.clientY, 0, 0)); }}
                onKeyDown={event => {
                  if (event.key === 'F2') rename();
                  else if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); open(item.id, event.currentTarget.getBoundingClientRect()); }
                }}>
                <Icon size={16} strokeWidth={1.5} aria-hidden />
                <span className="row-label">{item.name}</span>
                <LiveGlyph state={working.has(item.id) ? live!.status : null} size={16} label={live?.actor.name} />
                {item.note && <Tooltip label="Has a note"><span className="note-mark" role="img" aria-label="Has a note"><StickyNote size={12} strokeWidth={1.5} aria-hidden /></span></Tooltip>}
              </button></Tooltip>
              <IconButton icon={Ellipsis} label={`${item.name} options`} className="page-kebab" aria-haspopup="menu" aria-expanded={menu?.id === item.id}
                onClick={event => open(item.id, event.currentTarget.getBoundingClientRect())} />
            </>}
        </div>;
      })}
    </div>
    {menu && (target ? <Menu anchor={menu.anchor} label="Page" onClose={() => setMenu(null)} items={target.archive ? [
      { label: 'Delete', icon: Trash2, onSelect: () => void run({ name: 'removePage', args: { id: menu.id } }) },
    ] : [
      { label: 'Rename', icon: Pencil, onSelect: () => setRenaming(menu.id) },
      { label: 'Duplicate', icon: CopyPlus, onSelect: async () => {
        const before = new Set(Object.keys(doc.pages));
        if (await run({ name: 'duplicatePage', args: { id: menu.id } })) {
          const added = Object.keys(client.documents.get(client.current ?? '')?.doc.pages ?? {}).find(id => !before.has(id));
          if (added) setPage(added);
        }
      } },
      { label: 'Change icon', icon: Smile, submenu: [{ label: 'Icons', content: <IconGrid current={target.icon}
        onPick={icon => { setMenu(null); if (icon !== (target.icon ?? null)) void run({ name: 'updatePage', args: { id: menu.id, icon } }); }} /> }] },
      { label: 'Add divider below', icon: SeparatorHorizontal, onSelect: () => void run({ name: 'arrangePages', args: addDividerArgs(doc, menu.id) }) },
      'separator',
      { label: 'Delete', icon: Trash2, disabled: pages.length < 2, onSelect: () => void run({ name: 'removePage', args: { id: menu.id } }) },
    ]} /> : doc.dividers[menu.id] && <Menu anchor={menu.anchor} label="Divider" onClose={() => setMenu(null)} items={[
      { label: 'Remove divider', icon: Trash2, onSelect: () => void run({ name: 'arrangePages', args: removeDividerArgs(doc, menu.id) }) },
    ]} />)}
    <ResizeHandle
      axis="y"
      side="bottom"
      label="Resize pages list"
      value={pagesHeight ?? PANEL_BOUNDS.pages.default}
      min={PANEL_BOUNDS.pages.min}
      max={maxListHeight}
      onStart={() => listRef.current?.getBoundingClientRect().height ?? PANEL_BOUNDS.pages.default}
      onChange={(next, commit) => setPanelLayout({ pagesHeight: next }, commit)}
      onReset={() => setPanelLayout({ pagesHeight: null })}
    />
  </section>;
}

// Lower section: Layers | Theme tabs (board 22).
function Lower({ file, doc, page, selection, turn, rename }: { file: string; doc: Doc; page: string; selection: string[]; turn: Turn | null; rename?: RenameRequest }) {
  const [tab, setTab] = useState<'layers' | 'theme'>('layers');
  const [adding, setAdding] = useState<DOMRect | null>(null);
  useEffect(() => { if (rename) setTab('layers'); }, [rename]);
  return <section className="panel-section layers-section" aria-label={tab === 'layers' ? 'Layers' : 'Theme'}>
    <div className="section-tabs">
      <Tabs plain label="Left panel" className="section-tablist" panel="left-tabpanel" value={tab} onChange={setTab}
        options={[{ value: 'layers', label: 'Layers' }, { value: 'theme', label: 'Theme' }]} />
      {tab === 'theme' && <Tooltip label="Add token"><IconButton icon={Plus} label="Add token" className="tab-add" pressed={!!adding} aria-haspopup="menu" aria-expanded={!!adding}
        onClick={event => setAdding(adding ? null : event.currentTarget.getBoundingClientRect())} /></Tooltip>}
    </div>
    <div id="left-tabpanel" role="tabpanel" aria-labelledby={`left-tabpanel-${tab}`} className="section-panel">
      {tab === 'layers'
        ? <Layers key={`${file}:${page}`} doc={doc} rev={client.documents.get(file)?.rev ?? 0} page={page} selection={selection} turn={turn} rename={rename} />
        : <Theme key={file} doc={doc} adding={adding} onAdded={() => setAdding(null)} />}
    </div>
  </section>;
}

export function LeftPanel({ over, onCollapse, rename }: { over: boolean; onCollapse: () => void; rename?: RenameRequest }) {
  const { file, doc, page, selection, turn, error } = useEditor();
  const { leftWidth } = usePanelLayout();
  return <aside className={`panel panel-left${over ? ' is-over' : ''}`} style={{ width: leftWidth }} aria-label="File">
    <div className="panel-header file-header">
      <span className="file-tile" aria-hidden><File size={14} strokeWidth={1.5} /></span>
      <FileName file={file} />
      <span className="header-spacer" />
      <Tooltip label="Collapse"><IconButton icon={PanelLeft} label="Collapse panel" onClick={onCollapse} /></Tooltip>
    </div>
    <div className="panel-body">
      {doc && page && <Pages doc={doc} page={page} turn={turn} />}
      {doc && page && <Lower file={file} doc={doc} page={page} selection={selection} turn={turn} rename={rename} />}
    </div>
    <Status file={file} doc={doc} turn={turn} error={error} />
    <ResizeHandle
      axis="x"
      side="end"
      label="Resize left panel"
      value={leftWidth}
      min={PANEL_BOUNDS.left.min}
      max={PANEL_BOUNDS.left.max}
      onChange={(next, commit) => setPanelLayout({ leftWidth: next }, commit)}
      onReset={() => setPanelLayout({ leftWidth: PANEL_BOUNDS.left.default })}
    />
  </aside>;
}

export function FileChipView({ file, doc, turn, onExpand }: { file: string; doc: Doc | null; turn: Turn | null; onExpand: () => void }) {
  const live = turn?.state === 'running' ? turn : null;
  const target = agentTargetInfo(doc, turn);
  const canJump = target.ids.length > 0;
  useEffect(() => () => setAgentHover([]), []);
  useEffect(() => { if (!canJump) setAgentHover([]); }, [canJump]);
  return <div className="file-chip">
    <Tooltip label="Expand"><IconButton icon={PanelLeft} label="Expand panel" className="chip-button" onClick={onExpand} /></Tooltip>
    <FileName file={file} />
    {canJump
      ? <Tooltip label={target.label ? `Jump to ${target.label}` : 'Jump to agent'}>
          <PlainButton className="chip-glyph interactive" aria-label={target.label ? `Jump to ${target.label}` : 'Jump to agent'}
            style={{ borderRadius: 'var(--radius-md)' }}
            onPointerEnter={() => setAgentHover(target.ids)} onPointerLeave={() => setAgentHover([])}
            onClick={() => { if (target.jumpId) jumpToNode(target.jumpId); }}>
            <Glyph state={live ? live.status : 'idle'} size={20} label={live?.actor.name} />
          </PlainButton>
        </Tooltip>
      : <span className="chip-glyph"><Glyph state={live ? live.status : 'idle'} size={20} label={live?.actor.name} /></span>}
    {live && <Tooltip label="Stop"><PlainButton className="stop-button interactive" aria-label={`Stop ${live.actor.name}`} onClick={() => client.stop(file, live.actor.id)}><span aria-hidden /></PlainButton></Tooltip>}
  </div>;
}

// Closed left panel: a fixed-width chip over the canvas.
export function FileChip({ onExpand }: { onExpand: () => void }) {
  const { file, doc, turn } = useEditor();
  return <FileChipView file={file} doc={doc} turn={turn} onExpand={onExpand} />;
}
