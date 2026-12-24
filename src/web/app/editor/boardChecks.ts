import type { DesignIssue } from '../../../shared/worker.ts';

export const CHECK_GROUPS = ['Rendering', 'Style suggestions', 'Unchecked'] as const;
export type CheckGroup = typeof CHECK_GROUPS[number];

export const checkGroup = (issue: DesignIssue): CheckGroup => issue.status === 'unchecked' ? 'Unchecked'
  : ['lanes', 'off-token', 'spread', 'restyle', 'shader-budget'].includes(issue.rule) ? 'Style suggestions' : 'Rendering';

// The issue type as a finding row names it.
export const RULE_LABEL: Record<DesignIssue['rule'], string> = {
  overflow: 'Overflow', 'artboard-fit': 'Fit', 'tiny-text': 'Small text', contrast: 'Contrast', lanes: 'Lanes', 'off-token': 'Token',
  spread: 'Spacing', 'missing-font': 'Font', 'missing-media': 'Media', restyle: 'Restyle', crowding: 'Crowding', 'shader-budget': 'Shader',
};
// The full diagnostic, shown on demand. The width has its own chip, so the worker's "[390px] " prefix is dropped.
export const checkDetail = (issue: DesignIssue) => issue.message.replace(/^\[\d+px\] /, '');

// Findings in the order the list shows them, so an index means the same row in the list and in the navigator.
export const orderIssues = (issues: DesignIssue[]) => CHECK_GROUPS.flatMap(group => issues.filter(issue => checkGroup(issue) === group));

// Results are kept per board and check width; rev is the document revision they were made at.
export type CheckRun = { board: string; mobile: boolean; width?: number; rev: number; issues: DesignIssue[]; current: number | null; last: number | null; open: boolean };
export const checkKey = (file: string, board: string) => `${file}:${board}`;
export const isStale = (run: CheckRun, rev: number) => run.rev !== rev;
// The next finding whose layer is still there: a changed board keeps its results, and a fix may have deleted the layer.
export function stepIssue(run: CheckRun, step: -1 | 1, exists: (nodeId: string) => boolean): number {
  const from = run.current ?? run.last ?? 0, n = run.issues.length;
  for (let i = 1; i <= n; i++) { const at = (from + step * i + n * i) % n; if (exists(run.issues[at].nodeId)) return at; }
  return from;
}
