import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Code2, File, Plus, X } from 'lucide-react';
import { isCodePath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { api } from '../client/api.ts';
import { splitTabs } from './logic.ts';
import { client, closeTab, closeTabs, openTab, running, setUi, useClient, useUi } from './store.ts';
import { IconButton } from './ui/controls.tsx';
import { Glyph, LiveGlyph } from './ui/glyph/Glyph.tsx';
import { Menu } from './ui/Menu.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import './TabBar.css';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export const fileName = (file: string) => client.files.find(info => info.file === file)?.name ?? stripDocumentSuffix(file.replace(/^.*\//, ''));

export async function createFile(beforeOpening?: () => void, kind: 'canvas' | 'code' = 'canvas'): Promise<void> {
  try { const info = kind === 'code' ? await api('code/create', { name: 'Untitled' }) : await api('files.create', {}); await client.refreshFiles(); beforeOpening?.(); openTab(info.file); }
  catch (error) { client.setError(error); }
}

export function NewFileMenu({ anchor, close }: { anchor: DOMRect; close: () => void }) {
  return <Menu anchor={anchor} label="New file" align="end" onClose={close} items={[
    { label:'Canvas', icon:File, keycap:MAC ? '⌘N' : 'Ctrl N', onSelect:() => void createFile() },
    { label:'Code', icon:Code2, keycap:'Beta', onSelect:() => void createFile(undefined,'code') },
  ]} />;
}

export function TabBar() {
  useClient();
  const { tabs, active } = useUi();
  const [createMenu,setCreateMenu] = useState<DOMRect | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Infinity);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const [tabMenu, setTabMenu] = useState<{ file: string; anchor: DOMRect } | null>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setRoom(entry.contentRect.width));
    observer.observe(strip.current!);
    return () => observer.disconnect();
  }, []);
  const { shown, hidden } = splitTabs(tabs, active, room);
  const overflow = hidden.length > 0;

  return <header className="tabbar">
    <Tooltip label="Home">
      <button type="button" className={`tab-home interactive${active === null ? ' is-active' : ''}`} aria-label="Home" aria-pressed={active === null} onClick={() => setUi({ active: null })}>
        <Glyph state="idle" size={16} />
      </button>
    </Tooltip>
    <div ref={strip} className="tabstrip" role="tablist" aria-label="Open files">
      {shown.map(file => <Tab key={file} file={file} active={file === active}
        onContextMenu={event => { event.preventDefault(); setMenu(null); setTabMenu({ file, anchor: new DOMRect(event.clientX, event.clientY, 0, 0) }); }} />)}
      {overflow && <span className="tab-overflow">
        <IconButton icon={ChevronDown} label={`${hidden.length} more files`} pressed={!!menu} aria-haspopup="menu" aria-expanded={!!menu}
          onClick={event => { setTabMenu(null); setMenu(menu ? null : event.currentTarget.getBoundingClientRect()); }} />
        {hidden.some(file => running(file)) && <span className="tab-overflow-mark" aria-hidden />}
      </span>}
    </div>
    <Tooltip label="New file">
      <IconButton icon={Plus} label="New file" aria-haspopup="menu" aria-expanded={!!createMenu} onClick={e => setCreateMenu(e.currentTarget.getBoundingClientRect())} />
    </Tooltip>
    {createMenu && <NewFileMenu anchor={createMenu} close={() => setCreateMenu(null)} />}
    {menu && <Menu anchor={menu} label="More files" align="end" onClose={() => setMenu(null)} items={hidden.map(file => {
      const run = running(file);
      return { label: fileName(file), icon: isCodePath(file) ? Code2 : File, trailing: run ? <Glyph state={run.state} size={16} /> : undefined, onSelect: () => setUi({ active: file }) };
    })} />}
    {tabMenu && tabs.includes(tabMenu.file) && (() => {
      const idx = tabs.indexOf(tabMenu.file);
      return <Menu anchor={tabMenu.anchor} label="Tab" onClose={() => setTabMenu(null)} items={[
        { label: 'Close', keycap: tabMenu.file === active ? `${MAC ? '⌘' : 'Ctrl '}W` : undefined, onSelect: () => closeTab(tabMenu.file) },
        { label: 'Close others', disabled: tabs.length <= 1, onSelect: () => closeTabs('others', tabMenu.file) },
        { label: 'Close to the right', disabled: idx === tabs.length - 1, onSelect: () => closeTabs('right', tabMenu.file) },
        'separator',
        { label: 'Close all', onSelect: () => closeTabs('all') },
      ]} />;
    })()}
  </header>;
}

function Tab({ file, active, onContextMenu }: { file: string; active: boolean; onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void }) {
  const run = running(file);
  const name = fileName(file);
  const TabIcon = isCodePath(file) ? Code2 : File;
  return <div role="tab" tabIndex={active ? 0 : -1} aria-selected={active} className={`tab interactive${active ? ' is-active' : ''}`} title={name}
    onClick={() => setUi({ active: file })}
    onContextMenu={onContextMenu}
    onAuxClick={event => { if (event.button === 1) closeTab(file); }}
    onKeyDown={event => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) { event.preventDefault(); setUi({ active: file }); }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const next = (event.key === 'ArrowRight' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling) as HTMLElement | null;
        if (next?.getAttribute('role') === 'tab') { next.focus(); next.click(); }
      }
    }}>
    <Tooltip label={run?.agent ?? ''}><span className="tab-icon"><LiveGlyph state={run?.state} size={16} label={run?.agent} fallback={<TabIcon size={16} strokeWidth={1.5} aria-hidden />} /></span></Tooltip>
    <span className="tab-name">{name}</span>
    <IconButton icon={X} size={14} className="tab-close" label={`Close ${name}`} tabIndex={active ? 0 : -1}
      onClick={event => { event.stopPropagation(); closeTab(file); }} />
  </div>;
}
