import { createRoot } from 'react-dom/client';
import './tokens.css';
import { App } from './App.tsx';
import { client } from './store.ts';
import { keepFocus } from './ui/focus.ts';
import { AppErrorBoundary, installErrorTracking } from './telemetry.tsx';

installErrorTracking();
keepFocus();
const root = createRoot(document.getElementById('app')!);
// Dev gallery of the shared controls; reached by URL only.
if (location.hash === '#gallery') void import('./ui/Gallery.tsx').then(({ Gallery }) => root.render(<Gallery />));
else void client.start().then(() => root.render(<AppErrorBoundary><App /></AppErrorBoundary>));
