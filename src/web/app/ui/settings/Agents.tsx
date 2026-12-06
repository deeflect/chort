import { useState, type ReactNode } from 'react';
import type { ApiMethods } from '../../../../shared/api.ts';
import { api } from '../../../client/api.ts';
import { Check, Code, Monitor, MousePointer2, Plug, Wind, Zap, type LucideIcon } from 'lucide-react';
import { fileName } from '../../TabBar.tsx';
import { openTab, useClient } from '../../store.ts';
import { agentStatus, StateDot, workFile, type Info } from '../Agents.tsx';
import { Button, ItemRow } from '../controls.tsx';
import { Logo } from '../Logo.tsx';
import { Command, Tile } from './parts.tsx';
import { connectSteps, type Step } from './steps.ts';

type Entry = Info['clients'][number] | Info['apps'][number];
type Result = ApiMethods['agents.connect']['result'];
// Clients this session registered; kept in memory only, so "Added" holds while Settings is closed and reopened.
const added = new Set<string>();
// Editor apps use Lucide glyphs; CLI clients use their brand marks from Logo.tsx.
const GLYPHS: Record<string, LucideIcon> = { cursor: MousePointer2, vscode: Code, windsurf: Wind, 'claude-desktop': Monitor, zed: Zap };
const PROMPTS = [
  'Build a pricing section with three plans on a new artboard in chort',
  'Make three colour tokens and a swatch board in chort',
  'Check the open file in chort for values that drift from its tokens and fix them',
];

const Mark = ({ id }: { id: string }) => { const Icon = GLYPHS[id]; return <span className="set-logo">{Icon ? <Icon size={16} strokeWidth={1.5} aria-hidden /> : <Logo client={id} size={16} />}</span>; };

function Head({ logo, name, state, children }: { logo: ReactNode; name: string; state?: { connected: boolean; label?: string; added?: boolean }; children?: ReactNode }) {
  return <div className="set-card-head">
    {logo}
    <div className="set-text">
      <span className="set-name">{name}</span>
      {state && <span className={`set-state${state.connected ? ' is-connected' : ''}`}><span className="set-state-dot" aria-hidden />{state.label ?? (state.connected ? 'Connected' : state.added ? 'Added. Start a new session to connect' : 'Not connected')}</span>}
    </div>
    {children}
  </div>;
}

const Item = ({ n, state, title, children }: { n: number; state: Step; title: string; children?: ReactNode }) => <li className={`set-step is-${state}`}>
  <span className="set-step-mark" aria-hidden>{state === 'done' ? <Check size={12} strokeWidth={2} /> : n}</span>
  <div className="set-step-body"><span className="set-step-title">{title}</span>{children}</div>
</li>;

// Adds chort to a CLI agent (agents.connect); shared by this pane and onboarding.
export function useConnect(row: { id: string; name: string }, profile?: 'code') {
  const registration = profile ? row.id + '-code' : row.id;
  const [result, setResult] = useState<Result | 'busy' | null>(() => added.has(registration) ? { outcome: 'connected' } : null);
  const done = result !== null && result !== 'busy' ? result : null;
  const ok = done?.outcome === 'connected' || done?.outcome === 'already';
  const connect = async () => {
    if (result === 'busy') return;
    setResult('busy');
    const next = await api('agents.connect', { id: row.id, profile }).catch((error: Error): Result => ({ outcome: 'failed', message: error.message }));
    if (next.outcome === 'connected' || next.outcome === 'already') added.add(registration);
    setResult(next);
  };
  const note = done ? done.outcome === 'missing' ? `${row.name} CLI not found` : done.message ?? (!ok ? 'Connect failed' : null) : null;
  return { result, done, ok, note, connect };
}

export const otherConfig = (url: string) => JSON.stringify({ mcpServers: { [new URL(url).searchParams.get('profile') === 'code' ? 'chort-code' : 'chort']: { type: 'http', url } } }, null, 2);

function CodeConnection({ row }: { row: Entry }) {
  const { result,ok,note,connect } = useConnect(row,'code');
  return <details className="set-manual">
    <summary className="set-manual-head interactive">Code (Beta)</summary>
    <Button onClick={()=>void connect()} disabled={result==='busy'||ok}>{ok?'Code profile added':result==='busy'?'Adding…':'Add Code profile'}</Button>
    {note && <p className="set-connect-note" role="status">{note}</p>}
  </details>;
}

function Detail({ row, onClose }: { row: Entry; onClose: () => void }) {
  const client = useClient();
  const file = workFile(row.id);
  const status = agentStatus(row.id, client.agents, !!file);
  const seen = !!status.lastSeen || status.kind === 'active';
  const connected = status.kind === 'active' || status.kind === 'recent';
  const { result, done, ok, note, connect } = useConnect(row);
  const [found, add, first] = connectSteps(row.found && done?.outcome !== 'missing', ok, seen);
  const manual = 'command' in row ? row.command : row.config;
  const action = 'command' in row
    ? <Button variant="primary" disabled={result === 'busy'} aria-busy={result === 'busy'} onClick={() => void connect()}>{result === 'busy' ? 'Adding' : seen ? 'Install chort skill' : `Add to ${row.name}`}</Button>
    : row.link && <Button variant="primary" onClick={() => { window.location.href = row.link!; }}>{`Add to ${row.name}`}</Button>;
  const headLabel = status.kind !== 'none' ? status.label : ok ? 'Added. Start a new session to connect' : 'Not connected';
  return <section className="set-agent" aria-label={row.name}>
    <Head logo={<Mark id={row.id} />} name={row.name} state={{ connected, label: headLabel, added: ok }}>
      {file && <Button className="set-go" onClick={() => { openTab(file); onClose(); }}>Go to its work</Button>}
    </Head>
    <ol className="set-steps">
      <Item n={1} state={found} title={found === 'done' ? `${row.name} found` : `Install ${row.name}`} />
      <Item n={2} state={add} title={add === 'done' ? `Added to ${row.name}` : `Add chort to ${row.name}`}>
        {(add !== 'done' || (seen && !ok && 'command' in row)) && (action ?? ('file' in row && <><span className="set-path mono">{row.file}</span><Command text={manual} label="Copy config" /></>))}
        {note && <p className="set-connect-note" role="status">{note}</p>}
      </Item>
      <Item n={3} state={first} title={seen ? status.label : 'Run a prompt'}>
        {PROMPTS.map(prompt => <Command key={prompt} text={prompt} label="Copy prompt" />)}
      </Item>
    </ol>
    {action && <details className="set-manual">
      <summary className="set-manual-head interactive">Install manually</summary>
      {'file' in row && <span className="set-path mono">{row.file}</span>}
      <Command text={manual} label={'command' in row ? `Copy ${row.name} command` : 'Copy config'} />
    </details>}
    {'command' in row && <CodeConnection row={row} />}
    {file && <div className="set-fact"><span>File</span><span title={fileName(file)}>{fileName(file)}</span></div>}
  </section>;
}

function Other({ url }: { url: string }) {
  return <section className="set-agent" aria-label="Other agents">
    <Head logo={<Tile icon={Plug} />} name="Other agents" />
    <p className="set-note">Config formats differ between agents. Most take an HTTP server like this.</p>
    <Command text={otherConfig(url)} label="Copy config" />
    <details className="set-manual"><summary className="set-manual-head interactive">Code (Beta)</summary>
      <Command text={otherConfig(url + '?profile=code')} label="Copy Code profile" />
    </details>
  </section>;
}

export function Agents({ info, onClose }: { info: Info; onClose: () => void }) {
  const client = useClient();
  const rows: Entry[] = [...info.clients, ...info.apps];
  const [pick, setPick] = useState(rows[0]?.id ?? 'other');
  const row = rows.find(entry => entry.id === pick);
  const select = (id: string) => ({ className: `set-agent-row${pick === id ? ' is-selected' : ''}`, 'aria-current': pick === id || undefined, onClick: () => setPick(id) });
  return <div className="set-agents">
      <nav className="set-agent-list" aria-label="Agents">
        {rows.map(entry => {
          const status = agentStatus(entry.id, client.agents, !!workFile(entry.id));
          return <ItemRow key={entry.id} {...select(entry.id)} lead={<Mark id={entry.id} />} label={entry.name} trailing={<StateDot seen={status.kind === 'active' || status.kind === 'recent'} label={status.label} />} />;
        })}
        <ItemRow {...select('other')} lead={<Tile icon={Plug} />} label="Other agents" />
      </nav>
      {row ? <Detail key={row.id} row={row} onClose={onClose} /> : <Other url={info.mcpUrl} />}
  </div>;
}
