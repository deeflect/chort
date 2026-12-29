import type { ReactNode } from 'react';
import { ArrowUpRight, BookOpen, ScrollText } from 'lucide-react';
import { GlyphMark } from './GlyphMark.tsx';
import { href, links } from './links.ts';
import { GitHubMark } from './ui.tsx';

// The nav pill and the footer, shared by the landing (hydrated, home) and every other page (static, brand links home).
// The landing styles them from site.css, the other pages from styles/doc.css.

// A frosted glass pill; once the page scrolls under it (.is-scrolled) it deepens. The landing drives `scrolled` from React,
// the other pages from the inline script in Doc.astro. The landing passes its live glyph; the others show it idle.
export const NAV_GLYPH = 24;
export function Nav({ glyph = <span className="nav-glyph"><GlyphMark size={NAV_GLYPH} state="idle" tone="mark" /></span>, home = false, scrolled = false }: { glyph?: ReactNode; home?: boolean; scrolled?: boolean }) {
  const brand = <>{glyph}<span>chort</span><span className="beta">Beta</span></>;
  return <header className={`nav${scrolled ? ' is-scrolled' : ''}`}>
    <nav className="nav-row" aria-label="Main" data-land>
      {home ? <div className="nav-brand">{brand}</div> : <a className="nav-brand" href="/" aria-label="chort home">{brand}</a>}
      <a className="nav-link nav-github" href={links.repo} target="_blank" rel="noreferrer" aria-label="chort on GitHub"><GitHubMark /><span>GitHub</span></a>
      <a className="nav-link nav-text" href={href(links.changelog)}>Changelog</a>
      <a className="nav-link nav-text" href={href(links.guides)}>Guides</a>
      <a className="nav-download" href={href(links.download)} data-umami-event="cta" data-umami-event-target="download">Download</a>
    </nav>
  </header>;
}

export function Footer({ home = false }: { home?: boolean }) {
  const brand = <><GlyphMark size={22} state="idle" tone="fg-2" /><span>chort</span></>;
  return <footer className="footer">
    <div className="footer-row" data-land="footer">
      <div className="footer-who">
        {home ? <div className="footer-brand">{brand}</div> : <a className="footer-brand" href="/">{brand}</a>}
        <span className="footer-by">Made by <a className="footer-dee" href={links.author} target="_blank" rel="author noopener">Dee Kargaev<ArrowUpRight size={12} strokeWidth={1.5} aria-hidden /></a> · open to contracts</span>
      </div>
      <nav className="footer-nav" aria-label="Footer">
        <a className="footer-link" href={links.repo} target="_blank" rel="noreferrer"><GitHubMark size={14} />GitHub</a>
        <a className="footer-link" href={href(links.changelog)}><ScrollText size={14} strokeWidth={1.5} aria-hidden />Changelog</a>
        <a className="footer-link" href={href(links.guides)}><BookOpen size={14} strokeWidth={1.5} aria-hidden />Guides</a>
      </nav>
    </div>
    <div className="footer-limits" data-land="footer">
      <a className="footer-link" href="/guides">Articles</a>
      <span className="footer-legal">Open source under AGPL-3.0.<span className="mono">2026</span></span>
    </div>
  </footer>;
}
