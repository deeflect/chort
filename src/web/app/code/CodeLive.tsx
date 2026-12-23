import type { Board } from '../../../shared/code.ts';
import { WORDS } from '../editor/live.ts';
import { boardLabel } from '../logic.ts';
import { useHeld } from '../ui/glyph/hold.ts';
import { LivePill } from '../ui/LivePill.tsx';
import type { CodeWork } from './presence.ts';

// Bottom left in Code: what an agent is doing and where, else which source just changed on disk (by whom is not known). Click goes there.
// No Stop: a Code call is over at once, and Chort cannot stop an agent's own file edits.
export function CodeLive({ project, work, boards, items, changed, changedIds, go }: {
  project?: string; work: CodeWork; boards: Board[]; items: { id: string; name: string }[]; changed: string[]; changedIds: string[]; go: (id: string) => void;
}) {
  const state = useHeld(work.lead?.state ?? 'waiting'), target = useHeld(work.lead?.target ?? '');
  const name = (id: string) => boardLabel(boards.find(board => board.id === id)?.name ?? items.find(item => item.id === id)?.name ?? '', project);
  if (work.lead) return <LivePill className="code-live" label={`${work.lead.name} activity`} agent={work.lead.name} state={work.lead.state} word={WORDS[state]}
    target={name(target)} others={work.others} onJump={name(target) ? () => go(target) : undefined} />;
  if (!changed.length) return null;
  const [first, ...rest] = changedIds;
  return <LivePill className="code-live" label="Project activity" state="idle" word="Source changed"
    target={first ? name(first) + (rest.length ? ` and ${rest.length} more` : '') : changed[0].split('/').at(-1)} onJump={first ? () => go(first) : undefined} />;
}
