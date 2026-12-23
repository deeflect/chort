import { Copy, Settings2, SquareArrowOutUpRight } from 'lucide-react';
import type { Doc } from '../../../shared/types.ts';
import { client, openTab, useClient } from '../store.ts';
import { agentStatus, workFile, type AgentRecord } from './Agents.tsx';
import { useCopy } from './controls.tsx';
import { Logo } from './Logo.tsx';
import { Menu, type MenuItem } from './Menu.tsx';
import { openSettings } from './Settings.tsx';
import './agentMenu.css';

// The live file, page and board as an agent addresses them over MCP; the board is the one holding the first selected node.
export function boardPrompt(file: string, doc: Doc | null, page: string | null, selection: readonly string[]): string {
  const parts = [`fileId "${file}"`];
  if (doc && page && doc.pages[page]) parts.push(`page "${doc.pages[page].name}"`);
  let board = doc && selection[0] ? doc.nodes[selection[0]] : undefined;
  while (doc && board && !doc.pages[board.parent]) board = doc.nodes[board.parent];
  if (board) parts.push(`board "${board.name}" (nodeId "${board.id}")`);
  return `In chort, work on ${parts.join(', ')}. Call get_basic_info with that fileId first.`;
}

// Code: the .chort-code project and the board in view.
export function codePrompt(file: string, board?: { id: string; name: string }): string {
  return `In chort, work on code project fileId "${file}"${board ? `, board "${board.name}" (id "${board.id}")` : ''}. Call code_project with action "boards" first.`;
}

export function agentMenuItems({ file, agents, live, prompt, copy }: {
  file: string; agents: readonly AgentRecord[]; live: (id: string) => boolean; prompt: () => string; copy: (value: string) => void;
}): MenuItem[] {
  const row = agents.find(agent => live(agent.id)) ?? [...agents].sort((a, b) => b.lastSeen.localeCompare(a.lastSeen))[0];
  const work = row && workFile(row.id);
  const away = work && work !== file ? work : null;
  const status = agentStatus(row?.id ?? '', agents, !!row && live(row.id));
  const on = status.kind === 'active' || status.kind === 'recent';
  const name = row?.name ?? 'Agent';
  return [
    { label: `${name}, ${status.label.toLowerCase()}`, content: <div className="agent-menu-client">
      {row && <span className="icon-slot"><Logo client={row.id} size={14} /></span>}
      <span className="agent-menu-name">{name}</span>
      <span className={on ? 'dot' : 'ring'} aria-hidden />
      <span className="agent-menu-state">{status.label}</span>
    </div> },
    'separator',
    ...(away ? [{ label: 'Go to its work', icon: SquareArrowOutUpRight, onSelect: () => openTab(away) }] : []),
    { label: 'Copy board prompt', icon: Copy, onSelect: () => copy(prompt()) },
    { label: 'Agent settings…', icon: Settings2, onSelect: () => openSettings('agents') },
  ];
}

export function AgentMenu({ anchor, file, prompt, onClose }: { anchor: DOMRect; file: string; prompt: () => string; onClose: () => void }) {
  useClient();
  const [, copy] = useCopy();
  return <Menu className="agent-menu" anchor={anchor} label="Agent" onClose={onClose}
    items={agentMenuItems({ file, agents: client.agents, live: id => !!workFile(id), prompt, copy })} />;
}
