import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Code2, File, Plus, X } from 'lucide-react';
import { isCodePath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { api } from '../client/api.ts';
import { tabScrollMetrics, type TabScrollState } from './logic.ts';
import { client, closeTab, closeTabs, openTab, running, setUi, useClient, useUi } from './store.ts';
import { IconButton } from './ui/controls.tsx';
import { Glyph, LiveGlyph } from './ui/glyph/Glyph.tsx';
import { Menu } from './ui/Menu.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import './TabBar.css';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const EMPTY_SCROLL: TabScrollState = { overflow: false, canLeft: false, canRight: false, thumbWidth: 0, thumbLeft: 0 };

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
  const [createMenu, setCreateMenu] = useState<DOMRect | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState<TabScrollState>(EMPTY_SCROLL);
  const [tabMenu, setTabMenu] = useState<{ file: string; anchor: DOMRect } | null>(null);

  const measure = useCallback(() => {
    const el = strip.current;
    if (!el) return;
    const next = tabScrollMetrics(el.scrollLeft, el.clientWidth, el.scrollWidth);
    setScroll(prev => (
      prev.overflow === next.overflow
      && prev.canLeft === next.canLeft
      && prev.canRight === next.canRight
      && Math.abs(prev.thumbWidth - next.thumbWidth) < 0.2
      && Math.abs(prev.thumbLeft - next.thumbLeft) < 0.2
    ) ? prev : next);
  }, []);

  useLayoutEffect(() => {
    const el = strip.current;
    if (!el) return;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, tabs.length]);

  useEffect(() => {
    const el = strip.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth + 1) return;
      if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        event.preventDefault();
        el.scrollLeft += event.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useEffect(() => {
    if (!active || !strip.current) return;
    strip.current.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }, [active, tabs.length]);

  const scrollByStep = (dir: -1 | 1) => {
    const el = strip.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(164, Math.round(el.clientWidth * 0.65)), behavior: 'smooth' });
  };

  return <header className="tabbar">
    <Tooltip label="Home">
      <button type="button" className={`tab-home interactive${active === null ? ' is-active' : ''}`} aria-label="Home" aria-pressed={active === null} onClick={() => setUi({ active: null })}>
        <Glyph state="idle" size={16} />
      </button>
    </Tooltip>
    <div className={`tabstrip-wrap${scroll.overflow ? ' is-overflow' : ''}`}>
      {scroll.canLeft && (
        <span className="tab-scroll-btn is-left">
          <IconButton icon={ChevronLeft} size={14} label="Scroll tabs left" onClick={() => scrollByStep(-1)} />
        </span>
      )}
      <div
        ref={strip}
        className={`tabstrip${scroll.canLeft ? ' is-fade-left' : ''}${scroll.canRight ? ' is-fade-right' : ''}`}
        role="tablist"
        aria-label="Open files"
        onScroll={measure}
      >
        {tabs.map(file => <Tab key={file} file={file} active={file === active}
          onContextMenu={event => { event.preventDefault(); setTabMenu({ file, anchor: new DOMRect(event.clientX, event.clientY, 0, 0) }); }} />)}
      </div>
      {scroll.canRight && (
        <span className="tab-scroll-btn is-right">
          <IconButton icon={ChevronRight} size={14} label="Scroll tabs right" onClick={() => scrollByStep(1)} />
        </span>
      )}
      {scroll.overflow && (
        <span className="tab-scroll-rail" aria-hidden>
          <span className="tab-scroll-thumb" style={{ width: `${scroll.thumbWidth}%`, left: `${scroll.thumbLeft}%` }} />
        </span>
      )}
    </div>
    <Tooltip label="New file">
      <IconButton icon={Plus} label="New file" aria-haspopup="menu" aria-expanded={!!createMenu} onClick={e => setCreateMenu(e.currentTarget.getBoundingClientRect())} />
    </Tooltip>
    {createMenu && <NewFileMenu anchor={createMenu} close={() => setCreateMenu(null)} />}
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
