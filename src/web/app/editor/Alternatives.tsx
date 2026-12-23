import { Archive, Check } from 'lucide-react';
import { Button } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { keepOption, optionSet, parseOption } from './alternatives.ts';
import { Section } from './right/styles/Section.tsx';
import type { Ctx } from './right/styles/context.ts';
import { getUi } from '../store.ts';
import { jumpToNode, notify, run, select } from './state.ts';

type Props = Pick<Ctx, 'doc' | 'single'>;

export function AlternativesSection({ doc, single }: Props) {
  const set = single ? optionSet(doc, single.id) : [];
  if (!single || !set.length) return null;
  const keep = keepOption(doc, single.id);
  const others = keep?.args.ids.length ?? 0;
  const reason = set.length === 1 ? 'Only option left' : set.some(n => n.id !== single.id && !n.locked) ? 'Duplicate option letters' : 'Other options locked';
  return <Section title="Alternatives">
    {set.map(node => {
      const option = node.layoutSet ? null : parseOption(node.name);
      return <Button key={node.id} icon={node.id === single.id ? Check : undefined} aria-current={node.id === single.id || undefined}
        onClick={() => jumpToNode(node.id)}>{option ? `${option.letter} · ${option.layout}` : node.name}</Button>;
    })}
    <Tooltip label="Archive the other unlocked options in this batch. Undo restores them.">
      <Button icon={Archive} disabled={!keep} onClick={() => { if (keep) void run(keep).then(ok => { if (ok) { select([single.id]); if (!getUi().manualEditing) notify(`Archived ${others} other option${others === 1 ? '' : 's'}`); } }); }}>
        {others ? `Keep ${single.layoutSet ? 'this' : parseOption(single.name)!.letter}, archive ${others} other${others === 1 ? '' : 's'}` : reason}
      </Button>
    </Tooltip>
  </Section>;
}
