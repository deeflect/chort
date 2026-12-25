import { useState } from 'react';
import { CircleAlert, Folder, Globe, Minus, Plus } from 'lucide-react';
import { AgentMenu } from '../AgentMenu.tsx';
import { Button, ControlRail, ControlRailDivider, ControlRailValue, EmptyState, IconButton, Switch } from '../controls.tsx';
import { ErrorNotice } from '../ErrorNotice.tsx';
import { Glyph } from '../glyph/Glyph.tsx';
import { ResizeHandle } from '../PanelResize.tsx';
import { ReportDialog } from '../report/ReportDialog.tsx';
import { Command, CopyButton, Group as SetGroup, Line } from '../settings/parts.tsx';
import { TelemetryDetailsButton } from '../TelemetryDetails.tsx';
import { TelemetryNotice } from '../TelemetryNotice.tsx';
import { Cell, Floating, Group, noop } from './parts.tsx';
import '../settings/settings.css';

// Multi-part pieces, mounted alone as Chort components, open as the app shows them. Without the server there are no agents.

export const AgentMenus = () => <Group title="Agent menu"><Floating>{anchor => <AgentMenu anchor={anchor} file="" prompt={() => ''} onClose={noop} />}</Floating></Group>;

export const ReportBug = () => <ReportDialog send={() => new Promise(() => {})} onClose={noop} />;

export const ConnectionNotice = () => <ErrorNotice />;

export const TelemetryDetails = () => <Group title="Telemetry details">
  <Cell label="trigger"><TelemetryDetailsButton /></Cell>
</Group>;

export const PrivacyNotice = () => <TelemetryNotice active />;

export const ControlRails = () => <Group title="Control rail"><Cell label="buttons, divider, value">
  <ControlRail label="Zoom"><IconButton icon={Minus} label="Zoom out" /><ControlRailValue aria-label="Zoom 100%">100%</ControlRailValue><IconButton icon={Plus} label="Zoom in" /><ControlRailDivider /><ControlRailValue>Fit</ControlRailValue></ControlRail>
</Cell></Group>;

export const EmptyStates = () => <Group title="Empty state">
  <Cell label="glyph, line, action"><EmptyState glyph={<Glyph state="idle" size={64} />} title="No drafts yet" line="Start one, or ask an agent" action={<Button className="button-chip" icon={Plus}>New draft</Button>} /></Cell>
  <Cell label="line only"><EmptyState line="Click to comment" /></Cell>
</Group>;

// Drag the right edge; double-click, Home or Enter resets it.
export function ResizeHandles() {
  const [width, setWidth] = useState(200);
  return <Group title="Resize handle"><Cell label="drag, arrows"><div className="gallery-board" style={{ width }}>
    <ResizeHandle axis="x" side="end" label="Resize panel" value={width} min={120} max={240} onChange={setWidth} onReset={() => setWidth(200)} />
  </div></Cell></Group>;
}

// Settings rows (settings/parts.tsx) outside the window: icon tile, path, danger, description, control, command.
export const SettingsLines = () => <Group title="Settings line">
  <Cell label="icon, path, copy"><div className="gallery-set">
    <SetGroup title="Workspace"><Line icon={Folder} name="chort" path="~/Documents/chort"><CopyButton text="~/Documents/chort" label="Copy path" /><Button>Show in Finder</Button></Line></SetGroup>
  </div></Cell>
  <Cell label="description, switch"><div className="gallery-set"><Line name="Snap to pixel" description="Keeps positions and sizes on whole pixels"><Switch label="Snap to pixel" checked onChange={noop} /></Line></div></Cell>
  <Cell label="icon only"><div className="gallery-set"><Line icon={Globe} name="Google Chrome" /></div></Cell>
  <Cell label="danger"><div className="gallery-set"><Line icon={CircleAlert} danger name="No browser found" description="Install Google Chrome to render designs" /></div></Cell>
  <Cell label="command"><div className="gallery-set"><Command text="claude mcp add chort --transport http http://127.0.0.1:4117/mcp" label="Copy command" /></div></Cell>
</Group>;
