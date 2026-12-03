import { useEffect, useState, type KeyboardEvent } from 'react';
import { Frame, Info as InfoIcon, Keyboard, Plug, SlidersHorizontal, X } from 'lucide-react';
import { useInfo } from '../Agents.tsx';
import { IconButton, Row } from '../controls.tsx';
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
  return <Dialog label="Settings" className="shortcuts set-window" onClose={onClose}>
    <nav className="set-nav" aria-label="Settings" onKeyDown={key}>
      <h2 className="set-nav-title">Settings</h2>
      {PANES.map(item => <Row key={item.id} icon={item.icon} label={item.label} selected={item.id === pane} onClick={() => setPane(item.id)} />)}
    </nav>
    <div className="set-pane">
      <div className="set-head">
        <h2 className="set-title">{current.label}</h2>
        <IconButton icon={X} label="Close" onClick={onClose} />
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
