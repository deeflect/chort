import { useState } from 'react';
import { Search } from 'lucide-react';
import { Field, FieldButton, SearchField, SelectTrigger, Swatch, SwatchButton, TextArea } from '../controls.tsx';
import { PreviewTile } from '../PreviewTile.tsx';
import { NumberField } from '../../editor/right/styles/NumberField.tsx';
import { NudgeFields } from '../Settings.tsx';
import { Cell, FIELD, Group, noop, States } from './parts.tsx';

export const SearchFields = () =>
  <Group title="Field, search"><States states={FIELD} disabled render={props => <SearchField placeholder="Search" value="" onChange={noop} disabled={props.disabled} />} /></Group>;

export const TextFields = () => <Group title="Field, text">
  <States states={FIELD} disabled render={props => <Field placeholder="Name" defaultValue="Card" disabled={props.disabled} />} />
  <Cell label="invalid"><Field defaultValue="12qx" aria-invalid /></Cell>
  <Cell label="read-only"><Field defaultValue="Card" readOnly /></Cell>
  <Cell label="flat"><Field className="field-flat" icon={Search} placeholder="Search comments" /></Cell>
  <Cell label="inline"><Field className="field-inline gallery-inline" defaultValue="Frame" /></Cell>
  <Cell force="focus" label="inline, focus"><Field className="field-inline gallery-inline" defaultValue="Frame" /></Cell>
</Group>;

// The inspector's own number field: type, arrows (Shift: ×10) or scrub the letter.
function NumberSample() {
  const [value, setValue] = useState('412px');
  return <NumberField label="Width" lead="W" value={value} onCommit={setValue} />;
}

export const NumberFields = () => <Group title="Field, row (number)">
  <States states={FIELD} disabled render={props => <NumberField label="Width" lead="W" value="412px" disabled={props.disabled} onCommit={noop} />} />
  <Cell label="live"><NumberSample /></Cell>
  <Cell label="mixed"><NumberField label="Width" lead="W" value="" mixed onCommit={noop} /></Cell>
  <Cell label="token"><NumberField label="Radius" lead="R" value="8px" token="radius-md" tokenValue="8px" onToken={noop} onCommit={noop} /></Cell>
  <Cell label="changed by agent"><NumberField label="Width" lead="W" value="412px" dot onCommit={noop} /></Cell>
</Group>;

export const FieldButtons = () => <Group title="Field button">
  <States disabled render={props => <FieldButton className="gallery-row-field" lead={<Swatch background="linear-gradient(90deg, var(--color-mark), var(--color-bg))" />} label="Linear" value="90°" aria-haspopup="dialog" disabled={props.disabled} />} />
  <Cell label="changed by agent"><FieldButton className="gallery-row-field" lead={<Swatch image />} label="Image" dot aria-haspopup="dialog" /></Cell>
</Group>;

export const SwatchButtons = () => <Group title="Swatch button">
  <States disabled render={props => <SwatchButton label="Fill colour" background="var(--color-mark)" aria-haspopup="dialog" disabled={props.disabled} />} />
  <Cell label="mixed"><SwatchButton label="Fill colour" mixed aria-haspopup="dialog" /></Cell>
</Group>;

export const PreviewTiles = () => <Group title="Preview tile">
  <States disabled render={props => <PreviewTile label="Fade in" stage={noop} disabled={props.disabled} />} />
</Group>;

export const TextAreas = () => <Group title="Field, multi-line">
  <States states={FIELD} disabled render={props => <TextArea className="gallery-area" placeholder="Note" defaultValue="Motion, states, anything the build should know" disabled={props.disabled} />} />
  <Cell label="read-only"><TextArea className="gallery-area" defaultValue="Read-only note" readOnly /></Cell>
</Group>;

export const SelectTriggers = () => <Group title="Select trigger">
  <States states={FIELD} disabled render={props => <SelectTrigger label="Blend" className="gallery-row-field" value="Normal" disabled={props.disabled} items={() => [{ label: 'Normal' }, { label: 'Multiply' }]} />} />
  <Cell label="changed by agent"><SelectTrigger label="Blend" className="gallery-row-field" value="Multiply" dot items={() => []} /></Cell>
</Group>;

export const Nudges = () => <Group title="Nudge fields"><Cell label="rest"><NudgeFields /></Cell></Group>;
