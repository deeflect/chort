import { useState, type ReactNode } from 'react';
import { Bird, CircleCheck, Code2, FileCode2, FileJson, FileText, FolderOpen, Frame, HardDrive, LayoutGrid, MessageSquare, MousePointer2, MousePointerClick, Palette, PanelTop, PenTool, Square, Type } from 'lucide-react';
import { GlyphMark } from './GlyphMark.tsx';
import { AgentCursor, CommentPin, Segmented, SelectionBox } from './ui.tsx';

type Mode = 'design' | 'code';
const modes = [
  { id: 'design', label: 'Design', icon: <PenTool size={16} strokeWidth={1.75} aria-hidden /> },
  { id: 'code', label: 'Code (Beta)', icon: <Code2 size={16} strokeWidth={1.75} aria-hidden /> },
] as const;

// One frame, two modes. Both panels share one grid cell and cross-fade, so the frame never changes height.
export function Workbench() {
  const [mode, setMode] = useState<Mode>('design');
  return <section className="workbench" aria-label="Workbench" data-land data-reveal>
    <Segmented items={modes} value={mode} onChange={setMode} label="Mode" />
    <div className="wb-frame">
      <Panel on={mode === 'design'}><Design /></Panel>
      <Panel on={mode === 'code'}><Code /></Panel>
    </div>
  </section>;
}

const Panel = ({ on, children }: { on: boolean; children: ReactNode }) =>
  <div className={`wb-panel${on ? ' is-on' : ''}`} role="tabpanel" inert={!on} aria-hidden={!on}>{children}</div>;

// Kestrel, a fictional notes app's landing: the screen the workbench edits in Design and renders in Code.
type Node = 'Landing' | 'Nav' | 'Hero' | 'Primary CTA' | 'Preview';
const tiles = [
  { Icon: HardDrive, title: 'Local first', note: 'Files never leave your Mac' },
  { Icon: FileText, title: 'Plain Markdown', note: 'Open them in any editor' },
];
function Kestrel({ selected, className = '' }: { selected?: Node; className?: string }) {
  const sel = (node: Node) => selected === node && <SelectionBox agent={node === 'Primary CTA' ? 'Claude' : undefined} />;
  return <div className={`demo kestrel ${className}`} data-demo="light">
    <div className="k-nav">
      <span className="k-brand"><Bird size={14} aria-hidden />Kestrel</span>
      <span className="k-links"><span>Features</span><span>Docs</span><span>Download</span></span>
      {sel('Nav')}
    </div>
    <div className="k-hero">
      <span className="k-title">Notes that stay<br />on your drive</span>
      <span className="k-sub">Plain Markdown in a folder you pick. Works offline.</span>
      <span className="k-cta-slot">
        <span className="k-cta"><FolderOpen size={14} aria-hidden />Open folder</span>
        {sel('Primary CTA')}
      </span>
      {sel('Hero')}
    </div>
    <div className="k-tiles">
      {tiles.map(({ Icon, title, note }) => <div key={title} className="k-tile">
        <Icon size={16} strokeWidth={1.5} aria-hidden /><span className="k-tile-title">{title}</span><span className="k-tile-note">{note}</span>
      </div>)}
      {sel('Preview')}
    </div>
    {sel('Landing')}
  </div>;
}

const tools = [MousePointer2, Frame, Square, Type, MessageSquare];
const layers: { name: Node; Icon: typeof Frame; depth: number; layout: string; gap: string; radius: string; fill: string; text: string }[] = [
  { name: 'Landing', Icon: Frame, depth: 0, layout: 'Column', gap: '24', radius: '0', fill: '--background', text: '--foreground' },
  { name: 'Nav', Icon: PanelTop, depth: 1, layout: 'Row', gap: '12', radius: '0', fill: '--background', text: '--muted' },
  { name: 'Hero', Icon: Type, depth: 1, layout: 'Column', gap: '12', radius: '0', fill: '--background', text: '--foreground' },
  { name: 'Primary CTA', Icon: MousePointerClick, depth: 2, layout: 'Row', gap: '6', radius: '10', fill: '--primary', text: '--primary-foreground' },
  { name: 'Preview', Icon: LayoutGrid, depth: 1, layout: 'Grid', gap: '12', radius: '10', fill: '--card', text: '--foreground' },
];

// Design mode: layers, a live artboard on the dotted canvas, and the inspector. Hover a layer to preview it, click to select it.
function Design() {
  const [selected, setSelected] = useState<Node>('Primary CTA');
  const [hovered, setHovered] = useState<Node | null>(null);
  const shown = layers.find(l => l.name === (hovered ?? selected))!;
  return <div className="wb-mode">
    <div className="wb-bar">
      <span className="wb-crumbs"><GlyphMark size={16} state="idle" tone="mark" /><span>Kestrel</span><span>/</span><span className="is-current">Landing</span></span>
      <span className="wb-tools">{tools.map((Icon, i) => <span key={i} className={i === 0 ? 'is-on' : undefined}><Icon size={14} aria-hidden /></span>)}</span>
      <span className="wb-status"><GlyphMark size={14} state="working" tone="mark" />Claude is working</span>
    </div>
    <div className="wb-grid wb-grid-design">
      <aside className="wb-side">
        <span className="wb-side-title">Layers</span>
        <div className="layers" onPointerLeave={() => setHovered(null)}>
          {layers.map(({ name, Icon, depth }) => <button key={name} type="button" className={`layer${name === shown.name ? ' is-on' : ''}`} aria-pressed={name === selected}
            style={{ paddingLeft: 8 + depth * 12 }} onPointerEnter={e => { if (e.pointerType === 'mouse') setHovered(name); }} onFocus={() => setHovered(name)} onBlur={() => setHovered(null)}
            onClick={() => setSelected(name)}><Icon size={14} aria-hidden />{name}</button>)}
        </div>
      </aside>
      <div className="wb-canvas dots">
        <div className="wb-board">
          <span className="wb-board-label">Landing <span className="mono">1280 × 820</span></span>
          <Kestrel selected={shown.name} className="board-shadow" />
          <AgentCursor name="Claude" className="wb-cursor" />
          <CommentPin text="Make the button solid red" className="wb-pin" />
        </div>
      </div>
      <aside className="wb-inspector">
        <span className="ins-title">{shown.name}</span>
        <Row label="Layout" value={shown.layout} />
        <Row label="Gap" value={shown.gap} />
        <Row label="Radius" value={shown.radius} />
        <hr />
        <span className="ins-label">Fill</span>
        <span className="ins-field" data-demo="light"><span className="swatch" style={{ background: swatch[shown.fill] }} /><span className="mono">{shown.fill}</span></span>
        <span className="ins-label">Token</span>
        <span className="ins-field"><span className="mono">{shown.text}</span></span>
        <span className="ins-label">Export</span>
        <span className="ins-chips">{['JSX', 'Tailwind', 'shadcn'].map(t => <span key={t}>{t}</span>)}</span>
      </aside>
    </div>
  </div>;
}

const swatch: Record<string, string> = { '--background': 'var(--demo-bg)', '--card': 'var(--demo-card)', '--primary': 'var(--demo-accent)' };

const Row = ({ label, value }: { label: string; value: string }) =>
  <div className="ins-row"><span>{label}</span><span className="mono">{value}</span></div>;

// A read-only code view with line numbers and quiet syntax colour. Enough grammar for the TSX and CSS samples.
const RULES: [RegExp, string][] = [[/^"[^"]*"/, 'tk-str'], [/^<\/?[A-Za-z][\w.]*/, 'tk-tag'], [/^\b(?:export|function|return|const|import|from)\b/, 'tk-key'], [/^--[\w-]+/, 'tk-key'], [/^@\w+/, 'tk-key'], [/^#[0-9a-f]{6}\b/i, 'tk-str']];
const NEXT = /"|<|\b(?:export|function|return|const|import|from)\b|--|@|#/;
function paint(line: string) {
  const out: { text: string; cls?: string }[] = [];
  let rest = line;
  while (rest) {
    const hit = RULES.map(([re, cls]) => [re.exec(rest)?.[0], cls] as const).find(([m]) => m);
    const cut = hit ? hit[0]!.length : Math.max(1, rest.slice(1).search(NEXT) + 1 || rest.length);
    out.push({ text: rest.slice(0, cut), cls: hit?.[1] });
    rest = rest.slice(cut);
  }
  return out;
}
const CodeLines = ({ lines, highlight }: { lines: readonly string[]; highlight: number }) =>
  <pre className="code">{lines.map((line, i) => <div key={i} className={highlight === i + 1 ? 'is-hl' : undefined}>
    <span className="code-n">{i + 1}</span><code>{paint(line).map((p, j) => <span key={j} className={p.cls}>{p.text}</span>)}</code>
  </div>)}</pre>;

const sources = {
  'landing.board.tsx': { highlight: 8, lines: ['export function Landing() {', '  return (', '    <main className="bg-background p-5">', '      <Nav brand="Kestrel" />', '      <h1 className="text-2xl font-semibold">', '        Notes that stay on your drive', '      </h1>', '      <Button tone="primary">', '        Open folder', '      </Button>', '      <Preview tiles={tiles} />', '    </main>', '  );', '}'] },
  'tokens.css': { highlight: 6, lines: ['@theme {', '  --color-background: #f4f4f2;', '  --color-card: #ffffff;', '  --color-foreground: #18181a;', '  --color-muted: #66666b;', '  --color-primary: #c13a33;', '  --color-primary-foreground: #ffffff;', '  --radius-control: 10px;', '}', '', '.dark {', '  --color-background: #141414;', '  --color-card: #1c1c1c;', '}'] },
} as const;
type File = keyof typeof sources;
const tree: { name: string; file?: File; Icon: typeof Frame }[] = [
  { name: 'boards/landing.board.tsx', file: 'landing.board.tsx', Icon: FileCode2 },
  { name: 'ui/Button.tsx', Icon: FileCode2 },
  { name: 'tokens.css', file: 'tokens.css', Icon: Palette },
  { name: 'chort.json', Icon: FileJson },
];

// Code (Beta): the board's source beside its live render and the Technical System strip. The tabs and the file tree switch the source.
function Code() {
  const [file, setFile] = useState<File>('landing.board.tsx');
  return <div className="wb-mode">
    <div className="wb-bar wb-tabs">
      {(Object.keys(sources) as File[]).map(name => <button key={name} type="button" className={`wb-tab${name === file ? ' is-on' : ''}`} aria-pressed={name === file} onClick={() => setFile(name)}>
        {name === 'tokens.css' ? <Palette size={14} aria-hidden /> : <FileCode2 size={14} aria-hidden />}{name}</button>)}
      <span className="wb-project mono">Kestrel.chort-code</span>
    </div>
    <div className="wb-grid wb-grid-code">
      <aside className="wb-side">
        <span className="wb-side-title">Files</span>
        {tree.map(({ name, file: target, Icon }) => target
          ? <button key={name} type="button" className={`file${target === file ? ' is-on' : ''}`} aria-pressed={target === file} onClick={() => setFile(target)}><Icon size={14} aria-hidden /><span>{name}</span></button>
          : <span key={name} className="file"><Icon size={14} aria-hidden /><span>{name}</span></span>)}
      </aside>
      <div className="wb-source">
        {(Object.keys(sources) as File[]).map(name => <div key={name} className={`wb-source-file${name === file ? ' is-on' : ''}`} aria-hidden={name !== file}>
          <CodeLines {...sources[name]} />
        </div>)}
      </div>
      <div className="wb-render">
        <div className="wb-render-bar"><span>Board <span className="is-current">Landing</span></span><span className="mono">1440</span></div>
        <div className="wb-render-canvas dots"><Kestrel className="board-shadow kestrel-small" /></div>
        <div className="wb-system">
          <span className="wb-side-title">Technical System</span>
          <div className="wb-system-chips" data-demo="light">
            {['--background', '--card', '--primary'].map(t => <span key={t}><span className="swatch" style={{ background: swatch[t] }} />{t}</span>)}
          </div>
        </div>
      </div>
    </div>
    <div className="wb-term mono">
      <span className="wb-term-cmd">$ chort code check</span>
      <span className="wb-term-ok"><CircleCheck size={14} aria-hidden />0 issues</span>
      <span className="wb-term-stack">React 19 · Tailwind v4</span>
    </div>
  </div>;
}
