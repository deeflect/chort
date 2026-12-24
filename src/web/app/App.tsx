import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { commitActiveEdit, desktopNavigationBlocked, DesktopMenus } from './DesktopMenus.tsx';
import { useBare } from './editor/state.ts';
import { isCodePath } from '../../shared/document-path.ts';
import { Home } from './home/Home.tsx';
import { closeTab, getUi, useUi } from './store.ts';
import { TabBar } from './TabBar.tsx';
import { ErrorNotice } from './ui/ErrorNotice.tsx';
import { Glyph } from './ui/glyph/Glyph.tsx';
import { ReportHost } from './ui/report/ReportHost.tsx';
import { SettingsHost } from './ui/Settings.tsx';
import { TelemetryNotice } from './ui/TelemetryNotice.tsx';
import { UpdateCard } from './ui/updates/UpdateCard.tsx';
import { UpdatesHost } from './ui/updates/UpdatesHost.tsx';

const CodeEditor = lazy(() => import('./code/CodeEditor.tsx'));
const Editor = lazy(() => import('./editor/Editor.tsx').then(m => ({ default: m.Editor })));
const Onboarding = lazy(() => import('./onboarding/Onboarding.tsx').then(m => ({ default: m.Onboarding })));

// The Electron shell tags its user agent; the tab bar then clears the macOS traffic lights.
const DESKTOP = navigator.userAgent.includes('chort-desktop');
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

export function App() {
  const { active, onboarded } = useUi();
  const bare = useBare();
  const [fullScreen, setFullScreen] = useState(false);
  const [searchRequest, setSearchRequest] = useState(0);
  const search = useCallback(() => setSearchRequest(value => value + 1), []);
  const searchFocused = useCallback(() => setSearchRequest(0), []);
  useEffect(() => window.chortDesktop?.onFullScreen?.(setFullScreen), []);
  useEffect(() => {
    const desktop = !!window.chortDesktop;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing || event.key.toLowerCase() !== 'w' || !(MAC ? event.metaKey : event.ctrlKey) || event.altKey || event.shiftKey) return;
      const { active } = getUi();
      if (!active) return;
      event.preventDefault();
      if (desktop) {
        if (desktopNavigationBlocked()) return;
        commitActiveEdit();
      }
      closeTab(active);
    };
    window.addEventListener('keydown', key, desktop);
    // Closing the window or tab while typing keeps the typed value.
    window.addEventListener('pagehide', commitActiveEdit);
    return () => { window.removeEventListener('keydown', key, desktop); window.removeEventListener('pagehide', commitActiveEdit); };
  }, []);
  return <div className={DESKTOP ? (fullScreen ? 'app is-desktop is-fullscreen' : 'app is-desktop') : 'app'}>
    {!(active && !isCodePath(active) && bare) && <TabBar />}
    {active ? <Suspense fallback={<div className="empty-state"><Glyph state="idle" size={64} /></div>}>{isCodePath(active) ? <CodeEditor key={active} file={active} /> : <Editor file={active} />}</Suspense> : <Home searchRequest={searchRequest} onSearchFocused={searchFocused} />}
    {window.chortDesktop && <DesktopMenus search={search} />}
    {!onboarded && <Suspense fallback={null}><Onboarding /></Suspense>}
    <SettingsHost />
    <ReportHost />
    <UpdatesHost />
    {/* The editors place their own above Undo. */}
    {!active && <UpdateCard />}
    <TelemetryNotice active={onboarded} />
    {/* The canvas shows its own above the dock. */}
    {(!active || isCodePath(active)) && <ErrorNotice />}
  </div>;
}
