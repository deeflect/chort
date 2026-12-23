import { useEffect, useRef, useState } from 'react';
import type { EditScope, ImpactBaseline, ImpactReport } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';

// Scope follows the picked element's file; the baseline and its last comparison outlive the pick.
export function useImpact(file: string, pickSource: string | undefined, revision: number | undefined, fail: (e: unknown) => void) {
  const source = pickSource?.replace(/:\d+:\d+$/, '');
  const activeSource = useRef(source);
  activeSource.current = source;
  const runSeq = useRef(0);
  const [scope, setScope] = useState<EditScope | null>(null);
  const [baseline, setBaseline] = useState<ImpactBaseline | null>(null);
  const [report, setReport] = useState<(ImpactReport & { revision?: number; propRevision?: number; baseline: ImpactBaseline }) | null>(null);
  const [busy, setBusy] = useState<'' | 'baseline' | 'compare'>('');
  useEffect(() => {
    if (!source) return;
    let live = true;
    api('code/impact', { file, source }).then(
      (next) => {
        if (!live) return;
        setScope(next);
        setBaseline(next.baseline ?? null);
      },
      () => {
        if (live) setScope(null);
      },
    );
    return () => {
      live = false;
    };
  }, [file, source, revision]);
  async function run(target?: string) {
    if (busy) return;
    const seq = ++runSeq.current;
    const requested = target ?? baseline?.source;
    setBusy(target ? 'baseline' : 'compare');
    try {
      const result = await api('code/compare', target ? { file, source: target, baseline: true } : { file, source: baseline?.source });
      // Read the revision after the run so an edit made just before it does not mark the result stale.
      const at = result.report && (await api('code/status', { file })).revision;
      if (seq !== runSeq.current || (requested && activeSource.current !== requested)) return;
      setBaseline(result.baseline);
      setReport(result.report ? { ...result.report, revision: at, propRevision: revision, baseline: result.baseline } : null);
    } catch (e) {
      if (seq === runSeq.current) fail(e);
    } finally {
      if (seq === runSeq.current) setBusy('');
    }
  }
  const current = baseline?.source === source ? baseline : null;
  const comparison: ImpactReport | null = current && report?.baseline.source === current.source && report.baseline.at === current.at ? report : null;
  return {
    scope: source && scope?.source === source ? scope : null,
    baseline: current,
    report: comparison,
    stale: !!comparison && report?.revision !== revision && report?.propRevision !== revision,
    busy,
    capture: (target = source) => {
      if (target) void run(target);
    },
    compare: () => void run(),
  };
}
export type ImpactState = ReturnType<typeof useImpact>;
