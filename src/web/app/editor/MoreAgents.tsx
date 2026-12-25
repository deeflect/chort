import { useState } from 'react';
import { Square } from 'lucide-react';
import type { Doc, Turn } from '../../../shared/types.ts';
import { client } from '../store.ts';
import { PlainButton } from '../ui/controls.tsx';
import { moreAgents } from '../ui/LivePill.tsx';
import { Menu, type MenuItem } from '../ui/Menu.tsx';
import { agentTargetInfo } from './LeftPanel.tsx';
import { jumpToNode } from './state.ts';
import { targetLabel } from './turns.ts';

// "+2" beside the agent on show: who else works in this file and where, each a click away and stoppable.
export function MoreAgents({ file, doc, page, turns, className }: { file: string; doc: Doc | null; page?: string | null; turns: Turn[]; className: string }) {
  const [menu, setMenu] = useState<DOMRect | null>(null);
  if (!turns.length) return null;
  const items: MenuItem[] = turns.flatMap((turn, index): MenuItem[] => {
    const { jumpId } = agentTargetInfo(doc, turn), where = targetLabel(doc, jumpId, page);
    return [...(index ? ['separator' as const] : []),
      { label: where ? `${turn.actor.name} · ${where}` : turn.actor.name, disabled: !jumpId, onSelect: () => jumpToNode(jumpId!, false) },
      { label: `Stop ${turn.actor.name}`, icon: Square, onSelect: () => client.stop(file, turn.actor.id, turn.id) }];
  });
  return <>
    <PlainButton className={`mono interactive ${className}`} title={moreAgents(turns.length)} aria-label={moreAgents(turns.length)} aria-haspopup="menu" aria-expanded={!!menu}
      onClick={event => setMenu(menu ? null : event.currentTarget.getBoundingClientRect())}>+{turns.length}</PlainButton>
    {menu && <Menu anchor={menu} label="Other agents" items={items} onClose={() => setMenu(null)} />}
  </>;
}
