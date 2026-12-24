import { Clapperboard, CodeXml, Lightbulb, type LucideIcon } from 'lucide-react';
import release from '../../../../shared/release.json' with { type: 'json' };
import { Button } from '../controls.tsx';
import { Dialog, DialogFoot } from '../Dialog.tsx';
import { ReleaseArt } from './ReleaseArt.tsx';
import { CHANGELOG_URL } from './state.ts';
import './WhatsNew.css';

// The icon names release.json may use; tests/desktop-updates.test.mjs checks release.json against them.
const HIGHLIGHT_ICONS: Record<string, LucideIcon> = { light: Lightbulb, code: CodeXml, video: Clapperboard };

export function WhatsNew({ onClose }: { onClose: () => void }) {
  return <Dialog label={`What’s new in chort ${release.version}`} size="md" className="whats-new" onClose={onClose}>
    <div className="whats-new-body">
      <ReleaseArt />
      <div className="whats-new-notes">
        <h2 className="whats-new-title">{release.headline}</h2>
        <ul className="whats-new-list">
          {release.highlights.map(({ icon, title, text }) => {
            const Icon = HIGHLIGHT_ICONS[icon];
            return <li key={title} className="whats-new-item">
              {Icon && <Icon size={14} strokeWidth={1.5} aria-hidden />}
              <span className="whats-new-name">{title}</span>
              <span>{text}</span>
            </li>;
          })}
        </ul>
      </div>
    </div>
    <DialogFoot meta={`chort ${release.version}`}>
      <Button variant="ghost" onClick={() => window.open(CHANGELOG_URL, '_blank', 'noopener')}>Full changelog</Button>
      <Button variant="primary" onClick={onClose}>Done</Button>
    </DialogFoot>
  </Dialog>;
}
