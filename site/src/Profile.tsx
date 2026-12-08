import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { ArrowUpRight, Globe } from 'lucide-react';
import { links } from './links.ts';
import { Avatar, GitHubMark, XMark } from './ui.tsx';

// From deeflect.com (2026-11-16): the page title's name, the intro line, and its links.
const NAME = 'Dmitry (Dee) Kargaev';
const ROLE = 'Design engineer';
const LINE = 'Ex-product designer in fintech. Now I design and build products.';
const ROWS = [
  { icon: <Globe size={16} aria-hidden />, label: 'Website', handle: 'deeflect.com', to: links.author },
  { icon: <GitHubMark />, label: 'GitHub', handle: '@deeflect', to: links.deeGithub },
  { icon: <XMark />, label: 'X', handle: '@deeflectcom', to: links.deeX },
];
const EXIT = 130; // the card's exit, ms (site.css .profile-card)

// "Dee, design engineer" opens a frosted glass card from the trigger: on hover (with a bridge to the card), keyboard focus or click.
// Leaving, an outside press or Esc closes it. The card mounts only while open or leaving, so the prerender has none.
export function Profile() {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const [pinned, setPinned] = useState(false);
  const open = hover || focus || pinned;
  const [mounted, setMounted] = useState(false);
  const [shown, setShown] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined);
  const close = () => { clearTimeout(leave.current); setHover(false); setFocus(false); setPinned(false); };

  useEffect(() => {
    if (open) {
      setMounted(true);
      let frame = requestAnimationFrame(() => { frame = requestAnimationFrame(() => setShown(true)); }); // one frame at the start state, so the entrance transitions
      return () => cancelAnimationFrame(frame);
    }
    setShown(false);
    const gone = setTimeout(() => setMounted(false), EXIT);
    return () => clearTimeout(gone);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    const out = (e: globalThis.PointerEvent) => { if (!root.current?.contains(e.target as Node)) close(); };
    addEventListener('keydown', key);
    addEventListener('pointerdown', out);
    return () => { removeEventListener('keydown', key); removeEventListener('pointerdown', out); };
  }, [open]);
  useEffect(() => () => clearTimeout(leave.current), []);

  const enter = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; clearTimeout(leave.current); setHover(true); };
  const exit = (e: PointerEvent) => { if (e.pointerType !== 'mouse') return; clearTimeout(leave.current); leave.current = setTimeout(() => setHover(false), 150); };
  // The glass catches the pointer: a soft light follows it across the card (CSS vars, no re-render).
  const light = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    e.currentTarget.style.setProperty('--gx', `${e.clientX - box.left}px`);
    e.currentTarget.style.setProperty('--gy', `${e.clientY - box.top}px`);
  };

  return <span ref={root} className="profile" onPointerEnter={enter} onPointerLeave={exit}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false); }}>
    <button type="button" className={`profile-trigger${open ? ' is-open' : ''}`} aria-expanded={open} aria-haspopup="dialog"
      onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setFocus(true); }}
      onClick={() => { if (pinned) close(); else setPinned(true); }}>
      <Avatar size={32} /><span><span className="profile-dee">Dee</span>, design engineer</span>
    </button>
    {mounted && <div className={`profile-card${shown ? ' is-shown' : ''}`} role="dialog" aria-label={NAME} onPointerMove={light}>
      <div className="profile-head">
        <Avatar size={40} />
        <span className="profile-who"><span className="profile-name">{NAME}</span><span className="profile-role">{ROLE}</span></span>
      </div>
      <p className="profile-line">{LINE}</p>
      <ul className="profile-links">
        {ROWS.map(row => <li key={row.label}><a className="profile-link" href={row.to} target="_blank" rel="noopener">
          <span className="profile-icon">{row.icon}</span><span>{row.label}</span><span className="mono">{row.handle}</span><ArrowUpRight size={14} className="profile-out" aria-hidden />
        </a></li>)}
      </ul>
    </div>}
  </span>;
}
