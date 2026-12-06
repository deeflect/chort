import { useRef, useState, type ReactNode } from 'react';
import { Pause, Play, RotateCcw, type LucideIcon } from 'lucide-react';
import { Button, Checkbox, Field, Segmented, TextArea } from '../ui/controls.tsx';
import type { Pick } from './model.ts';
import type { ProjectState } from './useProject.ts';

export function cleanPx(value: string | undefined) {
  if (!value) return '';
  return value.replace(/(-?\d+)\.(\d+)px\b/g, (_, a: string, b: string) => `${Math.round(Number(`${a}.${b}`) * 10) / 10}px`);
}

function stripPx(value: string) {
  return value.endsWith('px') ? value.slice(0, -2) : value;
}

export function StyleField({
  label,
  lead,
  value,
  placeholder,
  disabled,
  unit = 'px',
  trailing,
  className = '',
  onCommit,
}: {
  label: string;
  lead?: string | LucideIcon;
  value: string;
  placeholder?: string;
  disabled?: boolean;
  unit?: 'px' | '%' | 'raw';
  trailing?: ReactNode;
  className?: string;
  onCommit: (next: string) => void;
}) {
  const shown = unit === 'px' ? stripPx(value) : value;
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);

  const commit = (raw: string) => {
    const trimmed = raw.trim();
    setDraft(null);
    if (trimmed === shown || trimmed === value) return;
    if (!trimmed) {
      onCommit('');
      return;
    }
    const next =
      unit === 'px' && /^-?\d+(?:\.\d+)?$/.test(trimmed)
        ? `${trimmed}px`
        : unit === '%' && /^\d+(?:\.\d+)?$/.test(trimmed)
          ? `${trimmed}%`
          : trimmed;
    onCommit(next);
  };

  const nudge = (delta: number) => {
    const baseText = (draft ?? value).trim();
    const match = /^(-?\d+(?:\.\d+)?)(px|%|rem|em)?$/.exec(baseText);
    const base = match ? Number(match[1]) : 0;
    const suffix = match?.[2] ?? (unit === 'raw' ? '' : unit);
    const clamped = unit === '%' ? Math.min(100, Math.max(0, base + delta)) : Math.max(0, base + delta);
    const rounded = Math.round(clamped * 10) / 10;
    const next = `${rounded}${suffix}`;
    setDraft(unit === 'px' ? String(rounded) : next);
    onCommit(next);
  };

  const scrub = (event: React.PointerEvent) => {
    if (event.button !== 0 || disabled) return;
    const match = /^(-?\d+(?:\.\d+)?)(px|%|rem|em)?$/.exec(value.trim());
    if (!match && unit === 'raw') return;
    event.preventDefault();
    const startX = event.clientX;
    const startVal = match ? Number(match[1]) : 0;
    const suffix = match?.[2] ?? (unit === 'raw' ? '' : unit);
    let last: string | null = null;
    const move = (e: PointerEvent) => {
      const dx = Math.round((e.clientX - startX) / 2) * (e.shiftKey ? 8 : 1);
      const raw = unit === '%' ? Math.min(100, Math.max(0, startVal + dx)) : Math.max(0, startVal + dx);
      last = `${raw}${suffix}`;
      setDraft(unit === 'px' ? String(raw) : last);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.classList.remove('is-scrubbing');
      setDraft(null);
      if (last !== null && last !== value) onCommit(last);
    };
    document.body.classList.add('is-scrubbing');
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const leadNode = lead ? (
    <span className="ins-lead" onPointerDown={scrub}>
      {typeof lead === 'string' ? (
        <span className="mono ins-letter" aria-hidden>
          {lead}
        </span>
      ) : (
        (() => {
          const Icon = lead;
          return <Icon size={14} strokeWidth={1.5} className="ins-icon" aria-hidden />;
        })()
      )}
    </span>
  ) : undefined;

  return (
    <Field
      aria-label={label}
      placeholder={placeholder}
      lead={leadNode}
      trailing={trailing}
      className={`field-row ins-field mono ${className}`}
      value={draft ?? shown}
      disabled={disabled}
      onFocus={(e) => {
        cancelled.current = false;
        setDraft(shown);
        e.target.select();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        if (!cancelled.current && draft !== null) commit(e.target.value);
        else setDraft(null);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
          if (unit === 'raw' && !/^-?\d+(?:\.\d+)?(?:px|%|rem|em)?$/.test((draft ?? value).trim())) return;
          e.preventDefault();
          nudge((e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? (unit === '%' ? 10 : 8) : 1));
        } else if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          cancelled.current = true;
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export function LiteralTextEditor({ pick, state }: { pick: Pick; state: ProjectState }) {
  const original = pick.content?.value ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const cancelled = useRef(false);
  const save = (raw: string) => {
    setDraft(null);
    if (pick.hash && raw !== original) void state.literal(pick.source, original, raw, pick.hash);
  };
  return (
    <TextArea
      aria-label="Text content"
      className="code-text-edit"
      value={draft ?? original}
      disabled={state.editing}
      onFocus={() => {
        cancelled.current = false;
        setDraft(original);
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => {
        if (!cancelled.current && draft !== null) save(e.target.value);
        else setDraft(null);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === 'Escape') {
          cancelled.current = true;
          setDraft(null);
          e.currentTarget.blur();
        }
      }}
    />
  );
}

export type PlaybackControls = {
  live: boolean;
  canReplay: boolean;
  paused: boolean;
  speed: number;
  reducedMotion: boolean;
  onReplay: () => void;
  onPause: () => void;
  onSpeed: (next: number) => void;
  onReducedMotion: (next: boolean) => void;
};

export function MotionBar({ playback }: { playback: PlaybackControls }) {
  return (
    <div className="ins-stack">
      <div className="ins-grid">
        <Button className="code-motion-btn" icon={RotateCcw} disabled={!playback.canReplay} onClick={playback.onReplay}>
          Replay
        </Button>
        <Button className="code-motion-btn" icon={playback.paused ? Play : Pause} disabled={!playback.live} onClick={playback.onPause}>
          {playback.paused ? 'Resume' : 'Pause'}
        </Button>
      </div>
      <Segmented
        row
        fill
        label="Playback speed"
        className="code-speed-row"
        value={String(playback.speed)}
        onChange={(v) => playback.onSpeed(Number(v))}
        options={[
          { value: '1', label: '1×' },
          { value: '0.5', label: '0.5×' },
          { value: '0.25', label: '0.25×' },
          { value: '0.1', label: '0.1×' },
        ]}
      />
      <Checkbox label="Reduced motion" checked={playback.reducedMotion} disabled={!playback.live} onChange={playback.onReducedMotion} />
    </div>
  );
}
