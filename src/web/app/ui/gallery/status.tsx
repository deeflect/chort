import { Frame } from 'lucide-react';
import { StateDot } from '../Agents.tsx';
import { CountIcon, Keycap, Skeleton, SkeletonShell, WorkingOutline } from '../controls.tsx';
import { Glyph, type GlyphState } from '../glyph/Glyph.tsx';
import { LivePill } from '../LivePill.tsx';
import { Logo } from '../Logo.tsx';
import { Cell, Group } from './parts.tsx';

const GLYPHS: GlyphState[] = ['idle', 'working', 'reading', 'drawing', 'checking', 'done', 'waiting', 'stopped', 'error', 'asleep'];
const CLIENTS = ['claude-code', 'codex', 'antigravity', 'grok', 'opencode', 'gemini-cli', 'other'];

export const Keycaps = () => <Group title="Keycap, count icon">
  <Cell label="keycap"><Keycap>⌘K</Keycap></Cell>
  <Cell label="count"><CountIcon icon={Frame} count={3} /></Cell>
  <Cell label="count 99+"><CountIcon icon={Frame} count={120} /></Cell>
</Group>;

export const StateDots = () => <Group title="State dot, logo">
  <Cell label="connected"><StateDot seen /></Cell>
  <Cell label="not connected"><StateDot seen={false} /></Cell>
  {CLIENTS.map(client => <Cell key={client} label={client}><Logo client={client} size={16} /></Cell>)}
</Group>;

export const Glyphs = () => <Group title="Glyph">{GLYPHS.map(state => <Cell key={state} label={state}><Glyph state={state} size={24} /></Cell>)}</Group>;

export const WorkingOutlines = () => <Group title="Working outline, live pill">
  <Cell label="drawing"><div className="gallery-board"><WorkingOutline status="drawing" radius={4} /></div></Cell>
  <Cell label="reading, checking, thinking"><div className="gallery-board"><WorkingOutline radius={4} /></div></Cell>
  <Cell label="done"><div className="gallery-board"><WorkingOutline done radius={4} /></div></Cell>
  <Cell label="live pill"><LivePill label="Codex activity" agent="Codex" state="drawing" word="Drawing" target="Home" others={2} onJump={() => {}} /></Cell>
</Group>;

export const Skeletons = () => <Group title="Skeleton">
  <Cell label="stage"><div className="gallery-board"><Skeleton fill /></div></Cell>
  <Cell label="shell"><SkeletonShell label="Loading preview" /></Cell>
</Group>;
