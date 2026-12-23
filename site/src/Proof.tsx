import type { CSSProperties } from 'react';
import { ArrowRight, Folder, Laptop, Terminal } from 'lucide-react';
import { GlyphMark } from './GlyphMark.tsx';
import { release } from './fixtures.ts';
import { href } from './links.ts';

// A log ruler of agent calls per week: one decade every --dec px, set per layout in CSS.
const DECADES = ['1', '10', '100', '1k', '10k', '100k', '1M'];
const TICKS = DECADES.flatMap((_, d) => [d, ...[2, 3, 4, 5, 6, 7, 8, 9].map(k => d + Math.log10(k))]);
const at = (x: number) => ({ '--x': x }) as CSSProperties;

export function Ruler() {
  return <div className="ruler" aria-hidden>
    {DECADES.map((label, d) => <span key={label} className="ruler-label" style={at(d)}>{label}</span>)}
    {TICKS.map(x => <i key={x} className={Number.isInteger(x) ? 'is-major' : undefined} style={at(x)} />)}
  </div>;
}

// chort's line, which runs out past the frame's right edge, wrapped in the canvas's selection frame.
export function Uncapped({ tag }: { tag: string }) {
  return <div className="uncapped" aria-hidden>
    <span className="uncapped-line" /><span className="uncapped-dot" />
    <div className="sel"><i /><i /><i /><i /><span className="sel-tag">{tag}</span><span className="sel-note">no cap</span></div>
  </div>;
}

const Row = ({ k, v }: { k: string; v: string }) => <div className="pf-row"><span>{k}</span><span className="pf-val">{v}</span></div>;

export function Proof() {
  return <section className="chapter pf" data-land data-reveal>
    <div className="chapter-head">
      <h2>Nothing counts your calls</h2>
      <p>Agents talk to chort on your own Mac, so there is no account, credit meter or weekly cap.</p>
    </div>
    <div className="pf-body">
      <div className="pf-frame">
        <div className="pf-canvas dots">
          <span className="pf-label">Agent calls per week</span>
          <div className="pf-meter">
            <Ruler />
            <span className="pf-cap" aria-hidden />
            <span className="pf-cap-note"><span className="wide-only">Paper Free caps at 100 / week</span><span className="narrow-only">Paper Free: 100 / week</span></span>
            <Uncapped tag="chort" />
          </div>
          <div className="pf-mac">
            <span className="pf-mac-label"><Laptop size={14} strokeWidth={1.5} aria-hidden />Your Mac</span>
            <span className="pf-node"><Terminal size={14} strokeWidth={1.5} aria-hidden />Claude Code</span>
            <span className="pf-wire"><i /><span>localhost</span></span>
            <span className="pf-node pf-node-chort"><GlyphMark size={16} state="idle" tone="mark" />chort</span>
            <span className="pf-wire"><i /><span>writes</span></span>
            <span className="pf-node pf-node-path"><Folder size={14} strokeWidth={1.5} aria-hidden />~/Documents/chort</span>
          </div>
        </div>
        <div className="pf-inspector">
          <div className="pf-inspector-head">chort<span>v{release.version}</span></div>
          <div className="pf-group wide-only"><span className="pf-group-title">Cost</span><Row k="Price" v="$0" /><Row k="License" v="AGPL-3.0" /></div>
          <div className="pf-group wide-only"><span className="pf-group-title">Agent</span><Row k="Calls per week" v="No cap" /><Row k="Core tools" v={String(release.coreTools)} /><Row k="Tool context" v="~6k tokens" /></div>
          <div className="pf-group wide-only"><span className="pf-group-title">Files</span><Row k="Account" v="None" /><Row k="Folder" v="~/Documents/chort" /><Row k="History" v="Git" /></div>
          <div className="pf-group narrow-only"><Row k="Price" v="$0, AGPL-3.0" /><Row k="Calls per week" v="No cap" /><Row k="Core tools" v={String(release.coreTools)} /><Row k="Account" v="None" /><Row k="History" v="Git" /></div>
        </div>
      </div>
      <a className="pf-link" href={href('/compare')}>Compare chort with Paper, pen.dev and Figma<ArrowRight size={16} strokeWidth={1.5} aria-hidden /></a>
    </div>
  </section>;
}
