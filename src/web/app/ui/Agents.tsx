import { useEffect, useState } from 'react';
import { Check, Copy, Link, Plus, SquareArrowOutUpRight } from 'lucide-react';
import type { ApiMethods } from '../../../shared/api.ts';
import { api } from '../../client/api.ts';
import { relativeTime } from '../logic.ts';
import { client, openTab, useClient } from '../store.ts';
import { LiveGlyph, type GlyphState } from './glyph/Glyph.tsx';
import { Logo } from './Logo.tsx';
import { IconButton, useCopy } from './controls.tsx';
import { Menu, type MenuItem } from './Menu.tsx';
import { openSettings } from './Settings.tsx';
import { Tooltip } from './Tooltip.tsx';

// Agents list shared by the Home sidebar and the editor's nothing-selected Styles tab (styles in Home.css).
export type ClientRow = { id: string; name: string; command: string };
export type Info = ApiMethods['info.get']['result'];
export type AgentRecord = ApiMethods['agents.list']['result'][number];
export type AgentStatus = { kind: 'active' | 'recent' | 'stale' | 'none'; label: string; lastSeen: string | null };

const RECENT_MS = 15 * 60_000;

export function agentStatus(id: string, agents: readonly AgentRecord[], live: boolean, now = new Date()): AgentStatus {
  const lastSeen = agents.filter(agent => agent.id === id).map(agent => agent.lastSeen).sort().at(-1) ?? null;
  if (live) return { kind: 'active', label: 'Active now', lastSeen };
  if (!lastSeen) return { kind: 'none', label: 'Not connected', lastSeen: null };
  const age = now.getTime() - Date.parse(lastSeen);
  const rel = relativeTime(lastSeen, now);
  if (Number.isFinite(age) && age <= RECENT_MS) return { kind: 'recent', label: 'Connected', lastSeen };
  return { kind: 'stale', label: `Last seen ${rel}`, lastSeen };
}

export { useCopy } from './controls.tsx';

// info.get once per page load; a failed call is retried by the next caller.
let infoCall: Promise<Info> | null = null;
export function useInfo(): Info | null {
  const [info, setInfo] = useState<Info | null>(null);
  useEffect(() => { (infoCall ??= api('info.get', {})).then(setInfo, () => { infoCall = null; }); }, []);
  return info;
}

// CLI clients installed here or seen before; the first two when none are, so the list is never empty.
export function shownClients(info: Info, agents: readonly { id: string }[]): Info['clients'] {
  const shown = info.clients.filter(row => row.found || agents.some(agent => agent.id === row.id));
  return shown.length ? shown : info.clients.slice(0, 2);
}

// The file an agent's running turn is in: reported by the agent, or the open document it is writing.
export function workFile(id: string): string | null {
  const reported = client.agents.find(agent => agent.id === id)?.turn?.file;
  if (reported) return reported;
  for (const [file, open] of client.documents) if (open.turn?.state === 'running' && open.turn.actor.kind === 'agent' && open.turn.actor.id === id) return file;
  return null;
}

export function agentItems(row: ClientRow, copy: (value: string) => void, mcpUrl?: string): MenuItem[] {
  const file = workFile(row.id);
  return [
    ...(file ? [{ label: 'Go to its work', icon: SquareArrowOutUpRight, onSelect: () => openTab(file) }, 'separator' as const] : []),
    { label: 'Copy connect command', icon: Copy, onSelect: () => copy(row.command) },
    ...(mcpUrl ? [{ label: 'Copy MCP URL', icon: Link, onSelect: () => copy(mcpUrl) }] : []),
  ];
}

export const StateDot = ({ seen, label }: { seen: boolean; label?: string }) => {
  const text = label ?? (seen ? 'Connected' : 'Not connected');
  return <Tooltip label={text}>
    <span className={seen ? 'dot' : 'ring'} role="img" aria-label={text} />
  </Tooltip>;
};

function AgentRow({ row, status, working, mcpUrl }: { row: ClientRow; status: AgentStatus; working: GlyphState | null; mcpUrl?: string }) {
  const [copied, copy] = useCopy(row.command);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const connected = status.kind === 'active' || status.kind === 'recent';
  const toggle = (target: Element) => setMenu(menu ? null : target.closest('.agent-row')!.getBoundingClientRect());
  return <><div className={`agent-row interactive${connected ? ' is-seen' : ''}${menu ? ' is-menu' : ''}`} onClick={event => toggle(event.currentTarget)}>
    <button type="button" className="agent-open" aria-label={`${row.name}, ${status.label.toLowerCase()}`} aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => { event.stopPropagation(); toggle(event.currentTarget); }} />
    <span className="agent-logo">{copied ? <Check size={14} strokeWidth={1.5} aria-hidden /> : <Logo client={row.id} size={14} />}</span>
    <span className="agent-name">{row.name}</span>
    {!connected && <Tooltip label={copied ? 'Copied' : 'Copy connect command'}>
      <button type="button" className="agent-copy interactive" aria-label={`Copy ${row.name} connect command`} onClick={event => { event.stopPropagation(); copy(); }}>
        {copied ? <Check size={14} strokeWidth={1.5} aria-hidden /> : <Copy size={14} strokeWidth={1.5} aria-hidden />}
      </button>
    </Tooltip>}
    <span className="agent-state"><LiveGlyph state={working} size={16} label={status.label} fallback={<StateDot seen={connected} label={status.label} />} /></span>
  </div>
  {menu && <Menu anchor={menu} label={row.name} onClose={() => setMenu(null)} items={agentItems(row, copy, mcpUrl)} />}</>;
}

export function Agents({ info }: { info: Info | null }) {
  const client = useClient();
  // The agent whose turn runs in the open file shows the glyph in place of its dot.
  const turn = client.current ? client.documents.get(client.current)?.turn : null, live = turn?.state === 'running' && turn.actor.kind === 'agent' ? turn : null;
  return <section className="agents" aria-labelledby="agents-title">
    <div className="agents-head">
      <h2 id="agents-title" className="agents-title">Agents</h2>
      <Tooltip label="Add an agent"><IconButton icon={Plus} size={14} label="Add an agent" className="agents-add" onClick={() => openSettings('agents')} /></Tooltip>
    </div>
    <div className="agents-list">
      {info && shownClients(info, client.agents).map(row => {
        const working = live?.actor.id === row.id ? live.status : null;
        const status = agentStatus(row.id, client.agents, !!working || !!workFile(row.id));
        return <AgentRow key={row.id} row={row} mcpUrl={info.mcpUrl} status={status} working={working} />;
      })}
    </div>
  </section>;
}
