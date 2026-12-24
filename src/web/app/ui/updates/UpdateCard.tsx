import { useReducer, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { Button } from '../controls.tsx';
import { leaveFade } from '../motion.ts';
import { CHANGELOG_URL, useUpdateState } from './state.ts';
import './UpdateCard.css';
import './UpdateSlot.css';

// Later hides this version until chort closes, across tabs; a newer download shows again. Settings keeps offering the restart.
let dismissedVersion: string | null = null;

// A downloaded update, in the corner of Home or of the canvas above Undo. It never takes focus.
export function UpdateCard() {
  const update = useUpdateState();
  const [, dismiss] = useReducer((count: number, version: string) => { dismissedVersion = version; return count + 1; }, 0);
  const [badPicture, setBadPicture] = useState<string | null>(null); // a picture that failed to decode: the card goes text-only
  if (update?.status !== 'ready' || update.version === dismissedVersion) return null;
  return <div ref={leaveFade} className="update-slot">
    <section className="update-card" aria-label="Update" onPointerDown={event => event.stopPropagation()}>
      {update.picture && update.picture !== badPicture && <img className="update-picture" src={update.picture} alt="" onError={() => setBadPicture(update.picture)} />}
      <div className="update-text" role="status">
        <span className="update-title">{update.version ? `chort ${update.version} is ready` : 'An update is ready'}</span>
        <a className="update-link interactive" href={CHANGELOG_URL} target="_blank" rel="noopener">
          <span>{update.headline || 'See what’s new'}</span><ChevronRight size={12} strokeWidth={2} aria-hidden />
        </a>
      </div>
      <div className="update-actions">
        <Button variant="ghost" onClick={() => dismiss(update.version)}>Later</Button>
        <Button variant="primary" onClick={() => void window.chortDesktop?.installUpdate()}>Restart to update</Button>
      </div>
    </section>
  </div>;
}
