import { useRef, useState } from 'react';
import { ArrowDownToLine, Laptop, Scale, Tag } from 'lucide-react';
import { release } from './fixtures.ts';
import { GlyphMark } from './GlyphMark.tsx';
import { href, links } from './links.ts';
import { CommentPin, GitHubMark, useMeasure } from './ui.tsx';

const meta = [
  { Icon: Tag, text: `v${release.version}` },
  { Icon: Laptop, text: 'Apple silicon' },
  { Icon: Scale, text: 'AGPL-3.0' },
];

// The key word wears chort's own selection, as on the OG card. Clicking it toggles the selection; the labels are
// pseudo-elements, so the heading's text stays "Agents draw. You direct".
function SelectionFrame({ children }: { children: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const dims = useMeasure(box);
  const [selected, setSelected] = useState(true);
  return <span className={`frame${selected ? ' is-selected' : ''}`}>
    <button type="button" className="frame-word" aria-pressed={selected} onClick={() => setSelected(s => !s)}>{children}</button>
    <span ref={box} className="frame-box" aria-hidden>
      <span className="sel-handle" data-at="tl" /><span className="sel-handle" data-at="tr" /><span className="sel-handle" data-at="bl" /><span className="sel-handle" data-at="br" />
      <span className="frame-tag" data-text="Claude"><GlyphMark state="working" size={13} tone="on-mark" /></span>
      <span className="frame-dims" data-text={dims} />
      <span className="frame-fill">
        <span className="frame-fill-chip" data-text="Fill"><span className="swatch" /></span>
        <span className="frame-fill-hex" data-text="#D6453D" />
        <span className="frame-fill-alpha" data-text="100%" />
      </span>
    </span>
  </span>;
}

export function Hero() {
  return <section className="hero" data-land>
    <h1 className="hero-title">
      Agents <SelectionFrame>draw.</SelectionFrame>
      <br />
      <span className="hero-direct">You direct<CommentPin text="Make draw red" className="hero-pin" /></span>
    </h1>
    <p className="hero-lead">A design canvas on your Mac where agents build real HTML and live React, and you steer them with comments.</p>
    <div className="actions">
      <a className="btn btn-ink" href={href(links.download)} data-umami-event="cta" data-umami-event-target="download"><ArrowDownToLine size={16} strokeWidth={2} aria-hidden />Download for Mac</a>
      <a className="btn btn-outline" href={links.repo} target="_blank" rel="noreferrer"><GitHubMark />GitHub</a>
    </div>
    <ul className="hero-meta">
      {meta.map(({ Icon, text }) => <li key={text}><Icon size={14} strokeWidth={1.5} aria-hidden />{text}</li>)}
    </ul>
  </section>;
}
