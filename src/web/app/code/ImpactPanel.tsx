import { Undo2 } from 'lucide-react';
import type { Board, ImpactShot } from '../../../shared/code.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { Button, Chip } from '../ui/controls.tsx';
import type { Pick } from './model.ts';
import { boardCountLabel, UsageList } from './SystemUsagePopover.tsx';
import type { ImpactState } from './useImpact.ts';

export type ImpactView = ImpactState & { instances: number; jumpShot: (shot: ImpactShot) => void };
type Props = {
  impact: ImpactView; pick: Pick | null; boards: Board[]; onJumpBoard?: (boardId: string) => void;
  canUndo: boolean; undo: () => void;
};

const changed = (shot: ImpactShot) => shot.diffPixels > 0 || !!shot.error;
const renders = (n: number) => (n === 1 ? '1 render' : `${n} renders`);

// What one source edit reaches, shown before the edit. Only for files that more than one place renders.
function ImpactScope({ impact, pick, boards, onJumpBoard }: Props & { pick: Pick }) {
  const scope = impact.scope;
  if (!scope || (scope.boards.length < 2 && !scope.item && scope.coverage === 'known' && impact.instances < 2)) return null;
  const tracked = impact.baseline?.source === scope.source;
  const outside = scope.uncovered.length;
  return (
    <Section title="Edit scope">
      <div className="code-coverage-path" title={pick.source}>{pick.source}</div>
      <p className="code-impact-note">
        {scope.boards.length ? `Affects ${boardCountLabel(scope.boards.length)}` : 'No matching boards'}
        {impact.instances > 1 && ` · ${impact.instances} instances here`}
      </p>
      {onJumpBoard && <UsageList usedBy={scope.boards} boards={boards} onJumpBoard={onJumpBoard} />}
      {scope.coverage !== 'known' && <p className="code-impact-note">
        {scope.coverage === 'unknown' ? 'Unknown coverage · Untraced imports'
          : `Unknown coverage · ${outside} ${outside === 1 ? 'file' : 'files'} outside boards`}
      </p>}
      {scope.uncovered.slice(0, 3).map((path) => (
        <div key={path} className="code-coverage-path" title={path}>{path}</div>
      ))}
      <p className="code-impact-note">
        Undo covers Inspector edits across all boards until the file changes.
      </p>
      {!tracked && (
        <>
          <div className="code-health-head">
            <Button disabled={!!impact.busy || !scope.replays} onClick={() => impact.capture()}>
              {impact.busy === 'baseline' ? 'Capturing…' : 'Compare before and after'}
            </Button>
          </div>
          <p className="code-impact-note">
            Captures {renders(scope.replays)} before editing
            {scope.skipped > 0 && ` · ${renders(scope.skipped)} skipped`}
          </p>
        </>
      )}
    </Section>
  );
}

function ImpactCompare({ impact, boards, canUndo, undo }: Props) {
  const { baseline, report } = impact;
  if (!baseline) return null;
  const name = (id: string) => boards.find((b) => b.id === id)?.name ?? id;
  const shots = report?.shots ?? [];
  const perBoard = [...new Set(shots.map((s) => s.boardId))].map((id) => {
    const own = shots.filter((s) => s.boardId === id);
    return { id, total: own.length, changed: own.filter(changed).length };
  });
  return (
    <Section title="Before and after">
      <div className="code-coverage-path" title={baseline.source}>{baseline.source}</div>
      <div className="code-health-head">
        <Button disabled={!!impact.busy} onClick={impact.compare}>{impact.busy === 'compare' ? 'Comparing…' : 'Compare'}</Button>
        <Button disabled={!!impact.busy} onClick={() => impact.capture(baseline.source)}>
          {impact.busy === 'baseline' ? 'Capturing…' : 'New baseline'}
        </Button>
        {canUndo && <Button icon={Undo2} onClick={undo}>Undo last edit</Button>}
      </div>
      {!report ? (
        <p className="code-impact-note">
          Baseline · {renders(baseline.replays)}
          {baseline.skipped > 0 && ` · ${renders(baseline.skipped)} skipped`}
        </p>
      ) : (
        <>
          {impact.stale && <p className="code-impact-note">Source changed. Compare again.</p>}
          <div className="code-health-list">
            {perBoard.map((b) => (
              <div key={b.id} className="code-health-row">
                <span>{name(b.id)}</span>
                <span className={`code-health-status${b.changed ? '' : ' is-pass'}`}>
                  {b.changed ? <span className="code-coverage-dot" aria-hidden /> : <i aria-hidden />}
                  {b.changed ? `${b.changed} of ${b.total} changed` : 'Unchanged'}
                </span>
              </div>
            ))}
          </div>
          <div className="code-coverage-list">
            {shots.filter(changed).map((shot) => {
              const label = `${name(shot.boardId)} ${shot.viewport.width}${shot.state ? ' ' + shot.state : ''}`;
              return (
                <article key={`${shot.boardId}:${shot.viewport.width}x${shot.viewport.height}:${shot.state ?? ''}`} className="code-coverage-card">
                  <div className="code-coverage-top">
                    <span className="code-coverage-dot" aria-hidden />
                    <strong>{name(shot.boardId)}</strong>
                    <span>{shot.viewport.width}{shot.state ? ` · ${shot.state}` : ''}</span>
                  </div>
                  {shot.error && <div className="code-impact-note">{shot.error}</div>}
                  {shot.before && shot.after && (
                    <div className="code-impact-crops">
                      <figure><figcaption>Before</figcaption><img src={shot.before} alt={`${label} before`} /></figure>
                      <figure><figcaption>After</figcaption><img src={shot.after} alt={`${label} after`} /></figure>
                    </div>
                  )}
                  <div className="code-coverage-foot">
                    <span>{shot.error ? 'Not compared' : `${shot.diffPct > 0 ? shot.diffPct : '<0.1'}% of pixels differ`}</span>
                    <Chip onClick={() => impact.jumpShot(shot)}>Open state</Chip>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </Section>
  );
}

export function ImpactSections(props: Props) {
  return (
    <>
      {props.pick && <ImpactScope {...props} pick={props.pick} />}
      <ImpactCompare {...props} />
    </>
  );
}
