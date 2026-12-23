import type { ReactNode } from 'react';
import { ControlRail, PlainButton } from './controls.tsx';
import { Glyph, type GlyphState } from './glyph/Glyph.tsx';
import { leaveFade } from './motion.ts';
import './LivePill.css';

export const moreAgents = (others: number) => `${others} more ${others === 1 ? 'agent' : 'agents'} at work`;

// The live pill of Draft's review and Code: glyph, word and target (hover marks it, click goes there), how many more agents
// work here, then the editor's own time and Stop.
export function LivePill({ label, state, agent, word, target, others = 0, className = '', onJump, onHover, children }: {
  label: string; state: GlyphState; agent?: string; word: string; target?: string | null; others?: number; className?: string;
  onJump?: () => void; onHover?: (over: boolean) => void; children?: ReactNode;
}) {
  const content = <>
    <Glyph state={state} size={16} label={agent} enter />
    <span className="live-word" role="status">{target ? `${word} · ${target}` : word}</span>
  </>;
  return <ControlRail ref={leaveFade} label={label} className={className}>
    {onJump
      ? <PlainButton className="live-target interactive" aria-label={target ? `${word}: ${target}` : word}
          onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)} onClick={onJump}>{content}</PlainButton>
      : <span className="live-target">{content}</span>}
    {others > 0 && <span className="mono live-more" title={moreAgents(others)} aria-label={moreAgents(others)}>+{others}</span>}
    {children}
  </ControlRail>;
}
