import { useState } from 'react';
import { ArrowUpRight, ChevronDown, Copy, Frame, Hand, Minus, Tag, Upload } from 'lucide-react';
import { Button, Chip, Disclosure, FilePickButton, IconButton, IconTile, ItemRow, PlainButton, ResetRing, Row, StopButton } from '../controls.tsx';
import { Cell, Group, noop, States } from './parts.tsx';

export const PrimaryButtons = () =>
  <Group title="Button, primary"><States disabled render={props => <Button variant="primary" icon={Frame} disabled={props.disabled}>New file</Button>} /></Group>;

export const QuietButtons = () => <Group title="Button, quiet">
  <States disabled render={props => <Button icon={Copy} disabled={props.disabled}>Copy</Button>} />
  <Cell label="file pick"><FilePickButton icon={Upload} onFile={noop}>Upload</FilePickButton></Cell>
</Group>;

// The way out beside a primary; the pair shows them at one height.
export const GhostButtons = () => <Group title="Button, ghost">
  <States disabled render={props => <Button variant="ghost" disabled={props.disabled}>Cancel</Button>} />
  <Cell label="beside a primary"><Button variant="ghost">Cancel</Button><Button variant="primary">Import</Button></Cell>
</Group>;

export const ShortcutButtons = () =>
  <Group title="Button, shortcut"><States disabled render={props => <Button keys="⇧⌘E" disabled={props.disabled}>Export</Button>} /></Group>;

export const IconButtons = () =>
  <Group title="Icon button"><States disabled selected render={props => <IconButton icon={Hand} label="Hand" disabled={props.disabled} pressed={props.selected} />} /></Group>;

export const ItemRows = () =>
  <Group title="Item row"><States disabled render={props => <ItemRow lead={<Frame size={14} strokeWidth={1.5} aria-hidden />} label="Recipe card" trailing={<span className="mono">4</span>} disabled={props.disabled} />} /></Group>;

export const IconTiles = () =>
  <Group title="Icon tile"><States disabled selected render={props => <IconTile icon={Minus} label="Remove" disabled={props.disabled} pressed={props.selected} />} /></Group>;

export const StopButtons = () =>
  <Group title="Stop button"><States disabled render={props => <StopButton label="Stop Claude" disabled={props.disabled} />} /></Group>;

export const Chips = () => <Group title="Chip">
  <States disabled render={props => <Chip icon={Tag} disabled={props.disabled}>Button</Chip>} />
  <Cell label="active"><Chip active>390</Chip></Cell>
  <Cell label="menu, open"><Chip aria-haspopup="menu" aria-expanded trailing={<ChevronDown size={12} strokeWidth={1.5} aria-hidden />}>3 boards</Chip></Cell>
</Group>;

// PlainButton is the bare element with no look: the caller styles it and adds the interactive class.
export const PlainButtons = () => <Group title="Plain button"><States disabled render={props => <PlainButton className="interactive" disabled={props.disabled}>Plain</PlainButton>} /></Group>;

export const ResetRings = () =>
  <Group title="Reset ring"><States disabled render={props => <ResetRing label="Reset" disabled={props.disabled} />} /></Group>;

export const NavRows = () => <Group title="Row">
  <States disabled selected render={props => <Row icon={Frame} label="Files" disabled={props.disabled} selected={props.selected} />} />
  <Cell label="compact"><Row compact icon={Frame} label="Files" /></Cell>
</Group>;

export const PanelRows = () => <Group title="Row, small">
  <States disabled selected render={props => <Row size="small" icon={Frame} label="Checkout" trailing="1440" disabled={props.disabled} selected={props.selected} />} />
  <Cell label="indent 1"><Row size="small" indent={1} icon={Frame} label="Header" /></Cell>
  <Cell label="link"><Row size="small" icon={Frame} label="Home" trailing={<>390<ArrowUpRight size={12} strokeWidth={1.5} aria-hidden /></>} /></Cell>
</Group>;

function DisclosureSample({ chevron }: { chevron?: 'end' }) {
  const [open, setOpen] = useState(true);
  return <Disclosure open={open} onToggle={() => setOpen(!open)} label="Elements" icon={chevron ? undefined : Tag} count={12} chevron={chevron} />;
}

export const Disclosures = () => <Group title="Disclosure">
  <States disabled render={props => <Disclosure open label="Elements" count={12} onToggle={noop} disabled={props.disabled} />} />
  <Cell label="closed"><Disclosure open={false} label="Elements" count={12} onToggle={noop} /></Cell>
  <Cell label="live"><DisclosureSample /></Cell>
  <Cell label="live, chevron end"><DisclosureSample chevron="end" /></Cell>
</Group>;
