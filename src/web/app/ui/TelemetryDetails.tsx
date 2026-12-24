import { useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { CHORT_REPO_URL } from '../../../shared/report.ts';
import { Button } from './controls.tsx';
import { Popover } from './Popover.tsx';
import './TelemetryDetails.css';

const TELEMETRY_CODE_URL = `${CHORT_REPO_URL}/blob/main/src/shared/telemetry.ts`;

const SHARED_ITEMS = [
  'Features and agent tools you use',
  'Crash & error counts (categories only)',
  'App version, OS, and CPU arch',
  'A random install ID',
];

const NEVER_ITEMS = [
  'Your files and designs',
  'Prompts, text, or error messages',
  'File and folder paths',
  'Your name or email',
];

export function TelemetryDetailsButton() {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return <>
    <Button
      variant="ghost"
      className="tel-trigger"
      aria-expanded={!!anchor}
      aria-haspopup="dialog"
      onClick={event => setAnchor(anchor ? null : event.currentTarget.getBoundingClientRect())}
    >
      What’s shared
      <ChevronDown size={12} strokeWidth={1.5} aria-hidden />
    </Button>
    {anchor && <Popover anchor={anchor} label="What telemetry shares" className="tel-pop" initialFocus="a" onClose={() => setAnchor(null)}>
      <div className="tel-cols">
        <div className="tel-col">
          <span className="tel-col-title">Shared anonymously</span>
          <div className="tel-list">
            {SHARED_ITEMS.map(item => <div className="tel-row" key={item}>
              <Check size={14} strokeWidth={1.5} className="tel-row-icon" aria-hidden />
              <span>{item}</span>
            </div>)}
          </div>
        </div>
        <div className="tel-col">
          <span className="tel-col-title">Never sent</span>
          <div className="tel-list">
            {NEVER_ITEMS.map(item => <div className="tel-row" key={item}>
              <X size={14} strokeWidth={1.5} className="tel-row-icon" aria-hidden />
              <span>{item}</span>
            </div>)}
          </div>
        </div>
      </div>
      <div className="tel-foot">
        <span className="tel-foot-note">Off means nothing is sent. IP addresses are never stored.</span>
        <a className="tel-foot-link interactive" href={TELEMETRY_CODE_URL} target="_blank" rel="noopener" onClick={() => setAnchor(null)}>Read the code</a>
      </div>
    </Popover>}
  </>;
}
