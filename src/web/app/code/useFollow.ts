import { useEffect, type Dispatch, type SetStateAction } from 'react';
import { api } from '../../client/api.ts';
import { draftKey, type Draft, type Pick } from './model.ts';

// The picked element and an open comment follow their element when its line moves.
export function useFollow({ file, running, revision, off, pick, draft, setPick, setDraft, tell }: {
  file: string; running: boolean; revision: unknown; off: boolean; pick: Pick | null; draft: Draft | null;
  setPick: Dispatch<SetStateAction<Pick | null>>; setDraft: Dispatch<SetStateAction<Draft | null>>; tell: (from: string, to: string) => void;
}) {
  const following = off ? '' : JSON.stringify([pick, draft?.kind === 'comment' ? draft.pick : null].flatMap(p => p ? [{ source: p.source, hash: p.hash }] : []));
  useEffect(() => {
    const nodes = following ? JSON.parse(following) as { source: string; hash?: string }[] : [];
    if (!nodes.length || !running) return;
    let current = true;
    api('code/anchors', { file, nodes }).then(moved => {
      if (!current) return;
      nodes.forEach((from, i) => {
        const to = moved[i];
        if (!to || to.hash === from.hash) return;
        if (to.source !== from.source) {
          const apply = (p: Pick): Pick => p.source === from.source ? { ...p, ...to } : p;
          setPick(p => p && apply(p));
          setDraft(d => d?.kind === 'comment' && d.pick.source === from.source ? { ...d, key: draftKey(d), pick: apply(d.pick) } : d);
        }
        tell(from.source, to.source);
      });
    }, () => {}); // the board still matches by line
    return () => { current = false; };
  }, [following, revision, running, file]);
}
