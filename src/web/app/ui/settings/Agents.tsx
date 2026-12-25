import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ApiMethods } from '../../../../shared/api.ts';
import { api } from '../../../client/api.ts';
import { Bot, ChevronRight, Code, Monitor, MousePointer2, Plug, Wind, Zap, type LucideIcon } from 'lucide-react';
import { fileName } from '../../TabBar.tsx';
import { openTab, useClient } from '../../store.ts';
import { agentStatus, workFile, type Info } from '../Agents.tsx';
import { Button, ItemRow } from '../controls.tsx';
import { Logo } from '../Logo.tsx';
import { Command } from './parts.tsx';

type Entry = Info['clients'][number] | Info['apps'][number];
type Result = ApiMethods['agents.connect']['result'];
type Panel = 'manual' | 'code' | null;
// Clients this session registered; kept in memory only, so "Added" holds while Settings is closed and reopened.
const added = new Set<string>();
// Editor apps use Lucide glyphs; CLI clients use their brand marks from Logo.tsx.
const GLYPHS: Record<string, LucideIcon> = { cline: Bot, cursor: MousePointer2, vscode: Code, windsurf: Wind, 'claude-desktop': Monitor, zed: Zap, other: Plug };

const Mark = ({ id }: { id: string }) => { const Icon = GLYPHS[id]; return <span className="icon-slot set-conn-mark">{Icon ? <Icon size={14} strokeWidth={1.5} aria-hidden /> : <Logo client={id} size={14} />}</span>; };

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

// Content that slides open under a row or an action; closed content stays mounted so it can animate out, and is inert meanwhile.
const Reveal = ({ open, id, className = '', children }: { open: boolean; id?: string; className?: string; children: ReactNode }) =>
  <div id={id} className={`set-reveal${open ? ' is-open' : ''}`} inert={!open}><div className={`set-reveal-inner ${className}`}>{children}</div></div>;

const Toggle = ({ panel, value, set, children }: { panel: Panel; value: Panel; set: (next: Panel) => void; children: string }) =>
  <Button className="set-pill" aria-expanded={panel === value} onClick={() => set(panel === value ? null : panel)}>{children}</Button>;

// Keeps an open row in view while it grows, so the last agent's actions scroll into the pane as they open.
function useReveal(open: boolean, panel: Panel) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = ref.current, scroller = row?.closest<HTMLElement>('.set-body');
    if (!open || !row || !scroller) return;
    const until = performance.now() + 400; // longer than the expansion, so the scroll follows it to the end
    const follow = () => {
      if (performance.now() > until) return;
      const box = row.getBoundingClientRect(), view = scroller.getBoundingClientRect();
      const below = box.bottom + parseFloat(getComputedStyle(scroller).paddingBottom) - view.bottom;
      if (below > 0) scroller.scrollTop += Math.min(below, box.top - view.top);
    };
    const observer = new ResizeObserver(follow);
    observer.observe(row);
    return () => observer.disconnect();
  }, [open, panel]);
  return ref;
}

function Row({ entry, url, open, onToggle, onClose }: { entry?: Entry; url: string; open: boolean; onToggle: () => void; onClose: () => void }) {
  const client = useClient();
  const id = entry?.id ?? 'other', name = entry?.name ?? 'Other agents';
  const file = entry ? workFile(entry.id) : null;
  const status = entry ? agentStatus(entry.id, client.agents, !!file) : null;
  const seen = !!status && (!!status.lastSeen || status.kind === 'active');
  const live = status?.kind === 'active' || status?.kind === 'recent';
  const main = useConnect(entry ?? { id, name }), code = useConnect(entry ?? { id, name }, 'code');
  const [panel, setPanel] = useState<Panel>(null);
  const ref = useReveal(open, panel);
  const cli = !!entry && 'command' in entry;
  const canRegister = cli || (!!entry && 'setup' in entry && !!entry.setup);
  const link = entry && 'link' in entry ? entry.link : undefined;
  const busy = main.result === 'busy', failed = !!main.note && !main.ok;
  const label = status && status.kind !== 'none' ? status.label : main.ok ? 'Added' : null;
  const note = main.note ?? (main.ok && !seen ? 'Start a new session to connect' : null);
  const primary = canRegister
    ? !main.ok && (!seen || cli) && <Button variant="primary" className="set-pill" disabled={busy} aria-busy={busy} onClick={() => void main.connect()}>{busy ? 'Adding' : failed ? 'Retry' : seen ? 'Install skill' : 'Connect'}</Button>
    : link && !seen && <Button variant="primary" className="set-pill" onClick={() => { window.location.href = link; }}>Connect</Button>;
  const manual = entry ? 'command' in entry ? entry.command : entry.config : otherConfig(url);
  const body = `set-conn-${id}`;
  return <div ref={ref} role="listitem" className={`set-conn${open ? ' is-open' : ''}`}>
    <ItemRow className="set-conn-head" aria-expanded={open} aria-controls={body} onClick={onToggle} lead={<Mark id={id} />} label={name}
      trailing={<>
        {label && <span className="set-conn-state">{live && <span className="set-conn-dot" aria-hidden />}{label}</span>}
        <ChevronRight className="set-conn-chevron" size={12} strokeWidth={1.5} aria-hidden />
      </>} />
    <Reveal open={open} id={body}>
      <div className="set-conn-actions">
        {primary}
        {file && <Button className="set-pill" title={fileName(file)} onClick={() => { openTab(file); onClose(); }}>Go to its work</Button>}
        <Toggle panel="manual" value={panel} set={setPanel}>Manual setup</Toggle>
        <Toggle panel="code" value={panel} set={setPanel}>Code profile</Toggle>
      </div>
      {note && <p className={`set-connect-note${failed ? ' is-error' : ''}`} role="status">{note}</p>}
      <Reveal open={panel === 'manual'} className="set-conn-panel">
        {entry && 'file' in entry && <span className="set-path">{entry.file}</span>}
        <Command text={manual} label={cli ? `Copy ${name} command` : 'Copy config'} />
      </Reveal>
      <Reveal open={panel === 'code'} className="set-conn-panel">
        {canRegister
          ? <><Button className="set-pill" disabled={code.result === 'busy' || code.ok} aria-busy={code.result === 'busy'} onClick={() => void code.connect()}>{code.ok ? 'Code profile added' : code.result === 'busy' ? 'Adding' : 'Add Code profile'}</Button>
            {code.note && <p className={`set-connect-note${!code.ok ? ' is-error' : ''}`} role="status">{code.note}</p>}
            {entry && 'codeCommand' in entry && entry.codeCommand && <Command text={entry.codeCommand} label={`Copy ${name} Code profile command`} />}</>
          : <>
            {entry && 'codeLink' in entry && entry.codeLink && <Button className="set-pill" onClick={() => { window.location.href = entry.codeLink!; }}>Add Code profile</Button>}
            {entry && 'file' in entry && <span className="set-path">{entry.file}</span>}
            <Command text={entry && 'codeConfig' in entry && entry.codeConfig ? entry.codeConfig : otherConfig(url + '?profile=code')} label="Copy Code profile" />
          </>}
      </Reveal>
    </Reveal>
  </div>;
}

// Board 09: one expandable row per agent, all collapsed at first, one open at a time.
export function Agents({ info, onClose }: { info: Info; onClose: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const toggle = (id: string) => () => setOpen(current => current === id ? null : id);
  return <div className="set-conns" role="list" aria-label="Agents">
    {[...info.clients, ...info.apps].map(entry => <Row key={entry.id} entry={entry} url={info.mcpUrl} open={open === entry.id} onToggle={toggle(entry.id)} onClose={onClose} />)}
    <Row url={info.mcpUrl} open={open === 'other'} onToggle={toggle('other')} onClose={onClose} />
  </div>;
}
