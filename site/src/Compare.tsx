import type { ReactNode } from 'react';
import { ArrowDownToLine, ArrowRight, CalendarCheck, Cloud, Folder, Info, Laptop, Lock, Terminal } from 'lucide-react';
import { Footer, Nav } from './Chrome.tsx';
import { release } from './fixtures.ts';
import { GlyphMark } from './GlyphMark.tsx';
import { href, links } from './links.ts';
import { Ruler, Uncapped } from './Proof.tsx';
import { GitHubMark } from './ui.tsx';
import './site.css';

// /compare. Rival facts as of CHECKED; re-check the three pricing pages before changing a cell.
export const CHECKED = '2026-12-15';
const columns = ['chort', 'Paper', 'pen.dev', 'Figma MCP'];
const rows: { label: string; short: string; cells: string[] }[] = [
  { label: 'Price', short: 'Price', cells: ['$0, open source under AGPL-3.0', 'Free, Pro $20 per editor a month', 'Free plan, Pro $16 per user a month', 'Starter free, Pro $16 a seat, AI spends credits'] },
  { label: 'Agent calls', short: 'Agent calls', cells: ['Unlimited', '100 a week on Free', 'Unlimited on 5 days a month on Free', 'Rate-limited on every plan'] },
  { label: 'Agent can edit', short: 'Agent can edit', cells: ['Yes, local MCP', 'Yes, via Desktop or remote MCP (early access)', 'Yes, local MCP', 'Local MCP reads, edits go through gated remote MCP'] },
  { label: 'Design format', short: 'Format', cells: ['HTML, CSS and live React', 'HTML and CSS', '.pen JSON files', 'Figma files'] },
  { label: 'Where files live', short: 'Files', cells: ['~/Documents/chort on your Mac', "Paper's cloud", 'Your repo', "Figma's cloud"] },
];
const deeper = [
  { path: '/alternatives/paper', name: 'Paper' },
  { path: '/alternatives/pencil', name: 'pen.dev', aside: 'formerly Pencil' },
  { path: '/alternatives/figma', name: 'Figma' },
  { path: '/alternatives/onlook', name: 'Onlook' },
  { path: '/alternatives/penpot', name: 'Penpot' },
];

const Node = ({ icon, mono, children }: { icon?: ReactNode; mono?: boolean; children: ReactNode }) => <span className={`cx-node${mono ? ' is-mono' : ''}`}>{icon}{children}</span>;
const icon = { agent: <Terminal size={14} strokeWidth={1.5} aria-hidden />, folder: <Folder size={14} strokeWidth={1.5} aria-hidden />, cloud: <Cloud size={14} strokeWidth={1.5} aria-hidden />, lock: <Lock size={14} strokeWidth={1.5} aria-hidden /> };
const Wire = () => <i className="cx-wire" />;
const Drop = () => <i className="cx-drop" />;

export function ComparePage() {
  return <div className="stage">
    <Nav />
    <main className="cx">
      <header className="cx-head">
        <nav className="crumbs" aria-label="Breadcrumb">
          <ol>
            <li><a href={href('/')}>chort</a></li>
            <li><span aria-current="page">Compare</span></li>
          </ol>
        </nav>
        <h1>How chort compares</h1>
        <p>What each canvas costs, how often your agent can call it and where your files end up.</p>
        <div className="cx-meta"><span><CalendarCheck size={12} strokeWidth={1.5} aria-hidden />Checked {CHECKED}</span><span><a href="https://paper.design/pricing">Paper pricing</a> · <a href="https://paper.design/docs/mcp">Paper MCP</a> · <a href="https://www.pen.dev/pricing">pen.dev pricing</a> · <a href="https://www.figma.com/pricing/">Figma pricing</a></span></div>
      </header>

      <section className="cx-module" aria-labelledby="cx-calls">
        <h2 id="cx-calls">Calls your agent can make</h2>
        <div className="cx-meter dots">
          <div className="cx-ruler-row"><span className="cx-ruler-label">MCP calls per week</span><div className="cx-ruler"><Ruler /></div></div>
          <div className="cx-row">
            <div className="cx-who"><span className="cx-name">Paper</span><span className="cx-price"><span className="wide-only">Free · </span>Pro $20/editor/mo</span></div>
            <div className="cx-track"><span className="cx-note">Free stops at 100 calls a week</span><div className="cx-viz"><span className="cx-bar" /><span className="cx-stop" /></div></div>
          </div>
          <div className="cx-row">
            <div className="cx-who"><span className="cx-name">Figma MCP</span><span className="cx-price"><span className="wide-only">Starter free · </span>Pro $16/seat/mo</span></div>
            <div className="cx-track"><span className="cx-note">Rate-limited on every plan, AI spends credits</span><div className="cx-viz"><svg width="100%" height="2" aria-hidden><line x1="0" y1="1" x2="100%" y2="1" stroke="#A1A1A1" strokeWidth="2" strokeDasharray="20 10" /></svg></div></div>
          </div>
          <div className="cx-row">
            <div className="cx-who"><span className="cx-name">pen.dev</span><span className="cx-price"><span className="wide-only">Free · </span>Pro $16/user/mo</span></div>
            <div className="cx-track"><span className="cx-note">Free includes 5 agent days a month</span><div className="cx-viz"><svg width="100%" height="2" aria-hidden><line x1="0" y1="1" x2="100%" y2="1" stroke="#5F5F63" strokeWidth="2" strokeDasharray="2 6" strokeLinecap="round" /></svg></div></div>
          </div>
          <div className="cx-row cx-row-chort">
            <div className="cx-who"><span className="cx-name">chort</span><span className="cx-price">$0 · AGPL-3.0</span></div>
            <div className="cx-track"><span className="sr-only">Unlimited local calls, no cap</span><div className="cx-viz"><Uncapped tag="Unlimited local calls" /></div></div>
          </div>
        </div>
      </section>

      <section className="cx-module" aria-labelledby="cx-where">
        <h2 id="cx-where">Where your agent and files live</h2>
        <p className="cx-meta">The diagram shows Paper’s desktop connection. Its remote MCP also works with the desktop app closed.</p>
        <div className="cx-map wide-only">
          <div className="cx-zones"><span /><span><Laptop size={14} strokeWidth={1.5} aria-hidden />Your Mac</span><span className="cx-cloud"><Cloud size={14} strokeWidth={1.5} aria-hidden />Vendor cloud</span></div>
          <div className="cx-lane"><span className="cx-lane-name">chort</span><div className="cx-mac dots"><Node icon={icon.agent}>Agent</Node><Wire /><Node>Local MCP, edits</Node><Wire /><Node icon={icon.folder} mono>~/Documents/chort</Node></div><div className="cx-cloud" /></div>
          <div className="cx-lane"><span className="cx-lane-name">pen.dev</span><div className="cx-mac dots"><Node icon={icon.agent}>Agent</Node><Wire /><Node>Local MCP, edits</Node><Wire /><Node icon={icon.folder} mono>.pen in your repo</Node></div><div className="cx-cloud" /></div>
          <div className="cx-lane"><span className="cx-lane-name">Paper</span><div className="cx-mac dots is-open"><Node icon={icon.agent}>Agent</Node><Wire /><Node>Local MCP via Desktop</Node><Wire /></div><div className="cx-cloud"><i className="cx-stub" /><Node icon={icon.cloud}>Paper's cloud</Node></div></div>
          <div className="cx-lane is-tall"><span className="cx-lane-name">Figma MCP</span><div className="cx-mac dots is-open"><Node icon={icon.agent}>Agent</Node><span className="cx-wire cx-wire-said"><span>edits</span><span>the local MCP only reads</span></span></div><div className="cx-cloud"><i className="cx-stub" /><Node icon={icon.lock}>Remote MCP</Node><Wire /><Node icon={icon.cloud}>Figma's cloud</Node></div></div>
        </div>
        <div className="cx-map narrow-only">
          <div className="cx-zones"><span><Laptop size={14} strokeWidth={1.5} aria-hidden />Your Mac</span><span className="cx-cloud"><Cloud size={14} strokeWidth={1.5} aria-hidden />Vendor cloud</span></div>
          <div className="cx-lane"><div className="cx-mac dots"><span className="cx-lane-name">chort</span><Node icon={icon.agent}>Agent</Node><Drop /><Node>Local MCP, edits</Node><Drop /><Node icon={icon.folder} mono>~/Documents/chort</Node></div><div className="cx-cloud" /></div>
          <div className="cx-lane"><div className="cx-mac dots"><span className="cx-lane-name">pen.dev</span><Node icon={icon.agent}>Agent</Node><Drop /><Node>Local MCP, edits</Node><Drop /><Node icon={icon.folder} mono>.pen in your repo</Node></div><div className="cx-cloud" /></div>
          <div className="cx-lane"><div className="cx-mac dots is-open"><span className="cx-lane-name">Paper</span><Node icon={icon.agent}>Agent</Node><Drop /><div className="cx-line"><Node>Local MCP via Desktop</Node><Wire /></div></div><div className="cx-cloud is-end"><div className="cx-line"><i className="cx-stub" /><Node icon={icon.cloud}>Paper's cloud</Node></div></div></div>
          <div className="cx-lane"><div className="cx-mac dots is-open"><span className="cx-lane-name">Figma MCP</span><div className="cx-line"><Node icon={icon.agent}>Agent</Node><span className="cx-wire cx-wire-said"><span>edits</span></span></div><span className="cx-aside">The local MCP only reads</span></div><div className="cx-cloud is-stack"><div className="cx-line"><i className="cx-stub" /><Node icon={icon.lock}>Remote MCP</Node></div><Drop /><Node icon={icon.cloud}>Figma's cloud</Node></div></div>
        </div>
      </section>

      <section className="cx-module" aria-labelledby="cx-side">
        <h2 id="cx-side">Side by side</h2>
        <table className="cx-matrix wide-only">
          <thead><tr><th scope="col"><span className="sr-only">Feature</span></th>{columns.map(c => <th key={c} scope="col">{c}</th>)}</tr></thead>
          <tbody>{rows.map(r => <tr key={r.label}><th scope="row">{r.label}</th>{r.cells.map((cell, i) => <td key={columns[i]}>{cell}</td>)}</tr>)}</tbody>
        </table>
        <div className="cx-specs narrow-only">
          {columns.map((c, i) => <dl key={c} className="cx-spec"><div className="cx-spec-name">{c}</div>{rows.map(r => <div key={r.label}><dt>{r.short}</dt><dd>{r.cells[i]}</dd></div>)}</dl>)}
        </div>
        <div className="cx-fit">
          <Info size={16} strokeWidth={1.5} aria-hidden />
          <div><strong>Where chort isn’t the right fit yet</strong><p>chort needs macOS 14 or later on Apple silicon. There is no web version or multiplayer yet.</p></div>
        </div>
      </section>

      <section className="cx-module cx-deeper" aria-labelledby="cx-one">
        <h2 id="cx-one">One at a time</h2>
        <ul className="cx-links">
          {deeper.map(d => <li key={d.path}><a href={href(d.path)}><span>chort vs {d.name}</span>{d.aside && <span className="cx-aside-name">{d.aside}</span>}<span className="cx-path">{d.path}</span><ArrowRight size={16} strokeWidth={1.5} aria-hidden /></a></li>)}
        </ul>
      </section>

      <section className="cx-close" aria-labelledby="cx-try">
        <div className="cx-close-top">
          <GlyphMark size={40} state="working" tone="on-mark" label="chort" />
          <h2 id="cx-try">Try it on your own Mac</h2>
          <div className="actions">
            <a className="btn btn-ink" href={href(links.download)} data-umami-event="cta" data-umami-event-target="download"><ArrowDownToLine size={16} strokeWidth={2} aria-hidden />Download for Mac</a>
            <a className="btn btn-veil" href={links.repo} target="_blank" rel="noreferrer"><GitHubMark />GitHub</a>
          </div>
        </div>
        <p className="cx-close-band"><span>No account. No call limits.</span><span>v{release.version} · macOS 14+ · Apple silicon</span></p>
      </section>
    </main>
    <Footer />
  </div>;
}
