import { useState } from 'react';
import { Activity, ArrowRight, Check, ChevronDown, CircleAlert, CircleCheck, CircleDashed, FileCode2, Folder, GitCommitHorizontal, Layers, Moon, PenTool, Redo2, Rocket, Scale, Sun, Sunset, Undo2, Users } from 'lucide-react';
import { checkLines, commits, files, members, proof, release, releaseTasks, undoSteps } from './fixtures.ts';
import { AgentCursor, AgentRail, Avatar, Segmented, SelectionBox } from './ui.tsx';

// Chapter 1: Relay's Access screen on the canvas, Dee's resolved thread, the check_design readout and one-step undo.
export function AgentsChapter() {
  const [reverted, setReverted] = useState(false);
  return <section className="chapter" data-land data-reveal>
    <div className="chapter-head">
      <h2>Direct agents on the canvas</h2>
      <p>Pin a comment and ask your agent to fix it. In History, choose Undo turn to reverse its latest turn.</p>
      <a className="pf-link" href="/guides/design-feedback-ai-agent-comments#try-a-broken-layout-at-two-widths">Fix overflowing buttons with a pinned comment<ArrowRight size={16} strokeWidth={1.5} aria-hidden /></a>
    </div>
    <div className={`agents-frame${reverted ? ' is-reverted' : ''}`}>
      <div className="agents-canvas dots">
        <div className="access-at">
          <div className="demo access board-shadow" data-demo="dark">
            <div className="access-head">
              <span className="access-crumb"><Users size={14} aria-hidden />Relay · Settings</span>
              <span className="access-title">Access</span>
              <span className="access-help">Members can see every board in this workspace.</span>
            </div>
            <ul className="access-list">
              {members.map(m => <li key={m.email}>
                <span className="access-initials">{m.initials}</span>
                <span className="access-who"><span>{m.name}</span><span>{m.email}</span></span>
                <span className="access-role">{m.role}<ChevronDown size={12} aria-hidden /></span>
              </li>)}
            </ul>
            <div className="access-actions">
              <span className="access-cancel">Cancel</span>
              <span className="access-save-slot"><span className="access-save">Save changes</span><SelectionBox agent="Claude" className="access-sel" /></span>
            </div>
          </div>
          <AgentCursor name="Claude" className="access-cursor" />
        </div>
        <div className="thread glass">
          <div className="thread-body"><Avatar size={24} /><p><span className="thread-name">Dee</span> Raise contrast on the secondary label and make Save primary</p></div>
          <div className="thread-status">
            <span className="thread-done"><Check size={14} aria-hidden />Resolved by Claude</span>
            <span className="thread-open"><Undo2 size={14} aria-hidden />Reopened after undo</span>
          </div>
        </div>
      </div>
      <aside className="agents-side">
        <div className="check">
          <span className="mono check-title">check_design</span>
          {checkLines.map(l => {
            const warn = reverted && 'before' in l;
            return <p key={l.text}>{warn ? <CircleAlert size={14} className="is-warn" aria-label="Warning" /> : <CircleCheck size={14} className="is-pass" aria-label="Pass" />}{warn ? l.before : l.text}</p>;
          })}
        </div>
        <div className="undo">
          <ol>{undoSteps.map((s, i) => <li key={s.detail} className={i < 2 ? 'is-turn' : undefined}><span>{s.label}</span><span className="mono">{s.detail}</span></li>)}</ol>
          <button type="button" className="btn btn-outline btn-sm undo-btn" aria-pressed={reverted} onClick={() => setReverted(r => !r)}>
            <span className="undo-label">{reverted ? <Redo2 size={16} aria-hidden /> : <Undo2 size={16} aria-hidden />}{reverted ? "Redo Claude's turn" : "Undo Claude's turn"}</span>
          </button>
        </div>
      </aside>
    </div>
    <AgentRail />
  </section>;
}

type Theme = 'dark' | 'light' | 'warm';
const themes = [
  { id: 'dark', label: 'Dark', icon: <Moon size={14} aria-hidden /> },
  { id: 'light', label: 'Light', icon: <Sun size={14} aria-hidden /> },
  { id: 'warm', label: 'Warm', icon: <Sunset size={14} aria-hidden /> },
] as const;
const selector = { dark: '.dark', light: ':root', warm: '[data-theme="warm"]' };
const proofIcon = { '$0': Scale, '~6k': Layers, '75,953': Activity } as const;

// Chapter 2: a live theme flip and a checklist you can tick, the folder and its Git log, then the only numbers we have.
export function ThemesChapter() {
  const [theme, setTheme] = useState<Theme>('dark');
  const [done, setDone] = useState([true, true, false]);
  const count = done.filter(Boolean).length;
  return <section className="chapter" data-land data-reveal>
    <div className="chapter-head">
      <h2>Token themes and plain folders</h2>
      <p>Switch themes live, export them to shadcn, and keep every file in ~/Documents/chort with Git as the history.</p>
    </div>
    <div className="themes-grid">
      <div className="themes-card">
        <div className="themes-bar"><Segmented items={themes} value={theme} onChange={setTheme} label="Theme" /><span className="mono">{selector[theme]}</span></div>
        <div className="demo release" data-demo={theme}>
          <div className="release-head">
            <span className="release-title"><Rocket size={16} strokeWidth={1.75} aria-hidden />Release {release.version}</span>
            {' '}
            <span className="mono release-count">{count} of {releaseTasks.length}</span>
          </div>
          <div className="release-track"><div className="release-bar" style={{ transform: `scaleX(${count / releaseTasks.length})` }} /></div>
          <ul className="release-list">
            {releaseTasks.map((title, i) => <li key={title}>
              <button type="button" className={`task${done[i] ? ' is-done' : ''}`} aria-pressed={done[i]} onClick={() => setDone(d => d.map((v, j) => j === i ? !v : v))}>
                <span className="task-icon"><CircleCheck size={16} aria-hidden /><CircleDashed size={16} aria-hidden /></span>
                <span className="task-title">{title}</span>
                <span className="task-status">{done[i] ? 'Done' : 'In progress'}</span>
              </button>
            </li>)}
          </ul>
          <div className="release-actions"><span>Preview notes</span><span className="release-publish">Publish release</span></div>
        </div>
      </div>
      <div className="folder">
        <div className="folder-head mono"><Folder size={16} aria-hidden />~/Documents/chort</div>
        <ul className="folder-files">
          {files.map(f => <li key={f.name}>{f.kind === 'code' ? <FileCode2 size={16} className="is-code" aria-hidden /> : <PenTool size={16} aria-hidden />}<span>{f.name}</span><span className="mono">{f.note}</span></li>)}
        </ul>
        <ol className="folder-log">
          {commits.map(c => <li key={c.hash}><GitCommitHorizontal size={16} aria-hidden /><span className="mono">{c.hash}</span><span className="folder-msg">{c.text}</span><span className="mono">{c.when}</span></li>)}
        </ol>
      </div>
    </div>
    <dl className="proof">
      {proof.map(p => {
        const Icon = proofIcon[p.value];
        return <div key={p.value}><dt><Icon size={15} strokeWidth={1.5} aria-hidden />{p.value}</dt><dd>{p.label}</dd></div>;
      })}
    </dl>
  </section>;
}
