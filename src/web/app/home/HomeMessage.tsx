import { useSyncExternalStore } from 'react';
import { useClient } from '../store.ts';
import { Button } from '../ui/controls.tsx';
import { leaveFade } from '../ui/motion.ts';
import './HomeMessage.css';

type Message = { text: string; action?: { label: string; run: () => void } };
let message: Message | null = null;
let timer: ReturnType<typeof setTimeout>;
const listeners = new Set<() => void>();
const set = (next: Message | null) => { message = next; listeners.forEach(listener => listener()); };
// What a file action just did, for 6 s, like Code's resolved comment.
export function say(text: string, action?: Message['action']) {
  clearTimeout(timer);
  timer = setTimeout(() => set(null), 6000);
  set({ text, action });
}

export function HomeMessage() {
  const shown = useSyncExternalStore(listener => { listeners.add(listener); return () => listeners.delete(listener); }, () => message);
  const { error, connected, saveErrors } = useClient();
  const covered = !!error || !connected || saveErrors.size > 0; // an error notice takes the same place
  return <div className="home-message-slot" role="status">
    {shown && !covered && <div ref={leaveFade} className="home-message">
      <span className="home-message-text" title={shown.text}>{shown.text}</span>
      {shown.action && <Button className="home-message-action" onClick={() => { set(null); shown.action!.run(); }}>{shown.action.label}</Button>}
    </div>}
  </div>;
}
