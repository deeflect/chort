import { useEffect, useRef } from 'react';
import { api } from '../../client/api.ts';
import { client, useClient, useUi } from '../store.ts';
import { Button } from './controls.tsx';
import { leaveFade } from './motion.ts';
import './ErrorNotice.css';

export function ErrorNotice() {
  const { error, connected, saveErrors } = useClient();
  const { active } = useUi();
  // An error belongs to the view it was shown in; one raised by the move itself has not been shown yet, so it stays.
  const shown = useRef('');
  useEffect(() => { shown.current = error; }, [error]);
  useEffect(() => () => { if (shown.current && client.error === shown.current) client.dismissError(); }, [active]);
  async function download(file: string) {
    try {
      const doc = await api('files.unsaved', { file });
      const url = URL.createObjectURL(new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${file.split('/').at(-1) ?? 'document'}-unsaved.json`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) { client.setError(cause); }
  }
  if (!error && connected && !saveErrors.size) return null;
  return <div ref={leaveFade} className="app-errors" role="alert" aria-live="assertive">
    {error && <div ref={leaveFade} className="app-error"><span>{error}</span><Button className="app-error-action" onClick={() => client.dismissError()}>Dismiss</Button></div>}
    {!connected && !error && <div ref={leaveFade} className="app-error">Connection unavailable; reconnecting…</div>}
    {[...saveErrors].map(([file, state]) => <div ref={leaveFade} className="app-error" key={file}>
      <span><strong>{file}:</strong> {state.message}. {state.conflict ? 'The external disk edit is preserved. Resolve it before retrying, or download the unsaved JSON.' : 'The save needs attention. Keep the app open or download the current JSON.'}</span>
      <Button className="app-error-action" onClick={() => client.socket.retrySave(file)}>Retry save</Button>
      <Button className="app-error-action" onClick={() => void download(file)}>Download unsaved JSON</Button>
    </div>)}
  </div>;
}
