import { useState } from 'react';
import { hexColor, type Background, type Prefs } from '../../editor/logic.ts';
import { setPrefs, usePrefs } from '../../editor/state.ts';
import { Segmented, Swatch, Switch } from '../controls.tsx';
import { NudgeFields } from '../Settings.tsx';
import { Group, Line } from './parts.tsx';

const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
type Flag = 'pixelGrid' | 'comments' | 'snap' | 'deep' | 'rulers' | 'guides' | 'layoutGrids';

function Toggle({ prefs, flag, name, description }: { prefs: Prefs; flag: Flag; name: string; description: string }) {
  return <Line name={name} description={description}><Switch label={name} checked={prefs[flag]} onChange={next => setPrefs({ [flag]: next })} /></Line>;
}

// Validated hex: a valid value applies as typed; an invalid one rings red and reverts on blur.
function HexField({ value }: { value: string }) {
  const [text, setText] = useState(value);
  const valid = hexColor(text);
  return <label className="field field-row set-hex">
    <Swatch background={valid ?? value} />
    <input className="mono" aria-label="New board colour" spellCheck={false} value={text} aria-invalid={!valid || undefined}
      onChange={event => { setText(event.target.value); const next = hexColor(event.target.value); if (next) setPrefs({ boardColor: next }); }}
      onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
      onBlur={() => setText(valid ?? value)} />
  </label>;
}

export function Canvas() {
  const prefs = usePrefs();
  return <>
    <Group title="Appearance">
      <Line name="Background" description="Pattern behind the boards">
        <Segmented row className="set-segmented" label="Background" value={prefs.background} onChange={(background: Background) => setPrefs({ background })}
          options={[{ value: 'dots', label: 'Dots' }, { value: 'grid', label: 'Grid' }, { value: 'none', label: 'None' }]} />
      </Line>
      <Line name="New board colour" description="Fill of a board you draw"><HexField value={prefs.boardColor} /></Line>
      <Toggle prefs={prefs} flag="pixelGrid" name="Pixel grid" description="Shows pixel lines when you zoom in close" />
      <Toggle prefs={prefs} flag="comments" name="Show comments" description="Comment pins on the canvas" />
      <Toggle prefs={prefs} flag="rulers" name="Rulers" description="Drag from one to add a guide" />
      <Toggle prefs={prefs} flag="guides" name="Guides" description="Lines dragged from the rulers" />
      <Toggle prefs={prefs} flag="layoutGrids" name="Layout grids" description="Columns and rows set on a board" />
    </Group>
    <Group title="Editing">
      <Toggle prefs={prefs} flag="snap" name="Snap to pixel" description="Keeps positions and sizes on whole pixels" />
      <Toggle prefs={prefs} flag="deep" name="Deep select" description="A click picks the innermost layer" />
      <Line name="Scroll wheel" description={`Hold ${MAC ? '⌘' : 'Ctrl'} for the other one`}>
        <Segmented row className="set-segmented" label="Scroll wheel" value={prefs.wheel} onChange={wheel => setPrefs({ wheel })}
          options={[{ value: 'pan', label: 'Pan' }, { value: 'zoom', label: 'Zoom' }]} />
      </Line>
      <Line name="Nudge" description="Arrow key step, and with Shift"><NudgeFields /></Line>
    </Group>
  </>;
}
