import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { RotateCcw } from 'lucide-react';
import '../app/tokens.css';
import '../app/editor/Editor.css'; // the Dialog's scrim and shell
import type { SystemInfo } from '../../shared/api.ts';
import { Button } from '../app/ui/controls.tsx';
import { Glyph } from '../app/ui/glyph/Glyph.tsx';
import { CopyText, ReportDialog, systemLine } from '../app/ui/report/ReportDialog.tsx';
import './desktop.css';

// Electron's own pages, loaded from disk: #splash while the core starts (Paper B8), #stopped when it died (B9). No server, no api.
const Splash = () => <main className="desk-stage is-splash" aria-busy="true">
  <Glyph state="working" size={64} label="Working" />
  <span className="desk-status mono">Warming up</span>
</main>;

function Stopped() {
  const bridge = window.chortDesktop;
  const [crash, setCrash] = useState<{ log: string; system: SystemInfo } | null>(null);
  const [reporting, setReporting] = useState(false);
  const [capture, setCapture] = useState<string>();
  const openReport = async () => { setCapture(await bridge?.capture().catch(() => undefined)); setReporting(true); };
  useEffect(() => { bridge?.crash().then(setCrash, () => {}); }, []);
  useEffect(() => {
    if (!bridge) return;
    const unsubscribe = bridge.onMenuCommand(command => { if (command === 'report') void openReport(); });
    bridge.menuState({ mode: 'stopped' });
    return unsubscribe;
  }, [bridge]);
  const [first, ...rest] = crash?.log.trimEnd().split('\n') ?? [];
  const system = crash ? systemLine(crash.system, false) : '';
  return <main className="desk-stage is-stopped">
    <span className="desk-error"><Glyph state="error" size={96} label="Error" /></span>
    <div className="desk-copy">
      <h1 className="desk-title">chort stopped</h1>
      <p className="desk-sub">Something broke on our side. Restart to try again</p>
    </div>
    {crash && <section className="desk-details" aria-label="Details">
      <div className="desk-details-head"><span>Details</span><CopyText className="desk-copy-button" text={`${crash.log.trimEnd()}\n${system}`} label="Copy" /></div>
      <pre className="desk-log mono"><span className="desk-log-first">{first}</span>{rest.map(line => '\n' + line).join('')}{'\n' + system}</pre>
    </section>}
    <div className="desk-actions">
      <Button className="desk-button" disabled={!bridge || !crash} onClick={() => void openReport()}>Report it</Button>
      <Button variant="primary" className="desk-button" icon={RotateCcw} disabled={!bridge} onClick={() => bridge?.restart()}>Restart chort</Button>
    </div>
    {reporting && bridge && crash && <ReportDialog send={input => bridge.report(input)} system={crash.system} capture={capture} crash={crash.log} onClose={() => setReporting(false)} />}
  </main>;
}

function Page() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => { const on = () => setHash(location.hash); window.addEventListener('hashchange', on); return () => window.removeEventListener('hashchange', on); }, []);
  return <>
    <div className="desk-drag" aria-hidden />
    {hash === '#stopped' ? <Stopped /> : <Splash />}
  </>;
}

createRoot(document.getElementById('app')!).render(<Page />);
