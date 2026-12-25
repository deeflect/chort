import { PAGE_ICONS, pageIcon, ProjectNav, useLinkedProject } from '../ProjectNav.tsx';
import { useEffect, useRef, useState } from 'react';
import { Archive, ChevronDown, CopyPlus, Ellipsis, File, Layers2, PanelLeft, PanelLeftClose, Pencil, Plus, SeparatorHorizontal, Smile, Trash2 } from 'lucide-react';
import type { Doc, Turn } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { act, menuItems } from '../home/Home.tsx';
import { client, getUi, useClient, useUi } from '../store.ts';
import { fileName } from '../TabBar.tsx';
import { ControlRail, Field, IconButton, PlainButton, Row, StopButton } from '../ui/controls.tsx';
import { Glyph, LiveGlyph } from '../ui/glyph/Glyph.tsx';
import { useHeld } from '../ui/glyph/hold.ts';
import { MoreAgents } from './MoreAgents.tsx';
import { Menu } from '../ui/Menu.tsx';
import { PANEL_BOUNDS, ResizeHandle, setPanelLayout, usePanelLayout } from '../ui/PanelResize.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { AgentMenu, boardPrompt } from '../ui/AgentMenu.tsx';
import { addDividerArgs, childrenOf, pageItems, removeDividerArgs } from './logic.ts';
import { targetLabel, workingPages } from './turns.ts';
import { Layers, type RenameRequest } from './Layers.tsx';
import { END_SHOWN, endSeenAt, footerState, useWake } from './live.ts';
import { jumpToNode, run, setAgentHover, setPage, useEditor } from './state.ts';

// Change icon submenu: the default plus the 17 icons in a 6-column grid.
function IconGrid({ current, onPick }: { current?: string; onPick: (icon: string | null) => void }) {
  return <div className="icon-grid">
    {[null, ...Object.keys(PAGE_ICONS)].map(name => { const Icon = pageIcon(name ?? undefined); return <IconButton key={name ?? 'default'} icon={Icon}
      className={`icon-cell${(name ?? undefined) === current ? ' is-current' : ''}`} label={name ?? 'Default'} aria-pressed={(name ?? undefined) === current}
      onClick={() => onPick(name)} />; })}
  </div>;
}

// File name with the file menu (Home's actions) and inline rename; used by the panel header and the closed chip.
function FileName({ file, display }: { file: string; display?: string }) {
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
      <span className="file-name-text">{display ?? name}</span>
      <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
    </button>
    {menu && info && <Menu anchor={menu} label={`${name} options`} onClose={() => setMenu(null)} items={menuItems(info, () => setRenaming(true))} />}
  </>;
}

export function useTimer(since: string | null): string {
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

export function StatusView({ file, doc, page = null, selection = [], turn, others = [], error, noAgent }: { file: string; doc: Doc | null; page?: string | null; selection?: string[]; turn: Turn | null; others?: Turn[]; error: string; noAgent: boolean }) {
  const live = turn?.state === 'running' ? turn : null;
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const timer = useTimer(live?.startedAt ?? null);
  const status = useHeld(live?.status ?? 'working');
  const endAt = endSeenAt(turn) ?? (turn?.ended ? Date.parse(turn.ended.at) : null);
  useWake(endAt && endAt + END_SHOWN);
  const shown = footerState({ error, turn, status, endSeenAt: endSeenAt(turn), noAgent, now: Date.now() });
  const target = agentTargetInfo(doc, turn);
  // Held like the word, so a burst of calls does not flick through layer names.
  const jumpId = useHeld(target.jumpId ?? ''), label = targetLabel(doc, jumpId, page);
  // Only a running turn jumps; otherwise the footer opens the agent menu.
  const canJump = !!live && target.ids.length > 0 && !error;
  useEffect(() => () => setAgentHover([]), []);
  useEffect(() => { if (!canJump) setAgentHover([]); }, [canJump]);
  const text = `${live && others.length ? `${live.actor.name} · ` : ''}${shown.word}${live && label ? ` · ${label}` : ''}`;
  const content = <>
    <Glyph state={live && !error ? live.status : shown.glyph} size={20} />{/* the raw status: Glyph holds it the same way as the word */}
    <span className={`status-word${live ? ' is-live' : ''}${error ? ' is-error' : ''}`} role="status" title={error || (label ? `${shown.word}: ${label}` : undefined)}>
      {text}
    </span>
  </>;
  return <div className="panel-footer">
    {canJump
      ? <PlainButton className="agent-footer interactive" aria-label={label ? `${shown.word}: ${label}` : shown.word}
          onPointerEnter={() => setAgentHover(target.ids)} onPointerLeave={() => setAgentHover([])}
          onClick={() => { if (jumpId) jumpToNode(jumpId); }}>
          {content}
        </PlainButton>
      : live ? content
      : <PlainButton className="agent-footer interactive" aria-haspopup="menu" aria-expanded={!!menu} aria-label={`Agent: ${error || shown.word}`}
          onClick={event => setMenu(menu ? null : event.currentTarget.getBoundingClientRect())}>
          {content}<ChevronDown size={12} strokeWidth={1.5} aria-hidden />
        </PlainButton>}
    {menu && !live && <AgentMenu anchor={menu} file={file} prompt={() => boardPrompt(file, doc, page, selection)} onClose={() => setMenu(null)} />}
    {live && <>
      <MoreAgents file={file} doc={doc} page={page} turns={others} className="status-timer" />
      {live.status !== 'waiting' && <span className="mono status-timer">{timer}</span>}
      <Tooltip label="Stop"><StopButton label={`Stop ${live.actor.name}`} onClick={() => client.stop(file, live.actor.id, live.id)} /></Tooltip>
    </>}
  </div>;
}

export function Status({ file, doc, page, selection, turn, turns, error }: { file: string; doc: Doc | null; page: string | null; selection: string[]; turn: Turn | null; turns: Turn[]; error: string }) {
  useClient(file);
  return <StatusView file={file} doc={doc} page={page} selection={selection} turn={turn} others={turns.filter(item => item.id !== turn?.id)} error={error} noAgent={!client.agents.length} />;
}

export function reorderPages(ids: string[], id: string, before?: string): string[] | null {
  if (before === id || !ids.includes(id)) return null;
  const order = ids.filter(item => item !== id);
  const target = before ? order.indexOf(before) : order.length;
  if (target < 0) return null;
  order.splice(target, 0, id);
  return order.join() === ids.join() ? null : order;
}

function Pages({ doc, page, turns, linked, editable, create }: { doc: Doc; page: string; turns: Turn[]; linked: boolean; editable: boolean; create?: () => boolean }) {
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
  const open = (id: string, anchor: DOMRect) => { if (editable) setMenu({ id, anchor }); };
  const working = workingPages(doc, turns);
  const cancelDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => cancelDrag.current?.(), []);

  // Reorder by dragging; arrangePages needs every page and divider id in their new order.
  function down(event: React.PointerEvent, id: string) {
    if (!editable || event.button !== 0 || renaming || doc.pages[id]?.archive) return;
    cancelDrag.current?.();
    const originFile = getUi().active;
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
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
      cancelDrag.current = null;
      setOver(null);
    };
    const up = () => {
      stop();
      if (!dragging || at === null || !originFile || getUi().active !== originFile) return;
      const ids = items.map(item => item.kind === 'page' ? item.page.id : item.id);
      const before = pages[at]?.id ?? Object.values(doc.pages).find(item => item.archive)?.id;
      const order = reorderPages(ids, id, before);
      if (order) void run({ name: 'arrangePages', args: { order } });
    };
    cancelDrag.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
  }

  const adding = useRef(false); // a second click before the first page arrives would reuse its number
  async function addPage() {
    if (adding.current) return;
    adding.current = true;
    try { await createPage(); } finally { adding.current = false; }
  }
  async function createPage() {
    const file = getUi().active;
    const before = new Set(Object.keys(doc.pages));
    const names = new Set(pages.map(item => item.name));
    let n = pages.length + 1;
    while (names.has(`Page ${n}`)) n++;
    if (await run({ name: 'addPage', args: { name: `Page ${n}` } })) {
      if (!file || getUi().active !== file) return;
      const added = Object.keys(client.documents.get(file)?.doc.pages ?? {}).find(id => !before.has(id));
      if (added) { setPage(added); setRenaming(added); }
    }
  }
  useEffect(() => { if (create?.()) void addPage(); }, [create]);

  const target = menu && doc.pages[menu.id];
  const maxListHeight = () => {
    const body = sectionRef.current?.parentElement;
    return body ? Math.min(PANEL_BOUNDS.pages.max, Math.max(PANEL_BOUNDS.pages.default, body.clientHeight - 140)) : PANEL_BOUNDS.pages.max;
  };
  return <section ref={sectionRef} className={linked ? 'panel-section pages project-draft' : 'panel-section pages'} aria-labelledby="pages-title">
    <div className="section-head">
      <h2 id="pages-title" className="section-title">{linked ? 'Draft' : 'Pages'}</h2>
      {editable && <Tooltip label="Add page"><IconButton icon={Plus} label="Add page" onClick={addPage} /></Tooltip>}
    </div>
    <div ref={listRef} className="page-list" style={pagesHeight !== null ? { maxHeight: pagesHeight } : undefined}>
      {items.map(entry => {
        if (entry.kind === 'divider') return <div key={entry.id} className="page-divider" role="separator" tabIndex={editable ? 0 : undefined} aria-label="Divider"
          onContextMenu={editable ? event => { event.preventDefault(); open(entry.id, new DOMRect(event.clientX, event.clientY, 0, 0)); } : undefined}
          onKeyDown={editable ? event => { if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); open(entry.id, event.currentTarget.getBoundingClientRect()); } } : undefined} />;
        const item = entry.page, index = pages.indexOf(item), Icon = item.archive ? Archive : pageIcon(item.icon);
        const rename = () => { if (editable && !item.archive) setRenaming(item.id); };
        return <div key={item.id} data-page={item.archive ? undefined : index}
          className={`page-row interactive${item.id === page ? ' is-selected' : ''}${menu?.id === item.id ? ' is-menu' : ''}${over === index ? ' drop-before' : ''}${over === index + 1 && index === pages.length - 1 ? ' drop-after' : ''}`}>
          {editable && renaming === item.id
            ? <><Icon size={14} strokeWidth={1.5} aria-hidden />
              <Field className="field-inline layer-rename" aria-label="Page name" defaultValue={item.name} autoFocus onFocus={event => event.currentTarget.select()}
                onKeyDown={event => { event.stopPropagation(); if (event.key === 'Enter') event.currentTarget.blur(); if (event.key === 'Escape') { event.currentTarget.value = item.name; event.currentTarget.blur(); } }}
                onBlur={event => { setRenaming(null); const name = event.currentTarget.value.trim(); if (name && name !== item.name) void run({ name: 'updatePage', args: { id: item.id, name } }); }} /></>
            : <>
              <Tooltip label={`${count(item.id)} artboard${count(item.id) === 1 ? '' : 's'}`}><Row size="small" className="page-button" icon={Icon} label={item.name} aria-current={item.id === page ? 'page' : undefined}
                trailing={<LiveGlyph state={working.get(item.id)?.status} size={16} label={working.get(item.id)?.actor.name} />}
                onPointerDown={event => down(event, item.id)} onClick={() => setPage(item.id)} onDoubleClick={rename}
                onContextMenu={editable ? event => { event.preventDefault(); open(item.id, new DOMRect(event.clientX, event.clientY, 0, 0)); } : undefined}
                onKeyDown={editable ? event => {
                  if (event.key === 'F2') rename();
                  else if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) { event.preventDefault(); open(item.id, event.currentTarget.getBoundingClientRect()); }
                } : undefined} /></Tooltip>
              {editable && <IconButton icon={Ellipsis} label={`${item.name} options`} className="page-kebab" aria-haspopup="menu" aria-expanded={menu?.id === item.id}
                onClick={event => open(item.id, event.currentTarget.getBoundingClientRect())} />}
            </>}
        </div>;
      })}
    </div>
    {editable && menu && (target ? <Menu anchor={menu.anchor} label="Page" onClose={() => setMenu(null)} items={target.archive ? [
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

function Lower({ file, project, doc, page, selection, turn, turns, rename }: { project?: string; file: string; doc: Doc; page: string; selection: string[]; turn: Turn | null; turns: Turn[]; rename?: RenameRequest }) {
  return <section className="panel-section layers-section" aria-label="Layers">
    <div className="section-head"><h2 className="section-title">Layers</h2></div>
    <div className="section-panel">
      <Layers project={project} key={`${file}:${page}`} doc={doc} rev={client.documents.get(file)?.rev ?? 0} page={page} selection={selection} turn={turn} turns={turns} rename={rename} />
    </div>
  </section>;
}

export function LeftPanel({ over, onCollapse, rename, create }: { create?: () => boolean; over: boolean; onCollapse: () => void; rename?: RenameRequest }) {
  const { file, doc, page, selection, turn, turns, error } = useEditor();
  const { manualEditing } = useUi();
  const { leftWidth } = usePanelLayout();
  const project = useLinkedProject(file);
  const pages = doc && page && <Pages doc={doc} page={page} turns={turns} linked={!!project} editable={manualEditing} create={create} />;
  return <aside className={`panel panel-left${over ? ' is-over' : ''}`} style={{ width: leftWidth }} aria-label="File">
    <div className="panel-header file-header">
      {project ? <Layers2 className="project-icon" size={14} strokeWidth={1.5} aria-hidden /> : <span className="file-tile" aria-hidden><File size={14} strokeWidth={1.5} /></span>}
      <FileName file={file} display={project?.name} />
      <span className="header-spacer" />
      <Tooltip label={manualEditing ? 'Collapse' : 'Close project panel'}>
        <IconButton icon={manualEditing ? PanelLeft : PanelLeftClose} label={manualEditing ? 'Collapse panel' : 'Close project panel'} onClick={onCollapse} />
      </Tooltip>
    </div>
    <div className="panel-body">
      {project ? <ProjectNav project={project}>{pages}</ProjectNav> : pages}
      {doc && page && <Lower project={project?.name} file={file} doc={doc} page={page} selection={selection} turn={turn} turns={turns} rename={rename} />}
    </div>
    <Status file={file} doc={doc} page={page} selection={selection} turn={turn} turns={turns} error={error} />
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

export function FileChipView({ file, doc, turn, onExpand, expandLabel = 'Expand panel' }: { file: string; doc: Doc | null; turn: Turn | null; onExpand: () => void; expandLabel?: string }) {
  const live = turn?.state === 'running' ? turn : null;
  const target = agentTargetInfo(doc, turn);
  const canJump = target.ids.length > 0;
  useEffect(() => () => setAgentHover([]), []);
  useEffect(() => { if (!canJump) setAgentHover([]); }, [canJump]);
  return <ControlRail label="File" className="float-pill file-chip">
    <Tooltip label={expandLabel}><IconButton icon={PanelLeft} label={expandLabel} className="float-button" onClick={onExpand} /></Tooltip>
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
    {live && <Tooltip label="Stop"><StopButton label={`Stop ${live.actor.name}`} onClick={() => client.stop(file, live.actor.id, live.id)} /></Tooltip>}
  </ControlRail>;
}

// Closed left panel: a fixed-width chip over the canvas.
export function FileChip({ onExpand, expandLabel }: { onExpand: () => void; expandLabel?: string }) {
  const { file, doc, turn } = useEditor();
  return <FileChipView file={file} doc={doc} turn={turn} onExpand={onExpand} expandLabel={expandLabel} />;
}
