import { CircleUserRound } from 'lucide-react';
import type { Thread } from '../../../shared/code.ts';
import { PlainButton } from '../ui/controls.tsx';
import { sourceLabel } from './model.ts';

export const areaLabel = (a: { width: number; height: number }) => `Area · ${Math.round(a.width)} × ${Math.round(a.height)}`;
export const PIN = 24; // a pin this close to its frame's top hangs below its point, clear of the name and menu

export function ThreadPin({ thread, at, below, open }: { thread: Thread; at: { left: number; top: number }; below: boolean; open: () => void }) {
  return (
    <PlainButton className={'code-pin' + (below ? ' is-below' : '')} title={thread.messages[0].text}
      aria-label={'Comment on ' + (thread.area ? areaLabel(thread.area) : sourceLabel(thread.source))} style={at} onClick={open}>
      <CircleUserRound size={14} />
    </PlainButton>
  );
}
