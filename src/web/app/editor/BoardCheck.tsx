import { useSyncExternalStore } from 'react';
import { api } from '../../client/api.ts';
import { BoardCheckPanel, FindingNavigator } from './BoardCheckPanel.tsx';
import { checkKey, isStale, orderIssues, stepIssue, type CheckRun } from './boardChecks.ts';
import { reveal, select, useEditor } from './state.ts';

// Check results live here, per file and board, so they outlast the inspector and the Review panel that show them.
// busy is the token of the run in flight (0 when idle): a reply for an older run, or after the 390px box changed, is dropped.
type Entry = { file: string; board: string; mobile: boolean; busy: number; error: string; run: CheckRun | null };
const entries = new Map<string, Entry>(), listeners = new Set<() => void>();
let seq = 0, inspected: string | null = null;
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
// Stored on first read so the snapshot stays the same object until it changes.
function entry(file: string, board: string): Entry {
  const key = checkKey(file, board), found = entries.get(key);
  if (found) return found;
  const fresh: Entry = { file, board, mobile: false, busy: 0, error: '', run: null };
  entries.set(key, fresh);
  return fresh;
}
function update(file: string, board: string, patch: Partial<Entry>) {
  entries.set(checkKey(file, board), { ...entry(file, board), ...patch });
  for (const listener of listeners) listener();
}
const useEntry = (file: string, board: string) => useSyncExternalStore(subscribe, () => entry(file, board));
function setRun({ file, board }: Entry, patch: Partial<CheckRun>) {
  const { run } = entry(file, board);
  if (run) update(file, board, { run: { ...run, ...patch } });
}

async function check(file: string, board: string, rev: number, width?: number) {
  const { mobile } = entry(file, board), token = ++seq;
  update(file, board, { busy: token, error: '', run: null });
  try {
    const { issues } = await api('nodes.check', { file, nodeId: board, mobile });
    if (entry(file, board).busy === token) update(file, board, { busy: 0, run: { board, mobile, rev, width, issues: orderIssues(issues), current: null, last: null, open: true } });
  } catch (error) {
    if (entry(file, board).busy === token) update(file, board, { busy: 0, error: (error as Error).message });
  }
}

function inspect(at: Entry, index: number) {
  const previous = inspected && entries.get(inspected);
  if (previous && previous !== at) setRun(previous, { current: null });
  inspected = checkKey(at.file, at.board);
  setRun(at, { current: index, last: index });
  const id = entry(at.file, at.board).run?.issues[index]?.nodeId;
  if (!id) return;
  select([id]);
  reveal(id);
}

function back(at: Entry) {
  setRun(at, { current: null, open: true });
  select([at.board]);
  reveal(at.board);
}

// The inspected finding, when its layer is the given node.
function finding(file: string, nodeId: string) {
  const at = inspected ? entries.get(inspected) : undefined;
  const run = at?.file === file ? at.run : null;
  return at && run && run.current != null && run.issues[run.current]?.nodeId === nodeId ? at : null;
}

// Escape on an inspected finding's layer: back to the board and its results. True when handled.
export function leaveFinding(file: string, selection: string[]): boolean {
  const at = selection.length === 1 ? finding(file, selection[0]) : null;
  if (at) back(at);
  return !!at;
}

export function BoardCheck({ file, nodeId, rev }: { file: string; nodeId: string; rev: number }) {
  const at = useEntry(file, nodeId), { run } = at;
  const { doc } = useEditor();
  const width = at.mobile && doc?.nodes[nodeId]?.styles.find(([name]) => name === 'width')?.[1];
  const own = width && width.endsWith('px') ? Number(width.slice(0, -2)) : undefined;
  return <BoardCheckPanel name={id => doc?.nodes[id]?.name} width={run?.width} mobile={at.mobile} busy={!!at.busy} error={at.error || undefined} issues={run?.issues} stale={!!run && isStale(run, rev)}
    last={run?.last ?? null} open={run?.open ?? true}
    onMobileChange={mobile => update(file, nodeId, { mobile, busy: 0, error: '', run: null })}
    onRun={() => void check(file, nodeId, rev, own ? Math.round(own) : undefined)} onToggle={() => setRun(at, { open: !run?.open })} onInspect={index => inspect(at, index)} />;
}

// In the inspector of the layer a finding points at: its place in the results and the way back.
export function BoardFinding({ file, nodeId, rev }: { file: string; nodeId: string; rev: number }) {
  const { doc } = useEditor();
  const at = useSyncExternalStore(subscribe, () => finding(file, nodeId)), run = at?.run;
  if (!at || !run || run.current == null) return null;
  return <FindingNavigator width={run.width} issues={run.issues} current={run.current} stale={isStale(run, rev)}
    onStep={step => inspect(at, stepIssue(run, step, id => !!doc?.nodes[id]))} onBack={() => back(at)} />;
}
