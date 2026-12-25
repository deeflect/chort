import { useState, type ReactNode } from 'react';
import { Check, Copy, RotateCcw, SearchCheck } from 'lucide-react';
import type { CheckRun, Thread } from '../../../shared/code.ts';
import { Section } from '../editor/right/styles/Section.tsx';
import { Button, Chip, IconButton, SearchField, Segmented, useCopy } from '../ui/controls.tsx';
import { CheckRuns } from './CheckRuns.tsx';
import { ThreadCard } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';

function CopySourceBtn({ text }: { text: string }) {
  const [copied, copy] = useCopy();
  return (
    <IconButton
      icon={copied ? Check : Copy}
      size={12}
      label={`Copy ${text}`}
      onClick={() => copy(text)}
    />
  );
}

export function CommentsTab({ state, locate, onJumpBoard }: { state: ProjectState; onJumpBoard?: (id: string) => void; locate: (thread: Thread) => void }) {
  const [filter, setFilter] = useState<'open' | 'resolved'>('open');
  const [query, setQuery] = useState('');
  const list = state.threads.filter(
    (t) => t.status === filter && [t.source, ...t.messages.map((m) => m.text)].join(' ').toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <Section title="Comments">
      <SearchField aria-label="Search comments" placeholder="Search comments" value={query} onChange={setQuery} />
      <Segmented
        row
        fill
        label="Thread status"
        value={filter}
        onChange={setFilter}
        options={[
          { value: 'open', label: 'Open' },
          { value: 'resolved', label: 'Resolved' },
        ]}
      />
      {list.map((t) => (
        <ThreadCard key={t.id} state={state} thread={t} locate={() => locate(t)} onJumpBoard={onJumpBoard} />
      ))}
      {!list.length && <p className="code-muted">No {filter} comments</p>}
    </Section>
  );
}

// The checker's rule names in plain words; a rule not listed keeps its own name.
const RULES: Record<string, string> = {
  'cross-board-import': 'Import between boards',
  'layer-violation': 'Import boundary',
  'orphan-module': 'Unused file',
  'unregistered-repeat': 'Repeated UI not in System',
  'unused-system-item': 'Not used on any board',
};
const ruleLabel = (rule: string) => RULES[rule] ?? rule;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`;

function CoverageCard({ title, path, warn, children }: { title: string; path: string; warn?: boolean; children?: ReactNode }) {
  return (
    <article className="code-coverage-card">
      <div className="code-coverage-top">
        <span className={'code-coverage-dot' + (warn ? '' : ' is-muted')} aria-hidden />
        <strong>{title}</strong>
        <CopySourceBtn text={path.split(' → ')[0]} />
      </div>
      <div className="code-coverage-path" title={path}>{path}</div>
      {children && <div className="code-coverage-foot">{children}</div>}
    </article>
  );
}

function StatusRow({ label, title, ok, value }: { label: string; title?: string; ok: boolean; value: string }) {
  return (
    <div className="code-health-row">
      <span title={title}>{label}</span>
      <span className={'code-health-status' + (ok ? ' is-pass' : ' is-fail')}><i aria-hidden />{value}</span>
    </div>
  );
}

export function CheckTab({
  state,
  onSelectSystemItem, onJumpBoard,
}: {
  state: ProjectState;
  onJumpBoard?: (id: string, run: CheckRun) => void;
  onSelectSystemItem?: (id: string, kind: 'element' | 'component') => void;
}) {
  // Hide the old report immediately, before the next project poll observes the origin edit.
  const [invalidated, invalidate] = useState<{ report: ProjectState['report']; message: string }>();
  const report = state.report === invalidated?.report ? null : state.report;
  const [details, setDetails] = useState<boolean>();
  const [suggestions, setSuggestions] = useState(false);
  const usage = state.project?.systemUsage;
  const repeats = report?.coverage?.unregisteredRepeats ?? usage?.unregisteredRepeats ?? [];
  const unused = report?.coverage?.unusedItems ?? usage?.unusedItems ?? [];
  const violations = report?.coverage?.layerViolations ?? usage?.layerViolations ?? [];
  const orphans = report?.coverage?.orphanModules ?? usage?.orphanModules ?? [];
  const conventions = report?.conventions ?? [];
  const advice = repeats.length + unused.length + violations.length + orphans.length + conventions.length;
  const renders = report ? [...report.boards, ...report.elements ?? [], ...report.components ?? []] : [];
  const passed = renders.filter((c) => !c.errors.length && c.findings.every((f) => f.heuristic)).length;
  const runs = renders.reduce((n, target) => n + target.runs.length, 0);
  const problems = report ? (report.diagnostics ? 1 : 0) + report.lint.length + renders.length - passed : 0;
  // A failed check opens its details; a clean one stays a single line until asked.
  const showDetails = !!report && (details ?? !report.ok);

  return (
    <>
      <Section title="Check">
        <div className="code-health-head">
          <Button title="Every declared state at every size" icon={report ? RotateCcw : SearchCheck} disabled={!state.project?.trusted || state.checking || state.editing}
            onClick={() => { invalidate(undefined); setDetails(undefined); void state.check(true); }}>
            {state.checking ? 'Checking…' : report ? 'Check again' : 'Check'}
          </Button>
        </div>
        {report ? (
          <div className="code-health-list" role="status">
            <span className={'code-health-status' + (report.ok ? ' is-pass' : ' is-fail')} title={`Revision ${report.rev.slice(0, 8)}`}>
              <i aria-hidden />
              {report.ok ? runs ? 'No problems' : 'Nothing rendered' : problems ? `${plural(problems, 'problem')} to fix` : 'Needs review'}
            </span>
            <p className="code-impact-note">{plural(runs, 'render')} of {plural(report.boards.length, 'board')}{renders.length > report.boards.length && ` and ${plural(renders.length - report.boards.length, 'System item')}`}</p>
            {report.seeded && <p className="code-impact-note">Still starter code · {report.seeded.join(', ')}</p>}
          </div>
        ) : <p className="code-impact-note" role="status">{state.checking ? 'Running checks…' : invalidated?.message ?? (state.project?.trusted === false ? 'Trust the project to check it' : 'Not checked yet')}</p>}
      </Section>

      {report && (
        <Section title="Details" open={showDetails} onToggle={() => setDetails(!showDetails)}>
          <div className="code-health-list">
            <StatusRow label={report.validation?.split('. ', 1)[0] ?? 'Typecheck'} title={report.validation} ok={!report.diagnostics} value={report.diagnostics ? 'Errors' : 'Pass'} />
            <StatusRow label="Tokens and code rules" ok={!report.lint.length} value={report.lint.length ? plural(report.lint.length, 'issue') : 'Pass'} />
            {renders.length > 0 && <StatusRow label="Renders without problems" ok={passed === renders.length} value={`${passed} of ${renders.length}`} />}
          </div>
          <div className="code-report">
            {report.diagnostics && <pre>{report.diagnostics}</pre>}
            {report.lint.map((l, i) => (
              <p key={i}>
                {ruleLabel(l.rule)}
                <small>
                  {l.file}:{l.line}{l.message ? ` · ${l.message}` : ''}
                </small>
              </p>
            ))}
            {renders.map((item) => {
              const kind = 'boardId' in item ? 'b' : 'elementId' in item ? 'e' : 'c';
              const id = 'boardId' in item ? item.boardId : 'elementId' in item ? item.elementId : item.componentId;
              return (
                <div key={`${kind}:${id}:${report.rev}:${item.portDrift?.fingerprint ?? ''}`}>
                  <CheckRuns id={id} file={state.project!.file} rev={report.rev} item={item} invalidate={message => invalidate({ report, message })}
                    openTarget={run => kind === 'b' ? onJumpBoard?.(id, run) : onSelectSystemItem?.(id, kind === 'e' ? 'element' : 'component')} />
                  {item.portDrift && !item.portDrift.accepted && item.portDrift.worstRegion && (
                    <p>Comparison fingerprint <CopySourceBtn text={item.portDrift.fingerprint} /></p>
                  )}
                </div>
              );
            })}
          </div>
        </Section>
      )}

      {advice > 0 && (
        <Section title="Suggestions" count={advice} open={suggestions} onToggle={() => setSuggestions(!suggestions)}>
          <div className="code-coverage-list">
            {violations.map((v, idx) => <CoverageCard key={`${v.file}:${v.target}:${idx}`} warn title={ruleLabel(v.rule)} path={`${v.file} → ${v.target}`} />)}
            {orphans.map((path) => <CoverageCard key={path} title={ruleLabel('orphan-module')} path={path} />)}
            {repeats.map((r) => (
              <CoverageCard key={r.source} warn title={ruleLabel('unregistered-repeat')} path={r.source}>
                <span>Used on {plural(r.usedBy.length, 'board')} · could be a System {r.suggestedKind}</span>
              </CoverageCard>
            ))}
            {unused.map((id) => {
              const info = usage?.items[id];
              return (
                <CoverageCard key={id} title={ruleLabel('unused-system-item')} path={info?.source ?? id}>
                  <span>{info?.missingSource ? 'Source file missing' : info?.kind === 'component' ? 'Component' : 'Element'}</span>
                  {info && onSelectSystemItem && <Chip onClick={() => onSelectSystemItem(id, info.kind)}>Open in System</Chip>}
                </CoverageCard>
              );
            })}
          </div>
          {conventions.length > 0 && <div className="code-report">
            {conventions.map((l, i) => <p key={i}>{ruleLabel(l.rule)}<small>{l.file}:{l.line} · {l.message}</small></p>)}
          </div>}
        </Section>
      )}
    </>
  );
}
