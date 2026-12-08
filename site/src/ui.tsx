import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Check, MousePointer2 } from 'lucide-react';
import { Logo } from '../../src/web/app/ui/Logo.tsx';
import { agents } from './fixtures.ts';
import { GlyphMark } from './GlyphMark.tsx';

// The landing's small shared pieces: brand marks, the avatar, chort's selection and pins, the segmented switch, the agent rail.
const GITHUB = 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12';
const X = 'M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z';

export const GitHubMark = ({ size = 16 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={GITHUB} /></svg>;
export const XMark = ({ size = 14 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden><path d={X} /></svg>;

export const Avatar = ({ size }: { size: number }) =>
  <span className="avatar" style={{ width: size, height: size }}><img src="/dee.jpg" alt="" width={size} height={size} /></span>;

// A pinned comment as chort draws it: the avatar in a vermilion teardrop, the note in a bubble. Decoration, so its text is a
// pseudo-element: it stays out of the heading's text and the page's copy.
export const CommentPin = ({ text, className = '' }: { text: string; className?: string }) =>
  <span className={`cpin ${className}`} aria-hidden>
    <span className="cpin-tear"><Avatar size={28} /></span>
    <span className="cpin-note" data-text={text}><span className="cpin-check"><Check size={14} strokeWidth={2} /></span></span>
  </span>;

// chort's selection over a canvas node: hairline, four handles, an optional agent tag and the node's measured size.
export function SelectionBox({ agent, className = '' }: { agent?: string; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const dims = useMeasure(box);
  return <span ref={box} className={`selbox ${className}`} aria-hidden>
    <span className="sel-handle" data-at="tl" /><span className="sel-handle" data-at="tr" /><span className="sel-handle" data-at="bl" /><span className="sel-handle" data-at="br" />
    {agent && <span className="sel-tag" data-text={agent}><GlyphMark state="working" size={11} tone="on-mark" /></span>}
    <span className="sel-dims" data-text={dims} />
  </span>;
}

// "W × H" of an element, live. Empty in the prerender, so nothing claims a size it has not measured.
export function useMeasure(ref: { current: HTMLElement | null }) {
  const [dims, setDims] = useState('');
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setDims(`${Math.round(el.offsetWidth)} × ${Math.round(el.offsetHeight)}`);
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [ref]);
  return dims;
}

export const AgentCursor = ({ name, className = '' }: { name: string; className?: string }) =>
  <span className={`acursor ${className}`} aria-hidden>
    <MousePointer2 size={18} strokeWidth={1.5} />
    <span className="acursor-name" data-text={name} />
  </span>;

type Item<T extends string> = { id: T; label: string; icon: ReactNode };

// Tabs with one thumb that slides between them (transform and width, measured); the panels swap on their own.
export function Segmented<T extends string>({ items, value, onChange, label }: { items: readonly Item<T>[]; value: T; onChange: (id: T) => void; label: string }) {
  const list = useRef<HTMLDivElement>(null);
  const [thumb, setThumb] = useState<{ x: number; w: number } | null>(null);
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const read = () => {
      const on = el.querySelector<HTMLElement>('[aria-selected="true"]');
      if (on) setThumb({ x: on.offsetLeft, w: on.offsetWidth });
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, [value]);
  useLayoutEffect(() => {
    if (!thumb || ready) return;
    const frame = requestAnimationFrame(() => setReady(true)); // the first placement lands without a slide
    return () => cancelAnimationFrame(frame);
  }, [thumb, ready]);
  return <div ref={list} role="tablist" aria-label={label} className={`seg${thumb ? ' is-measured' : ''}${ready ? ' is-ready' : ''}`}>
    <span className="seg-thumb" aria-hidden style={thumb ? { transform: `translateX(${thumb.x}px)`, width: thumb.w } : undefined} />
    {items.map(item => <button key={item.id} type="button" role="tab" aria-selected={item.id === value} className="seg-btn"
      onClick={() => onChange(item.id)}>{item.icon}{item.label}</button>)}
  </div>;
}

// The six first-class agents: a named list, or the bare marks on the red card.
export function AgentRail({ tone = 'list' }: { tone?: 'list' | 'marks' }) {
  return <ul className={`rail rail-${tone}`} aria-label="Supported agents">
    {agents.map(a => tone === 'marks'
      ? <li key={a.id} title={a.name}><span className="rail-mark" role="img" aria-label={a.name}><Logo client={a.id} size={20} /></span></li>
      : <li key={a.id}><Logo client={a.id} size={16} /><span>{a.name}</span></li>)}
  </ul>;
}
