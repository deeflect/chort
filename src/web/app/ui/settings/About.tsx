import { ChevronRight, SquareArrowOutUpRight } from 'lucide-react';
import { CHORT_AUTHOR_URL, CHORT_ISSUES_URL, CHORT_REPO_URL, CHORT_SESSION_URL } from '../../../../shared/report.ts';
import { Glyph, type GlyphState } from '../glyph/Glyph.tsx';
import { openReport } from '../report/ReportHost.tsx';
import { Tooltip } from '../Tooltip.tsx';

const CAST: [GlyphState, string][] = [['idle', 'Idle'], ['reading', 'Reading'], ['drawing', 'Drawing'], ['checking', 'Checking'], ['working', 'Working'],
  ['done', 'Done'], ['waiting', 'Thinking'], ['stopped', 'Stopped'], ['error', 'Error'], ['asleep', 'Asleep']];

const External = ({ href, label, value }: { href: string; label: string; value?: string }) =>
  <a className="set-about-row interactive" href={href} {...(href.startsWith('mailto:') ? {} : { target: '_blank', rel: 'noopener' })}>
    <span>{label}</span>
    <span className="set-about-trail">
      {value && <span className="set-about-value">{value}</span>}
      <span className="set-about-end"><SquareArrowOutUpRight size={14} strokeWidth={1.5} aria-hidden /></span>
    </span>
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
      <External href={CHORT_REPO_URL} label="Star on GitHub" value="deeflect/chort" />
      <External href={CHORT_ISSUES_URL} label="Issues & roadmap" />
      <External href={CHORT_AUTHOR_URL} label="Made by Dee" value="deeflect.com" />
      <External href={CHORT_SESSION_URL} label="Team working sessions" value="hi@deeflect.com" />
      <div className="set-about-row"><span>Licence</span><span className="set-about-value">AGPL-3.0</span></div>
      <button type="button" className="set-about-row interactive" onClick={openReport}>
        <span>Report a bug</span><span className="set-about-end"><ChevronRight size={14} strokeWidth={1.5} aria-hidden /></span>
      </button>
    </div>
    <div className="set-about-cast">
      {CAST.map(([state, name]) => <Tooltip key={state} label={name}>
        <span className="set-about-cast-item" tabIndex={0} role="img" aria-label={name}><Glyph state={state} size={24} /></span>
      </Tooltip>)}
    </div>
  </>;
}
