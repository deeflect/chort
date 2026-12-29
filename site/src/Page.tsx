import { useEffect, useLayoutEffect, useState } from 'react';
import { ArrowDownToLine, ArrowRight } from 'lucide-react';
import { annoyances } from './fixtures.ts';
import { GlyphMark } from './GlyphMark.tsx';
import { href, links } from './links.ts';
import { useAgent } from './agent.ts';
import { Footer, Nav, NAV_GLYPH } from './Chrome.tsx';
import { startArrival } from './arrival.ts';
import { useBuild } from './firstLoad.ts';
import { BuildChrome } from './BuildChrome.tsx';
import { Hero } from './Hero.tsx';
import { Workbench } from './Workbench.tsx';
import { AgentsChapter, ThemesChapter } from './Chapters.tsx';
import { Profile } from './Profile.tsx';
import { Proof } from './Proof.tsx';
import { faq } from './faq.ts';
import { AgentRail, GitHubMark } from './ui.tsx';
import './site.css';

export function Page() {
  useLayoutEffect(startArrival, []); // before any effect reads html.arrive
  const { owner } = useAgent();
  const build = useBuild();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const check = () => setScrolled(scrollY > 0);
    check();
    addEventListener('scroll', check, { passive: true });
    return () => removeEventListener('scroll', check);
  }, []);
  useReveal(!build.on);
  return <>
    <div className="loader" aria-hidden><GlyphMark size={NAV_GLYPH} state="working" tone="mark" /></div>
    <BuildChrome />
    <div className="stage">
      <Nav home scrolled={scrolled} glyph={<span className="nav-glyph"><GlyphMark size={NAV_GLYPH} state={owner ? 'working' : 'idle'} tone="mark" /></span>} />
      <main>
        <Hero />
        <Workbench />
        <AgentsChapter />
        <ThemesChapter />
        <Proof />
        <Why />
        <Faq />
        <Close />
      </main>
      <Footer home />
    </div>
  </>;
}

// Below-fold blocks fade and rise once when about 15% is in view. Only blocks still below the fold at start are touched, so the
// prerender and anything already on screen never hide; never during the first-load build, never twice.
function useReveal(ready: boolean) {
  useEffect(() => {
    if (!ready || document.documentElement.classList.contains('building') || typeof IntersectionObserver === 'undefined') return;
    const els = [...document.querySelectorAll<HTMLElement>('[data-reveal]')].filter(el => el.getBoundingClientRect().top > innerHeight);
    const watch = new IntersectionObserver(entries => entries.forEach(entry => {
      if (!entry.isIntersecting) return;
      watch.unobserve(entry.target);
      entry.target.classList.remove('is-hidden');
    }), { threshold: 0.15 });
    els.forEach(el => { el.classList.add('reveal', 'is-hidden'); watch.observe(el); });
    return () => { watch.disconnect(); els.forEach(el => el.classList.remove('is-hidden')); };
  }, [ready]);
}

function Why() {
  return <section className="why" data-land data-reveal>
    <h2>What annoyed me enough to build it</h2>
    <Profile />
    <ul className="pains">
      {annoyances.map(row => <li key={row.old}><s>{row.old}</s><ArrowRight size={16} aria-hidden /><span>{row.now}</span></li>)}
    </ul>
  </section>;
}

function Faq() {
  return <section className="why" data-land data-reveal>
    <h2>Questions</h2>
    <dl className="faq">
      {faq.map(item => <div key={item.q}><dt>{item.q}</dt><dd>{item.a}</dd></div>)}
    </dl>
  </section>;
}

function Close() {
  return <section className="close" data-land data-reveal>
    <div className="call">
      <div className="call-top">
        <GlyphMark size={40} state="working" tone="on-mark" label="chort" />
        <h2>Stop paying for<br />moving rectangles</h2>
        <div className="actions">
          <a className="btn btn-ink" href={href(links.download)} data-umami-event="cta" data-umami-event-target="download"><ArrowDownToLine size={16} strokeWidth={2} aria-hidden />Download for Mac</a>
          <a className="btn btn-veil" href={links.repo} target="_blank" rel="noreferrer"><GitHubMark />GitHub</a>
        </div>
      </div>
      <div className="call-band">
        <AgentRail tone="marks" />
        <p><span>No account. No call limits.</span><span>Free beta. Open source under AGPL-3.0.</span></p>
      </div>
    </div>
  </section>;
}
