import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowUp, CircleUserRound, Ellipsis, FileCode2, FoldVertical, Layers, Snowflake, UnfoldVertical, X } from 'lucide-react';
import type { CodeMethods, FrameRect, Target, Thread } from '../../../shared/code.ts';
import { api } from '../../client/api.ts';
import { client, openTab, useClient } from '../store.ts';
import { openExploration } from '../editor/handoff.ts';
import { menuSection } from '../LocationPill.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { Button, IconButton, PlainButton, SelectTrigger, Skeleton, TextArea } from '../ui/controls.tsx';
import { Menu } from '../ui/Menu.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { draftKey, referenceOverlay, sameAnchor, sourceLabel, startBoardDrag, type Draft, type FlowNode, type Pick, type Position } from './model.ts';
import { AreaFrame } from './AreaFrame.tsx';
import { useOriginMenu } from './OriginPill.tsx';
import { ThreadCard } from './Panels.tsx';
import { areaLabel, PIN, ThreadPin } from './ThreadPin.tsx';
import type { ProjectState } from './useProject.ts';
import type { CodeWork } from './presence.ts';
import { WorkMark } from './WorkMark.tsx';
import './BoardView.css';

type Row = FlowNode;
type Mount = CodeMethods['code/start']['result']['boards'][number];
type Props = {
  row: Row;
  work: CodeWork;
  changed: boolean;
  scale: number;
  state: ProjectState;
  mount?: Mount;
  ready?: boolean;
  cached: string | null;
  register: (id: string, mountId: string, el: HTMLIFrameElement | null) => void;
  pick: Pick | null;
  hover: Pick | null;
  draft: Draft | null;
  thread?: Thread;
  positions?: Position[]; // unset until the page has reported
  shown: string; // the declared state it shows
  show: (state: string) => void;
  interact: boolean;
  canFocusInteract?: boolean;
  enterInteract?: () => void;
  onHoverChange?: (hovering: boolean) => void;
  paused: boolean;
  speed: number;
  active?: boolean;
  replays: number;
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
  framing?: FrameRect | null;
  reframe?: (rect: FrameRect) => void;
  tagBadge?: (pick: Pick) => string;
  origin: { x: number; y: number };
  canvas: { width: number; height: number };
};

export function Composer({
  draft,
  state,
  close,
  onPosted,
  fallback,
  style,
  shown,
}: {
  shown?: string;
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
  }, [draft]);
  async function save() {
    if (pending.current || cancelled.current || (draft.kind === 'comment' && !value.trim())) return;
    pending.current = true;
    setBusy(true);
    try {
      if (draft.kind === 'comment') {
        await state.comment(draft.pick, value, draft.area, shown);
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
            <span className="code-compose-src" title={draft.pick.source}>
              <span>{draft.area ? areaLabel(draft.area) : sourceLabel(draft.pick.source)}</span>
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
                size={14}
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
          <div className="code-source">
            <FileCode2 size={12} />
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

// An area only lines up with the board at the viewport it was framed in.
const fits = (a: { viewport: { width: number; height: number } }, size: { width: number; height: number }) =>
  a.viewport.width === size.width && a.viewport.height === size.height;
const within = (rect: FrameRect, a: FrameRect) => ({ x: rect.x + a.x, y: rect.y + a.y, width: a.width, height: a.height });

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
    <time className="code-clock" aria-label="Playback time">
      {part(time / 60000)}:{part((time / 1000) % 60)}.{part((time / 10) % 100)}
    </time>
  );
}

function ExploreDialog({ file, row, close }: { file: string; row: Row; close: () => void }) {
  const drafts = useClient().files.filter(f => f.kind !== 'code' && !f.archived);
  const [targetFile, setTargetFile] = useState('');
  const [state, setState] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const target = drafts.find(f => f.file === targetFile);
  const states = Object.keys(row.board.states ?? {});
  const { width, height } = row.size;
  const cancel = () => { if (!busy) close(); };
  async function capture() {
    if (busy || (targetFile && !target)) return;
    setBusy(true);
    setError('');
    try {
      const res = await api('code/to-canvas', {
        file, boardId: row.board.id, width, height, state: state || undefined, targetFile: targetFile || undefined,
      });
      await client.refreshFiles();
      openExploration(res.file, res.nodeIds[0], openTab);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }
  return (
    <Dialog label="Explore as draft" size="sm" onClose={cancel}>
      <DialogHead title="Explore as draft" onClose={cancel} />
      <DialogBody>
        <p className="code-review-hint">{row.board.name} · {width} × {height} px</p>
        <div className="code-explore-field">
          <span>Screen state</span>
          <SelectTrigger label="Screen state" value={state || 'Default'} disabled={busy || !states.length}
            items={() => ['', ...states].map(key => ({ label: key || 'Default', checked: key === state, onSelect: () => setState(key) }))} />
        </div>
        <p className="code-review-hint">Captures a fresh render. What you clicked in the preview won’t carry over.</p>
        <div className="code-explore-field">
          <span>Destination</span>
          <SelectTrigger label="Destination" value={targetFile ? target?.name ?? 'Choose a draft' : 'New draft'} disabled={busy}
            items={() => [
              { label: 'New draft', checked: !targetFile, onSelect: () => setTargetFile('') },
              ...drafts.map(f => ({ label: f.parent ? f.parent + ' / ' + f.name : f.name, checked: targetFile === f.file, onSelect: () => setTargetFile(f.file) })),
            ]} />
        </div>
        {target && <p className="code-review-hint">Adds a separate artboard on the first page.</p>}
      </DialogBody>
      <DialogFoot meta="No source changes or sync" error={error}>
        <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>
        <Button variant="primary" disabled={busy || (!!targetFile && !target)} onClick={() => void capture()}>
          {busy ? 'Capturing…' : targetFile ? 'Add to draft' : 'Create draft'}
        </Button>
      </DialogFoot>
    </Dialog>
  );
}

export function BoardView(p: Props) {
  const { row, state, scale, positions = [], draft, thread, interact, pick, hover, register } = p;
  const mountId = p.mount?.mountId ?? '';
  const iframeRef = useCallback(
    (el: HTMLIFrameElement | null) => {
      if (mountId) register(row.board.id, mountId, el);
    },
    [register, row.board.id, mountId],
  );
  const [overlay, setOverlay] = useState(false);
  const [refWidth, setRefWidth] = useState<number>();
  const [exploring, setExploring] = useState(false);
  const [menu, setMenu] = useState<DOMRect | null>(null);
  const portId = row.board.origin?.portId;
  const shown = state.project?.boardThumbSizes?.[row.board.id];
  // A picture seeded from a draft can stop short of the board: the rest keeps loading beneath it.
  const short = !!shown && shown.height * row.size.width < (shown.width - 1) * row.size.height;
  const loading = p.mount ? !p.ready : state.starting;
  const refUrl = portId ? state.project?.portRefs?.[portId] : undefined;
  const projectFile = state.project?.file ?? '';
  const pos = (a: Omit<Target, 'boardId'> & { id?: string }) => positions.find((n) => a.id ? n.id === a.id : sameAnchor(a, n))?.rect;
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
  // A comment's element can be missing, such as a closed pop-up. The thread then opens at the board's corner.
  const anchored = thread && pos(thread);
  const threadRect = anchored ?? (thread && p.ready && p.positions ? { x: 0, y: 0, width: 0, height: 0 } : undefined);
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
  const states = Object.keys(row.board.states ?? {});
  const reference = referenceOverlay(refWidth, row.size.width, scale);
  const expanded = row.size.height > row.baseHeight + 4;
  const origin = useOriginMenu({ file: projectFile, item: row.board, state, refUrl, overlay, onToggleOverlay: () => setOverlay((v) => !v) });
  const name = row.board.variant ? `${row.board.name} · ${row.board.variant}` : row.board.name;
  return (
    <section
      className={'code-board' + (p.overview ? ' is-overview' : '')}
      aria-label={row.board.name}
      style={{ left: row.x, top: row.y, width: row.width, zIndex: draft || thread ? 'var(--z-popover)' : undefined }}
      onPointerEnter={() => p.onHoverChange?.(true)}
      onPointerLeave={() => p.onHoverChange?.(false)}
    >
      {exploring && <ExploreDialog file={projectFile} row={row} close={() => setExploring(false)} />}
      {menu && (
        <Menu
          anchor={menu}
          align="end"
          label={`${row.board.name} options`}
          onClose={() => setMenu(null)}
          items={[
            menuSection('Size'),
            ...row.views.map((v) => ({ label: `${v.width} × ${v.height}`, checked: v.label === row.size.label, onSelect: () => p.resize(v.label) })),
            ...((p.canExpand || expanded) && p.toggleHeight
              ? [{ label: p.fullHeight ? 'Clip to viewport height' : 'Show full page height', icon: p.fullHeight ? FoldVertical : UnfoldVertical, onSelect: p.toggleHeight }]
              : []),
            ...(p.mount && states.length ? [menuSection('State'), ...['', ...states].map((key) => ({ label: key || 'Default', checked: key === p.shown, onSelect: () => p.show(key) }))] : []),
            ...(p.mount && projectFile ? ['separator' as const, { label: 'Explore as draft…', icon: Layers, onSelect: () => setExploring(true) }] : []),
            ...(origin.items.length && projectFile ? [menuSection(row.board.origin?.seeded ? 'Starter code' : 'Draft'), ...origin.items] : []),
            ...(overlay && reference.note ? [menuSection(reference.note)] : []),
          ]}
        />
      )}
      {origin.dialog}
      <header
        className={p.canDrag ? 'is-draggable' : undefined}
        onPointerDown={(e) => {
          p.focus();
          if (p.canDrag && p.onDrag && !(e.target as Element).closest('.code-board-more')) {
            startBoardDrag(e, p.onDrag, p.onDragStart, p.onDragEnd);
          }
        }}
        onDoubleClick={p.onZoomFocus}
      >
        <PlainButton className="code-board-name interactive" onClick={p.focus} title={name}>{name}</PlainButton>
        <small className="code-board-size">{p.changed ? 'Source changed' : `${row.size.width} × ${row.baseHeight}`}</small>
        {(interact || (p.active && (p.paused || p.speed !== 1))) && <ReviewClock key={p.replays} paused={p.paused} speed={p.speed} />}
        <IconButton className="code-board-more" icon={Ellipsis} label={`${row.board.name} options`} aria-haspopup="menu" aria-expanded={!!menu}
          onClick={(e) => setMenu(menu ? null : e.currentTarget.getBoundingClientRect())} />
      </header>
      <div className={'code-artboard' + (interact ? ' is-interactive' : '')} style={{ height: row.height }}>
        <div className="code-artboard-clip">
          {loading && !p.cached && (
            <>
              <Skeleton fill />
              <span className="code-loading">Loading preview…</span>
            </>
          )}
          {/* The picture stays under the live page, so neither coming up nor going away shows a gap. */}
          {p.cached && (
            <div
              className="code-cached"
              style={{ left: 0, width: row.width, height: row.height }}
              onClick={p.overview && !p.mount && !p.disabled ? p.onZoomFocus : undefined}
            >
              {short && loading && <Skeleton fill />}
              <img src={p.cached} alt={p.mount ? '' : row.board.name + ' cached preview'} />
            </div>
          )}
          {p.mount ? (
            <iframe
              key={p.mount.mountId}
              ref={iframeRef}
              className={p.ready ? 'skeleton-frame is-ready' : 'skeleton-frame'}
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
          ) : !p.cached && !loading && (
            <div className="code-frozen" onClick={p.overview && !p.disabled ? p.onZoomFocus : undefined}>
              <Snowflake size={14} />
              <span>{state.project?.trusted === false ? 'No preview yet' : row.board.name}</span>
              {state.project?.trusted === false && !p.overview && <small>Trust this project to run it</small>}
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
              {(state.manualEditing || pick) && <span>{p.tagBadge ? p.tagBadge(tag) : sourceLabel(tag.source)}</span>}
            </div>
          )}
          {p.framing && <AreaFrame rect={p.framing} scale={scale} />}
          {draft?.kind === 'comment' && draft.area && draftRect && (
            <AreaFrame rect={within(draftRect, draft.area)} scale={scale} onAdjust={p.reframe} />
          )}
          {!draft && thread?.area && anchored && fits(thread.area, { width: row.size.width, height: row.baseHeight }) && <AreaFrame rect={within(anchored, thread.area)} scale={scale} />}
        </div>
        {/* Outside the clip, so a pin near the board's edge is never cut. */}
        {!interact &&
          state.threads
            .filter((t) => t.boardId === row.board.id && t.status === 'open')
            .map((t) => {
              const rect = pos(t);
              if (!rect || (t.area && !fits(t.area, { width: row.size.width, height: row.baseHeight }))) return null;
              const left = (rect.x + t.offset.x) * scale, top = (rect.y + t.offset.y) * scale;
              if (left < 0 || top < 0 || left > row.width || top > row.height) return null;
              return (
                <ThreadPin key={t.id} thread={t} at={{ left, top }} below={top < PIN} open={() => p.openThread(thread?.id === t.id ? null : t.id)} />
              );
            })}
        {draftPin && (
          <span className={'code-pin code-draft-pin' + (draft?.kind === 'comment' && draft.area ? ' is-area' : '') + (draftPin.top < PIN ? ' is-below' : '')} style={draftPin}>
            <CircleUserRound size={14} />
          </span>
        )}
        <WorkMark work={p.work} id={row.board.id} />
        {expanded && !p.overview && (
          <span className="code-fold-mark" style={{ top: row.baseHeight * scale }} aria-hidden>
            {row.baseHeight}
          </span>
        )}
        {draft && draftRect && (
          <Composer
            key={draftKey(draft)}
            draft={draft}
            state={state}
            shown={p.shown}
            style={inline ? textStyle : bubble(draftRect, draft.pick.offset)}
            close={() => p.setDraft(null)}
            onPosted={p.onCommentPosted}
            fallback={(text) => p.setDraft({ kind: 'comment', pick: draft.pick, text })}
          />
        )}
        {thread && threadRect && (
          <div
            className="code-thread-pop"
            style={bubble(threadRect, anchored && thread.offset)}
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
            <ThreadCard state={state} thread={thread} onResolved={() => p.openThread(null)} close={() => p.openThread(null)} />
          </div>
        )}
      </div>
    </section>
  );
}
