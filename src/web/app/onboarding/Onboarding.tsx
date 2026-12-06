import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, CircleAlert, Copy, Plug } from 'lucide-react';
import { setUi, useClient, useUi } from '../store.ts';
import { createFile } from '../TabBar.tsx';
import { shownClients, useCopy, useInfo, type Info } from '../ui/Agents.tsx';
import { Button } from '../ui/controls.tsx';
import { Glyph } from '../ui/glyph/Glyph.tsx';
import { Logo } from '../ui/Logo.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { CopyButton } from '../ui/settings/parts.tsx';
import { otherConfig, useConnect } from '../ui/settings/Agents.tsx';
import './Onboarding.css';

// First run, Paper boards B2–B4. Covers the window until skipped or finished; the app behind it is inert meanwhile.
const PROMPT = 'Open chort and design a settings screen for a weather app. Light and dark, desktop and mobile.';
const done = () => setUi({ onboarded: true });

const Next = ({ label, onClick }: { label: string; onClick: () => void }) =>
  <Button variant="primary" className="onb-next" onClick={onClick}>{label}<ArrowRight size={16} strokeWidth={1.5} aria-hidden /></Button>;

export function OnboardingRowView({ row, seen, busy, ok, note, onConnect }: {
  row: Info['clients'][number]; seen: boolean; busy: boolean; ok: boolean; note: string | null; onConnect: () => void;
}) {
  const failed = !!note && !ok;
  return <div className={`onb-row${seen ? ' is-seen' : ''}`}>
    <span className="onb-row-icon"><Logo client={row.id} size={14} /></span>
    <span className="onb-row-name">{row.name}</span>
    {failed && <Tooltip label={note}><span className="onb-row-alert" role="img" aria-label={note} tabIndex={0}><CircleAlert size={16} strokeWidth={1.5} aria-hidden /></span></Tooltip>}
    {ok
      ? <span className="onb-status"><Check size={16} strokeWidth={1.5} aria-hidden />Added. Start a new session</span>
      : <Button className={`button-chip onb-connect${seen && !failed ? ' is-wide' : ''}`} disabled={busy} aria-busy={busy} onClick={onConnect}>{busy ? 'Adding' : failed ? 'Retry' : seen ? 'Install skill' : 'Connect'}</Button>}
  </div>;
}

export function OnboardingClientRow({ row }: { row: Info['clients'][number] }) {
  const client = useClient();
  const seen = client.agents.some(agent => agent.id === row.id);
  const { result, ok, note, connect } = useConnect(row);
  return <OnboardingRowView row={row} seen={seen} busy={result === 'busy'} ok={ok} note={note} onConnect={() => void connect()} />;
}

function OtherRow({ url }: { url: string }) {
  const [copied, copy] = useCopy(otherConfig(url));
  return <div className="onb-row">
    <span className="onb-row-icon"><Plug size={16} strokeWidth={1.5} aria-hidden /></span>
    <span className="onb-row-name">Other agents</span>
    <Button className="button-chip" icon={copied ? Check : Copy} onClick={() => copy()}>Copy config</Button>
  </div>;
}

export function Onboarding() {
  const { onboarded } = useUi();
  const client = useClient();
  const info = useInfo();
  const [step, setStep] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (onboarded) return;
    const behind: Element[] = [];
    for (let el = root.current?.previousElementSibling; el; el = el.previousElementSibling) behind.push(el);
    behind.forEach(el => el.setAttribute('inert', ''));
    return () => behind.forEach(el => el.removeAttribute('inert'));
  }, [onboarded]);
  if (onboarded) return null;
  const agent = info?.clients.find(row => client.agents.some(seen => seen.id === row.id))?.name ?? 'your agent';
  const open = async () => { await createFile(); done(); };
  return <div ref={root} className="onboarding">
    <div className="onb-titlebar"><Button className="onb-skip" onClick={done}>Skip setup</Button></div>
    <div className="onb-stage" key={step}>
      {step === 0 && <>
        <span className="onb-glyph"><Glyph state="idle" size={120} /></span>
        <div className="onb-copy"><h1>Your agents can design now</h1><p>You still get the final say</p></div>
        <Next label="Get started" onClick={() => setStep(1)} />
      </>}
      {step === 1 && <>
        <span className="onb-glyph"><Glyph state="waiting" size={80} /></span>
        <div className="onb-copy"><h1>Bring your agent</h1><p>chort works with any agent that speaks MCP</p></div>
        <div className="onb-card">
          {info && shownClients(info, client.agents).map(row => <OnboardingClientRow key={row.id} row={row} />)}
          {info && <OtherRow url={info.mcpUrl} />}
        </div>
        <Next label="Continue" onClick={() => setStep(2)} />
      </>}
      {step === 2 && <>
        <span className="onb-glyph"><Glyph state="drawing" size={80} /></span>
        <div className="onb-copy"><h1>Now give it something to draw</h1><p>Paste this into {agent} and watch the board fill in</p></div>
        <div className="onb-prompt"><span className="mono">{PROMPT}</span><CopyButton small text={PROMPT} label="Copy prompt" /></div>
        <Next label="Open the board" onClick={() => void open()} />
      </>}
    </div>
    <div className="onb-steps" role="img" aria-label={`Step ${step + 1} of 3`}>
      {[0, 1, 2].map(index => <span key={index} className={index === step ? 'is-current' : ''} />)}
    </div>
  </div>;
}
