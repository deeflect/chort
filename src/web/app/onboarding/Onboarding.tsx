import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowRight, Check, CircleAlert, Copy, Plug } from 'lucide-react';
import { setUi, useClient, useUi } from '../store.ts';
import { decideTelemetry, getTelemetryState, refreshTelemetryState, subscribeTelemetry, track } from '../telemetry.tsx';
import { openRepoSetup } from '../setup/RepoSetup.tsx';
import { beta, createFile } from '../NewFile.tsx';
import { shownClients, useCopy, useInfo, type Info } from '../ui/Agents.tsx';
import { Button, Switch } from '../ui/controls.tsx';
import { Glyph } from '../ui/glyph/Glyph.tsx';
import { Logo } from '../ui/Logo.tsx';
import { TelemetryDetailsButton } from '../ui/TelemetryDetails.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { otherConfig, useConnect } from '../ui/settings/Agents.tsx';
import './Onboarding.css';
import './OnboardingPrivacy.css';

// First run, Paper boards B2–B4. Covers the window until skipped or finished; the app behind it is inert meanwhile.
const done = () => setUi({ onboarded: true });

const Next = ({ label, onClick }: { label: string; onClick: () => void }) =>
  <Button variant="primary" className="onb-next" onClick={onClick}>{label}<ArrowRight size={14} strokeWidth={1.5} aria-hidden /></Button>;

export function OnboardingRowView({ row, seen, busy, ok, note, onConnect }: {
  row: Info['clients'][number]; seen: boolean; busy: boolean; ok: boolean; note: string | null; onConnect: () => void;
}) {
  const failed = !!note && !ok;
  return <div className={`onb-row${seen ? ' is-seen' : ''}`}>
    <span className="onb-row-icon"><Logo client={row.id} size={14} /></span>
    <span className="onb-row-name">{row.name}</span>
    {failed && <Tooltip label={note}><span className="onb-row-alert" role="img" aria-label={note} tabIndex={0}><CircleAlert size={14} strokeWidth={1.5} aria-hidden /></span></Tooltip>}
    {ok
      ? <span className="onb-status"><Check size={14} strokeWidth={1.5} aria-hidden />Added. Start a new session</span>
      : <Button className={`button-chip onb-connect${seen && !failed ? ' is-wide' : ''}`} disabled={busy} aria-busy={busy} aria-label={`${busy ? 'Adding' : failed ? 'Retry' : seen ? 'Install skill for' : 'Connect'} ${row.name}`} onClick={onConnect}>{busy ? 'Adding' : failed ? 'Retry' : seen ? 'Install skill' : 'Connect'}</Button>}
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
    <span className="onb-row-icon"><Plug size={14} strokeWidth={1.5} aria-hidden /></span>
    <span className="onb-row-name">Other agents</span>
    <Button className="button-chip onb-copy-config" icon={copied ? Check : Copy} onClick={() => copy()}>{copied ? 'Copied' : 'Copy config'}</Button>
  </div>;
}

export function Onboarding() {
  const { onboarded } = useUi();
  const client = useClient();
  const info = useInfo();
  const telemetry = useSyncExternalStore(subscribeTelemetry, getTelemetryState, getTelemetryState);
  const [shareData, setShareData] = useState(true);
  const [step, setStep] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (onboarded) return;
    void refreshTelemetryState().then(state => { if (state.loaded) setShareData(state.enabled); });
  }, [onboarded]);
  useEffect(() => {
    if (onboarded) return;
    track('onboarding_step', { step });
  }, [onboarded, step]);
  useEffect(() => {
    if (onboarded) return;
    const behind: Element[] = [];
    for (let el = root.current?.previousElementSibling; el; el = el.previousElementSibling) behind.push(el);
    behind.forEach(el => el.setAttribute('inert', ''));
    return () => behind.forEach(el => el.removeAttribute('inert'));
  }, [onboarded]);
  const stage = useRef<HTMLDivElement>(null);
  const moved = useRef(false);
  // Each step replaces the last, and the button that had focus with it.
  useEffect(() => { if (moved.current) stage.current?.querySelector('button')?.focus(); }, [step]);
  const go = (next: number) => { moved.current = true; setStep(next); };
  if (onboarded) return null;
  const commitChoice = async () => {
    if (telemetry.lockedByEnv) return true;
    // Never auto-enable before real telemetry state finishes loading (or after a read error).
    if (!telemetry.loaded) return true;
    return decideTelemetry(shareData);
  };
  const finish = async (action: 'draft' | 'open_repo' | 'new_code' | 'skipped') => {
    if (telemetry.saving) return;
    const saved = await commitChoice();
    if (!saved && !shareData) return;
    track('onboarding_done', { action, step, agents_connected: client.agents.length });
    done();
  };
  const advance = async () => {
    if (telemetry.saving) return;
    const saved = await commitChoice();
    if (!saved && !shareData) return;
    go(1);
  };
  const open = async () => { await createFile(); await finish('draft'); };
  return <div ref={root} className="onboarding">
    <div className="onb-titlebar">
      {step > 0 && <Button className="onb-skip onb-back" disabled={telemetry.saving} onClick={() => go(step - 1)}>Back</Button>}
      <Button className="onb-skip" disabled={telemetry.saving} onClick={() => void finish('skipped')}>Skip setup</Button>
    </div>
    <div ref={stage} className="onb-stage" key={step}>
      {step === 0 && <>
        <span className="onb-glyph"><Glyph state="idle" size={120} /></span>
        <div className="onb-copy"><h1>Your agents can design now</h1><p>You still get the final say</p></div>
        <Next label="Get started" onClick={() => void advance()} />
      </>}
      {step === 1 && <>
        <span className="onb-glyph"><Glyph state="waiting" size={80} /></span>
        <div className="onb-copy"><h1>Bring your agent</h1><p>chort works with any agent that speaks MCP</p></div>
        <div className="onb-card">
          {info && shownClients(info, client.agents).map(row => <OnboardingClientRow key={row.id} row={row} />)}
          {info && <OtherRow url={info.mcpUrl} />}
        </div>
        <Next label="Continue" onClick={() => go(2)} />
      </>}
      {step === 2 && <>
        <span className="onb-glyph"><Glyph state="drawing" size={80} /></span>
        <div className="onb-copy"><h1>Where do you want to start?</h1><p>In Review you comment while agents design. In Edit you change layers yourself</p></div>
        <Next label="New draft" onClick={() => void open()} />
        <Button onClick={() => void finish('open_repo').then(openRepoSetup)}>Open Astro or React project… {beta}</Button>
        <Button onClick={() => void createFile(() => void finish('new_code'), 'code')}>New React project {beta}</Button>
      </>}
    </div>
    {step === 0 && <div className="onb-privacy">
      {telemetry.lockedByEnv
        ? <span className="onb-privacy-note">Telemetry is turned off by your environment.</span>
        : <>
          <div className="onb-privacy-toggle">
            <Switch
              label="Share anonymous usage & crash counts"
              checked={shareData}
              disabled={!telemetry.loaded || telemetry.saving}
              onChange={setShareData}
            />
            <span className="onb-privacy-label">Share anonymous usage &amp; crash counts</span>
          </div>
          <TelemetryDetailsButton />
        </>}
      {telemetry.error && <span className="onb-privacy-error" role="alert">{telemetry.error}</span>}
    </div>}
    <div className="onb-steps" role="img" aria-label={`Step ${step + 1} of 3`}>
      {[0, 1, 2].map(index => <span key={index} className={index === step ? 'is-current' : ''} />)}
    </div>
  </div>;
}
