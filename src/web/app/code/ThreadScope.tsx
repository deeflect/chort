import { useEffect, useState } from 'react';
import type { Board, SelectionContext, Thread } from '../../../shared/code.ts';
import { UsageList, boardCountLabel } from './SystemUsagePopover.tsx';
import { api } from '../../client/api.ts';

export function ThreadScope({ file, thread, boards, jump }: { file: string; thread: Thread; boards: Board[]; jump: (id: string) => void }) {
  const [context, setContext] = useState<SelectionContext | null>();
  useEffect(() => {
    let live = true;
    api('code/selection', { file, threadId: thread.id }).then(info => { if (live) setContext(info); }, () => { if (live) setContext(null); });
    return () => { live = false; };
  }, [file, thread.id]);
  if (context === undefined) return <p className="code-muted">Checking usage…</p>;
  if (!context?.scope || context.stale) return <p className="code-muted">Source changed or unavailable. Check the current code before editing.</p>;
  const { props, call, scope, callScope } = context;
  const repeated = (call?.count ?? 0) > 1 || (props && !props.conflict && props.repeated);
  return <div className="code-impact-note">
    {call && <p>Called at {call.source}{callScope && ` · ${boardCountLabel(callScope.boards.length)}`}</p>}
    {repeated && <p>This call can change multiple instances.</p>}
    {props && !props.conflict && props.props.filter(p => p.value !== undefined || p.blocked).map(p =>
      <p className="code-sample" key={p.name}>{p.name} = {p.blocked ?? JSON.stringify(p.value)}</p>)}
    <p>{scope.source} · {boardCountLabel(scope.boards.length)}{scope.coverage !== 'known' && ' · incomplete coverage'}</p>
    <UsageList usedBy={scope.boards} boards={boards} onJumpBoard={jump} />
  </div>;
}
