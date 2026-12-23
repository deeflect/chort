import { useEffect, useState, type KeyboardEvent } from 'react';
import { Frame, Info as InfoIcon, Keyboard, Plug, SlidersHorizontal, X } from 'lucide-react';
import { useInfo } from '../Agents.tsx';
import { IconButton, Row } from '../controls.tsx';
import { useRail } from '../useRail.ts';
import { Tooltip } from '../Tooltip.tsx';
import { Dialog } from '../Dialog.tsx';
import { About } from './About.tsx';
import { Agents } from './Agents.tsx';
import { Canvas } from './Canvas.tsx';
import { General } from './General.tsx';
import { Shortcuts } from './Shortcuts.tsx';
import './settings.css';

const PANES = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'canvas', label: 'Canvas', icon: Frame },
  { id: 'agents', label: 'Agents', icon: Plug },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
  { id: 'about', label: 'About', icon: InfoIcon },
] as const;
export type Pane = typeof PANES[number]['id'];

// Settings window: nav on the left (arrow keys move through it), the chosen pane on the right. Opens on General unless the opener names a pane.
export function SettingsWindow({ request, onClose }: { request: { pane: Pane }; onClose: () => void }) {
  const info = useInfo();
  const compact = useRail('(max-width: 599px)');
  const [pane, setPane] = useState<Pane>(request.pane);
  useEffect(() => setPane(request.pane), [request]);
  const current = PANES.find(item => item.id === pane)!;
  const key = (event: KeyboardEvent<HTMLElement>) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = (PANES.findIndex(item => item.id === pane) + step + PANES.length) % PANES.length;
    setPane(PANES[at].id);
    event.currentTarget.querySelectorAll<HTMLElement>('.row')[at]?.focus();
  };
  return <Dialog label="Settings" size="lg" className="set-window" onClose={onClose}>
    <nav className="set-nav" aria-label="Settings" onKeyDown={key}>
      {!compact && <h2 className="set-nav-title">Settings</h2>}
      {PANES.map(item => {
        const row = <Row key={item.id} compact={compact} icon={item.icon} label={item.label} selected={item.id === pane} onClick={() => setPane(item.id)} />;
        return compact ? <Tooltip key={item.id} label={item.label}><span>{row}</span></Tooltip> : row;
      })}
    </nav>
    <div className="set-pane">
      <div className="set-head">
        <h2 className="set-title">{current.label}</h2>
        <IconButton icon={X} size={14} label="Close" onClick={onClose} />
      </div>
      <div className={`set-body is-${pane}`}>
        {pane === 'general' && info && <General info={info} />}
        {pane === 'canvas' && <Canvas />}
        {pane === 'agents' && info && <Agents info={info} onClose={onClose} />}
        {pane === 'shortcuts' && <Shortcuts onClose={onClose} />}
        {pane === 'about' && <About version={info?.version} />}
      </div>
    </div>
  </Dialog>;
}
