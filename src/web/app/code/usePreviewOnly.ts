import { useEffect, useState } from 'react';
import { client } from '../store.ts';

// Open projects whose trust prompt was closed. Renaming one reopens its editor under the new path, so the choice moves with it.
// This only hides the prompt: the project stays untrusted until the owner grants it.
const closed = new Set<string>();
client.socket.onMessage((message) => {
  if (message.type === 'fileMoved' && message.to && closed.delete(message.from)) closed.add(message.to);
});

export function usePreviewOnly(file: string) {
  const [previewOnly, setPreviewOnly] = useState(() => closed.has(file));
  useEffect(() => {
    if (!previewOnly) return;
    closed.add(file);
    return () => { closed.delete(file); };
  }, [file, previewOnly]);
  return [previewOnly, setPreviewOnly] as const;
}
