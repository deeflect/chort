import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Code2, File, Layers2, Plus, X } from 'lucide-react';
import { isCodePath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { commitActiveEdit } from './DesktopMenus.tsx';
import { NewFileMenu } from './NewFile.tsx';
import { projectTabs, type ProjectTab, tabScrollMetrics, type TabScrollState } from './logic.ts';
import { RepoSetupHost } from './setup/RepoSetup.tsx';
import { client, closeTab, closeTabs, openTab, running, setUi, useClient, useUi } from './store.ts';
import { IconButton } from './ui/controls.tsx';
import { Glyph, LiveGlyph } from './ui/glyph/Glyph.tsx';
import { reducedMotion } from './ui/motion.ts';
import { Menu } from './ui/Menu.tsx';
import { Tooltip } from './ui/Tooltip.tsx';
import './TabBar.css';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const EMPTY_SCROLL: TabScrollState = { overflow: false, canLeft: false, canRight: false, thumbWidth: 0, thumbLeft: 0 };

export const fileName = (file: string) => client.files.find(info => info.file === file)?.name ?? stripDocumentSuffix(file.replace(/^.*\//, ''));

export function TabBar() {
  const { files, agents } = useClient();
  const { tabs: open, active } = useUi();
  const groups = projectTabs(open, active, files);
  const tabs = groups.map(group => group.file);
  const layout = groups.map(group => group.link?.draft ?? '').join('|');
  const [createMenu, setCreateMenu] = useState<DOMRect | null>(null);
  const strip = useRef<HTMLDivElement>(null);
  const previous = useRef(open);
  // Short operations announce a tab on success. Surface longer operations while they run.
  useEffect(() => {
    const working = agents.flatMap(a => a.turn && isCodePath(a.turn.file) && !a.turn.file.startsWith('archive/') ? [a.turn.file] : []);
    if (!working.length) return;
    const timer = setTimeout(() => {
      for (const file of working) {
        if (running(file) && files.some(f => f.file === file && !f.archived)) openTab(file, false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [agents, files]);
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
  }, [measure, tabs.length, layout]);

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
    const added = open.find(file => !previous.current.includes(file));
    previous.current = open;
    const tab = added && isCodePath(added) ? added : active;
    if (!tab || !strip.current) return;
    const index = groups.findIndex(group => group.members.includes(tab));
    strip.current.children[index]?.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest', inline: 'nearest' });
  }, [active, open, layout]);

  const scrollByStep = (dir: -1 | 1) => {
    const el = strip.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(164, Math.round(el.clientWidth * 0.65)), behavior: reducedMotion() ? 'auto' : 'smooth' });
  };

  return <header className="tabbar">
    <Tooltip label="Home">
      <button type="button" className={`tab-home interactive${active === null ? ' is-active' : ''}`} aria-label="Home" aria-pressed={active === null} onClick={() => { commitActiveEdit(); setUi({ active: null }); }}>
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
        {groups.map(({file, link}) => <Tab key={link?.draft ?? file} file={file} link={link} active={file === active}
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
    <NewFileMenu anchor={createMenu} close={() => setCreateMenu(null)} />
    <RepoSetupHost />
    {tabMenu && tabs.includes(tabMenu.file) && (() => {
      const idx = tabs.indexOf(tabMenu.file);
      return <Menu anchor={tabMenu.anchor} label="Tab" onClose={() => setTabMenu(null)} items={[
        { label: 'Close', keycap: tabMenu.file === active ? `${MAC ? '⌘' : 'Ctrl '}W` : undefined, onSelect: () => { commitActiveEdit(); closeTab(tabMenu.file); } },
        { label: 'Close others', disabled: tabs.length <= 1, onSelect: () => { commitActiveEdit(); closeTabs('others', tabMenu.file); } },
        { label: 'Close to the right', disabled: idx === tabs.length - 1, onSelect: () => { commitActiveEdit(); closeTabs('right', tabMenu.file); } },
        'separator',
        { label: 'Close all', onSelect: () => { commitActiveEdit(); closeTabs('all'); } },
      ]} />;
    })()}
  </header>;
}

function Tab({ file, link, active, onContextMenu }: { file: string; link?: ProjectTab['link']; active: boolean; onContextMenu: (event: React.MouseEvent<HTMLDivElement>) => void }) {
  const codeRun = link && running(link.code);
  const draftRun = link && running(link.draft);
  const run = link ? codeRun ?? draftRun : running(file);
  const name = fileName(link?.code ?? file);
  const TabIcon = link ? Layers2 : isCodePath(file) ? Code2 : File;
  return <div role="tab" tabIndex={active ? 0 : -1} aria-selected={active} className={`tab interactive${link ? ' project-tab' : ''}${active ? ' is-active' : ''}`} title={name}
    onClick={() => { commitActiveEdit(); setUi({ active: file }); }}
    onContextMenu={onContextMenu}
    onAuxClick={event => { if (event.button === 1) { commitActiveEdit(); closeTab(file); } }}
    onKeyDown={event => {
      if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) { event.preventDefault(); commitActiveEdit(); setUi({ active: file }); }
      if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
        const next = (event.key === 'ArrowRight' ? event.currentTarget.nextElementSibling : event.currentTarget.previousElementSibling) as HTMLElement | null;
        if (next?.getAttribute('role') === 'tab') { next.focus(); next.click(); }
      }
    }}>
    <Tooltip label={link && run ? (codeRun ? 'Code' : 'Draft') + ' · ' + run.agent : run?.agent ?? ''}><span className="tab-icon"><LiveGlyph state={run?.state} size={14} label={run?.agent} fallback={<TabIcon size={14} strokeWidth={1.5} aria-hidden />} /></span></Tooltip>
    <span className="tab-name">{name}</span>
    {link && <span className="tab-side">{file === link.code ? 'Code' : 'Draft'}</span>}
    <IconButton icon={X} size={12} className="tab-close" label={`Close ${name}`} tabIndex={active ? 0 : -1}
      onClick={event => { event.stopPropagation(); commitActiveEdit(); closeTab(file); }} />
  </div>;
}
