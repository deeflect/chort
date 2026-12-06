import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowUp, CircleUserRound, FileCode2, FoldVertical, RotateCcw, Snowflake, TriangleAlert, UnfoldVertical, X } from 'lucide-react';
import type { CodeMethods, FrameRect, Target, Thread } from '../../../shared/code.ts';
import { IconButton, PlainButton, Segmented } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { sameAnchor, sourceLabel, type Draft, type Pick, type Position, type layout } from './model.ts';
import { ThreadCard } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';

type Row = ReturnType<typeof layout>[number];
type Mount = CodeMethods['code/start']['result']['boards'][number];
type Props = {
  row: Row;
  scale: number;
  fullWidth: number;
  state: ProjectState;
  mount?: Mount;
  cached: string | null;
  register: (el: HTMLIFrameElement | null) => void;
  pick: Pick | null;
  hover: Pick | null;
  draft: Draft | null;
  thread?: Thread;
  positions: Position[];
  interact: boolean;
  canFocusInteract?: boolean;
  enterInteract?: () => void;
  onHoverChange?: (hovering: boolean) => void;
  paused: boolean;
  speed: number;
  replays: number;
  replay: () => void;
  canExpand?: boolean;
  fullHeight?: boolean;
  toggleHeight?: () => void;
  disabled: boolean;
  focus: () => void;
  resize: (resolution: string) => void;
  openThread: (id: string | null) => void;
  setDraft: (d: Draft | null) => void;
  origin: { x: number; y: number };
  canvas: { width: number; height: number };
};

function Composer({
  draft,
  state,
  close,
  fallback,
  style,
}: {
  draft: Draft;
  state: ProjectState;
  close: () => void;
  fallback: (value: string) => void;
  style: CSSProperties;
}) {
  const [value, setValue] = useState(draft.text ?? ''),
    [busy, setBusy] = useState(false);
  const pending = useRef(false),
    cancelled = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    field.current?.focus();
    if (draft.kind === 'text') field.current?.select();
  }, []);
  async function save() {
    if (pending.current || cancelled.current || (draft.kind === 'comment' && !value.trim())) return;
    pending.current = true;
    setBusy(true);
    try {
      if (draft.kind === 'comment') {
        await state.comment(draft.pick, value);
        close();
      } else {
        if (await state.text(draft, value, () => fallback(value))) close();
      }
    } catch (e) {
      state.fail(e);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return (
    <form
      className={'code-compose ' + (draft.kind === 'text' ? 'is-text' : 'is-comment')}
      style={style}
      aria-label={draft.kind === 'text' ? 'Edit text' : 'Anchored comment'}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          cancelled.current = true;
          close();
        }
        if (e.key === 'Enter' && ((draft.kind === 'text' && !e.shiftKey) || e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          void save();
        }
      }}
    >
      <div className="code-source mono">
        <FileCode2 size={13} />
        <span>{sourceLabel(draft.pick.source)}</span>
        {draft.kind === 'comment' && <IconButton icon={X} size={13} label="Close comment" onClick={close} />}
      </div>
      <textarea
        ref={field}
        aria-label={draft.kind === 'text' ? 'Literal text' : 'Comment'}
        maxLength={16000}
        placeholder={draft.kind === 'comment' ? 'Add a comment…' : undefined}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={
          draft.kind === 'text'
            ? () => {
                void save();
              }
            : undefined
        }
      />
      {draft.kind === 'comment' && (
        <IconButton icon={ArrowUp} size={16} label="Post comment" type="submit" disabled={busy || !value.trim()} />
      )}
    </form>
  );
}

function ReviewClock({ paused, speed }: { paused: boolean; speed: number }) {
  const elapsed = useRef(0);
  const [time, setTime] = useState(0);
  useEffect(() => {
    if (paused) return;
    const from = performance.now();
    const now = () => elapsed.current + (performance.now() - from) * speed;
    const timer = setInterval(() => setTime(now()), 100);
    return () => {
      clearInterval(timer);
      elapsed.current = now();
    };
  }, [paused, speed]);
  const part = (n: number) => String(Math.floor(n)).padStart(2, '0');
  return (
    <time className="code-clock mono" aria-label="Playback time">
      {part(time / 60000)}:{part((time / 1000) % 60)}.{part((time / 10) % 100)}
    </time>
  );
}

export function BoardView(p: Props) {
  const { row, state, scale, positions, draft, thread, interact, pick, hover } = p;
  const offset = (p.fullWidth - row.width) / 2;
  const pos = (a: Omit<Target, 'boardId'>) => positions.find((n) => sameAnchor(a, n))?.rect;
  function scaled(rect: FrameRect) {
    return { left: rect.x * scale + offset, top: rect.y * scale, width: rect.width * scale, height: rect.height * scale };
  }
  function bubble(rect: FrameRect) {
    const at = scaled(rect);
    const width = Math.min(300, p.canvas.width - 16),
      x = p.origin.x,
      y = p.origin.y + 36;
    return {
      left: Math.max(8 - x, Math.min(at.left, p.canvas.width - x - width - 8)),
      top: Math.max(8 - y, Math.min(at.top + at.height + 8, p.canvas.height - y - 200)),
      width,
    };
  }
  const tag = !interact && !p.canFocusInteract && !draft && (hover ?? pick);
  const draftRect = draft && (pos(draft.pick) ?? draft.pick.rect);
  const threadRect = thread && pos(thread);
  const inline = draft?.kind === 'text';
  const lines = draftRect && scaled(draftRect);
  const textStyle =
    inline && draftRect
      ? {
          ...scaled(draftRect),
          fontSize: Math.max(13, parseFloat(draft.pick.styles['font-size']) * scale || 13),
          fontFamily: draft.pick.styles['font-family'],
          lineHeight:
            draft.pick.styles['line-height'] === 'normal' ? 'normal' : (parseFloat(draft.pick.styles['line-height']) * scale || 16) + 'px',
          color: draft.pick.styles.color,
          backgroundColor: draft.pick.styles.surface || 'Canvas',
          fontWeight: draft.pick.styles['font-weight'],
        }
      : {};
  const compact = row.width < 480;
  return (
    <section
      className={'code-board' + (compact ? ' is-compact' : '')}
      aria-label={row.board.name}
      style={{ left: 0, top: row.y, width: p.fullWidth, zIndex: draft || thread ? 'var(--z-popover)' : undefined }}
      onPointerEnter={() => p.onHoverChange?.(true)}
      onPointerLeave={() => p.onHoverChange?.(false)}
    >
      <header onPointerDown={p.focus}>
        <PlainButton className="code-board-name" onClick={p.focus} title={row.board.variant ? `${row.board.name} · ${row.board.variant}` : row.board.name}>
          {row.board.name}
        </PlainButton>
        {row.board.variant && <b className="code-board-variant mono">{row.board.variant}</b>}
        {(interact || p.paused || p.speed !== 1) && <ReviewClock key={p.replays} paused={p.paused} speed={p.speed} />}
        {state.status.error && (
          <span className="code-build-error" title={state.status.error}>
            <TriangleAlert size={13} /> Build error
          </span>
        )}
        <div className="code-board-actions">
          {p.mount && (p.canExpand || p.fullHeight) && p.toggleHeight && (
            <Tooltip label={p.fullHeight ? 'Clip to viewport height' : 'Expand to full page height'}>
              <IconButton
                icon={p.fullHeight ? FoldVertical : UnfoldVertical}
                size={13}
                pressed={!!p.fullHeight}
                label={p.fullHeight ? `Clip ${row.board.name} height` : `Expand ${row.board.name} full height`}
                onClick={p.toggleHeight}
              />
            </Tooltip>
          )}
          {p.mount && (
            <Tooltip label="Replay animations (R)">
              <IconButton icon={RotateCcw} size={13} label={`Replay ${row.board.name}`} onClick={p.replay} />
            </Tooltip>
          )}
          <Segmented
            small
            label={row.board.name + ' resolution'}
            value={row.size.label}
            onChange={p.resize}
            options={row.views.map((v) => ({ value: v.label, label: v.label }))}
          />
        </div>
      </header>
      <div className={'code-artboard' + (interact ? ' is-interactive' : '')} style={{ height: row.height }}>
        {p.mount ? (
          <iframe
            ref={p.register}
            title={row.board.name + ' preview'}
            src={p.mount.frame}
            style={{
              left: offset,
              width: row.size.width,
              height: row.size.height,
              transform: 'scale(' + scale + ')',
              pointerEvents: p.disabled ? 'none' : undefined,
            }}
          />
        ) : p.cached ? (
          <img
            className="code-cached"
            src={p.cached}
            alt={row.board.name + ' cached preview'}
            style={{ left: offset, width: row.width, height: row.height }}
          />
        ) : (
          <div className="code-frozen">
            <Snowflake size={16} />
            <span>{row.board.name}</span>
          </div>
        )}
        {p.canFocusInteract && (
          <div
            className="code-interact-cover"
            style={{ left: offset, width: row.width, height: row.height }}
            onPointerDown={(e) => {
              if (e.button !== 0) return;
              e.stopPropagation();
              p.enterInteract?.();
            }}
          >
            <span>Click to interact</span>
          </div>
        )}
        {tag && hover && pick && !sameAnchor(hover, pick) && <div className="code-selection" style={scaled(pos(pick) ?? pick.rect)} />}
        {tag && (
          <div className="code-selection" style={scaled(pos(tag) ?? tag.rect)}>
            <span className="mono">{sourceLabel(tag.source)}</span>
          </div>
        )}
        {!interact &&
          state.threads
            .filter((t) => t.boardId === row.board.id && t.status === 'open')
            .map((t) => {
              const rect = pos(t);
              if (!rect) return null;
              return (
                <PlainButton
                  className="code-pin"
                  key={t.id}
                  title={t.messages[0].text}
                  aria-label={'Comment on ' + sourceLabel(t.source)}
                  style={{ left: offset + (rect.x + t.offset.x) * scale, top: (rect.y + t.offset.y) * scale }}
                  onClick={() => p.openThread(thread?.id === t.id ? null : t.id)}
                >
                  <CircleUserRound size={14} />
                </PlainButton>
              );
            })}
        {draft?.kind === 'comment' && lines && (
          <span className="code-pin code-draft-pin" style={{ left: lines.left, top: lines.top + lines.height }}>
            <CircleUserRound size={14} />
          </span>
        )}
        {draft && draftRect && (
          <Composer
            key={draft.kind + draft.pick.source + draft.pick.instanceHint}
            draft={draft}
            state={state}
            style={inline ? textStyle : bubble(draftRect)}
            close={() => p.setDraft(null)}
            fallback={(text) => p.setDraft({ kind: 'comment', pick: draft.pick, text })}
          />
        )}
        {thread && threadRect && (
          <div className="code-thread-pop" style={bubble(threadRect)} role="dialog" aria-label="Comment thread">
            <IconButton icon={X} label="Close thread" onClick={() => p.openThread(null)} />
            <ThreadCard state={state} thread={thread} />
          </div>
        )}
      </div>
    </section>
  );
}
