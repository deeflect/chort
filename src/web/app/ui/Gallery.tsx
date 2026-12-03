import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { AlignCenter, AlignLeft, AlignRight, Copy, FlipHorizontal2, Frame, Hand, Italic, MousePointer2, Search, Square, Strikethrough, Type, Underline } from 'lucide-react';
import { StateDot } from './Agents.tsx';
import { Button, Checkbox, CountIcon, Field, IconButton, ItemRow, Keycap, ResetRing, Row, SearchField, Segmented, SelectTrigger, Slider, Swatch, Switch, Tabs, TextArea, ToggleGroup, WorkingOutline } from './controls.tsx';
import { Dialog } from './Dialog.tsx';
import { Glyph, type GlyphState } from './glyph/Glyph.tsx';
import { Logo } from './Logo.tsx';
import { FadeSample, LineSample, Menu, SideSample, TextSample } from './Menu.tsx';
import { Popover } from './Popover.tsx';
import { NudgeFields } from './Settings.tsx';
import { Tooltip } from './Tooltip.tsx';
import './gallery.css';

// Dev page at /#gallery (main.tsx): every shared control in every state. States come from data-force (tokens.css), set on the control after render.
const STATES = ['', 'hover', 'pressed', 'focus'] as const;
const GLYPHS: GlyphState[] = ['idle', 'working', 'reading', 'drawing', 'checking', 'done', 'waiting', 'stopped', 'error', 'asleep'];
const noop = () => {};

function Cell({ force, label, children }: { force?: string; label: string; children: ReactNode }) {
  const cell = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (force) cell.current!.querySelector('.interactive, .field')?.setAttribute('data-force', force); });
  return <div ref={cell} className="gallery-cell"><div className="gallery-sample">{children}</div><span className="gallery-label">{label}</span></div>;
}

function States({ render, disabled, selected, states = STATES }: { render: (props: { disabled?: boolean; selected?: boolean }) => ReactNode; disabled?: boolean; selected?: boolean; states?: readonly string[] }) {
  return <>
    {states.map(state => <Cell key={state} force={state} label={state || 'rest'}>{render({})}</Cell>)}
    {disabled && <Cell label="disabled">{render({ disabled: true })}</Cell>}
    {selected && <Cell label="selected">{render({ selected: true })}</Cell>}
  </>;
}

const FIELD = ['', 'hover', 'focus'] as const;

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

// Toggle group samples: italic and strikethrough set to `pressed`, underline off.
const toggles = (pressed?: boolean | 'mixed', disabled?: boolean) => [
  { icon: Italic, label: 'Italic', pressed: false, disabled, onClick: noop },
  { icon: Underline, label: 'Underline', pressed, disabled, onClick: noop },
  { icon: Strikethrough, label: 'Strikethrough', pressed: false, disabled, onClick: noop },
];

function Group({ title, children }: { title: string; children: ReactNode }) {
  return <section className="gallery-group"><h2 className="gallery-title">{title}</h2><div className="gallery-grid">{children}</div></section>;
}

// Menus and popovers are fixed to the window; each sits over its slot while the slot is in view.
function Floating({ children }: { children: (anchor: DOMRect) => ReactNode }) {
  const slot = useRef<HTMLDivElement>(null);
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    const scroller = slot.current!.closest('.gallery')!;
    const update = () => { const box = slot.current!.getBoundingClientRect(); setAnchor(box.top >= 0 && box.bottom <= innerHeight ? new DOMRect(box.left, box.top - 4, 0, 0) : null); };
    update();
    scroller.addEventListener('scroll', update);
    return () => scroller.removeEventListener('scroll', update);
  }, []);
  return <div ref={slot} className="gallery-slot">{anchor && children(anchor)}</div>;
}

function MenuSample({ anchor }: { anchor: DOMRect }) {
  // The menu highlights a row from pointer and keyboard alike, so hover is a synthetic pointer entering the row.
  useLayoutEffect(() => {
    const rows = document.querySelectorAll('.gallery-menu > .menu-row');
    rows[1]?.dispatchEvent(new PointerEvent('pointerover', { bubbles: true }));
    rows[2]?.setAttribute('data-force', 'pressed');
  }, []);
  return <Menu anchor={anchor} label="Menu" className="gallery-menu" onClose={noop} items={[
    { label: 'Rest', icon: Copy, keycap: '⌘C' },
    { label: 'Hover', icon: Square },
    { label: 'Pressed', icon: Type },
    { label: 'Disabled', disabled: true },
    'separator',
    { label: 'Checked', checked: true },
    { label: 'Unchecked', checked: false },
    { label: 'Submenu', submenu: [{ label: 'Item' }] },
    'separator',
    { label: 'Custom', content: <Segmented small value="b" label="Custom" onChange={noop} options={[{ value: 'a', label: 'One' }, { value: 'b', label: 'Two' }]} /> },
  ]} />;
}

// The preview slot: each sample shows the option's own effect.
const PREVIEWS = <Floating>{anchor => <Menu anchor={anchor} label="Menu with previews" onClose={noop} items={[
  ...['solid', 'dashed', 'dotted', 'double'].map(style => ({ label: style[0].toUpperCase() + style.slice(1), preview: <LineSample style={style} /> })),
  'separator',
  { label: 'Wavy', preview: <TextSample style={{ textDecoration: 'underline wavy' }} /> },
  { label: 'Uppercase', preview: <TextSample style={{ textTransform: 'uppercase' }} /> },
  { label: 'Bold', style: { fontWeight: 700 } },
  { label: 'Top to bottom', preview: <FadeSample angle={180} /> },
  { label: 'Top', preview: <SideSample sides="top" /> },
]} />}</Floating>;

export function Gallery() {
  const [segment, setSegment] = useState('frame');
  const [dialog, setDialog] = useState(false);
  return <div className="gallery">
    <Group title="Button, primary"><States disabled render={props => <Button variant="primary" icon={Frame} disabled={props.disabled}>New file</Button>} /></Group>
    <Group title="Button, quiet"><States disabled render={props => <Button icon={Copy} disabled={props.disabled}>Copy</Button>} /></Group>
    <Group title="Button, shortcut"><States disabled render={props => <Button keys="⇧⌘E" disabled={props.disabled}>Export</Button>} /></Group>
    <Group title="Icon button"><States disabled selected render={props => <IconButton icon={Hand} label="Hand" disabled={props.disabled} pressed={props.selected} />} /></Group>
    <Group title="Item row"><States disabled render={props => <ItemRow lead={<Frame size={16} strokeWidth={1.5} aria-hidden />} label="Recipe card" trailing={<span className="mono">4</span>} disabled={props.disabled} />} /></Group>
    <Group title="Reset ring"><States disabled render={props => <ResetRing label="Reset" disabled={props.disabled} />} /></Group>
    <Group title="Segmented">
      <States render={() => <Segmented value="frame" label="Tool" onChange={noop}
        options={[{ value: 'move', icon: MousePointer2, label: 'Move' }, { value: 'frame', icon: Frame, label: 'Frame', count: 3 }, { value: 'text', icon: Type, label: 'Text' }]} />} />
      <Cell label="fill, small"><Segmented fill small value={segment} label="Mode" onChange={setSegment}
        options={[{ value: 'frame', label: 'Frame' }, { value: 'text', label: 'Text' }]} /></Cell>
    </Group>
    <Group title="Field, search"><States states={FIELD} disabled render={props => <SearchField placeholder="Search" value="" onChange={noop} disabled={props.disabled} />} /></Group>
    <Group title="Field, text">
      <States states={FIELD} disabled render={props => <Field placeholder="Name" defaultValue="Card" disabled={props.disabled} />} />
      <Cell label="invalid"><Field defaultValue="12qx" aria-invalid /></Cell>
      <Cell label="read-only"><Field defaultValue="Card" readOnly /></Cell>
      <Cell label="flat"><Field className="field-flat" icon={Search} placeholder="Search comments" /></Cell>
      <Cell label="inline"><Field className="field-inline gallery-inline" defaultValue="Frame" /></Cell>
      <Cell force="focus" label="inline, focus"><Field className="field-inline gallery-inline" defaultValue="Frame" /></Cell>
    </Group>
    <Group title="Field, row (number)">
      <States states={FIELD} disabled render={props => <label className="field field-row gallery-row-field"><span className="mono gallery-lead">W</span><input className="mono" defaultValue="412" disabled={props.disabled} /></label>} />
      <Cell label="invalid"><label className="field field-row gallery-row-field"><span className="mono gallery-lead">W</span><input className="mono" defaultValue="4x" aria-invalid /></label></Cell>
      <Cell label="read-only"><label className="field field-row gallery-row-field"><span className="mono gallery-lead">W</span><input className="mono" defaultValue="412" readOnly /></label></Cell>
    </Group>
    <Group title="Field, multi-line">
      <States states={FIELD} disabled render={props => <TextArea className="gallery-area" placeholder="Note" defaultValue="Motion, states, anything the build should know" disabled={props.disabled} />} />
      <Cell label="read-only"><TextArea className="gallery-area" defaultValue="Read-only note" readOnly /></Cell>
    </Group>
    <Group title="Select trigger">
      <States states={FIELD} disabled render={props => <SelectTrigger label="Blend" className="gallery-row-field" value="Normal" disabled={props.disabled} items={() => [{ label: 'Normal' }, { label: 'Multiply' }]} />} />
      <Cell label="changed by agent"><SelectTrigger label="Blend" className="gallery-row-field" value="Multiply" dot items={() => []} /></Cell>
    </Group>
    <Group title="Checkbox">
      <States disabled render={({ disabled }) => <Checkbox label="Clip content" checked={false} disabled={disabled} onChange={noop} />} />
      <Cell label="checked"><Checkbox label="Clip content" checked onChange={noop} /></Cell>
      <Cell label="hint, changed"><Checkbox label="Ligatures" hint="liga" dot checked onChange={noop} /></Cell>
    </Group>
    <Group title="Slider">
      <States disabled render={props => <div className="gallery-row-field"><Slider label="Opacity" value={40} min={0} max={100} disabled={props.disabled} onCommit={noop} /></div>} />
      <Cell label="live"><SliderSample /></Cell>
    </Group>
    <Group title="Switch">
      <States disabled render={props => <Switch label="Snap" checked={false} disabled={props.disabled} onChange={noop} />} />
      <States disabled render={props => <Switch label="Snap" checked disabled={props.disabled} onChange={noop} />} />
      <Cell label="live"><SwitchSample /></Cell>
    </Group>
    <Group title="Swatch">
      <Cell label="empty"><Swatch className="gallery-swatch-empty" /></Cell>
      <Cell label="solid"><Swatch background="#F4F1EA" /></Cell>
      <Cell label="gradient"><Swatch background="linear-gradient(90deg, #E5484D, #3E63DD)" /></Cell>
      <Cell label="image"><Swatch image /></Cell>
      <Cell label="mixed"><Swatch mixed /></Cell>
      <Cell label="large"><Swatch large background="#3E63DD" /></Cell>
    </Group>
    <Group title="Tabs">
      <States render={() => <Tabs label="Panel" value="frame" onChange={noop}
        options={[{ value: 'move', icon: MousePointer2, label: 'Move' }, { value: 'frame', icon: Frame, label: 'Frame', count: 3 }, { value: 'text', icon: Type, label: 'Text' }]} />} />
      <Cell label="fill, arrows"><TabsSample /></Cell>
      {['', 'hover', 'pressed', 'focus'].map(state => <Cell key={state} force={state} label={`plain${state && `, ${state}`}`}>
        <Tabs plain label="Left panel" value="theme" onChange={noop} options={[{ value: 'layers', label: 'Layers' }, { value: 'theme', label: 'Theme' }]} />
      </Cell>)}
    </Group>
    <Group title="Segmented, row">
      <States render={() => <Segmented row className="gallery-row-field" label="Text align" value="left" onChange={noop}
        options={[{ value: 'left', icon: AlignLeft, label: 'Left' }, { value: 'center', icon: AlignCenter, label: 'Centre' }, { value: 'right', icon: AlignRight, label: 'Right' }]} />} />
      <Cell label="text"><Segmented row className="gallery-row-field" label="Wrap" value="wrap" onChange={noop} options={[{ value: 'none', label: 'None' }, { value: 'wrap', label: 'Wrap' }]} /></Cell>
      <Cell label="mixed"><Segmented row className="gallery-row-field" label="Wrap" value="" onChange={noop} options={[{ value: 'none', label: 'None' }, { value: 'wrap', label: 'Wrap' }]} /></Cell>
    </Group>
    <Group title="Toggle group">
      <States render={() => <ToggleGroup className="gallery-row-field" label="Text style" items={toggles(false)} />} />
      <Cell label="on"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles(true)} /></Cell>
      <Cell label="mixed"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles('mixed')} /></Cell>
      <Cell label="disabled"><ToggleGroup className="gallery-row-field" label="Text style" items={toggles(true, true)} /></Cell>
      <Cell label="action and toggle"><ToggleGroup className="gallery-row-field" label="Transform" items={[{ icon: Copy, label: 'Duplicate', onClick: noop }, { icon: FlipHorizontal2, label: 'Flip', pressed: true, onClick: noop }]} /></Cell>
      <Cell label="live, arrows"><ToggleSample /></Cell>
    </Group>
    <Group title="Row">
      <States disabled selected render={props => <Row icon={Frame} label="Files" disabled={props.disabled} selected={props.selected} />} />
      <Cell label="compact"><Row compact icon={Frame} label="Files" /></Cell>
    </Group>
    <Group title="Menu"><Floating>{anchor => <MenuSample anchor={anchor} />}</Floating></Group>
    <Group title="Menu, previews">{PREVIEWS}</Group>
    <Group title="Popover"><Floating>{anchor => <Popover anchor={anchor} label="Popover" onClose={noop}>
      <div className="ins-pop-head"><h3 className="ins-title">Popover</h3><IconButton icon={Copy} label="Copy" /></div>
    </Popover>}</Floating></Group>
    <Group title="Dialog">
      <Cell label="open"><Button onClick={() => setDialog(true)}>Open</Button></Cell>
      {dialog && <Dialog label="Dialog" className="shortcuts gallery-dialog" onClose={() => setDialog(false)}>
        <div className="shortcuts-head"><h2 className="shortcuts-title">Dialog</h2><Button onClick={() => setDialog(false)}>Close</Button></div>
      </Dialog>}
    </Group>
    <Group title="Tooltip"><Cell label="hover or focus"><Tooltip label="Hand" keys="H"><IconButton icon={Hand} label="Hand" /></Tooltip></Cell></Group>
    <Group title="Keycap, count icon">
      <Cell label="keycap"><Keycap>⌘K</Keycap></Cell>
      <Cell label="count"><CountIcon icon={Frame} count={3} /></Cell>
      <Cell label="count 99+"><CountIcon icon={Frame} count={120} /></Cell>
    </Group>
    <Group title="Nudge fields"><Cell label="rest"><NudgeFields /></Cell></Group>
    <Group title="State dot, logo">
      <Cell label="connected"><StateDot seen /></Cell>
      <Cell label="not connected"><StateDot seen={false} /></Cell>
      {['claude-code', 'codex', 'other'].map(client => <Cell key={client} label={client}><Logo client={client} size={16} /></Cell>)}
    </Group>
    <Group title="Glyph">{GLYPHS.map(state => <Cell key={state} label={state}><Glyph state={state} size={24} /></Cell>)}</Group>
    <Group title="Working outline">
      <Cell label="working"><div className="gallery-board"><WorkingOutline radius={4} /></div></Cell>
      <Cell label="done"><div className="gallery-board"><WorkingOutline done radius={4} /></div></Cell>
    </Group>
  </div>;
}
