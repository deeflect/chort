import { useEffect, useState } from 'react';
import { Check, Copy, Link, Plus, SquareArrowOutUpRight } from 'lucide-react';
import type { ApiMethods } from '../../../shared/api.ts';
import type { Turn } from '../../../shared/types.ts';
import { api } from '../../client/api.ts';
import { liveTurns, relativeTime } from '../logic.ts';
import { client, openTab, useClient } from '../store.ts';
import { LiveGlyph, type GlyphState } from './glyph/Glyph.tsx';
import { Logo } from './Logo.tsx';
import { IconButton, useCopy } from './controls.tsx';
import { Menu, type MenuItem } from './Menu.tsx';
import { openSettings } from './Settings.tsx';
import { Tooltip } from './Tooltip.tsx';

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

// An agent's running turn, in whatever file: reported by the agent, or in a document open here.
export function work(id: string): { file: string; status?: Turn['status'] } | null {
  const reported = client.agents.find(agent => agent.id === id)?.turn;
  if (reported) return reported;
  for (const { turn, turns } of client.documents.values()) {
    const live = liveTurns(turn, turns).find(({ actor }) => actor.id === id);
    if (live) return live;
  }
  return null;
}
export const workFile = (id: string): string | null => work(id)?.file ?? null;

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
  return <><div className="agent-row">
    <button type="button" className={`agent-open interactive${connected ? ' is-seen' : ''}${menu ? ' is-menu' : ''}`}
      aria-label={`${row.name}, ${status.label.toLowerCase()}`} aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => setMenu(menu ? null : event.currentTarget.getBoundingClientRect())}>
      <span className="icon-slot agent-logo">{copied ? <Check size={14} strokeWidth={1.5} aria-hidden /> : <Logo client={row.id} size={14} />}</span>
      <span className="agent-name">{row.name}</span>
      <span className="agent-state"><LiveGlyph state={working} size={14} label={status.label} fallback={<StateDot seen={connected} label={status.label} />} /></span>
    </button>
    {!connected && <Tooltip label={copied ? 'Copied' : 'Copy connect command'}>
      <button type="button" className="agent-copy interactive" aria-label={`Copy ${row.name} connect command`} onClick={() => copy()}>
        {copied ? <Check size={12} strokeWidth={1.5} aria-hidden /> : <Copy size={12} strokeWidth={1.5} aria-hidden />}
      </button>
    </Tooltip>}
  </div>
  {menu && <Menu anchor={menu} label={row.name} onClose={() => setMenu(null)} items={agentItems(row, copy, mcpUrl)} />}</>;
}

export function Agents({ info }: { info: Info | null }) {
  const client = useClient();
  return <section className="agents sidebar-section" aria-labelledby="agents-title">
    <div className="sidebar-head">
      <h2 id="agents-title" className="sidebar-title">Agents</h2>
      <Tooltip label="Add an agent"><IconButton icon={Plus} label="Add an agent" className="sidebar-action" onClick={() => openSettings('agents')} /></Tooltip>
    </div>
    <div className="agents-list">
      {info && shownClients(info, client.agents).map(row => {
        // An agent at work, in any file, shows its glyph in place of its dot.
        const turn = work(row.id), working = turn && (turn.status ?? 'working');
        const status = agentStatus(row.id, client.agents, !!turn);
        return <AgentRow key={row.id} row={row} mcpUrl={info.mcpUrl} status={status} working={working} />;
      })}
    </div>
  </section>;
}
