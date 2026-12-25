import { useEffect, useRef, useState } from 'react';
import type { Steps } from '../../../shared/code.ts';

type Item = { id: string; states?: Record<string, Steps> };
type Send = (id: string, type: string, detail?: object) => void;

// The state each board or System card was last asked to show. A frame that loads again is sent it again.
export function useShown(send: Send, boards: Item[], system: Item[], systemOpen: boolean) {
  const sent = useRef(new Map<string, { type: string; detail?: object }>());
  const [shown, setShown] = useState<Record<string, string>>({});
  const name = (id: string, value: string) => setShown((v) => ((v[id] ?? '') === value ? v : { ...v, [id]: value }));
  useEffect(() => {
    if (systemOpen) return;
    for (const { id } of system) { sent.current.delete(id); name(id, ''); }
  }, [systemOpen]);
  function preview(id: string, type: string, detail?: { state?: string; steps?: Steps }) {
    if (type === 'state' || type === 'steps') {
      sent.current.set(id, { type, detail });
      const states = [...boards, ...system].find((item) => item.id === id)?.states ?? {};
      name(id, type === 'steps' ? Object.keys(states).find((key) => states[key] === detail?.steps) ?? '' : detail?.state === 'rest' ? '' : detail?.state ?? '');
    } else if (type === 'replay' && sent.current.get(id)?.type === 'steps') {
      sent.current.delete(id);
      name(id, '');
    }
    send(id, type, detail);
  }
  // A declared state is replayed; any other name is a forced one, such as hover.
  function show(item: Item, state: string) {
    const steps = item.states?.[state];
    if (steps) preview(item.id, 'steps', { steps });
    else if (state) preview(item.id, 'state', { state, scope: 'stage' } as { state: string });
    else preview(item.id, 'replay');
  }
  function resend(id: string) {
    const last = sent.current.get(id);
    if (last) send(id, last.type, last.detail);
  }
  return { shown, preview, show, resend };
}
