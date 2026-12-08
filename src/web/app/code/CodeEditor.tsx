import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Terminal,
  FolderOpen,
  Hand,
  LayoutGrid,
  Maximize2,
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
import { FlowWires } from './FlowWires.tsx';
import { LeftPanel, RightPanel, type FoundationKey } from './Panels.tsx';
import type { ActiveSystemItem } from './Inspector.tsx';
import { SystemView } from './SystemView.tsx';
import { boardCountLabel } from './SystemUsagePopover.tsx';
import {
  ALL_FLOWS,
  directEdit,
  fitCamera,
  flowLayout,
  flowName,
  flows,
  guardHeightMetric,
  initialCamera,
  resolveBoardHeights,
  sameAnchor,
  snapBoardDrag,
  sourceLabel,
  viewports,
  warmBoards,
  zoomAt,
  zoomCameraAt,
  type BoardOffset,
  type Camera,
  type Draft,
  type FlowNode,
  type Line,
  type Pick,
  type Position,
  type SpacingGuide,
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
  | { type: 'shortcut'; key: string; meta: boolean; ctrl: boolean; shift: boolean; alt: boolean }
  | { type: 'wheel'; x: number; y: number; dx: number; dy: number; zoom: boolean }
);
function Action({ keys, ...p }: React.ComponentProps<typeof IconButton> & { keys?: string }) {
  return (
    <Tooltip label={p.label} keys={keys}>
      <IconButton {...p} />
    </Tooltip>
  );
}

function loadOffsets(file: string): Record<string, BoardOffset> {
  try {
    const raw = JSON.parse(localStorage.getItem('chort.code.offsets:' + file) ?? 'null');
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, BoardOffset> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v && typeof v === 'object' && Number.isFinite((v as BoardOffset).x) && Number.isFinite((v as BoardOffset).y)) {
        out[k] = { x: (v as BoardOffset).x, y: (v as BoardOffset).y };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export default function CodeEditor({ file }: { file: string }) {
  const state = useProject(file),
    boards = state.project?.manifest.boards,
    systemElements = state.project?.manifest.system?.elements ?? [],
    systemComponents = state.project?.manifest.system?.components ?? [],
    systemUsage = state.project?.systemUsage;
  const groups = useMemo(() => flows(boards ?? []), [boards]);
  const [flow, setFlow] = useState(''),
    [focus, setFocus] = useState(''),
    [systemOpen, setSystemOpen] = useState(false),
    [selectedElement, setSelectedElement] = useState<string | null>(null),
    [focusFoundation, setFocusFoundation] = useState<FoundationKey | null>(null),
    [focusSystemTarget, setFocusSystemTarget] = useState<{ id: string; kind: 'element' | 'component' } | null>(null);
  const hasMultipleFlows = groups.size > 1;
  const group =
    flow === ALL_FLOWS && hasMultipleFlows
      ? ALL_FLOWS
      : groups.has(flow)
        ? flow
        : hasMultipleFlows
          ? ALL_FLOWS
          : (groups.keys().next().value ?? '');
  const allMode = group === ALL_FLOWS;
  const visible = allMode ? (boards ?? []) : (groups.get(group) ?? []);
  const allSystemIds = useMemo(
    () => new Set([...systemElements.map((e) => e.id), ...systemComponents.map((c) => c.id)]),
    [systemElements, systemComponents],
  );
  const active = systemOpen
    ? (selectedElement && allSystemIds.has(selectedElement)
        ? selectedElement
        : (systemElements[0]?.id ?? systemComponents[0]?.id ?? ''))
    : (visible.some((b) => b.id === focus) ? focus : (visible[0]?.id ?? ''));
  const [resolutions, setResolutions] = useState<Record<string, string>>({});
  const [offsets, setOffsets] = useState<Record<string, BoardOffset>>(() => loadOffsets(file));
  const [snapGuides, setSnapGuides] = useState<{ guides: Line[]; spacings: SpacingGuide[] } | null>(null);
  const dragSession = useRef<{ id: string; startOffset: BoardOffset; rows: FlowNode[]; scale: number } | null>(null);
  const [metrics, setMetrics] = useState<Record<string, { scrollWidth: number; scrollHeight: number }>>({});
  const [clippedHeights, setClippedHeights] = useState<Record<string, boolean>>({});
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
    frames = useRef(new Map<string, { id: string; mountId: string; el: HTMLIFrameElement }>()),
    motionTimer = useRef(0);
  const pendingSelect = useRef<Target | null>(null),
    waiting = useRef(false);
  const interact = systemOpen
    ? (interactMode || peek ? active || 'system' : null)
    : ((peek ? hoveredBoard || active : interactMode ? focusedBoard : '') || null);
  const heightOverrides = useMemo(
    () => resolveBoardHeights(visible, resolutions, clippedHeights, metrics, state.project?.boardThumbSizes),
    [visible, resolutions, clippedHeights, metrics, state.project?.boardThumbSizes],
  );
  const graph = useMemo(
    () => flowLayout(visible, resolutions, camera.scale, heightOverrides, { lanes: allMode, offsets }),
    [visible, resolutions, camera.scale, heightOverrides, allMode, offsets],
  );
  const rows = graph.nodes;
  const overview = camera.scale < 0.35;
  const warmNext = warmBoards(rows, camera, size.width, size.height, interact);
  // Defer iframe mount/unmount swaps while actively panning so scrolling past boards never hitches.
  const warmRef = useRef<{ group: string; ids: string[] }>({ group: '', ids: [] });
  if (!moving || warmRef.current.group !== group || !warmRef.current.ids.length || (interact && !warmRef.current.ids.includes(interact))) {
    warmRef.current = { group, ids: warmNext };
  }
  const warm = warmRef.current.ids;
  const allMounts = useMemo(
    () => [...state.mounts, ...state.elementMounts, ...state.componentMounts],
    [state.mounts, state.elementMounts, state.componentMounts],
  );
  const registerFrame = (id: string, mountId: string, el: HTMLIFrameElement | null) => {
    if (el) frames.current.set(mountId, { id, mountId, el });
    else frames.current.delete(mountId);
  };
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
    for (const entry of frames.current.values()) {
      if (entry.id === id) entry.el.contentWindow?.postMessage({ ...detail, type, mountId: entry.mountId }, location.origin);
    }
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
    const cursor = !systemOpen && tool === 'comment' ? 'crosshair' : 'default';
    send(id, 'mode', { mode: isInteract ? 'interact' : 'design', wheel, cursor });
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
    const seen = new Set<string>();
    for (const entry of frames.current.values()) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      sync(entry.id);
    }
  });
  useEffect(() => {
    syncAll();
  }, [interact, interactMode, soloElement, systemOpen, tool, paused, speed, reducedMotion, pick?.source, pick?.boardId, pick?.instanceHint, draft, thread, state.threads, active]);
  useLayoutEffect(() => {
    if (!area.current) return;
    const observer = new ResizeObserver(([e]) => setSize({ width: e.contentRect.width, height: e.contentRect.height }));
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [systemOpen]);
  useEffect(() => {
    setMetrics({});
  }, [state.status.revision]);
  useEffect(() => {
    try {
      const key = 'chort.code.offsets:' + file;
      if (Object.keys(offsets).length) localStorage.setItem(key, JSON.stringify(offsets));
      else localStorage.removeItem(key);
    } catch { /* ignore storage quota errors */ }
  }, [file, offsets]);
  const fittedGroup = useRef<string | null>(null);
  useEffect(() => {
    if (!size.width || !visible.length || fittedGroup.current === group) return;
    fittedGroup.current = group;
    setCamera(initialCamera(visible, resolutions, heightOverrides, size, allMode));
  }, [group, size.width, size.height, visible, resolutions, heightOverrides, allMode]);
  function fitAll() {
    if (!visible.length || !size.width || !size.height) return;
    setCamera(fitCamera(visible, resolutions, heightOverrides, size, allMode));
  }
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
  function move(dx: number, dy: number, zoom: boolean, point: { x: number; y: number } | { boardId: string; u: number; v: number }) {
    setMoving(true);
    clearTimeout(motionTimer.current);
    motionTimer.current = window.setTimeout(() => setMoving(false), 160);
    setCamera((c) =>
      zoom
        ? zoomCameraAt(
            c,
            c.scale * Math.exp(-Math.max(-250, Math.min(250, dy)) * 0.01),
            visible,
            resolutions,
            heightOverrides,
            { lanes: allMode, offsets },
            point,
          )
        : { ...c, x: c.x - dx, y: c.y - dy },
    );
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if ((e.target as Element).closest('textarea,[role=dialog],.code-thread-pop')) return;
    e.preventDefault();
    const box = area.current!.getBoundingClientRect();
    move(e.deltaX, e.deltaY, e.metaKey || e.ctrlKey, { x: e.clientX - box.x, y: e.clientY - box.y });
  });
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [systemOpen]);
  function handleShortcut(key: string, meta: boolean, ctrl: boolean, shift: boolean, alt: boolean) {
    const k = key.toLowerCase();
    if (key === 'Escape') {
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
      } else if (tool !== 'select') {
        setTool('select');
      }
      if (innerWidth < 1280) setLeft(false);
      if (innerWidth < 1024) setRight(false);
      return true;
    }
    if (k === 'z' && (meta || ctrl) && !shift) {
      void state.undo();
      return true;
    }
    if (meta || ctrl || alt) return false;
    if (k === 'v' && !shift && !systemOpen) {
      designTool('select');
      return true;
    }
    if (k === 'h' && !shift && !systemOpen) {
      designTool('hand');
      return true;
    }
    if (k === 'c' && !shift && !systemOpen && live) {
      designTool('comment');
      return true;
    }
    if (k === 'i') {
      if (interactMode) {
        setInteractMode(false);
        setFocusedBoard('');
      } else if (live) {
        setInteractMode(true);
        if (!systemOpen) setFocusedBoard(active);
      }
      return true;
    }
    if (k === 'r') {
      replayBoard(active);
      return true;
    }
    if (k === 'p' && live) {
      setPaused((v) => !v);
      return true;
    }
    if (k === '0' && !shift && !systemOpen) {
      fitAll();
      return true;
    }
    return false;
  }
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
    } else if (handleShortcut(e.key, e.metaKey, e.ctrlKey, e.shiftKey, e.altKey)) {
      if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey)) e.preventDefault();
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
      entry = frames.current.get(m.mountId);
    if (!entry || entry.el.contentWindow !== e.source) return;
    const id = entry.id;
    if (m.type === 'ready') {
      sync(id);
      return;
    }
    if (m.type === 'metrics') {
      const board = boards?.find((b) => b.id === id);
      const baseHeight = board ? (viewports(board).find((v) => v.label === resolutions[id]) ?? viewports(board)[0]).height : 900;
      setMetrics((prev) => {
        const scrollHeight = guardHeightMetric(prev[id]?.scrollHeight, baseHeight, m.scrollHeight);
        return prev[id]?.scrollHeight === scrollHeight && prev[id]?.scrollWidth === m.scrollWidth
          ? prev
          : { ...prev, [id]: { scrollWidth: m.scrollWidth, scrollHeight } };
      });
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
    if (m.type === 'shortcut') {
      if (!document.querySelector('[aria-modal=true],.menu')) {
        handleShortcut(m.key, m.meta, m.ctrl, m.shift, m.alt);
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
      move(m.dx, m.dy, m.zoom, { boardId: id, u: m.x, v: m.y });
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
    if (id !== active) {
      resetPick();
      setPaused(false);
      setSpeed(1);
    }
    setFocus(id);
    if (interactMode) setFocusedBoard(id);
    if (!allMode) setFlow(flowName(b));
    nav.current = { id, anchor: anchor && { ...anchor, boardId: id } };
    tickNav((i) => i + 1);
  }
  useEffect(() => {
    const next = nav.current;
    if (!next) return;
    const row = rows.find((r) => r.board.id === next.id);
    if (!row) return;
    const scale = Math.max(0.42, camera.scale);
    const target = flowLayout(visible, resolutions, scale, heightOverrides, { lanes: allMode, offsets }).nodes.find((r) => r.board.id === next.id);
    if (target) {
      setCamera((c) => ({
        ...c,
        scale,
        x: Math.round((size.width - target.width) / 2 - target.x),
        y: Math.round(28 - target.y),
      }));
    }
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
  const activeSystemItem: ActiveSystemItem | null = useMemo(() => {
    if (!systemOpen || !active) return null;
    const el = systemElements.find((e) => e.id === active);
    if (el) return { item: el, kind: 'element', usage: systemUsage?.items[el.id] };
    const cmp = systemComponents.find((c) => c.id === active);
    if (cmp) return { item: cmp, kind: 'component', usage: systemUsage?.items[cmp.id] };
    return null;
  }, [systemOpen, active, systemElements, systemComponents, systemUsage]);
  const systemBySource = useMemo(() => {
    const map = new Map<string, ActiveSystemItem>();
    for (const cmp of systemComponents) {
      if (cmp.source) map.set(cmp.source, { item: cmp, kind: 'component', usage: systemUsage?.items[cmp.id] });
    }
    for (const el of systemElements) {
      if (el.source && !map.has(el.source)) map.set(el.source, { item: el, kind: 'element', usage: systemUsage?.items[el.id] });
    }
    return map;
  }, [systemElements, systemComponents, systemUsage]);
  const pickedSystem: ActiveSystemItem | null = useMemo(() => {
    if (!selection) return null;
    const filePath = selection.source.split(':')[0] ?? '';
    return systemBySource.get(filePath) ?? null;
  }, [selection, systemBySource]);
  const openSystemItem = (id: string, kind: 'element' | 'component') => {
    resetPick();
    setSystemOpen(true);
    setFocusedBoard('');
    setSelectedElement(id);
    setFocusSystemTarget({ id, kind });
  };
  const canvasTagBadge = (source: string) => {
    const filePath = source.split(':')[0] ?? '';
    const match = systemBySource.get(filePath);
    if (!match) return sourceLabel(source);
    const n = match.usage?.usedBy.length ?? 0;
    return n > 0 ? `${filePath} · ${boardCountLabel(n)}` : filePath;
  };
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
            if (!selectedElement) {
              const first = systemElements[0]?.id ?? systemComponents[0]?.id ?? null;
              if (first) setSelectedElement(first);
            }
          }}
          active={active}
          pick={selection}
          outlines={outlines}
          elements={systemElements}
          components={systemComponents}
          selectedElement={active || null}
          onSelectElement={(id) => openSystemItem(id, 'element')}
          onSelectComponent={(id) => openSystemItem(id, 'component')}
          onJumpFoundation={(id) => {
            setSystemOpen(true);
            setFocusFoundation(id);
          }}
          focus={(name) => {
            resetPick();
            setSystemOpen(false);
            setFlow(name);
            setFocusedBoard('');
            const first = name === ALL_FLOWS ? boards?.[0]?.id : groups.get(name)?.[0]?.id;
            if (first) setFocus(first);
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
            file={file}
            state={state}
            boards={boards ?? []}
            elements={systemElements}
            components={systemComponents}
            elementMounts={live ? state.elementMounts : []}
            componentMounts={live ? state.componentMounts : []}
            usage={systemUsage}
            selectedId={active || null}
            onSelect={(id) => focusBoard(id)}
            onJumpBoard={(boardId) => jump(boardId)}
            register={registerFrame}
            send={send}
            interact={!!(interactMode || peek)}
            onToggleInteract={() => setInteractMode((v) => !v)}
            speed={speed}
            reducedMotion={reducedMotion}
            onSpeed={setSpeed}
            focusFoundation={focusFoundation}
            onClearFoundation={() => setFocusFoundation(null)}
            focusTarget={focusSystemTarget}
            onClearFocusTarget={() => setFocusSystemTarget(null)}
            scrollRef={(el) => {
              systemBody.current = el;
            }}
            onSoloChange={setSoloElement}
          />
        </div>
      ) : (
      <main
        className={'code-canvas' + (space || tool === 'hand' ? ' can-pan' : tool === 'comment' && !interactMode && !peek ? ' is-comment' : '')}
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
          <FlowWires
            edges={graph.edges}
            lanes={graph.lanes}
            bounds={graph.bounds}
            highlight={hoveredBoard || active}
            hoverHighlight={hoveredBoard}
            overview={overview}
            onSelectLane={(name) => {
              resetPick();
              setSystemOpen(false);
              setFlow(name);
              setFocusedBoard('');
              const first = groups.get(name)?.[0]?.id;
              if (first) setFocus(first);
            }}
          />
          {rows.map((r, i) => {
            const id = r.board.id,
              current = state.mounts.find((m) => m.id === id),
              thumbSize = state.project?.boardThumbSizes?.[id],
              thumbTall = !!thumbSize && thumbSize.width === r.size.width && thumbSize.height > r.baseHeight + 4;
            return (
              <BoardView
                key={id}
                row={r}
                scale={camera.scale}
                state={state}
                origin={{ x: camera.x + r.x, y: camera.y + r.y }}
                canvas={size}
                mount={live && warm.includes(id) ? current : undefined}
                register={(el) => {
                  if (current) registerFrame(id, current.mountId, el);
                }}
                tagBadge={canvasTagBadge}
                cached={
                  state.project?.boardThumbs?.[id] ?? (i === 0 && boards?.[0].id === id ? (state.project?.thumb ?? null) : null)
                }
                canExpand={(metrics[id]?.scrollHeight ?? 0) > r.baseHeight + 4 || thumbTall}
                fullHeight={!clippedHeights[id]}
                toggleHeight={() => setClippedHeights((prev) => ({ ...prev, [id]: !prev[id] }))}
                overview={overview}
                onZoomFocus={() => jump(id)}
                canDrag={!interactMode && !peek && tool === 'select' && !space}
                onDragStart={() => {
                  setMoving(true);
                  dragSession.current = { id, startOffset: offsets[id] ?? { x: 0, y: 0 }, rows, scale: camera.scale };
                }}
                onDrag={(totalDx, totalDy, ctrlKey) => {
                  const s = dragSession.current;
                  if (!s || s.id !== id) return;
                  const snapped = snapBoardDrag(id, s.rows, s.startOffset, s.scale, totalDx, totalDy, ctrlKey);
                  setSnapGuides(snapped.guides.length || snapped.spacings.length ? { guides: snapped.guides, spacings: snapped.spacings } : null);
                  setOffsets((prev) => {
                    if (snapped.offset.x === 0 && snapped.offset.y === 0) {
                      if (!(id in prev)) return prev;
                      const next = { ...prev };
                      delete next[id];
                      return next;
                    }
                    return { ...prev, [id]: snapped.offset };
                  });
                }}
                onDragEnd={() => {
                  dragSession.current = null;
                  setSnapGuides(null);
                  setMoving(false);
                }}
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
                onCommentPosted={() => setTool('select')}
                interact={interact === id}
                canFocusInteract={interactMode && !peek && focusedBoard !== id && !moving && !space && tool !== 'hand' && live && warm.includes(id)}
                enterInteract={() => {
                  setFocus(id);
                  setFocusedBoard(id);
                  for (const entry of frames.current.values()) {
                    if (entry.id === id) { entry.el.focus(); break; }
                  }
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
                  setMetrics((prev) => {
                    if (!(id in prev)) return prev;
                    const next = { ...prev };
                    delete next[id];
                    return next;
                  });
                  setHover(null);
                }}
              />
            );
          })}
          {snapGuides && (
            <>
              {snapGuides.guides.map((g, i) => (
                <div
                  key={'g' + i}
                  className="code-snap-guide"
                  aria-hidden
                  style={{
                    left: Math.min(g.x1, g.x2),
                    top: Math.min(g.y1, g.y2),
                    width: Math.max(1, Math.abs(g.x2 - g.x1)),
                    height: Math.max(1, Math.abs(g.y2 - g.y1)),
                  }}
                />
              ))}
              {snapGuides.spacings.map((g, i) => (
                <div key={'s' + i} aria-hidden>
                  <div
                    className="code-snap-guide"
                    style={{
                      left: Math.min(g.x1, g.x2),
                      top: Math.min(g.y1, g.y2),
                      width: Math.max(1, Math.abs(g.x2 - g.x1)),
                      height: Math.max(1, Math.abs(g.y2 - g.y1)),
                    }}
                  />
                  <span className="code-snap-pill mono" style={{ left: (g.x1 + g.x2) / 2, top: (g.y1 + g.y2) / 2 }}>
                    {Math.round(g.value / camera.scale)}
                  </span>
                </div>
              ))}
            </>
          )}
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
                ['select', MousePointer2, 'Select', 'V'],
                ['hand', Hand, 'Hand', 'H'],
                ['comment', MessageCircle, 'Comment', 'C'],
              ] as const
            ).map(([id, icon, label, keys]) => (
              <Action
                key={id}
                icon={icon}
                label={label}
                keys={keys}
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
              onClick={() =>
                setCamera((c) =>
                  zoomCameraAt(c, c.scale / 1.2, visible, resolutions, heightOverrides, { lanes: allMode, offsets }, { x: size.width / 2, y: size.height / 2 }),
                )
              }
            />
            <span className="mono">{Math.round(camera.scale * 100)}%</span>
            <Action
              icon={Plus}
              label="Zoom in"
              onClick={() =>
                setCamera((c) =>
                  zoomCameraAt(c, c.scale * 1.2, visible, resolutions, heightOverrides, { lanes: allMode, offsets }, { x: size.width / 2, y: size.height / 2 }),
                )
              }
            />
            <Action icon={Maximize2} label="Fit flow" keys="0" onClick={fitAll} />
            {Object.keys(offsets).length > 0 && (
              <Action icon={LayoutGrid} label="Reset page positions" onClick={() => setOffsets({})} />
            )}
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
          boards={boards ?? []}
          systemMode={systemOpen}
          systemItem={activeSystemItem}
          pickedSystem={pickedSystem}
          onJumpBoard={(boardId) => jump(boardId)}
          onOpenSystemItem={openSystemItem}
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
