import { useEffect, useRef, useState } from 'react';
import {
  ALargeSmall, AlignStartVertical, ArrowLeft, BetweenVerticalStart, Braces, Check, ChevronDown, ChevronLeft, ChevronRight, Contrast, FoldHorizontal,
  ImageOff, LoaderCircle, MoveHorizontal, MoveVertical, Paintbrush, Play, RotateCw, Smartphone, Sparkles, Type, type LucideIcon,
} from 'lucide-react';
import type { DesignIssue } from '../../../shared/worker.ts';
import { IconButton, PlainButton } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { Section } from './right/styles/Section.tsx';
import { CHECK_GROUPS, RULE_LABEL, checkDetail, checkGroup, type CheckGroup } from './boardChecks.ts';

const STALE = 'Board changed since this check';
const RULE_ICON: Record<DesignIssue['rule'], LucideIcon> = {
  overflow: MoveHorizontal, 'artboard-fit': MoveVertical, 'tiny-text': ALargeSmall, contrast: Contrast, lanes: AlignStartVertical, 'off-token': Braces,
  spread: BetweenVerticalStart, 'missing-font': Type, 'missing-media': ImageOff, restyle: Paintbrush, crowding: FoldHorizontal, 'shader-budget': Sparkles,
};
const TONE: Record<CheckGroup, string> = { Rendering: 'danger', 'Style suggestions': 'warn', Unchecked: 'quiet' };
const SHORT: Record<CheckGroup, string> = { Rendering: 'Rendering', 'Style suggestions': 'Style', Unchecked: 'Unchecked' };

export type FindingLabels = {
  name: (nodeId: string) => string | undefined; // the layer's current name; undefined once it is deleted
  width?: number; // the board's own width, for findings made at it; set only when the run also checked another width
};

// Icon, issue type and the width it was found at: the part of a finding the list row and the navigator share.
function Kind({ issue, width }: { issue: DesignIssue; width?: number }) {
  const Icon = RULE_ICON[issue.rule], at = issue.width ?? width;
  return <>
    <Icon size={14} strokeWidth={1.5} className="check-icon" aria-hidden />
    <span className="check-rule">{RULE_LABEL[issue.rule]}</span>
    {at !== undefined && <span className="mono check-width" aria-label={`at ${at}px`}>{at}</span>}
  </>;
}

// Board selected: the check controls in the head, then the kept results. issues come ordered (orderIssues); undefined means not checked yet.
export function BoardCheckPanel({ mobile, busy, error, issues, stale, last, open, name, width, onMobileChange, onRun, onToggle, onInspect }: FindingLabels & {
  mobile: boolean; busy: boolean; error?: string; issues?: DesignIssue[]; stale: boolean; last: number | null; open: boolean;
  onMobileChange: (next: boolean) => void; onRun: () => void; onToggle: () => void; onInspect: (index: number) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  // Back from a finding: its row is in view again.
  useEffect(() => { if (open) list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: 'nearest' }); }, [open, last]);
  const label = issues ? 'Check again' : 'Check';
  const rows = (issues ?? []).map((issue, index) => ({ issue, index, group: checkGroup(issue) }));
  const groups = CHECK_GROUPS.map(group => ({ group, rows: rows.filter(row => row.group === group) })).filter(item => item.rows.length);
  return <Section title="Check" actions={<div className="check-controls">
    <Tooltip label="Also check at 390px"><PlainButton role="checkbox" aria-checked={mobile} aria-label="Also check at 390px" className="check-phone interactive"
      disabled={busy} onClick={() => onMobileChange(!mobile)}>
      <Smartphone size={12} strokeWidth={1.5} aria-hidden /><span className="mono">390</span>
    </PlainButton></Tooltip>
    <Tooltip label={busy ? 'Checking…' : stale ? `${STALE}. Check again` : label}>
      <IconButton icon={busy ? LoaderCircle : issues ? RotateCw : Play} label={label} className={busy ? 'is-checking' : stale ? 'is-due' : ''}
        aria-busy={busy} disabled={busy} onClick={onRun} />
    </Tooltip>
  </div>}>
    {error && <span className="check-note" data-tone="danger" role="alert">{error}</span>}
    {issues?.length === 0 && <span className="check-note" role="status">{!stale && <Check size={12} strokeWidth={2} aria-hidden />}{stale ? STALE : 'No issues found'}</span>}
    {!!groups.length && <div className={`board-results${stale ? ' is-stale' : ''}`}>
      <PlainButton className="check-tally" aria-expanded={open} aria-label={`Results, ${rows.length}`} onClick={onToggle}>
        {groups.map(({ group, rows }) => <span key={group} className="check-tally-item" data-tone={TONE[group]}>
          <span className="check-dot" aria-hidden />{SHORT[group]}<span className="mono">{rows.length}</span>
        </span>)}
        <span className="check-tally-end">{stale && <span className="mono" role="status" title={STALE}>Changed</span>}</span>
        <ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden />
      </PlainButton>
      {open && <div ref={list} className="board-results-list">
        {groups.map(({ group, rows }) => <div key={group} className="check-group" role="group" aria-label={group}>
          {rows.map(({ issue, index }) => <PlainButton key={index} className="board-finding interactive" data-rule={issue.rule} data-tone={TONE[group]} data-width={issue.width}
            title={checkDetail(issue)} disabled={name(issue.nodeId) === undefined} aria-current={index === last ? 'true' : undefined} onClick={() => onInspect(index)}>
            <span className="board-finding-name">{name(issue.nodeId) ?? 'Deleted layer'}</span>
            <Kind issue={issue} width={width} />
          </PlainButton>)}
        </div>)}
      </div>}
    </div>}
  </Section>;
}

// A finding is being inspected (its layer is selected, named by the inspector header above): one row with the way back, the issue type
// (opens the full diagnostic) and the steps through the results.
export function FindingNavigator({ issues, current, stale, width, onStep, onBack }: Pick<FindingLabels, 'width'> & {
  issues: DesignIssue[]; current: number; stale: boolean; onStep: (step: -1 | 1) => void; onBack: () => void;
}) {
  const [detail, setDetail] = useState(false);
  const issue = issues[current], fixed = issues.length < 2;
  if (!issue) return null;
  return <section className={`ins-section board-nav-section${stale ? ' is-stale' : ''}`} aria-label="Board checks">
    <div className="ins-head board-nav" role="group" aria-label="Findings">
      <Tooltip label="Back to results" keys="Esc"><IconButton icon={ArrowLeft} label="Back to results" className="board-nav-back" onClick={onBack} /></Tooltip>
      <Tooltip label={stale ? STALE : detail ? 'Hide details' : 'Show details'}>
        <PlainButton className="board-nav-kind interactive" data-rule={issue.rule} data-tone={TONE[checkGroup(issue)]} aria-expanded={detail} onClick={() => setDetail(!detail)}>
          <Kind issue={issue} width={width} />
          <ChevronDown size={12} strokeWidth={2} className="ins-chevron" aria-hidden />
        </PlainButton>
      </Tooltip>
      <span className="mono board-nav-count" aria-label={`${current + 1} of ${issues.length}`}>{current + 1}/{issues.length}</span>
      <Tooltip label="Previous finding"><IconButton icon={ChevronLeft} label="Previous finding" disabled={fixed} onClick={() => onStep(-1)} /></Tooltip>
      <Tooltip label="Next finding"><IconButton icon={ChevronRight} label="Next finding" disabled={fixed} onClick={() => onStep(1)} /></Tooltip>
    </div>
    {stale && <span className="sr-only" role="status">{STALE}</span>}
    {detail && <div className="ins-body"><p className="board-nav-message">{checkDetail(issue)}</p></div>}
  </section>;
}
