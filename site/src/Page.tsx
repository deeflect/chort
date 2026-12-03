import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Download, FlaskConical, Laptop, Tag } from 'lucide-react';
import { Logo } from '../../src/web/app/ui/Logo.tsx';
import { GlyphMark } from './GlyphMark.tsx';
import { AppPreview } from './AppPreview.tsx';
import { Bento } from './Bento.tsx';
import { href, links } from './links.ts';
import { useAgent } from './agent.ts';
import { Comet } from './WorkingOutline.tsx';
import { Pin } from './Pin.tsx';
import { Profile } from './Profile.tsx';
import { Swap } from './Swap.tsx';
import { Footer, Nav } from './Chrome.tsx';
import { startArrival, useLoader } from './arrival.ts';
import { BuildChrome } from './BuildChrome.tsx';
import './site.css';

const NAV_GLYPH = 36; // the nav pill's glyph, and the loader that lands on it


export function Page() {
  useLayoutEffect(startArrival, []); // before the preview's effect reads html.arrive
  const { owner } = useAgent();
  const loader = useLoader();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const check = () => setScrolled(scrollY > 0);
    check();
    addEventListener('scroll', check, { passive: true });
    return () => removeEventListener('scroll', check);
  }, []);
  return <>
    <div className="loader" aria-hidden><GlyphMark size={NAV_GLYPH} state={loader} /></div>
    <BuildChrome />
    <div className="stage">
    <Nav home scrolled={scrolled} glyph={<span className="nav-glyph"><GlyphMark size={NAV_GLYPH} state={owner ? 'working' : 'idle'} /></span>} />
    <main>
      <Hero />
      <div className="preview-wrap" data-land><AppPreview /></div>
      <Bento />
      <Why />
      <Close />
    </main>
    <Footer home />
    </div>
  </>;
}

function Hero() {
  return <section className="hero">
    <div className="hero-block" data-comet="hero">
    <Comet block="hero" radius={12} />
    <div className="hero-head">
      <h1 className="hero-line" data-land="h1">
        <span className="hero-row">Agents draw. You direct</span>
        <span className="hero-row"><Swap id="nobody" /></span>
      </h1>
      <Pin id="hero" land="h1" style={{ right: -32, top: 0 }} />
    </div>
    <div className="hero-sub" data-land>
      <p className="lead">chort is a design canvas for AI coding agents. Real HTML and CSS, on your disk</p>
      <ul className="facts">
        <li><span className="fact-icon"><Laptop size={14} strokeWidth={1.5} aria-hidden /></span>macOS (Apple silicon)</li>
        <li><span className="fact-icon"><Tag size={14} strokeWidth={1.5} aria-hidden /></span>v0.1<span className="beta">Beta</span></li>
        <li><span className="fact-icon"><FlaskConical size={14} strokeWidth={1.5} aria-hidden /></span><Swap id="early" /></li>
      </ul>
    </div>
    </div>
  </section>;
}

const PAINS: [string, ReactNode][] = [
  ['A monthly fee to move rectangles', '$0 during beta'],
  ['Handing agents a picture of a button', 'The board is the HTML'],
  ['Pasting the brief into every chat', 'Comments the agent reads'],
  ['One bad turn, an hour of cleanup', 'Undo the whole turn'],
  ['Agents guessing how the tool works', 'Tools cut from real sessions'],
  ["My work on someone else's server", <Swap id="folder" />],
];

function Why() {
  return <section className="why">
    <div className="why-title" data-land>
      <div className="author"><span className="avatar"><img src="/dee.jpg" alt="" width={40} height={40} /></span><Profile className="text-link">Dee, design engineer</Profile></div>
      <h2>What annoyed me enough to build it</h2>
    </div>
    <div className="pains-block" data-comet="pains">
    <Comet block="pains" radius={12} />
    <ul className="pains">
      {PAINS.map(([was, now], index) => <li key={was} data-land><s>{index === 0 ? <span className="pin-host">{was}<Pin id="pains" style={{ right: -32, top: -8 }} /></span> : was}</s><span>{now}</span></li>)}
    </ul>
    </div>
  </section>;
}

function Close() {
  const working = useAgent().block === 'close';
  return <section className="close">
    <div className="close-block" data-comet="close">
    <Comet block="close" radius={32} />
    <div className="call" data-land>
      <div className="call-top">
        <div className="call-text">
          <GlyphMark size={56} state={working ? 'working' : 'idle'} tone="on-mark" />
          <h2><Swap id="close" /></h2>
        </div>
        <div className="call-actions" data-land>
          <a className="cta cta-solid interactive" href={href(links.download)}><Download size={16} strokeWidth={1.5} aria-hidden />Download</a>
          <p className="cta-note">Free beta. Open source under AGPL-3.0.</p>
        </div>
      </div>
      <div className="call-band">
        <p className="works">Works with<Logo client="claude-code" size={14} />Claude Code,<Logo client="codex" size={14} />Codex and any MCP agent</p>
        <p>No account. No call limits.</p>
      </div>
    </div>
    </div>
  </section>;
}
