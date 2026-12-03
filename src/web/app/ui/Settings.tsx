import { useEffect, useSyncExternalStore } from 'react';
import { nudgeValue } from '../editor/logic.ts';
import { setPrefs, usePrefs } from '../editor/state.ts';
import { SettingsWindow, type Pane } from './settings/Window.tsx';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

// App settings (sidebar, rail, ⌘,); the window and its panes live in ./settings/. Canvas rows edit the same view prefs as the zoom menu.
let request: { pane: Pane } | null = null;
const listeners = new Set<() => void>();
const show = (next: typeof request) => { request = next; listeners.forEach(listener => listener()); };
export const openSettings = (pane: Pane = 'general') => show({ pane });

export function SettingsHost() {
  const open = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => request);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === ',' && (MAC ? event.metaKey : event.ctrlKey)) { event.preventDefault(); openSettings(); } };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  return open ? <SettingsWindow request={open} onClose={() => show(null)} /> : null;
}

// Nudge and large nudge (⇧), whole numbers >= 1; commits on blur or Enter.
export function NudgeFields() {
  const { nudge } = usePrefs();
  return <span className="nudge">{([0, 1] as const).map(index => <label key={index} className="nudge-field mono">
    {index === 1 && <span className="nudge-prefix" aria-hidden>⇧</span>}
    <input key={nudge[index]} aria-label={index ? 'Large nudge' : 'Nudge'} inputMode="numeric" defaultValue={nudge[index]}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={event => { const next: [number, number] = [...nudge]; next[index] = nudgeValue(event.currentTarget.value, next[index]); event.currentTarget.value = String(next[index]); setPrefs({ nudge: next }); }} />
  </label>)}</span>;
}
