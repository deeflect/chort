import { ChevronRight, SquareArrowOutUpRight } from 'lucide-react';
import { Glyph, type GlyphState } from '../glyph/Glyph.tsx';
import { openReport } from '../report/ReportHost.tsx';
import { Tooltip } from '../Tooltip.tsx';

const CAST: [GlyphState, string][] = [['idle', 'Idle'], ['reading', 'Reading'], ['drawing', 'Drawing'], ['checking', 'Checking'], ['working', 'Working'],
  ['done', 'Done'], ['waiting', 'Waiting'], ['stopped', 'Stopped'], ['error', 'Error'], ['asleep', 'Asleep']];

const External = ({ href, label }: { href: string; label: string }) =>
  <a className="set-about-row interactive" href={href} target="_blank" rel="noreferrer">
    <span>{label}</span><span className="set-about-end"><SquareArrowOutUpRight size={16} strokeWidth={1.5} aria-hidden /></span>
  </a>;

// Paper B1: mark, version and credo, links, and every glyph state along the bottom.
export function About({ version }: { version?: string }) {
  return <>
    <div className="set-about-list">
      <div className="set-about">
        <span className="set-about-tile"><Glyph state="idle" size={56} /></span>
        <div className="set-text">
          <span className="set-about-name">chort{version && <span className="set-about-version mono">{version}</span>}</span>
          <span className="set-about-credo">Agents draw. You direct</span>
        </div>
      </div>
      <External href="https://chort.design" label="chort.design" />
      <External href="https://github.com/deeflect/chort" label="Source code" />
      <div className="set-about-row"><span>Licence</span><span className="set-about-value">AGPL-3.0</span></div>
      <button type="button" className="set-about-row interactive" onClick={openReport}>
        <span>Report a bug</span><span className="set-about-end"><ChevronRight size={16} strokeWidth={1.5} aria-hidden /></span>
      </button>
    </div>
    <div className="set-about-cast">
      {CAST.map(([state, name]) => <Tooltip key={state} label={name}>
        <span className="set-about-cast-item" tabIndex={0} role="img" aria-label={name}><Glyph state={state} size={24} /></span>
      </Tooltip>)}
    </div>
  </>;
}
