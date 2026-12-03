import { Globe } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { links } from './links.ts';

const GITHUB = 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';
export const GitHub = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={GITHUB} /></svg>;
const X = () => <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" /></svg>;

// From deeflect.com (2026-11-16): the page title's name, the intro line, and its links.
const NAME = 'Dmitry (Dee) Kargaev';
const ROLE = 'Design engineer';
const LINE = 'Ex-product designer in fintech. Now I design and build products.';
const ROWS = [
  { icon: <Globe size={16} />, label: 'Website', handle: 'deeflect.com', to: links.author },
  { icon: <GitHub />, label: 'GitHub', handle: '@deeflect', to: links.deeGithub },
  { icon: <X />, label: 'X', handle: '@deeflectcom', to: links.deeX },
];

// "Dee" as a link to deeflect.com; hover or focus opens a small profile card on the app's popover surface. Esc or leaving closes it.
export function Profile({ children, className = '' }: { children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const show = () => { clearTimeout(timer.current); setOpen(true); };
  const hide = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setOpen(false), 150); }; // time to cross the gap into the card
  useEffect(() => {
    if (!open) return;
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    addEventListener('keydown', escape);
    return () => removeEventListener('keydown', escape);
  }, [open]);
  return <span className="profile" onPointerEnter={show} onPointerLeave={hide} onFocus={show}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}>
    <a className={`interactive ${className}`} href={links.author} target="_blank" rel="noopener">{children}</a>
    {open && <div className="profile-card">
      <div className="profile-head">
        <span className="avatar"><img src="/dee.jpg" alt="" width={40} height={40} /></span>
        <span className="profile-who"><span className="profile-name">{NAME}</span><span className="profile-role">{ROLE}</span></span>
      </div>
      <p className="profile-line">{LINE}</p>
      <ul className="profile-links">
        {ROWS.map(row => <li key={row.label}><a className="profile-link interactive" href={row.to} target="_blank" rel="noopener">
          <span className="profile-icon">{row.icon}</span><span>{row.label}</span><span className="mono">{row.handle}</span>
        </a></li>)}
      </ul>
    </div>}
  </span>;
}
