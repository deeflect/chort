import { lazy, Suspense, useSyncExternalStore } from 'react';

// Lazy: the dialog brings the shader renderer, which Home does not load.
const WhatsNew = lazy(() => import('./WhatsNew.tsx').then(m => ({ default: m.WhatsNew })));

// Settings, the app menu and the first launch after an update open the same dialog.
let shown = false;
const listeners = new Set<() => void>();
const show = (next: boolean) => { shown = next; listeners.forEach(listener => listener()); };
export const openWhatsNew = () => show(true);

export function UpdatesHost() {
  const open = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => shown);
  return open ? <Suspense fallback={null}><WhatsNew onClose={() => show(false)} /></Suspense> : null;
}
