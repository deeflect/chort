import { useState } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Copy, FlipHorizontal2, Frame, Italic, Monitor, MousePointer2, Smartphone, Square, Strikethrough, Type, Underline } from 'lucide-react';
import { Checkbox, Segmented, Slider, Swatch, Switch, Tabs, ToggleGroup } from '../controls.tsx';
import { WorkspaceMode } from '../WorkspaceMode.tsx';
import { Cell, Group, noop, States, STATES, useWhole } from './parts.tsx';

function SwitchSample() {
  const [on, setOn] = useState(true);
  return <Switch label="Snap" checked={on} onChange={setOn} />;
}

function SliderSample() {
  const [value, setValue] = useState(40);
  return <div className="gallery-row-field gallery-slider"><Slider label="Opacity" value={value} min={0} max={100} onCommit={setValue} /><span className="mono">{value}%</span></div>;
}

function TabsSample() {
  const [tab, setTab] = useState('styles');
  return <div className="gallery-tabs"><Tabs fill label="Panel" value={tab} onChange={setTab}
    options={[{ value: 'styles', icon: Square, label: 'Styles' }, { value: 'comments', icon: Copy, label: 'Comments', count: 2 }, { value: 'notes', icon: Type, label: 'Notes' }]} /></div>;
}

function ToggleSample() {
  const [on, setOn] = useState({ italic: true, underline: false });
  return <ToggleGroup className="gallery-row-field" label="Text style" items={[
    { icon: Italic, label: 'Italic', pressed: on.italic, onClick: () => setOn({ ...on, italic: !on.italic }) },
    { icon: Underline, label: 'Underline', pressed: on.underline, onClick: () => setOn({ ...on, underline: !on.underline }) },
  ]} />;
}

function SegmentSample() {
  const [segment, setSegment] = useState('frame');
  return <Segmented fill size="small" value={segment} label="Mode" onChange={setSegment} options={[{ value: 'frame', label: 'Frame' }, { value: 'text', label: 'Text' }]} />;
}

// Toggle group samples: italic and strikethrough set to `pressed`, underline off.
const toggles = (pressed?: boolean | 'mixed', disabled?: boolean) => [
  { icon: Italic, label: 'Italic', pressed: false, disabled, onClick: noop },
  { icon: Underline, label: 'Underline', pressed, disabled, onClick: noop },
  { icon: Strikethrough, label: 'Strikethrough', pressed: false, disabled, onClick: noop },
];

export const SegmentedControls = () => <Group title="Segmented">
  <States render={() => <Segmented value="frame" label="Tool" onChange={noop}
    options={[{ value: 'move', icon: MousePointer2, label: 'Move' }, { value: 'frame', icon: Frame, label: 'Frame', count: 3 }, { value: 'text', icon: Type, label: 'Text' }]} />} />
  <Cell label="fill, small"><SegmentSample /></Cell>
  <Cell label="small, icon and label"><Segmented size="small" iconLabels label="Width" value="390" onChange={noop} options={[{ value: '390', icon: Smartphone, label: '390' }, { value: '1440', icon: Monitor, label: '1440' }]} /></Cell>
</Group>;

export const Checkboxes = () => <Group title="Checkbox">
  <States disabled render={({ disabled }) => <Checkbox label="Clip content" checked={false} disabled={disabled} onChange={noop} />} />
  <Cell label="checked"><Checkbox label="Clip content" checked onChange={noop} /></Cell>
  <Cell label="hint, changed"><Checkbox label="Ligatures" hint="liga" dot checked onChange={noop} /></Cell>
</Group>;

export const Sliders = () => <Group title="Slider">
  <States disabled render={props => <div className="gallery-row-field"><Slider label="Opacity" value={40} min={0} max={100} disabled={props.disabled} onCommit={noop} /></div>} />
  <Cell label="live"><SliderSample /></Cell>
</Group>;

export const Switches = () => <Group title="Switch">
  <States disabled render={props => <Switch label="Snap" checked={false} disabled={props.disabled} onChange={noop} />} />
  <States disabled render={props => <Switch label="Snap" checked disabled={props.disabled} onChange={noop} />} />
  <Cell label="live"><SwitchSample /></Cell>
</Group>;

export const Swatches = () => <Group title="Swatch">
  <Cell label="empty"><Swatch /></Cell>
  <Cell label="solid"><Swatch background="var(--color-fg)" /></Cell>
  <Cell label="gradient"><Swatch background="linear-gradient(90deg, var(--color-mark), var(--color-bg))" /></Cell>
  <Cell label="image"><Swatch image /></Cell>
  <Cell label="mixed"><Swatch mixed /></Cell>
  <Cell label="large"><Swatch large background="var(--color-mark)" /></Cell>
</Group>;

export const TabStrips = () => <Group title="Tabs">
  <States render={() => <Tabs label="Panel" value="frame" onChange={noop}
    options={[{ value: 'move', icon: MousePointer2, label: 'Move' }, { value: 'frame', icon: Frame, label: 'Frame', count: 3 }, { value: 'text', icon: Type, label: 'Text' }]} />} />
  <Cell label="fill, arrows"><TabsSample /></Cell>
  {['', 'hover', 'pressed', 'focus'].map(state => <Cell key={state} force={state} label={`plain${state && `, ${state}`}`}>
    <Tabs plain label="Left panel" value="theme" onChange={noop} options={[{ value: 'layers', label: 'Layers' }, { value: 'theme', label: 'Theme' }]} />
  </Cell>)}
</Group>;

export const SegmentedRows = () => <Group title="Segmented, row">
  <States render={() => <Segmented row className="gallery-row-field" label="Text align" value="left" onChange={noop}
    options={[{ value: 'left', icon: AlignLeft, label: 'Left' }, { value: 'center', icon: AlignCenter, label: 'Centre' }, { value: 'right', icon: AlignRight, label: 'Right' }]} />} />
  <Cell label="text"><Segmented row className="gallery-row-field" label="Wrap" value="wrap" onChange={noop} options={[{ value: 'none', label: 'None' }, { value: 'wrap', label: 'Wrap' }]} /></Cell>
  <Cell label="mixed"><Segmented row className="gallery-row-field" label="Wrap" value="" onChange={noop} options={[{ value: 'none', label: 'None' }, { value: 'wrap', label: 'Wrap' }]} /></Cell>
</Group>;

// The pill (Segmented pill) in its rail; the Manual segment carries the forced state.
export const WorkspaceModes = () => <Group title="Segmented, pill (workspace mode)">
  {(useWhole() ? STATES : ['']).map(state => <Cell key={state} label={state || 'rest'}>
    <div className="control-rail" ref={rail => { if (state) rail?.querySelector('[data-value="edit"]')?.setAttribute('data-force', state); }}><WorkspaceMode /></div>
  </Cell>)}
</Group>;

export const ToggleGroups = () => <Group title="Toggle group">
  <States render={() => <ToggleGroup className="gallery-row-field" label="Text style" items={toggles(false)} />} />
  <Cell label="on"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles(true)} /></Cell>
  <Cell label="mixed"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles('mixed')} /></Cell>
  {useWhole() && <Cell label="disabled"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles(true, true)} /></Cell>}
  <Cell label="action and toggle"><ToggleGroup className="gallery-row-field" label="Transform" items={[{ icon: Copy, label: 'Duplicate', onClick: noop }, { icon: FlipHorizontal2, label: 'Flip', pressed: true, onClick: noop }]} /></Cell>
  <Cell label="live, arrows"><ToggleSample /></Cell>
</Group>;
