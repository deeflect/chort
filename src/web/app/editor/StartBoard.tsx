import { useState, type KeyboardEvent } from 'react';
import { Plus } from 'lucide-react';
import { PRESETS, type Preset } from '../../inspect/presets.ts';
import { Button, PlainButton } from '../ui/controls.tsx';

export type StartKind = 'desktop' | 'phone' | 'tablet';
export type StartChoice = { kind: StartKind; label: string; preset: Preset };

const pick = (group: string, name: string) => PRESETS.find(item => item.group === group)!.presets.find(preset => preset.name === name)!;
// The three first-board sizes, read from the frame tool's presets so the two never drift.
export const START_CHOICES: StartChoice[] = [
  { kind: 'desktop', label: 'Desktop', preset: pick('Desktop', 'Desktop') },
  { kind: 'phone', label: 'Phone', preset: pick('Phone', 'iPhone 16') },
  { kind: 'tablet', label: 'Tablet', preset: pick('Tablet', 'iPad Pro 11"') },
];

// Empty draft: choose a size, then New board creates it (the caller enters Edit). Narrow canvases drop the drawings.
export function StartBoard({ defaultKind = 'desktop', busy, onCreate, onConnectAgent }: {
  defaultKind?: StartKind; busy?: boolean; onCreate: (preset: Preset, kind: StartKind) => void; onConnectAgent?: () => void;
}) {
  const [kind, setKind] = useState(defaultKind);
  const chosen = START_CHOICES.find(choice => choice.kind === kind)!;
  const create = () => { if (!busy) onCreate(chosen.preset, kind); };
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter') { event.preventDefault(); create(); return; }
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const at = (START_CHOICES.indexOf(chosen) + step + START_CHOICES.length) % START_CHOICES.length;
    setKind(START_CHOICES[at].kind);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[at]?.focus();
  };
  return <div className="start-slot">
    <div className="start">
      <div className="start-sizes" role="radiogroup" aria-label="Board size" onKeyDown={keys}>
        {START_CHOICES.map(({ kind: value, label, preset }) => <PlainButton key={value} role="radio" aria-checked={value === kind} tabIndex={value === kind ? 0 : -1}
          aria-label={`${label}, ${preset.width} by ${preset.height}`} className="start-size interactive" data-kind={value}
          disabled={busy} onClick={() => setKind(value)} onDoubleClick={create}>
          <span className="start-device-slot" aria-hidden>
            <span className="start-device" />
          </span>
          <span className="start-size-label">{label}</span>
          <span className="mono start-size-dims">{preset.width} × {preset.height}</span>
        </PlainButton>)}
      </div>
      <div className="start-actions">
        <Button variant="primary" icon={Plus} disabled={busy} aria-busy={busy} onClick={create}>New board</Button>
        {onConnectAgent && <Button variant="ghost" className="start-connect" disabled={busy} onClick={onConnectAgent}>Connect an agent</Button>}
      </div>
    </div>
  </div>;
}
