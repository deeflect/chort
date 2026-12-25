import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignStartHorizontal, AlignStartVertical } from 'lucide-react';
import { align } from '../../../../inspect/model.ts';
import { IconButton } from '../../../ui/controls.tsx';
import { Tooltip } from '../../../ui/Tooltip.tsx';
import { isLocked } from '../../logic.ts';
import { apply, type Ctx } from './context.ts';
import { Fields } from './Section.tsx';

// One quiet line only when it says something the sections do not: a text range, a multi-selection or a lock.
export function Header({ doc, nodes, range }: Ctx) {
  const locked = nodes.filter(node => isLocked(doc, node.id)).length;
  const status = range ? `${range.count} ${range.count === 1 ? 'character' : 'characters'}` : nodes.length > 1 ? `${nodes.length} layers${locked ? `, ${locked} locked` : ''}` : locked ? 'Locked' : '';
  return status ? <p className="ins-status" role="status">{status}</p> : null;
}

const ALIGN = [
  { dir: 'left', icon: AlignStartVertical, label: 'Align left' }, { dir: 'center', icon: AlignCenterVertical, label: 'Align centre' },
  { dir: 'right', icon: AlignEndVertical, label: 'Align right' }, { dir: 'top', icon: AlignStartHorizontal, label: 'Align top' },
  { dir: 'middle', icon: AlignCenterHorizontal, label: 'Align middle' }, { dir: 'bottom', icon: AlignEndHorizontal, label: 'Align bottom' },
] as const;

export function Align(ctx: Ctx) {
  return <section className="ins-section" aria-label="Align">
    <Fields className="ins-body ins-align-row" style={{ paddingTop: 'var(--spacing-3)', justifyContent: 'space-between' }}>
      {ALIGN.map(item => <Tooltip key={item.dir} label={item.label}>
        <IconButton icon={item.icon} label={item.label} onClick={() => apply(() => align(item.dir, ctx.nodes, ctx.facts))} />
      </Tooltip>)}
    </Fields>
  </section>;
}
