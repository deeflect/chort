import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Terminal,
  FolderOpen,
  Hand,
  MessageCircle,
  Minus,
  MousePointer2,
  PanelLeftOpen,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Scan,
  Shield,
  Undo2,
  X,
} from 'lucide-react';
import type { FramePick, OutlineNode, Target, Thread } from '../../../shared/code.ts';
import { fileName } from '../TabBar.tsx';
import { Button, IconButton, PlainButton, Segmented } from '../ui/controls.tsx';
import { Dialog } from '../ui/Dialog.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { BoardView } from './BoardView.tsx';
import { LeftPanel, RightPanel, type FoundationKey } from './Panels.tsx';
import { SystemView } from './SystemView.tsx';
import {
  directEdit,
  flowName,
  flows,
  layout,
  sameAnchor,
  viewports,
  warmBoards,
  zoomAt,
  type Camera,
  type Draft,
  type Pick,
  type Position,
} from './model.ts';
import { useProject } from './useProject.ts';
import './CodeEditor.css';

type Tool = 'select' | 'hand' | 'comment';
type FrameEvent = { mountId: string } & (
  | { type: 'ready' | 'leave' | 'deselect' | 'escape' }
  | { type: 'metrics'; scrollWidth: number; scrollHeight: number }
  | ({ type: 'hover' | 'selection' | 'inspect' } & FramePick)
  | ({ type: 'dblclick'; editable: boolean; text: string; hash: string } & FramePick)
  | { type: 'outline'; nodes: OutlineNode[] }
  | { type: 'positions'; nodes: Position[] }
  | { type: 'hold'; key: 'alt' | 'space'; down: boolean }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; zoom: boolean }
);
function Action(p: React.ComponentProps<typeof IconButton>) {
  return (
    <Tooltip label={p.label}>
      <IconButton {...p} />
    </Tooltip>
  );
}

export default function CodeEditor({ file }: { file: string }) {
  const state = useProject(file),
    boards = state.project?.manifest.boards,
    systemElements = state.project?.manifest.system?.elements ?? [];
  const groups = useMemo(() => flows(boards ?? []), [boards]);
  const [flow, setFlow] = useState(''),
    [focus, setFocus] = useState(''),
    [systemOpen, setSystemOpen] = useState(false),
    [selectedElement, setSelectedElement] = useState<string | null>(null),
    [focusFoundation, setFocusFoundation] = useState<FoundationKey | null>(null);
  const group = groups.has(flow) ? flow : (groups.keys().next().value ?? '');
  const visible = groups.get(group) ?? [];
  const active = systemOpen
    ? (selectedElement && systemElements.some((e) => e.id === selectedElement) ? selectedElement : (systemElements[0]?.id ?? ''))
    : (visible.some((b) => b.id === focus) ? focus : (visible[0]?.id ?? ''));
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [metrics, setMetrics] = useState<Record<string, { scrollWidth: number; scrollHeight: number }>>({});
  const [fullHeights, setFullHeights] = useState<Record<string, boolean>>({});
  const [interactMode, setInteractMode] = useState(false),
    [focusedBoard, setFocusedBoard] = useState(''),
    [hoveredBoard, setHoveredBoard] = useState(''),
    [soloElement, setSoloElement] = useState<string | null>(null),
    [peek, setPeek] = useState(false),
    [space, setSpace] = useState(false);
  const [replays, setReplays] = useState(0);
  const [tool, setTool] = useState<Tool>('select'),
    [paused, setPaused] = useState(false),
    [speed, setSpeed] = useState(1),
    [reducedMotion, setReducedMotion] = useState(false);
  const [pick, setPick] = useState<Pick | null>(null),
    [hover, setHover] = useState<Pick | null>(null),
    [forced, setForced] = useState('rest');
  const [draft, setDraft] = useState<Draft | null>(null),
    [thread, setThread] = useState<string | null>(null);
  const [outlines, setOutlines] = useState<Record<string, OutlineNode[]>>({}),
    [positions, setPositions] = useState<Record<string, Position[]>>({});
  const [size, setSize] = useState({ width: 0, height: 0 }),
    [camera, setCamera] = useState<Camera>({ x: 24, y: 28, scale: 0.5 });
  const [moving, setMoving] = useState(false),
    [previewOnly, setPreviewOnly] = useState(false);
  const [left, setLeft] = useState(innerWidth >= 1280),
    [right, setRight] = useState(innerWidth >= 1024);
  const area = useRef<HTMLDivElement>(null),
    systemBody = useRef<HTMLDivElement | null>(null),
    frames = useRef(new Map<string, HTMLIFrameElement>()),
    motionTimer = useRef(0);
  const pendingSelect = useRef<Target | null>(null),
    waiting = useRef(false);
  const interact = systemOpen
    ? (interactMode || peek ? active || 'system' : null)
    : ((peek ? hoveredBoard || active : interactMode ? focusedBoard : '') || null);
  const heightOverrides = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [id, on] of Object.entries(fullHeights)) {
      const h = metrics[id]?.scrollHeight;
      if (on && h) out[id] = h;
    }
    return out;
  }, [fullHeights, metrics]);
  const rows = layout(visible, resolutions, camera.scale, heightOverrides);
  const baseWidth = Math.max(1, ...visible.flatMap((b) => viewports(b).map((v) => v.width))),
    fullWidth = baseWidth * camera.scale;
  const warmNext = warmBoards(rows, camera, size.width, size.height, interact);
  // Defer iframe mount/unmount swaps while actively panning so scrolling past boards never hitches.
  const warmRef = useRef<{ group: string; ids: string[] }>({ group: '', ids: [] });
  if (!moving || warmRef.current.group !== group || !warmRef.current.ids.length || (interact && !warmRef.current.ids.includes(interact))) {
    warmRef.current = { group, ids: warmNext };
  }
  const warm = warmRef.current.ids;
  const allMounts = useMemo(() => [...state.mounts, ...state.elementMounts], [state.mounts, state.elementMounts]);
  const resetPick = () => {
    setPick(null);
    setHover(null);
    setDraft(null);
    setThread(null);
    setForced('rest');
    pendingSelect.current = null;
  };
  function focusBoard(id: string) {
    if (id !== active) {
      resetPick();
      setPaused(false);
      setSpeed(1);
    }
    if (systemOpen) setSelectedElement(id);
    else {
      setFocus(id);
      if (interactMode) setFocusedBoard(id);
    }
  }
  function send(id: string, type: string, detail: object = {}) {
    const mount = allMounts.find((m) => m.id === id);
    if (mount) frames.current.get(id)?.contentWindow?.postMessage({ ...detail, type, mountId: mount.mountId }, location.origin);
  }
  const anchorList = (id: string) => {
    const list: Omit<Target, 'boardId'>[] = [];
    for (const item of [pick, draft?.pick, ...state.threads.filter((t) => t.status === 'open' || t.id === thread)]) {
      if (item?.boardId !== id || list.some((a) => sameAnchor(a, item))) continue;
      list.push({ source: item.source, instanceHint: item.instanceHint ?? 0 });
    }
    return list.slice(0, 400);
  };
  function sync(id: string) {
    const isInteract = systemOpen ? !!(interactMode || peek) : id === interact;
    const wheel = systemOpen && soloElement !== id ? 'forward' : 'auto';
    send(id, 'mode', { mode: isInteract ? 'interact' : 'design', wheel });
    send(id, 'playback', { paused: (systemOpen || id === active) && paused, speed: (systemOpen || id === active) ? speed : 1 });
    send(id, 'reducedMotion', { value: reducedMotion });
    send(id, 'anchors', { nodes: anchorList(id) });
  }
  function replayBoard(id: string) {
    if (!live || (!systemOpen && !warm.includes(id))) return;
    focusBoard(id);
    if (paused) setPaused(false);
    send(id, 'replay');
    setReplays((n) => n + 1);
  }
  const syncAll = useEffectEvent(() => {
    for (const id of frames.current.keys()) sync(id);
  });
  useEffect(() => {
    syncAll();
  }, [interact, interactMode, soloElement, systemOpen, paused, speed, reducedMotion, pick?.source, pick?.boardId, pick?.instanceHint, draft, thread, state.threads, active]);
  useLayoutEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [systemOpen]);
  const fittedGroup = useRef<string | null>(null);
  useEffect(() => {
    if (!size.width || !visible.length || fittedGroup.current === group) return;
    fittedGroup.current = group;
    const scale = Math.min(1, Math.max(0.35, (size.width * 0.69) / baseWidth));
    setCamera({ scale, x: (size.width - baseWidth * scale) / 2, y: 28 });
  }, [group, size.width, baseWidth, visible.length]);
  useEffect(() => {
    const wide = matchMedia('(min-width: 1280px)'),
      mid = matchMedia('(min-width: 1024px)');
    const l = () => setLeft(wide.matches),
      r = () => setRight(mid.matches);
    wide.addEventListener('change', l);
    mid.addEventListener('change', r);
    return () => {
      wide.removeEventListener('change', l);
      mid.removeEventListener('change', r);
      clearTimeout(motionTimer.current);
    };
  }, []);
  function move(dx: number, dy: number, zoom: boolean, x: number, y: number) {
    setMoving(true);
    clearTimeout(motionTimer.current);
    motionTimer.current = window.setTimeout(() => setMoving(false), 160);
    setCamera((c) =>
      zoom ? zoomAt(c, x, y, c.scale * Math.exp(-Math.max(-250, Math.min(250, dy)) * 0.008)) : { ...c, x: c.x - dx, y: c.y - dy },
    );
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if ((e.target as Element).closest('button,textarea,input,[role=dialog],.code-dock,.code-thread-pop')) return;
    e.preventDefault();
    const box = area.current!.getBoundingClientRect();
    move(e.deltaX, e.deltaY, e.metaKey || e.ctrlKey, e.clientX - box.x, e.clientY - box.y);
  });
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [systemOpen]);
  const keys = useEffectEvent((e: KeyboardEvent) => {
    if (e.type === 'keyup') {
      if (e.code === 'Space') setSpace(false);
      if (e.key === 'Alt') setPeek(false);
      return;
    }
    if (
      e.defaultPrevented ||
      (e.target as Element)?.closest?.('input,textarea,[contenteditable=true],[role=dialog],[role=menu]') ||
      document.querySelector('[aria-modal=true],.menu')
    )
      return;
    if (e.code === 'Space' && !(e.target as Element)?.closest?.('button')) {
      e.preventDefault();
      setSpace(true);
    } else if (e.key === 'Alt') {
      e.preventDefault();
      setPeek(true);
    } else if (e.key === 'Escape') {
      if (draft || thread) {
        setDraft(null);
        setThread(null);
      } else if (!systemOpen && interactMode && focusedBoard) {
        setFocusedBoard('');
        setPeek(false);
      } else if (interactMode || peek) {
        setInteractMode(false);
        setFocusedBoard('');
        setPeek(false);
      }
      if (innerWidth < 1280) setLeft(false);
      if (innerWidth < 1024) setRight(false);
    } else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey) {
      e.preventDefault();
      void state.undo();
    } else if (e.key.toLowerCase() === 'i' && !e.metaKey && !e.ctrlKey) {
      if (interactMode) {
        setInteractMode(false);
        setFocusedBoard('');
      } else if (live) {
        setInteractMode(true);
        if (!systemOpen) setFocusedBoard(active);
      }
    } else if (e.key.toLowerCase() === 'r' && !e.metaKey && !e.ctrlKey && !e.altKey) {
      replayBoard(active);
    } else if (e.key.toLowerCase() === 'p' && !e.metaKey && !e.ctrlKey && !e.altKey && live) {
      setPaused((v) => !v);
    }
  });
  useEffect(() => {
    const clear = () => {
      setPeek(false);
      setSpace(false);
    };
    addEventListener('keydown', keys);
    addEventListener('keyup', keys);
    addEventListener('blur', clear);
    return () => {
      removeEventListener('keydown', keys);
      removeEventListener('keyup', keys);
      removeEventListener('blur', clear);
    };
  }, []);

  const receive = useEffectEvent((e: MessageEvent<FrameEvent>) => {
    if (e.origin !== location.origin || !e.data) return;
    const m = e.data,
      mount = allMounts.find((b) => b.mountId === m.mountId);
    if (!mount || frames.current.get(mount.id)?.contentWindow !== e.source) return;
    const id = mount.id;
    if (m.type === 'ready') {
      sync(id);
      return;
    }
    if (m.type === 'metrics') {
      setMetrics((prev) =>
        prev[id]?.scrollHeight === m.scrollHeight && prev[id]?.scrollWidth === m.scrollWidth
          ? prev
          : { ...prev, [id]: { scrollWidth: m.scrollWidth, scrollHeight: m.scrollHeight } },
      );
      return;
    }
    if (m.type === 'deselect') {
      if (pick?.boardId === id && !draft) resetPick();
      return;
    }
    if (m.type === 'leave') {
      setHover(null);
      return;
    }
    if (m.type === 'hold') {
      if (m.key === 'space') {
        setSpace(m.down);
        if (m.down) area.current?.focus();
      } else {
        if (m.down) focusBoard(id);
        setPeek(m.down);
      }
      return;
    }
    if (m.type === 'escape') {
      if (!systemOpen && interactMode && focusedBoard) {
        setFocusedBoard('');
        setPeek(false);
        area.current?.focus();
      } else if (interactMode || peek) {
        setInteractMode(false);
        setFocusedBoard('');
        setPeek(false);
        area.current?.focus();
      }
      return;
    }
    if (m.type === 'wheel') {
      if (systemOpen) {
        if (!m.zoom) systemBody.current?.scrollBy(m.dx, m.dy);
        return;
      }
      if (!area.current) return;
      const frame = frames.current.get(id)!.getBoundingClientRect(),
        box = area.current.getBoundingClientRect();
      move(m.dx, m.dy, m.zoom, frame.x - box.x + m.x * camera.scale, frame.y - box.y + m.y * camera.scale);
      return;
    }
    if (m.type === 'positions') {
      setPositions((v) => ({ ...v, [id]: m.nodes }));
      return;
    }
    if (m.type === 'outline') {
      setOutlines((v) => ({ ...v, [id]: m.nodes }));
      const pending = pendingSelect.current;
      if (pending?.boardId === id && m.nodes.some((n) => sameAnchor(n, pending))) {
        send(id, 'select', pending);
        pendingSelect.current = null;
      }
      return;
    }
    if (!('source' in m)) return;
    const selection: Pick = {
      boardId: id,
      source: m.source,
      instanceHint: m.instanceHint,
      rect: m.rect,
      tokens: m.tokens,
      styles: m.styles,
      content: m.content,
      editable: m.editable,
      hash: m.hash,
      offset: m.offset,
    };
    if (m.type === 'hover') {
      setHover(selection);
      return;
    }
    if (m.type === 'inspect') {
      setPick((prev) => (prev?.boardId === id && sameAnchor(prev, m) ? selection : prev));
      return;
    }
    if (pendingSelect.current?.boardId === id && sameAnchor(pendingSelect.current, m)) pendingSelect.current = null;
    focusBoard(id);
    setPick(selection);
    setHover(null);
    if (m.type === 'dblclick') {
      setDraft(tool === 'comment' ? { kind: 'comment', pick: selection } : directEdit(selection, m));
      setThread(null);
    } else {
      setForced('rest');
      send(id, 'state', { state: 'rest' });
      if (tool === 'comment') {
        setDraft({ kind: 'comment', pick: selection });
        setThread(null);
      } else setDraft(null);
    }
  });
  useEffect(() => {
    addEventListener('message', receive);
    return () => removeEventListener('message', receive);
  }, []);

  const nav = useRef<{ id: string; anchor?: Target } | null>(null);
  const [navSeq, tickNav] = useState(0);
  function jump(id: string, anchor?: Omit<Target, 'boardId'>) {
    const b = boards?.find((b) => b.id === id);
    if (!b) return;
    setSystemOpen(false);
    focusBoard(id);
    setFlow(flowName(b));
    nav.current = { id, anchor: anchor && { ...anchor, boardId: id } };
    tickNav((i) => i + 1);
  }
  useEffect(() => {
    const next = nav.current;
    if (!next) return;
    const row = rows.find((r) => r.board.id === next.id);
    if (!row) return;
    const scale = Math.max(0.35, camera.scale);
    setCamera((c) => ({
      ...c,
      scale,
      x: (size.width - baseWidth * scale) / 2,
      y: 28 - layout(visible, resolutions, scale, heightOverrides).find((r) => r.board.id === next.id)!.y,
    }));
    if (next.anchor) {
      pendingSelect.current = next.anchor;
      send(next.id, 'select', next.anchor);
    }
    nav.current = null;
  }, [navSeq]);
  function locate(t: Thread) {
    jump(t.boardId, t);
    setThread(t.id);
    setDraft(null);
    setInteractMode(false);
    setFocusedBoard('');
  }
  const trustGate = !!state.project && !state.project.trusted && !previewOnly;
  const trusted = !!state.project?.trusted,
    live = trusted && state.status.running;
  const status = !state.project
    ? 'Updating'
    : !trusted
      ? 'Trust required'
      : state.starting || state.editing
        ? 'Updating'
        : state.status.error || state.error
          ? 'Error'
          : live
            ? 'Ready'
            : 'Stopped';
  useEffect(() => {
    if (state.project?.trusted === false) {
      resetPick();
      setOutlines({});
      setPositions({});
      setInteractMode(false);
      setFocusedBoard('');
    }
  }, [state.project?.trusted]);
  const selection = trusted && pick?.boardId === active ? pick : null;
  function designTool(next: Tool) {
    setTool(next);
    setInteractMode(false);
    setFocusedBoard('');
    setPeek(false);
    setDraft(null);
    setThread(null);
  }
  return (
    <div className="code-editor">
      {left && (
        <LeftPanel
          file={file}
          state={state}
          groups={groups}
          group={group}
          systemOpen={systemOpen}
          openSystem={() => {
            resetPick();
            setSystemOpen(true);
            setFocusedBoard('');
            if (!selectedElement && systemElements[0]) setSelectedElement(systemElements[0].id);
          }}
          active={active}
          pick={selection}
          outlines={outlines}
          elements={systemElements}
          selectedElement={active || null}
          onSelectElement={(id) => {
            setSystemOpen(true);
            focusBoard(id);
            document.getElementById(`sys-el-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }}
          onJumpFoundation={(id) => {
            setSystemOpen(true);
            setFocusFoundation(id);
          }}
          focus={(name) => {
            resetPick();
            setSystemOpen(false);
            setFlow(name);
            setFocusedBoard('');
            jump(groups.get(name)![0].id);
          }}
          select={(id, n) => jump(id, n)}
          collapse={() => setLeft(false)}
          status={status}
          retry={() => (trusted ? void state.start() : setPreviewOnly(false))}
        />
      )}
      {systemOpen ? (
        <div className="code-system-shell">
          {!left && (
            <Action
              className="code-open-left"
              icon={PanelLeftOpen}
              label="Open project panel"
              onClick={() => {
                setLeft(true);
                if (innerWidth < 1024) setRight(false);
              }}
            />
          )}
          {!right && (
            <Action
              className="code-open-right"
              icon={Scan}
              label="Open inspector"
              onClick={() => {
                setRight(true);
                if (innerWidth < 1280) setLeft(false);
              }}
            />
          )}
          <SystemView
            state={state}
            elements={systemElements}
            mounts={live ? state.elementMounts : []}
            selectedId={active || null}
            onSelect={(id) => focusBoard(id)}
            register={(id, el) => {
              if (el) frames.current.set(id, el);
              else frames.current.delete(id);
            }}
            send={send}
            interact={!!(interactMode || peek)}
            onToggleInteract={() => setInteractMode((v) => !v)}
            speed={speed}
            reducedMotion={reducedMotion}
            onSpeed={setSpeed}
            focusFoundation={focusFoundation}
            onClearFoundation={() => setFocusFoundation(null)}
            scrollRef={(el) => {
              systemBody.current = el;
            }}
            onSoloChange={setSoloElement}
          />
        </div>
      ) : (
      <main
        className={'code-canvas' + (space || tool === 'hand' ? ' can-pan' : '')}
        ref={area}
        tabIndex={-1}
        aria-label="Code canvas"
        onPointerDown={(e) => {
          if ((e.target as Element).closest('button,input,textarea,.code-dock,.code-compose,.code-thread-pop')) return;
          if (innerWidth < 1280) setLeft(false);
          if (innerWidth < 1024) setRight(false);
          if (tool !== 'hand' && !space && e.button !== 1) {
            setThread(null);
            setDraft(null);
            if (interactMode && focusedBoard && !(e.target as Element).closest('.code-board')) setFocusedBoard('');
            return;
          }
          e.preventDefault();
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          let last = { x: e.clientX, y: e.clientY };
          setMoving(true);
          const drag = (p: PointerEvent) => {
            const dx = p.clientX - last.x,
              dy = p.clientY - last.y;
            last = { x: p.clientX, y: p.clientY };
            setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
          };
          const end = () => {
            el.removeEventListener('pointermove', drag);
            el.removeEventListener('lostpointercapture', end);
            setMoving(false);
          };
          el.addEventListener('pointermove', drag);
          el.addEventListener('lostpointercapture', end);
        }}
      >
        <div className="code-world" style={{ transform: 'translate(' + camera.x + 'px,' + camera.y + 'px)' }}>
          {rows.map((r, i) => {
            const id = r.board.id,
              current = state.mounts.find((m) => m.id === id);
            return (
              <BoardView
                key={id}
                row={r}
                scale={camera.scale}
                fullWidth={fullWidth}
                state={state}
                origin={{ x: camera.x, y: camera.y + r.y }}
                canvas={size}
                mount={live && warm.includes(id) ? current : undefined}
                register={(el) => {
                  if (el) frames.current.set(id, el);
                  else frames.current.delete(id);
                }}
                cached={
                  state.project?.boardThumbs?.[id] ?? (i === 0 && boards?.[0].id === id ? (state.project?.thumb ?? null) : null)
                }
                canExpand={(metrics[id]?.scrollHeight ?? 0) > (r.views.find((v) => v.label === r.size.label)?.height ?? r.size.height) + 4}
                fullHeight={!!fullHeights[id]}
                toggleHeight={() => setFullHeights((prev) => ({ ...prev, [id]: !prev[id] }))}
                pick={pick?.boardId === id ? pick : null}
                hover={hover?.boardId === id ? hover : null}
                draft={draft?.pick.boardId === id ? draft : null}
                positions={positions[id] ?? []}
                thread={state.threads.find((t) => t.id === thread && t.boardId === id)}
                openThread={(id) => {
                  setDraft(null);
                  setThread(id);
                }}
                setDraft={setDraft}
                interact={interact === id}
                canFocusInteract={interactMode && !peek && focusedBoard !== id && !moving && !space && tool !== 'hand' && live && warm.includes(id)}
                enterInteract={() => {
                  setFocus(id);
                  setFocusedBoard(id);
                  frames.current.get(id)?.focus();
                }}
                onHoverChange={(hovering) => setHoveredBoard((cur) => (hovering ? id : cur === id ? '' : cur))}
                paused={paused}
                speed={speed}
                replays={replays}
                replay={() => replayBoard(id)}
                disabled={moving || space || tool === 'hand'}
                focus={() => focusBoard(id)}
                resize={(resolution) => {
                  focusBoard(id);
                  setResolutions((v) => ({ ...v, [id]: resolution }));
                  setHover(null);
                }}
              />
            );
          })}
        </div>
        {!rows.length && (
          <div className="code-empty">
            {state.project ? 'No boards in this project' : state.error ? 'Unable to open project' : 'Opening project…'}
          </div>
        )}
        {!left && (
          <Action
            className="code-open-left"
            icon={PanelLeftOpen}
            label="Open project panel"
            onClick={() => {
              setLeft(true);
              if (innerWidth < 1024) setRight(false);
            }}
          />
        )}
        {!right && (
          <Action
            className="code-open-right"
            icon={Scan}
            label="Open inspector"
            onClick={() => {
              setRight(true);
              if (innerWidth < 1024) setLeft(false);
            }}
          />
        )}
        <div className="code-bottom">
          <div className="code-dock" role="toolbar" aria-label="Code tools">
            {(
              [
                ['select', MousePointer2, 'Select'],
                ['hand', Hand, 'Hand'],
                ['comment', MessageCircle, 'Comment'],
              ] as const
            ).map(([id, icon, label]) => (
              <Action
                key={id}
                icon={icon}
                label={label}
                pressed={tool === id && !interactMode && !peek}
                disabled={id === 'comment' && !live}
                onClick={() => designTool(id)}
              />
            ))}
            <i />
            <Action icon={Undo2} label="Undo" disabled={!state.history.length || state.editing} onClick={() => void state.undo()} />
            <i />
            <Segmented
              small
              label="Board mode"
              value={interactMode ? 'interact' : 'design'}
              onChange={(mode) => {
                setTool('select');
                setDraft(null);
                setThread(null);
                setHover(null);
                if (mode === 'interact' && live) {
                  setInteractMode(true);
                  setFocusedBoard(active);
                  if (camera.scale < 0.35) setCamera((c) => zoomAt(c, size.width / 2, size.height / 2, 0.35));
                } else {
                  setInteractMode(false);
                  setFocusedBoard('');
                }
              }}
              options={[
                { value: 'design', label: 'Design' },
                { value: 'interact', label: 'Interact' },
              ]}
            />
            <i />
            <Action
              icon={RotateCcw}
              label="Replay board (R)"
              disabled={!live || !warm.includes(active)}
              onClick={() => replayBoard(active)}
            />
            <Action
              icon={paused ? Play : Pause}
              label={paused ? 'Resume (P)' : 'Pause (P)'}
              disabled={!live}
              pressed={paused}
              onClick={() => setPaused(!paused)}
            />
            <PlainButton
              className="code-speed mono interactive"
              title="Playback speed"
              aria-label={'Playback speed ' + speed + '×'}
              disabled={!live}
              onClick={() => setSpeed(speed === 1 ? 0.5 : speed === 0.5 ? 0.25 : speed === 0.25 ? 0.1 : 1)}
            >
              {speed}×
            </PlainButton>
          </div>
          <div className="code-zoom">
            <Action
              icon={Minus}
              label="Zoom out"
              onClick={() => setCamera((c) => zoomAt(c, size.width / 2, size.height / 2, c.scale / 1.2))}
            />
            <span className="mono">{Math.round(camera.scale * 100)}%</span>
            <Action
              icon={Plus}
              label="Zoom in"
              onClick={() => setCamera((c) => zoomAt(c, size.width / 2, size.height / 2, c.scale * 1.2))}
            />
          </div>
        </div>
        {state.error && (
          <div role="alert" className="code-error">
            {state.error}
            <IconButton icon={X} label="Dismiss error" onClick={() => state.setError('')} />
          </div>
        )}
      </main>
      )}
      {right && (
        <RightPanel
          state={state}
          pick={selection}
          board={boards?.find((b) => b.id === active)}
          systemMode={systemOpen}
          forced={forced}
          force={(s) => {
            setForced(s);
            send(active, 'state', systemOpen ? { state: s, scope: 'stage' } : { state: s });
          }}
          comment={() => {
            if (selection) {
              setInteractMode(false);
              setFocusedBoard('');
              setThread(null);
              setDraft({ pick: selection, kind: 'comment' });
            }
          }}
          locate={locate}
          collapse={() => setRight(false)}
          playback={{
            live,
            canReplay: live && (systemOpen || warm.includes(active)),
            paused,
            speed,
            reducedMotion,
            onReplay: () => replayBoard(active),
            onPause: () => setPaused((v) => !v),
            onSpeed: setSpeed,
            onReducedMotion: setReducedMotion,
          }}
        />
      )}
      {trustGate && (
        <Dialog label={'Trust ' + fileName(file) + '?'} className="code-trust" onClose={() => setPreviewOnly(true)}>
          <header>
            <Shield size={16} />
            <h2>Trust {fileName(file)}?</h2>
            <IconButton label="Preview only" icon={X} onClick={() => setPreviewOnly(true)} />
          </header>
          <section>
            <p>Code mode runs this folder’s dev server and packages on your Mac.</p>
            <div className="code-trust-info">
              <FolderOpen size={14} />
              <span className="mono">{state.project?.folder}</span>
              <Terminal size={14} />
              <span className="mono">Vite preview server</span>
              {state.project?.packages != null && (
                <>
                  <Box size={14} />
                  <span className="mono">{state.project.packages} packages</span>
                </>
              )}
            </div>
            {state.error && <p role="alert">{state.error}</p>}
          </section>
          <footer>
            <Button onClick={() => setPreviewOnly(true)}>Preview only</Button>
            <Button
              variant="primary"
              onClick={async () => {
                if (waiting.current) return;
                waiting.current = true;
                try {
                  await state.trust();
                } finally {
                  waiting.current = false;
                }
              }}
            >
              Trust and run
            </Button>
          </footer>
        </Dialog>
      )}
    </div>
  );
}
