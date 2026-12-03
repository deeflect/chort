import type { ReactNode } from 'react';
import { ArrowUpRight, Download, ScrollText } from 'lucide-react';
import { GlyphMark } from './GlyphMark.tsx';
import { href, links } from './links.ts';

// The nav pill and the footer, shared by the landing (hydrated, home) and every other page (static, brand links home).
// The landing styles them from site.css, the other pages from styles/doc.css.

// Flat at the top, the pill once the page scrolls under it: the landing drives `scrolled` from React, the other pages from
// the inline script in Doc.astro. The landing passes its live glyph; the others show it idle.
export function Nav({ glyph = <span className="nav-glyph"><GlyphMark size={36} state="idle" /></span>, home = false, scrolled = false }: { glyph?: ReactNode; home?: boolean; scrolled?: boolean }) {
  const brand = <>{glyph}<span>chort</span><span className="beta">Beta</span></>;
  return <header className={`nav${scrolled ? ' is-scrolled' : ''}`}>
    <div className="nav-row" data-land>
      {home ? <div className="nav-brand">{brand}</div> : <a className="nav-brand" href="/">{brand}</a>}
      <a className="btn btn-solid interactive" href={href(links.download)}><Download size={16} strokeWidth={1.5} aria-hidden />Download</a>
    </div>
  </header>;
}

export function Footer({ home = false }: { home?: boolean }) {
  const brand = <><GlyphMark size={28} state="idle" tone="fg-2" /><span>chort</span></>;
  return <footer className="footer">
    <div className="footer-row" data-land="footer">
      {home ? <div className="footer-brand">{brand}</div> : <a className="footer-brand" href="/">{brand}</a>}
      <div className="footer-by">Made by <a className="text-link footer-dee interactive" href={links.author} target="_blank" rel="noreferrer">Dee<ArrowUpRight size={12} strokeWidth={1.5} className="footer-out" aria-hidden /></a></div>
      <div className="footer-meta">
        <a className="footer-link interactive" href={links.repo} target="_blank" rel="noreferrer"><ArrowUpRight size={16} strokeWidth={1.5} aria-hidden />GitHub</a>
        <a className="footer-link interactive" href={href(links.changelog)}><ScrollText size={16} strokeWidth={1.5} aria-hidden />Changelog</a>
      </div>
    </div>
    <div className="footer-limits" data-land="footer"><p className="footer-reads"><a className="text-link interactive" href="/guides">Articles</a></p>
      <span className="footer-legal">Open source under AGPL-3.0.<span className="mono">2026</span></span></div>
  </footer>;
}
