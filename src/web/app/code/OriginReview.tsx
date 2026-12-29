import { useCallback, useEffect, useRef, useState } from 'react';
import type { CodeMethods, ReviewChange } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { Button, Checkbox } from '../ui/controls.tsx';
import type { ProjectState } from './useProject.ts';

type Review = CodeMethods['code/origin']['result'];
const clip = (value: string, fallback: string) => value ? (value.length > 40 ? `${value.slice(0, 40)}…` : value) : fallback;

// Looking is read-only; only "Post comments" posts threads and only "Replace reference" moves the baseline. Neither touches app source.
export function OriginReview({ file, id, state, onClose }: { file: string; id: string; state: ProjectState; onClose: () => void }) {
  const [page, setPage] = useState<Review | null>(null);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [confirm, setConfirm] = useState(false);
  const review = useRef<string | undefined>(undefined);
  const loadSeq = useRef(0);

  const load = useCallback(async (offset: number) => {
    const seq = ++loadSeq.current;
    setError('');
    try {
      const next = await api('code/origin', { file, id, action: 'diff', offset });
      if (seq !== loadSeq.current) return;
      // Picks are indexes into one review; a different token means the draft moved under them.
      if (review.current && review.current !== next.review) {
        setPicked(new Set());
        setConfirm(false);
        setNote('The draft changed, so your picks were cleared.');
      }
      review.current = next.review;
      setPage(next);
    } catch (e) {
      if (seq === loadSeq.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, [file, id]);
  useEffect(() => { void load(0); }, [load]);

  const toggle = (change: ReviewChange, on: boolean) => setPicked(prev => {
    const next = new Set(prev);
    if (on) next.add(change.index); else next.delete(change.index);
    return next;
  });

  async function request() {
    if (busy || !page?.review || !picked.size) return;
    setBusy(true);
    setError('');
    try {
      const result = await api('code/origin', { file, id, action: 'request', changes: [...picked], review: page.review });
      setNote(`Posted ${result.created ?? 0}${result.skipped ? ` · ${result.skipped} already open` : ''}`);
      setPicked(new Set());
      await state.refreshThreads();
      await load(page.offset ?? 0);
    } catch (e) {
      await load(0);
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  async function replace() {
    if (!confirm) { setConfirm(true); return; }
    setBusy(true);
    try {
      if (await state.originAction(id, 'refresh')) onClose();
      else setError('Could not replace the reference. Check the project error and try again.');
    } finally {
      setBusy(false);
    }
  }

  const offset = page?.offset ?? 0, total = page?.total ?? 0, changes = page?.changes ?? [];
  const close = () => { if (!busy) onClose(); };
  return (
    <Dialog label="Review draft changes" size="sm" onClose={close}>
      <DialogHead title="Review draft changes" onClose={close} />
      <DialogBody>
        {page?.origin && <p className="code-review-hint">{page.origin.file} · Reference rev {page.origin.rev}</p>}
        {page?.warnings?.map(warning => <p className="code-review-hint" key={warning}>{warning}</p>)}
        {page && !total && !page.warnings?.length && <p className="code-review-hint">No changes since the reference.</p>}
        {changes.length > 0 && <div className="code-review-list">
          {changes.map(change => (
            <Checkbox
              key={change.index}
              label={`${change.name} · ${change.prop}: ${clip(change.from, 'unset')} → ${clip(change.to, 'removed')}`}
              hint={change.requested ? 'open' : undefined}
              checked={picked.has(change.index)}
              disabled={busy || change.requested}
              onChange={on => toggle(change, on)}
            />
          ))}
        </div>}
        {total > changes.length && <div className="code-review-pager">
          <span>{offset + 1}–{offset + changes.length} of {total}</span>
          <Button disabled={busy || offset === 0} onClick={() => void load(Math.max(0, offset - 25))}>Previous</Button>
          <Button disabled={busy || page?.nextOffset === undefined} onClick={() => void load(page!.nextOffset!)}>Next</Button>
        </div>}
      </DialogBody>
      <DialogFoot error={error} meta={confirm ? 'Use current draft as reference?' : note || `${picked.size} selected`}>
        <Button variant="ghost" disabled={busy || !page} onClick={() => void replace()}>{confirm ? 'Confirm replace' : 'Replace reference'}</Button>
        <Button variant="primary" disabled={busy || !picked.size} aria-busy={busy} onClick={() => void request()}>{picked.size === 1 ? 'Post comment' : 'Post comments'}</Button>
      </DialogFoot>
    </Dialog>
  );
}
