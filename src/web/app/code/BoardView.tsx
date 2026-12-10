import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowUp, CircleUserRound, Eye, EyeOff, FileCode2, FoldVertical, Layers, RotateCcw, Snowflake, TriangleAlert, UnfoldVertical, X } from 'lucide-react';
import type { CodeMethods, FrameRect, Target, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { client, openTab } from '../store.ts';
import { IconButton, PlainButton, Segmented, TextArea } from '../ui/controls.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { referenceOverlay, sameAnchor, sourceLabel, startBoardDrag, type Draft, type FlowNode, type Pick, type Position } from './model.ts';
import { OriginPill } from './OriginPill.tsx';
import { ThreadCard } from './Panels.tsx';
import type { ProjectState } from './useProject.ts';

type Row = FlowNode;
type Mount = CodeMethods['code/start']['result']['boards'][number];
type Props = {
  row: Row;
  scale: number;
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
  overview?: boolean;
  onZoomFocus?: () => void;
  canDrag?: boolean;
  onDrag?: (totalDx: number, totalDy: number, ctrlKey: boolean) => void;
  onDragStart?: () => void;
  onDragEnd?: () => void;
  disabled: boolean;
  focus: () => void;
  resize: (resolution: string) => void;
  openThread: (id: string | null) => void;
  setDraft: (d: Draft | null) => void;
  onCommentPosted?: () => void;
  tagBadge?: (source: string) => string;
  origin: { x: number; y: number };
  canvas: { width: number; height: number };
};

function Composer({
  draft,
  state,
  close,
  onPosted,
  fallback,
  style,
}: {
  draft: Draft;
  state: ProjectState;
  close: () => void;
  onPosted?: () => void;
  fallback: (value: string) => void;
  style: CSSProperties;
}) {
  const [value, setValue] = useState(draft.text ?? ''),
    [busy, setBusy] = useState(false);
  const pending = useRef(false),
    cancelled = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    window.focus();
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
        onPosted?.();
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
          e.preventDefault();
          cancelled.current = true;
          close();
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
          e.preventDefault();
          void save();
        }
      }}
    >
      {draft.kind === 'comment' ? (
        <>
          <div className="code-compose-head">
            <span className="code-compose-src mono" title={draft.pick.source}>
              <FileCode2 size={13} strokeWidth={1.5} aria-hidden />
              <span>{sourceLabel(draft.pick.source)}</span>
            </span>
            <Tooltip label="Close" keys="Esc">
              <IconButton icon={X} size={14} label="Close comment" onClick={close} />
            </Tooltip>
          </div>
          <TextArea
            ref={field}
            className="code-comment-field"
            aria-label="Comment"
            maxLength={16000}
            placeholder="Add a comment…"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            trailing={
              <IconButton
                icon={ArrowUp}
                size={12}
                stroke={2}
                className="code-comment-send"
                label="Post comment"
                type="submit"
                disabled={busy || !value.trim()}
                onMouseDown={(e) => e.preventDefault()}
              />
            }
          />
        </>
      ) : (
        <>
          <div className="code-source mono">
            <FileCode2 size={13} />
            <span>{sourceLabel(draft.pick.source)}</span>
          </div>
          <textarea
            ref={field}
            aria-label="Literal text"
            maxLength={16000}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onBlur={() => {
              void save();
            }}
          />
        </>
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
  const [overlay, setOverlay] = useState(false);
  const [refWidth, setRefWidth] = useState<number>();
  const [snapshotting, setSnapshotting] = useState(false);
  const portId = row.board.origin?.portId;
  const refUrl = portId ? state.project?.portRefs?.[portId] : undefined;
  const projectFile = state.project?.file ?? '';
  async function copyToCanvas() {
    if (!projectFile || snapshotting) return;
    setSnapshotting(true);
    try {
      const res = await api('code/to-canvas', { file: projectFile, boardId: row.board.id });
      await client.refreshFiles();
      openTab(res.file);
    } catch (e) {
      state.fail(e);
    } finally {
      setSnapshotting(false);
    }
  }
  const pos = (a: Omit<Target, 'boardId'>) => positions.find((n) => sameAnchor(a, n))?.rect;
  function scaled(rect: FrameRect) {
    return { left: rect.x * scale, top: rect.y * scale, width: rect.width * scale, height: rect.height * scale };
  }
  function pinPoint(rect: FrameRect, pt?: { x: number; y: number }) {
    return {
      left: (rect.x + (pt?.x ?? 0)) * scale,
      top: (rect.y + (pt?.y ?? rect.height)) * scale,
    };
  }
  function bubble(rect: FrameRect, pt?: { x: number; y: number }) {
    const pin = pinPoint(rect, pt);
    const hasSize = p.canvas.width > 0 && p.canvas.height > 0;
    const width = hasSize ? Math.min(280, p.canvas.width - 16) : 280,
      x = p.origin.x,
      y = p.origin.y + 36;
    const rightBound = p.canvas.width - x - width - 8;
    const preferred = hasSize && pin.left + 14 + width > p.canvas.width - x - 8 ? pin.left - width - 14 : pin.left + 14;
    return {
      left: hasSize ? Math.max(8 - x, Math.min(preferred, rightBound)) : pin.left + 14,
      top: hasSize ? Math.max(8 - y, Math.min(pin.top - 12, p.canvas.height - y - 220)) : pin.top - 12,
      width,
    };
  }
  const tag = !!p.mount && !interact && !p.canFocusInteract && !draft && (hover ?? pick);
  const draftRect = draft && (pos(draft.pick) ?? draft.pick.rect);
  const threadRect = thread && pos(thread);
  const inline = draft?.kind === 'text';
  const draftPin = draft?.kind === 'comment' && draftRect ? pinPoint(draftRect, draft.pick.offset) : null;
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
  const reference = referenceOverlay(refWidth, row.size.width, scale);
  const compact = row.width < 480;
  const expanded = row.size.height > row.baseHeight + 4;
  return (
    <section
      className={'code-board' + (compact ? ' is-compact' : '') + (p.overview ? ' is-overview' : '')}
      aria-label={row.board.name}
      style={{ left: row.x, top: row.y, width: row.width, zIndex: draft || thread ? 'var(--z-popover)' : undefined }}
      onPointerEnter={() => p.onHoverChange?.(true)}
      onPointerLeave={() => p.onHoverChange?.(false)}
    >
      <header
        className={p.canDrag ? 'is-draggable' : undefined}
        onPointerDown={(e) => {
          p.focus();
          if (p.canDrag && p.onDrag && !(e.target as Element).closest('.code-board-actions')) {
            startBoardDrag(e, p.onDrag, p.onDragStart, p.onDragEnd);
          }
        }}
        onDoubleClick={p.onZoomFocus}
      >
        <PlainButton className="code-board-name" onClick={p.focus} title={row.board.variant ? `${row.board.name} · ${row.board.variant}` : row.board.name}>
          {row.board.name}
        </PlainButton>
        {row.board.variant && <b className="code-board-variant mono">{row.board.variant}</b>}
        {row.board.origin && projectFile && (
          <OriginPill
            file={projectFile}
            item={row.board}
            state={state}
            refUrl={refUrl}
            overlay={overlay}
            onToggleOverlay={() => setOverlay((v) => !v)}
          />
        )}
        {(interact || p.paused || p.speed !== 1) && <ReviewClock key={p.replays} paused={p.paused} speed={p.speed} />}
        {state.status.error && (
          <span className="code-build-error" title={state.status.error}>
            <TriangleAlert size={13} /> Build error
          </span>
        )}
        <div className="code-board-actions">
          {(p.canExpand || expanded) && p.toggleHeight && (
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
          {refUrl && (
            <Tooltip label={(overlay ? 'Hide Canvas reference overlay' : 'Compare against Canvas reference') + (reference.note ? ` (${reference.note})` : '')}>
              <IconButton
                icon={overlay ? EyeOff : Eye}
                size={13}
                pressed={overlay}
                label={overlay ? `Hide ${row.board.name} reference` : `Compare ${row.board.name} reference`}
                onClick={() => setOverlay((v) => !v)}
              />
            </Tooltip>
          )}
          {p.mount && projectFile && (
            <Tooltip label="Copy board to Canvas (.chort)">
              <IconButton
                icon={Layers}
                size={13}
                disabled={snapshotting}
                label={`Copy ${row.board.name} to Canvas`}
                onClick={() => void copyToCanvas()}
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
        <div className="code-artboard-clip">
          {p.mount ? (
            <iframe
              ref={p.register}
              title={row.board.name + ' preview'}
              src={p.mount.frame}
              style={{
                left: 0,
                width: row.size.width,
                height: row.size.height,
                transform: 'scale(' + scale + ')',
                pointerEvents: p.disabled ? 'none' : undefined,
              }}
            />
          ) : p.cached ? (
            <div
              className="code-cached"
              style={{ left: 0, width: row.width, height: row.height }}
              onClick={p.overview && !p.disabled ? p.onZoomFocus : undefined}
            >
              <img src={p.cached} alt={row.board.name + ' cached preview'} />
            </div>
          ) : (
            <div className="code-frozen" onClick={p.overview && !p.disabled ? p.onZoomFocus : undefined}>
              <Snowflake size={16} />
              <span>{row.board.name}</span>
            </div>
          )}
          {overlay && refUrl && (
            <div className="code-ref-overlay" style={{ left: 0, width: row.width, height: row.height }} aria-hidden>
              <img src={refUrl} alt="" style={{ width: reference.width }} onLoad={(e) => setRefWidth(e.currentTarget.naturalWidth)} />
            </div>
          )}
          {p.canFocusInteract && (
            <div
              className="code-interact-cover"
              style={{ left: 0, width: row.width, height: row.height }}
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
              <span className="mono">{p.tagBadge ? p.tagBadge(tag.source) : sourceLabel(tag.source)}</span>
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
                    style={{ left: (rect.x + t.offset.x) * scale, top: (rect.y + t.offset.y) * scale }}
                    onClick={() => p.openThread(thread?.id === t.id ? null : t.id)}
                  >
                    <CircleUserRound size={14} />
                  </PlainButton>
                );
              })}
          {draftPin && (
            <span className="code-pin code-draft-pin" style={draftPin}>
              <CircleUserRound size={14} />
            </span>
          )}
        </div>
        {expanded && !p.overview && (
          <span className="code-fold-mark mono" style={{ top: row.baseHeight * scale }} aria-hidden>
            {row.baseHeight}
          </span>
        )}
        {draft && draftRect && (
          <Composer
            key={draft.kind + draft.pick.source + draft.pick.instanceHint + (draft.pick.offset ? `:${draft.pick.offset.x},${draft.pick.offset.y}` : '')}
            draft={draft}
            state={state}
            style={inline ? textStyle : bubble(draftRect, draft.pick.offset)}
            close={() => p.setDraft(null)}
            onPosted={p.onCommentPosted}
            fallback={(text) => p.setDraft({ kind: 'comment', pick: draft.pick, text })}
          />
        )}
        {thread && threadRect && (
          <div
            className="code-thread-pop"
            style={bubble(threadRect, thread.offset)}
            role="dialog"
            aria-label="Comment thread"
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                p.openThread(null);
              }
            }}
          >
            <IconButton icon={X} label="Close thread" onClick={() => p.openThread(null)} />
            <ThreadCard state={state} thread={thread} />
          </div>
        )}
      </div>
    </section>
  );
}
