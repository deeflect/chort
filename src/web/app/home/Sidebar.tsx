import { useEffect, useRef, useState } from 'react';
import { Archive, Bug, Check, CircleAlert, Clock, Copy, File, Folder, HardDrive, Plus, Search, Settings, Star, X } from 'lucide-react';
import { CHORT_REPO_URL } from '../../../shared/report.ts';
import type { View } from '../logic.ts';
import { setUi, useClient, useUi } from '../store.ts';
import { Button, Field, IconButton, Keycap, Row } from '../ui/controls.tsx';
import { Logo } from '../ui/Logo.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { agentItems, Agents, shownClients, useCopy, useInfo, type ClientRow } from '../ui/Agents.tsx';
import { Menu } from '../ui/Menu.tsx';
import { openSettings } from '../ui/Settings.tsx';
import { openReport } from '../ui/report/ReportHost.tsx';
import type { FolderState } from './Home.tsx';

const VIEWS: { view: View; label: string; icon: typeof Clock }[] = [
  { view: 'recents', label: 'Recents', icon: Clock },
  { view: 'all', label: 'All files', icon: File },
  { view: 'archive', label: 'Archive', icon: Archive },
];
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function Sidebar({ query, setQuery, rail, folders, searchRequest, onSearchFocused }: {
  query: string; setQuery: (query: string) => void; rail: boolean; folders: FolderState; searchRequest: number; onSearchFocused: () => void;
}) {
  const client = useClient();
  const { view, onboarded, starDismissed } = useUi();
  const info = useInfo();
  const [portDismissedState, setPortDismissedState] = useState(portDismissed);
  const portNoticeVisible = !!info && !portDismissedState && !!info.defaultPort && info.port !== info.defaultPort;
  const activeFiles = client.files.filter(item => !item.archived).length;
  const showStar = shouldShowStarPrompt({ onboarded, starDismissed, portNoticeVisible, agentCount: client.agents.length, fileCount: activeFiles });
  const [railSearch, setRailSearch] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const focusSearch = () => { if (search.current) search.current.focus(); else if (rail) setRailSearch(true); };
  useEffect(() => {
    if (!searchRequest) return;
    focusSearch();
    onSearchFocused();
  }, [searchRequest, rail, onSearchFocused]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(MAC ? event.metaKey : event.ctrlKey)) return;
      event.preventDefault();
      focusSearch();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [rail]);
  const seen = (id: string) => client.agents.some(agent => agent.id === id);
  const field = <Field ref={search} type="search" icon={Search} placeholder="Search" aria-label="Search files" value={query} autoFocus={rail}
    onChange={event => setQuery(event.target.value)}
    onKeyDown={event => { if (event.key === 'Escape') { if (query) setQuery(''); else { event.currentTarget.blur(); setRailSearch(false); } } }}
    onBlur={() => { if (!query) setRailSearch(false); }}
    trailing={<Keycap>{MAC ? '⌘K' : 'Ctrl K'}</Keycap>} />;

  if (rail) return <nav className="rail" aria-label="Workspace">
    <div className="rail-workspace"><Tooltip label={info?.workspace.path ?? 'Local'}><span className="workspace-tile" tabIndex={0} aria-label={`Local, ${info?.workspace.path ?? ''}`}><HardDrive size={14} strokeWidth={1.5} aria-hidden /></span></Tooltip></div>
    <div className="rail-nav">
      <Tooltip label="Search"><button type="button" className={`row row-compact${railSearch || query ? ' is-selected' : ''}`} aria-label="Search" onClick={() => setRailSearch(true)}><Search size={16} strokeWidth={1.5} aria-hidden /></button></Tooltip>
      {VIEWS.map(item => <Tooltip key={item.view} label={item.label}><span className="rail-slot"><Row compact icon={item.icon} label={item.label} selected={view === item.view} onClick={() => setUi({ view: item.view })} /></span></Tooltip>)}
    </div>
    <div className="rail-agents">
      {info && shownClients(info, client.agents).map(row => <RailAgent key={row.id} row={row} seen={seen(row.id)} mcpUrl={info.mcpUrl} />)}
    </div>
    <div className="sidebar-footer rail-footer"><Tooltip label="Settings" keys={MAC ? '⌘,' : 'Ctrl ,'}><span className="rail-slot"><Row compact icon={Settings} label="Settings" onClick={() => openSettings()} /></span></Tooltip></div>
    {railSearch && <div className="rail-search">{field}</div>}
  </nav>;

  return <nav className="sidebar" aria-label="Workspace">
    <div className="workspace">
      <Tooltip label={info?.workspace.path ?? 'Local'}><span className="workspace-id">
        <span className="workspace-tile"><HardDrive size={14} strokeWidth={1.5} aria-hidden /></span>
        <span className="workspace-name">Local</span>
      </span></Tooltip>
    </div>
    <div className="sidebar-nav">
      {field}
      <div className="sidebar-rows">
        {VIEWS.map(item => <Row key={item.view} icon={item.icon} label={item.label} selected={!folders.active && view === item.view} onClick={() => { folders.select(null); setUi({ view: item.view }); }} />)}
      </div>
    </div>
    <Folders state={folders} />
    <Agents info={info} />
    {info && portNoticeVisible && <PortNotice info={info} onDismiss={() => { portDismissed = true; setPortDismissedState(true); }} />}
    {showStar && <StarNotice />}
    <div className="sidebar-footer">
      <Row icon={Settings} label="Settings" onClick={() => openSettings()} />
      <Tooltip label="Report a bug"><IconButton icon={Bug} label="Report a bug" onClick={() => void openReport()} /></Tooltip>
    </div>
  </nav>;
}

function RailAgent({ row, seen, mcpUrl }: { row: ClientRow; seen: boolean; mcpUrl: string }) {
  const [copied, copy] = useCopy(row.command);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  return <>
    <Tooltip label={copied ? 'Copied' : `${row.name}, ${seen ? 'connected' : 'not connected'}`}>
      <button type="button" className={`rail-agent interactive${seen ? ' is-seen' : ''}${menu ? ' is-menu' : ''}`} aria-label={`${row.name}, ${seen ? 'connected' : 'not connected'}`} aria-haspopup="menu" aria-expanded={!!menu}
        onClick={event => setMenu(menu ? null : event.currentTarget.getBoundingClientRect())}>
        {copied ? <Check size={14} strokeWidth={1.5} aria-hidden /> : <Logo client={row.id} size={14} />}
        <span className={seen ? 'dot' : 'ring'} aria-hidden />
      </button>
    </Tooltip>
    {menu && <Menu anchor={new DOMRect(menu.right + 4, menu.top, 0, 0)} label={row.name} onClose={() => setMenu(null)} items={agentItems(row, copy, mcpUrl)} />}
  </>;
}

// Board W4-01: folders under the views; + adds a row that names the new folder in place.
function Folders({ state }: { state: FolderState }) {
  return <section className="folders" aria-labelledby="folders-title">
    <div className="folders-head">
      <h2 id="folders-title" className="folders-title">Folders</h2>
      <Tooltip label="New folder"><IconButton icon={Plus} size={14} label="New folder" className="folders-add" onClick={state.add} /></Tooltip>
    </div>
    <div className="folders-list">
      {/* Row has no trailing slot, so the count sits over its right edge; shortcut: move it into Row once controls.tsx grows a trailing prop. */}
      {state.folders.map(path => <div key={path} className="folder-row">
        <Row icon={Folder} label={path} selected={state.active === path} onClick={() => state.select(state.active === path ? null : path)} />
        {!!state.counts[path] && <span className="mono folder-count" aria-hidden>{state.counts[path]}</span>}
      </div>)}
      {state.adding && <Field icon={Folder} className="field-row folder-new" aria-label="Folder name" autoFocus
        onKeyDown={event => {
          event.stopPropagation();
          if (event.key === 'Enter') state.create(event.currentTarget.value);
          if (event.key === 'Escape') { event.currentTarget.value = ''; state.cancel(); } // emptied so the blur on unmount creates nothing
        }}
        onBlur={event => state.create(event.currentTarget.value)} />}
    </div>
  </section>;
}

// One-time gentle star prompt: shown only after onboarding and real usage (connected agent or 2+ files), never stacked with PortNotice.
export function shouldShowStarPrompt(state: { onboarded: boolean; starDismissed: boolean; portNoticeVisible: boolean; agentCount: number; fileCount: number }): boolean {
  return state.onboarded && !state.starDismissed && !state.portNoticeVisible && (state.agentCount > 0 || state.fileCount >= 2);
}

function StarNotice() {
  return <div className="port-slot"><div className="port-notice" role="status">
    <div className="port-top">
      <Star size={16} strokeWidth={1.5} aria-hidden />
      <span className="port-title">Enjoying chort?</span>
      <IconButton icon={X} size={14} label="Dismiss" className="port-dismiss" onClick={() => setUi({ starDismissed: true })} />
    </div>
    <p className="port-body">Free and open source. A star on GitHub helps others find it.</p>
    <a className="button button-quiet button-chip interactive port-copy star-cta" href={CHORT_REPO_URL} target="_blank" rel="noopener" onClick={() => setUi({ starDismissed: true })}>
      <Star size={14} strokeWidth={1.5} aria-hidden /><span>Star on GitHub</span>
    </a>
  </div></div>;
}

// Board W4-01: the server fell back to another port; agents set up with the old URL need the new one. Dismissed for the session.
let portDismissed = false;
function PortNotice({ info, onDismiss }: { info: NonNullable<ReturnType<typeof useInfo>>; onDismiss: () => void }) {
  const [copied, copy] = useCopy(info.mcpUrl);
  return <div className="port-slot"><div className="port-notice" role="status">
    <div className="port-top">
      <CircleAlert size={16} strokeWidth={1.5} aria-hidden />
      <span className="port-title">Running on <span className="mono">{info.port}</span></span>
      <IconButton icon={X} size={14} label="Dismiss" className="port-dismiss" onClick={onDismiss} />
    </div>
    <p className="port-body"><span className="mono">{info.defaultPort}</span> was busy. Reconnect agents with the new URL.</p>
    <Button className="button-chip port-copy" icon={copied ? Check : Copy} onClick={() => copy()}>{copied ? 'Copied' : 'Copy MCP URL'}</Button>
  </div></div>;
}
