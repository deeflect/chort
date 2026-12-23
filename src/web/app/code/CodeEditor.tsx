import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Component,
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
  Undo2,
  Workflow,
  X,
} from 'lucide-react';
import type { FrameRect, ImpactShot, OutlineNode, Steps, Target, Thread } from '../../../shared/code.ts';
import { sharedElements } from '../../../shared/project-nav.ts';
import { fileName } from '../TabBar.tsx';
import { getUi } from '../store.ts';
import { Button, ControlRail, ControlRailDivider, ControlRailValue, IconButton, keepFocus, SkeletonShell } from '../ui/controls.tsx';
import { Dialog, DialogBody, DialogFoot, DialogHead } from '../ui/Dialog.tsx';
import { LocationPill, projectLocationItems } from '../LocationPill.tsx';
import { useLinkedProject } from '../ProjectNav.tsx';
import { takeImplementation } from '../editor/handoff.ts';
import { Tooltip } from '../ui/Tooltip.tsx';
import { WorkspaceMode } from '../ui/WorkspaceMode.tsx';
import { leaveFade, tween, useModeMotion, useScreenAnchor } from '../ui/motion.ts';
import { BoardView } from './BoardView.tsx';
import { FlowWires } from './FlowWires.tsx';
import { LeftPanel, RightPanel, type FoundationKey } from './Panels.tsx';
import { RailMenu } from './RailMenu.tsx';
import { useImpact } from './useImpact.ts';
import type { ActiveSystemItem } from './Inspector.tsx';
import { exampleKey, layerName } from './Samples.tsx';
import { exampleFor, variants, type Example } from './astro-elements.ts';
import { SystemView } from './SystemView.tsx';
import { CodeLive } from './CodeLive.tsx';
import { changedBoards, useCodeWork } from './presence.ts';
import { SnapGuides } from './SnapGuides.tsx';
import {
  ALL_FLOWS,
  directEdit,
  fitCamera,
  flowLayout,
  flowName,
  flows,
  initialCamera,
  livePlayback,
  measuredHeight,
  nextSpeed,
  resolveBoardHeights,
  sameAnchor,
  snapBoardDrag,
  viewports,
  warmBoards,
  TOP_CLEAR,
  zoomCameraAt,
  type BoardOffset,
  type Draft,
  type FlowNode,
  type Line,
  type Pick,
  type Position,
  type SpacingGuide,
} from './model.ts';
import { useCamera, worldTransform } from './useCamera.ts';
import { SyncCache, useFrameUpdates, type FrameEvent } from './frameQueue.ts';
import { useProject } from './useProject.ts';
import './CodeEditor.css';

type Tool = 'select' | 'hand' | 'comment';

export function nextAgentEscape(state: { manualEditing: boolean; tool: Tool; hasPick: boolean }): 'clear-pick' | 'default-tool' {
  return !state.manualEditing && state.tool === 'select' && state.hasPick ? 'clear-pick' : 'default-tool';
}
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
  const [outlines, setOutlines] = useState<Record<string, OutlineNode[]>>({});
  const state = useProject(file, outlines),
    boards = state.project?.manifest.boards,
    systemElements = state.project?.manifest.system?.elements ?? [],
    systemComponents = state.project?.manifest.system?.components ?? [],
    systemUsage = state.project?.systemUsage;
  const groups = useMemo(() => flows(boards ?? []), [boards]);
  const [target] = useState(() => takeImplementation(file));
  const systemTarget = target && (target.kind === 'element' || target.kind === 'component') ? { id: target.id, kind: target.kind } : null;
  const [flow, setFlow] = useState(target?.kind === 'flow' ? target.id : ''),
    [focus, setFocus] = useState(target?.kind === 'board' ? target.id : ''),
    [systemOpen, setSystemOpen] = useState(!!systemTarget || target?.kind === 'system'),
    [selectedElement, setSelectedElement] = useState<string | null>(systemTarget?.id ?? null),
    [focusFoundation, setFocusFoundation] = useState<FoundationKey | null>(null),
    [focusSystemTarget, setFocusSystemTarget] = useState<{ id: string; kind: 'element' | 'component' } | null>(systemTarget);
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
  const { metrics, readyMounts, queueMetric, clearMetric, setMountReady } = useFrameUpdates();
  const syncCache = useRef(new SyncCache());
  const [clippedHeights, setClippedHeights] = useState<Record<string, boolean>>({});
  const [boardInteract, setInteractMode] = useState(false),
    [focusedBoard, setFocusedBoard] = useState(''),
    [hoveredBoard, setHoveredBoard] = useState(''),
    [soloElement, setSoloElement] = useState<string | null>(null),
    [peek, setPeek] = useState(false),
    [space, setSpace] = useState(false);
  const [replays, setReplays] = useState(0);
  const interactMode = boardInteract || systemOpen; // System is a live view: its frames always take the pointer
  const { manualEditing } = state;
  const defaultTool: Tool = 'select';
  const [tool, setTool] = useState<Tool>(defaultTool),
    [paused, setPaused] = useState(false),
    [speed, setSpeed] = useState(1),
    [reducedMotion, setReducedMotion] = useState(false);
  const [inspectRequest, setInspectRequest] = useState(0);
  const [chosen, setChosen] = useState<string>();
  const [pick, setPick] = useState<Pick | null>(null),
    [hover, setHover] = useState<Pick | null>(null),
    [forced, setForced] = useState('rest');
  const [draft, setDraft] = useState<Draft | null>(null),
    [thread, setThread] = useState<string | null>(null),
    [framing, setFraming] = useState<{ boardId: string; rect: FrameRect } | null>(null);
  const [positions, setPositions] = useState<Record<string, Position[]>>({});
  const [size, setSize] = useState({ width: 0, height: 0 });
  const { camera, at, world, ease, place, setCamera, glide, glideZoom, settle: settleCamera } = useCamera();
  const movingRef = useRef(false);
  const areaRect = useRef<DOMRect | null>(null);
  const [previewOnly, setPreviewOnly] = useState(false);
  const project = useLinkedProject(file);
  const dockWidth = project ? 1200 : 1280;
  const [editLeft, setEditLeft] = useState(innerWidth >= dockWidth),
    [editRight, setEditRight] = useState(innerWidth >= 1024),
    [reviewLeft, setReviewLeft] = useState(false),
    [reviewRight, setReviewRight] = useState(false);
  const left = manualEditing ? editLeft : reviewLeft,
    right = manualEditing ? editRight : reviewRight,
    setLeft = manualEditing ? setEditLeft : setReviewLeft,
    setRight = manualEditing ? setEditRight : setReviewRight;
  const area = useRef<HTMLDivElement>(null),
    systemBody = useRef<HTMLDivElement | null>(null),
    readyFrames = useRef(new WeakMap<HTMLIFrameElement, string>()),
    measuredIn = useRef(new WeakMap<HTMLIFrameElement, { frame: number; extra: number }>()),
    frames = useRef(new Map<string, { id: string; mountId: string; el: HTMLIFrameElement }>()),
    motionTimer = useRef(0);
  // Review / Edit: anchor boards while panels slide; ease tools rail width and playback fade.
  const shell = useRef<HTMLDivElement>(null),
    bottom = useRef<HTMLDivElement>(null),
    dock = useRef<HTMLDivElement>(null),
    playback = useRef<HTMLDivElement>(null),
    panels = `${manualEditing} ${left} ${right}`,
    opens = '.code-open-left, .code-open-right';
  useScreenAnchor(area, panels, (dx, dy) => {
    areaRect.current = area.current?.getBoundingClientRect() ?? null;
    setCamera((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
  });
  useModeMotion(shell, panels, { move: false, leave: true, slide: '.code-left, .code-right', unclip: '.code-canvas' });
  useModeMotion(area, panels, { move: false, leave: opens, slide: opens });
  useModeMotion(bottom, manualEditing, { move: false, leave: '.code-history' });
  useModeMotion(dock, manualEditing, { size: true });
  useModeMotion(playback, interactMode, { move: false, leave: true });
  const pendingSelect = useRef<Target | null>(null),
    waiting = useRef(false);
  const interact = systemOpen
    ? (interactMode || peek ? active || 'system' : null)
    : ((peek ? hoveredBoard || active : interactMode ? focusedBoard : '') || null);
  const play = livePlayback(interactMode, paused, speed);
  // Every way out of Interact lands back at normal speed, unpaused.
  useEffect(() => {
    if (interactMode) return;
    ease.current();
    setPaused(false);
    setSpeed(1);
  }, [interactMode]);
  useLayoutEffect(() => {
    setTool(defaultTool);
    setInteractMode(false);
    setFocusedBoard('');
    setPeek(false);
    setDraft((d) => d?.kind === 'text' ? null : d);
    setReviewLeft(false);
    setReviewRight(false);
  }, [manualEditing]);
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
  const setMoving = (next: boolean) => {
    movingRef.current = next;
    area.current?.classList.toggle('is-moving', next);
  };
  // Defer iframe mount/unmount swaps while actively panning so scrolling past boards never hitches.
  const warmRef = useRef<{ group: string; ids: string[] }>({ group: '', ids: [] });
  if (!movingRef.current || warmRef.current.group !== group || !warmRef.current.ids.length || (interact && !warmRef.current.ids.includes(interact))) {
    warmRef.current = { group, ids: warmNext };
  }
  const warm = warmRef.current.ids;
  const allMounts = useMemo(
    () => [...state.mounts, ...state.elementMounts, ...state.componentMounts],
    [state.mounts, state.elementMounts, state.componentMounts],
  );
  const registerFrame = useCallback((id: string, mountId: string, el: HTMLIFrameElement | null) => {
    if (el) {
      frames.current.set(mountId, { id, mountId, el });
      if (readyFrames.current.get(el) === mountId) setMountReady(mountId, true);
    } else {
      frames.current.delete(mountId);
      syncCache.current.clear(mountId);
      setMountReady(mountId, false);
    }
  }, [setMountReady]);
  const resetPick = () => {
    if (pick && forced !== 'rest') send(pick.boardId, 'state', { state:'rest' });
    setChosen(undefined);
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
  function send(id: string, type: string, detail: object = {}, dedupe = false) {
    for (const entry of frames.current.values()) {
      if (entry.id !== id) continue;
      if (dedupe && !syncCache.current.shouldSend(entry.mountId, type, detail)) continue;
      entry.el.contentWindow?.postMessage({ ...detail, type, mountId: entry.mountId }, location.origin);
    }
  }
  // System's cards load as they scroll into view, so the state each one last asked for is sent again once its frame is ready.
  const previews = useRef(new Map<string, { type: string; detail?: object }>());
  useEffect(() => {
    if (!systemOpen) previews.current.clear();
  }, [systemOpen]);
  function sendPreview(id: string, type: string, detail?: object) {
    if (type === 'state' || type === 'steps') previews.current.set(id, { type, detail });
    else if (type === 'replay' && previews.current.get(id)?.type === 'steps') previews.current.delete(id);
    send(id, type, detail);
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
    send(id, 'mode', { mode: isInteract ? 'interact' : 'design', wheel, cursor, drag: systemOpen ? 6 : dragMin }, true);
    send(id, 'playback', { paused: (systemOpen || id === active) && play.paused, speed: (systemOpen || id === active) ? play.speed : 1 }, true);
    send(id, 'reducedMotion', { value: reducedMotion }, true);
    send(id, 'anchors', { nodes: systemOpen ? [] : anchorList(id) }, true);
  }
  function replayBoard(id: string) {
    if (!live || (!systemOpen && !warm.includes(id))) return;
    focusBoard(id);
    if (paused) setPaused(false);
    send(id, 'replay');
    setReplays((n) => n + 1);
  }
  useEffect(() => {
    setForced('rest');
    if (pick) send(pick.boardId, 'state', { state: 'rest' });
  }, [manualEditing]);
  useEffect(() => {
    if (!interactMode && (manualEditing || tool === 'select' || systemOpen)) return;
    setForced('rest');
    if (pick) send(pick.boardId, 'state', {state:'rest'});
  }, [interactMode, manualEditing, tool, systemOpen]);
  const syncAll = useEffectEvent(() => {
    const seen = new Set<string>();
    for (const entry of frames.current.values()) {
      if (seen.has(entry.id)) continue;
      seen.add(entry.id);
      sync(entry.id);
    }
  });
  // A comment drag must travel this far on screen, measured in board pixels, before it frames an area.
  const dragMin = Math.ceil(6 / camera.scale);
  useEffect(() => {
    syncAll();
  }, [dragMin, interact, interactMode, soloElement, systemOpen, tool, play.paused, play.speed, reducedMotion, pick?.source, pick?.boardId, pick?.instanceHint, draft, thread, state.threads, active]);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    const refresh = () => { areaRect.current = el.getBoundingClientRect(); };
    refresh();
    const observer = new ResizeObserver(([e]) => {
      refresh();
      setSize({ width: e.contentRect.width, height: e.contentRect.height });
    });
    observer.observe(el);
    window.addEventListener('resize', refresh);
    return () => { observer.disconnect(); window.removeEventListener('resize', refresh); };
  }, [systemOpen]);
  useEffect(() => {
    try {
      if (!getUi().manualEditing) return;
      const key = 'chort.code.offsets:' + file;
      if (Object.keys(offsets).length) localStorage.setItem(key, JSON.stringify(offsets));
      else localStorage.removeItem(key);
    } catch { /* ignore storage quota errors */ }
  }, [file, offsets]);
  const fittedGroup = useRef<string | null>(null);
  useEffect(() => {
    if (!size.width || !visible.length || fittedGroup.current === group || nav.current) return;
    fittedGroup.current = group;
    setCamera(initialCamera(visible, resolutions, heightOverrides, size, allMode));
  }, [group, size.width, size.height, visible, resolutions, heightOverrides, allMode]);
  function fitAll() {
    if (!visible.length || !size.width || !size.height) return;
    setCamera(fitCamera(visible, resolutions, heightOverrides, size, allMode));
  }
  useEffect(() => {
    const wide = matchMedia(`(min-width: ${dockWidth}px)`),
      mid = matchMedia('(min-width: 1024px)');
    const l = () => {
      setEditLeft(wide.matches);
      if (!wide.matches) setReviewLeft(false);
    };
    const r = () => {
      setEditRight(mid.matches);
      if (!mid.matches) setReviewRight(false);
    };
    l();
    wide.addEventListener('change', l);
    mid.addEventListener('change', r);
    return () => {
      wide.removeEventListener('change', l);
      mid.removeEventListener('change', r);
      clearTimeout(motionTimer.current);
    };
  }, [dockWidth]);
  const layoutRef = useRef({ boards: visible, resolutions, heights: heightOverrides, lanes: allMode, offsets });
  layoutRef.current = { boards: visible, resolutions, heights: heightOverrides, lanes: allMode, offsets };
  function settle() {
    setMoving(false);
    settleCamera(layoutRef.current);
  }
  function move(dx: number, dy: number, zoom: boolean, point: { x: number; y: number } | { boardId: string; u: number; v: number }) {
    setMoving(true);
    clearTimeout(motionTimer.current);
    motionTimer.current = window.setTimeout(settle, 160);
    if (zoom) glideZoom(dy, point, rows);
    else glide((c) => ({ ...c, x: c.x - dx, y: c.y - dy }));
  }
  const wheel = useEffectEvent((e: WheelEvent) => {
    if ((e.target as Element).closest('textarea,[role=dialog],.code-thread-pop')) return;
    e.preventDefault();
    const isZoom = e.metaKey || e.ctrlKey;
    const box = isZoom ? (areaRect.current ?? (areaRect.current = area.current!.getBoundingClientRect())) : null;
    move(e.deltaX, e.deltaY, isZoom, box ? { x: e.clientX - box.x, y: e.clientY - box.y } : { x: 0, y: 0 });
  });
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [systemOpen]);
  function setBoardMode(mode: 'design' | 'interact') {
    setTool(defaultTool);
    setDraft(null);
    setThread(null);
    setHover(null);
    if (mode === 'interact' && live) {
      setInteractMode(true);
      if (!systemOpen) {
        setFocusedBoard(active);
        if (camera.scale < 0.35 && size.width > 0) {
          // Scale moves evenly in zoom steps and the board under the centre stays under it in every frame.
          const from = at.current, center = { x: size.width / 2, y: size.height / 2 }, layout = { lanes: allMode, offsets };
          ease.current();
          ease.current = tween((p) => place(zoomCameraAt(from, p < 1 ? from.scale * (0.35 / from.scale) ** p : 0.35, visible, resolutions, heightOverrides, layout, center)));
        }
      }
    } else {
      setInteractMode(false);
      setFocusedBoard('');
    }
  }
  function handleShortcut(key: string, meta: boolean, ctrl: boolean, shift: boolean, alt: boolean) {
    const k = key.toLowerCase();
    if (key === 'Escape') {
      if (draft || thread) {
        setDraft(null);
        setThread(null);
      } else if (manualEditing && !systemOpen && interactMode && focusedBoard) {
        setFocusedBoard('');
        setPeek(false);
      } else if (interactMode || peek) {
        setInteractMode(false);
        setFocusedBoard('');
        setPeek(false);
      } else if (nextAgentEscape({ manualEditing, tool, hasPick: Boolean(pick || chosen) }) === 'clear-pick') {
        resetPick();
      } else setTool(defaultTool);
      if (innerWidth < dockWidth) setLeft(false);
      if (innerWidth < 1024) setRight(false);
      return true;
    }
    if (manualEditing && k === 'z' && (meta || ctrl) && !shift) {
      void state.undo();
      return true;
    }
    if ((meta || ctrl) && !alt && !systemOpen && (k === '0' || k === '=' || k === '+' || k === '-')) {
      zoomBy((now) => (k === '0' ? 1 : k === '-' ? now / 1.2 : now * 1.2));
      return true;
    }
    if (meta || ctrl || alt) return false;
    if (shift && (k === '1' || k === '!') && !systemOpen) {
      fitAll();
      return true;
    }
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
    if (k === 'i' && !systemOpen) {
      if (interactMode) setBoardMode('design');
      else if (live) setBoardMode('interact');
      return true;
    }
    if (k === 'r' && interactMode) {
      replayBoard(active);
      return true;
    }
    if (k === 'p' && live && interactMode) {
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
      if (e.metaKey || e.ctrlKey) e.preventDefault();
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
      readyFrames.current.set(entry.el, entry.mountId);
      syncCache.current.clear(entry.mountId);
      setMountReady(entry.mountId, true);
      sync(id);
      if (pendingSteps.current?.id === id) sendSteps();
      const preview = previews.current.get(id);
      if (preview) send(id, preview.type, preview.detail);
      return;
    }
    if (m.type === 'metrics') {
      const board = boards?.find((b) => b.id === id), element = !board && systemElements.some((e) => e.id === id);
      const baseHeight = board ? (viewports(board).find((v) => v.label === resolutions[id]) ?? viewports(board)[0]).height : 900;
      const { height, seen } = measuredHeight(measuredIn.current.get(entry.el), metrics[id]?.scrollHeight, baseHeight, m);
      measuredIn.current.set(entry.el, seen);
      // An element's own box is held at the frame's height by the bridge.
      queueMetric(id, m.scrollWidth, element ? Math.ceil(m.scrollHeight) : height);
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
      if (manualEditing && !systemOpen && interactMode && focusedBoard) {
        setFocusedBoard('');
        setPeek(false);
        area.current?.focus({ focusVisible: false } as FocusOptions);
      } else if (interactMode || peek) {
        setInteractMode(false);
        setFocusedBoard('');
        setPeek(false);
        area.current?.focus({ focusVisible: false } as FocusOptions); // Esc leaves no ring around the canvas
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
    if (m.type === 'area' && m.phase !== 'end') {
      setFraming(m.phase === 'move' ? { boardId: id, rect: m.rect } : null);
      return;
    }
    if (m.type === 'positions') {
      setPositions((v) => (JSON.stringify(v[id]) === JSON.stringify(m.nodes) ? v : { ...v, [id]: m.nodes }));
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
      layer: m.layer,
      editable: m.editable,
      hash: m.hash,
      call: m.call,
      offset: m.offset,
    };
    if (m.type === 'hover') {
      setHover(selection);
      return;
    }
    if (m.type === 'area') {
      setFraming(null);
      const board = boards?.find((b) => b.id === id);
      if (!board || tool !== 'comment') return;
      const view = viewports(board).find((v) => v.label === resolutions[id]) ?? viewports(board)[0];
      focusBoard(id);
      setHover(null);
      setThread(null);
      setDraft({ kind: 'comment', pick: selection, area: { ...m.area, viewport: { width: view.width, height: view.height } } });
      return;
    }
    if (m.type === 'inspect') {
      setPick((prev) => (prev?.boardId === id && sameAnchor(prev, m) && JSON.stringify(prev) !== JSON.stringify(selection) ? selection : prev));
      return;
    }
    if (!manualEditing && tool === 'select' && m.type === 'dblclick') return;
    if (pendingSelect.current?.boardId === id && sameAnchor(pendingSelect.current, m)) pendingSelect.current = null;
    focusBoard(id);
    setChosen(undefined);
    if (tool === 'select' && m.type === 'selection' && m.offset) {
      setInspectRequest(v => v + 1);
      setRight(true);
      if (innerWidth < dockWidth) setLeft(false);
    }
    setPick(selection);
    setHover(null);
    if (systemOpen && !manualEditing) return;
    if (m.type === 'dblclick') {
      setDraft(manualEditing && tool === 'select' ? directEdit(selection, m) : { kind: 'comment', pick: selection });
      setThread(null);
    } else {
      setForced('rest');
      send(id, 'state', { state: 'rest' });
      // A thread jump also selects its anchor, but only pointer picks carry an offset.
      if (tool === 'comment' && m.offset) {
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
  const pendingSteps = useRef<{ id: string; steps: Steps } | null>(null);
  function sendSteps() {
    const next = pendingSteps.current;
    if (!next || ![...frames.current.values()].some(f => f.id === next.id && readyFrames.current.get(f.el) === f.mountId)) return;
    send(next.id, next.steps.length ? 'steps' : 'replay', { steps: next.steps });
    pendingSteps.current = null;
  }
  // Opens a compared render: its board, width and declared state.
  function jumpShot(shot: ImpactShot) {
    const b = boards?.find((b) => b.id === shot.boardId);
    if (!b) return;
    const view = viewports(b).find((v) => v.width === shot.viewport.width && v.height === shot.viewport.height);
    if (view) setResolutions((v) => ({ ...v, [b.id]: view.label }));
    pendingSteps.current = { id: b.id, steps: (shot.state && b.states?.[shot.state]) || [] };
    jump(b.id);
  }
  const sysOps = useRef({ focusBoard, jump, sendPreview });
  sysOps.current = { focusBoard, jump, sendPreview };
  const onSysSelect = useCallback((id: string) => sysOps.current.focusBoard(id), []);
  const onSysJump = useCallback((id: string) => sysOps.current.jump(id), []);
  const onSysSend = useCallback((id: string, type: string, detail?: object) => sysOps.current.sendPreview(id, type, detail), []);

  const [navSeq, tickNav] = useState(0);
  function jump(id: string, anchor?: Omit<Target, 'boardId'>) {
    const b = boards?.find((b) => b.id === id);
    if (!b) return;
    if (pendingSteps.current?.id !== id) pendingSteps.current = null;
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
    if (!next || systemOpen || !size.width) return;
    const row = rows.find((r) => r.board.id === next.id);
    if (!row) return;
    // The board glides on screen from where it is to its place at the top centre; the zoom moves evenly in steps. A flow just opened lands at once.
    const from = at.current, scale = Math.max(0.42, from.scale), x = from.x + row.x + row.width / 2, y = from.y + row.y;
    const step = (p: number) => {
      const scaled = p < 1 ? from.scale * (scale / from.scale) ** p : scale;
      const target = flowLayout(visible, resolutions, scaled, heightOverrides, { lanes: allMode, offsets }).nodes.find((r) => r.board.id === next.id)!;
      place({ scale: scaled, x: Math.round(x + (size.width / 2 - x) * p - target.width / 2 - target.x), y: Math.round(y + (TOP_CLEAR - y) * p - target.y) });
    };
    ease.current();
    if (fittedGroup.current === group) ease.current = tween(step);
    else step(1);
    fittedGroup.current = group;
    if (next.anchor) {
      pendingSelect.current = next.anchor;
      send(next.id, 'select', next.anchor);
    }
    // A mounted frame can still be waiting for the preview bridge.
    if (pendingSteps.current?.id === next.id) sendSteps();
    nav.current = null;
  }, [navSeq, systemOpen, size.width, rows]);
  function locate(t: Thread) {
    if (t.area?.viewport) {
      const board = boards?.find((b) => b.id === t.boardId);
      const match = board && viewports(board).find((v) => v.width === t.area!.viewport.width && v.height === t.area!.viewport.height);
      if (match) setResolutions((v) => (v[t.boardId] === match.label ? v : { ...v, [t.boardId]: match.label }));
    }
    jump(t.boardId, t);
    if (!manualEditing) setTool(defaultTool);
    setThread(t.id);
    setDraft(null);
    setInteractMode(false);
    setFocusedBoard('');
  }
  const [seenError, setSeenError] = useState<string | null>(null);
  useEffect(() => {
    if (!state.status.error) setSeenError(null);
  }, [state.status.error]);
  const errorText = state.error || (state.status.error !== seenError ? state.status.error : null);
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
  const mount = allMounts.find(m => m.id === active);
  const node = selection && outlines[active]?.find(n => sameAnchor(n, selection));
  const current = node && mount ? exampleFor(node, mount) : undefined;
  const family = systemOpen ? state.families.get(selectedElement ?? '') : current &&
    [...state.families.values()].find(f => f.examples.some(e => exampleKey(e) === exampleKey(current)));
  const options = family ? variants(family.examples) : [];
  const example = live ? family?.examples.find(e => exampleKey(e) === chosen) ?? current ?? options[0] : undefined;
  const chooseExample = (e: Example, id?: string) => {
    if (id) focusBoard(id);
    setInspectRequest(v => v + 1);
    if (!systemOpen && selection) {
      send(active, 'state', {state:'rest'});
      if (e.mount.id === active && e.kind === 'button') {
        send(active, 'select', {source:e.source, instanceHint:e.instanceHint});
      }
    }
    setChosen(exampleKey(e));
    setForced(e.kind === 'component' && family?.id === (id ?? family?.id) && e.states.includes(forced) ? forced : 'rest');
    if (!right) {
      setRight(true);
      if (innerWidth < dockWidth) setLeft(false);
    }
  };
  const canInspect = manualEditing || (systemOpen ? !!example : tool === 'select' && !!selection);
  const impact = useImpact(file, manualEditing ? selection?.source : undefined, state.status.revision, state.fail);
  const activeSystemItem: ActiveSystemItem | null = useMemo(() => {
    if (!systemOpen || !selectedElement || selectedElement !== active) return null;
    const el = systemElements.find((e) => e.id === active);
    if (el) return { item: el, kind: 'element', usage: systemUsage?.items[el.id] };
    const cmp = systemComponents.find((c) => c.id === active);
    if (cmp) return { item: cmp, kind: 'component', usage: systemUsage?.items[cmp.id] };
    return null;
  }, [systemOpen, active, selectedElement, systemElements, systemComponents, systemUsage]);
  const systemBySource = useMemo(() => {
    const map = new Map<string, ActiveSystemItem>();
    for (const item of [...systemComponents, ...systemElements]) {
      const found = state.families.get(item.id);
      const kind = systemComponents.includes(item) ? 'component' : 'element';
      const entry: ActiveSystemItem = {item, kind, usage:systemUsage?.items[item.id]};
      // A field and its containing page can share a file. Only register the field's own anchors.
      if (found) {
        for (const e of found.examples) map.set(e.source, entry);
      } else if (item.source && !map.has(item.source)) map.set(item.source, entry);
    }
    return map;
  }, [systemElements, systemComponents, systemUsage, state.families]);
  const matchSource = (source: string) => systemBySource.get(source) ?? systemBySource.get(source.split(':')[0]);
  const pickedSystem = selection ? matchSource(selection.source) ?? null : null;
  const openSystemItem = (id: string, kind: 'element' | 'component') => {
    resetPick();
    setSystemOpen(true);
    setFocusedBoard('');
    setSelectedElement(id);
    setInspectRequest(v => v + 1);
    setRight(true);
    if (innerWidth < dockWidth) setLeft(false);
    setFocusSystemTarget({ id, kind });
  };
  const work = useCodeWork(file);
  const changedIds = state.changed.length && state.project ? changedBoards(state.changed, state.project.manifest, systemUsage) : [];
  const systemItems = [...systemElements, ...systemComponents];
  // Where an agent or a change is: a board, or a System item, which scrolls into view without opening the inspector.
  const codeLive = (
    <CodeLive project={project?.name} work={work} boards={boards ?? []} items={systemItems} changed={state.changed} changedIds={changedIds} go={(id) => {
      if (!systemItems.some((item) => item.id === id)) return jump(id);
      if (!systemOpen) openSystem();
      setFocusSystemTarget({ id, kind: systemElements.some((e) => e.id === id) ? 'element' : 'component' });
    }} />
  );
  const openSystem = () => {
    resetPick();
    setSystemOpen(true);
    setFocusedBoard('');
    setSelectedElement(family?.id ?? null);
    if (family && example) {
      setChosen(exampleKey(example));
      setForced(forced);
    }
  };
  const openFlow = (name: string) => {
    resetPick();
    setSystemOpen(false);
    setFlow(name);
    setFocusedBoard('');
    const first = name === ALL_FLOWS ? boards?.[0]?.id : groups.get(name)?.[0]?.id;
    if (first) setFocus(first);
  };
  const locationPill = !left && (
    <LocationPill
      surface="Code"
      label={systemOpen ? 'System' : allMode ? 'All flows' : group || 'Flows'}
      icon={systemOpen ? Component : allMode ? LayoutGrid : Workflow}
      menuLabel={project ? 'Pages and flows' : 'Flows'}
      className="code-open-left"
      leading={<Action icon={PanelLeftOpen} label="Open project panel" onClick={() => {
        setLeft(true);
        if (innerWidth < 1024) setRight(false);
      }} />}
      items={projectLocationItems({
        project,
        activeCodeFlow: systemOpen ? 'system' : group,
        codeFlows: state.project ? [...groups].map(([name, list]) => [name, list.length]) : undefined,
        onSelectCodeFlow: (name) => (name ? openFlow(name) : openSystem()),
      })}
    />
  );
  const inspectorPill = !right && (
    <ControlRail label={canInspect ? 'Inspector' : 'Comments and checks'} className="code-open-right">
      <Action
        icon={canInspect ? Scan : MessageCircle}
        label={canInspect ? 'Open inspector' : 'Open comments and checks'}
        onClick={() => {
          setRight(true);
          if (innerWidth < dockWidth) setLeft(false);
        }}
      />
    </ControlRail>
  );
  const resolved = state.resolved && (
    <div ref={leaveFade} className="code-undo" role="status">
      Comment resolved
      <Button onClick={() => void state.undoResolve()}>Undo</Button>
    </div>
  );
  const zoomBy = (scale: (now: number) => number) =>
    setCamera((c) => zoomCameraAt(c, scale(c.scale), visible, resolutions, heightOverrides, { lanes: allMode, offsets }, { x: size.width / 2, y: size.height / 2 }));
  const canvasTagBadge = (tag: Pick) => {
    const item = matchSource(tag.source);
    if (item) return item.item.name;
    const anchor = outlines[tag.boardId]?.find(n => sameAnchor(n, tag));
    const control = anchor && mount && exampleFor(anchor, mount);
    if (control) return control.name;
    if (selection && sameAnchor(selection, tag) && selection.boardId === tag.boardId) return layerName(selection);
    return layerName(tag);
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
    <div ref={shell} className="code-editor">
      {left && (
        <LeftPanel
          project={project}
          file={file}
          state={state}
          groups={groups}
          group={group}
          systemOpen={systemOpen}
          openSystem={openSystem}
          work={work.on}
          active={active}
          pick={selection}
          outlines={outlines}
          systemBySource={systemBySource}
          elements={systemElements}
          components={systemComponents}
          selectedElement={selectedElement}
          onSelectElement={(id) => openSystemItem(id, 'element')}
          onSelectComponent={(id) => openSystemItem(id, 'component')}
          onJumpFoundation={(id) => {
            setSystemOpen(true);
            setFocusFoundation(id);
          }}
          focus={openFlow}
          select={(id, n) => jump(id, n)}
          collapse={() => setLeft(false)}
          status={status}
          retry={() => (trusted ? void state.start() : setPreviewOnly(false))}
        />
      )}
      {systemOpen ? (
        <div className="code-system-shell">
          {inspectorPill}
          {live && !!state.project?.manifest && sharedElements(state.project.manifest).length > 0 && state.mounts.filter(m => !(m.id in outlines)).slice(0, 2).map(m =>
            <iframe key={m.mountId} className="sample-scan" aria-hidden tabIndex={-1} title="Reading component examples" src={m.frame} ref={el => registerFrame(m.id,m.mountId,el)} />)}
          <SystemView
            location={locationPill}
            example={example} forced={forced} onExample={(id, e) => chooseExample(e, id)}
            file={file}
            state={state}
            work={work}
            boards={boards ?? []}
            elements={systemElements}
            components={systemComponents}
            elementMounts={live ? state.elementMounts : []}
            componentMounts={live ? state.componentMounts : []}
            usage={systemUsage}
            metrics={metrics}
            readyMounts={readyMounts}
            selectedId={selectedElement}
            onSelect={onSysSelect}
            onJumpBoard={onSysJump}
            register={registerFrame}
            send={onSysSend}
            speed={play.speed}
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
          <div className="code-bottom">
            {resolved}
            {codeLive}
            <ControlRail label="Code tools" className="code-dock" role="toolbar" onMouseDown={keepFocus}><WorkspaceMode /></ControlRail>
          </div>
        </div>
      ) : (
      <main
        className={'code-canvas' + (space || tool === 'hand' ? ' can-pan' : tool === 'comment' && !interactMode && !peek ? ' is-comment' : '')}
        ref={area}
        tabIndex={-1}
        aria-label="Code canvas"
        onPointerDown={(e) => {
          if ((e.target as Element).closest('button,input,textarea,.control-rail,.code-compose,[role=dialog],[role=menu]')) return;
          if (innerWidth < dockWidth) setLeft(false);
          if (innerWidth < 1024) setRight(false);
          if (tool !== 'hand' && !space && e.button !== 1) {
            setThread(null);
            setDraft(null);
            if (!(e.target as Element).closest('.code-board')) {
              if (interactMode && focusedBoard) setFocusedBoard('');
              if (!manualEditing && tool === 'select') resetPick();
            }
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
            glide((c) => ({ ...c, x: c.x + dx, y: c.y + dy }));
          };
          const end = () => {
            el.removeEventListener('pointermove', drag);
            el.removeEventListener('lostpointercapture', end);
            settle();
          };
          el.addEventListener('pointermove', drag);
          el.addEventListener('lostpointercapture', end);
        }}
      >
        <div ref={world} className="code-world" style={{ transform: worldTransform(camera) }}>
          <FlowWires
            edges={graph.edges}
            lanes={graph.lanes}
            bounds={graph.bounds}
            highlight={hoveredBoard || active}
            hoverHighlight={hoveredBoard}
            overview={overview}
            onSelectLane={openFlow}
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
                work={work}
                changed={changedIds.includes(id)}
                scale={camera.scale}
                state={state}
                origin={{ x: camera.x + r.x, y: camera.y + r.y }}
                canvas={size}
                mount={live && warm.includes(id) ? current : undefined}
                ready={!!current && readyMounts.has(current.mountId)}
                register={registerFrame}
                tagBadge={canvasTagBadge}
                cached={
                  state.project?.boardThumbs?.[id] ?? (i === 0 && boards?.[0].id === id ? (state.project?.thumb ?? null) : null)
                }
                canExpand={(metrics[id]?.scrollHeight ?? 0) > r.baseHeight + 4 || thumbTall}
                fullHeight={!clippedHeights[id]}
                toggleHeight={() => setClippedHeights((prev) => ({ ...prev, [id]: !prev[id] }))}
                overview={overview}
                onZoomFocus={() => jump(id)}
                canDrag={manualEditing && !interactMode && !peek && tool === 'select' && !space}
                onDragStart={() => {
                  setMoving(true);
                  dragSession.current = { id, startOffset: offsets[id] ?? { x: 0, y: 0 }, rows, scale: camera.scale };
                }}
                onDrag={(totalDx, totalDy, ctrlKey) => {
                  const s = dragSession.current;
                  if (!getUi().manualEditing || !s || s.id !== id) return;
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
                pick={(manualEditing || tool === 'select') && pick?.boardId === id ? pick : null}
                hover={hover?.boardId === id ? hover : null}
                draft={draft?.pick.boardId === id ? draft : null}
                positions={positions[id] ?? []}
                thread={state.threads.find((t) => t.id === thread && t.boardId === id)}
                openThread={(id) => {
                  if (!manualEditing) setTool(defaultTool);
                  setDraft(null);
                  setThread(id);
                }}
                setDraft={setDraft}
                framing={framing?.boardId === id ? framing.rect : null}
                reframe={(rect) => send(id, 'area', { rect })}
                onCommentPosted={() => setTool(getUi().manualEditing ? 'select' : 'comment')}
                interact={interact === id}
                canFocusInteract={interactMode && !peek && focusedBoard !== id && !space && tool !== 'hand' && live && warm.includes(id)}
                enterInteract={() => {
                  setFocus(id);
                  setFocusedBoard(id);
                  for (const entry of frames.current.values()) {
                    if (entry.id === id) { entry.el.focus(); break; }
                  }
                }}
                onHoverChange={(hovering) => setHoveredBoard((cur) => (hovering ? id : cur === id ? '' : cur))}
                paused={play.paused}
                speed={play.speed}
                active={active === id}
                replays={replays}
                disabled={space || tool === 'hand'}
                focus={() => focusBoard(id)}
                resize={(resolution) => {
                  focusBoard(id);
                  setResolutions((v) => ({ ...v, [id]: resolution }));
                  clearMetric(id);
                  setDraft((prev) => (prev?.kind === 'comment' && prev.area && prev.pick.boardId === id ? null : prev));
                  setHover(null);
                }}
              />
            );
          })}
          {snapGuides && <SnapGuides {...snapGuides} scale={camera.scale} />}
        </div>
        {!rows.length && (
          <div className="code-empty">
            {state.project ? 'No boards in this project' : state.error ? 'Unable to open project' : <SkeletonShell label="Opening project" />}
          </div>
        )}
        {locationPill}
        {inspectorPill}
        <div ref={playback} className="code-top">
          {interactMode && (
            <ControlRail label="Playback" role="toolbar" className="code-playback">
              <Action icon={RotateCcw} label="Replay board" keys="R" disabled={!live || !warm.includes(active)} onClick={() => replayBoard(active)} />
              <Action icon={paused ? Play : Pause} label={paused ? 'Resume' : 'Pause'} keys="P" disabled={!live} pressed={paused} onClick={() => setPaused(!paused)} />
              <Tooltip label="Playback speed">
                <ControlRailValue className="code-speed" aria-label={'Playback speed ' + speed + '×'} disabled={!live} onClick={() => setSpeed(nextSpeed(speed))}>
                  {speed}×
                </ControlRailValue>
              </Tooltip>
            </ControlRail>
          )}
        </div>
        <div ref={bottom} className="code-bottom">
          {resolved}
          {manualEditing && (
            <div className="code-history control-rail" role="group" aria-label="Edit history">
              <Action icon={Undo2} label="Undo" keys="⌘Z" disabled={!state.history.length || state.editing} onClick={() => void state.undo()} />
            </div>
          )}
          {codeLive}
          <div ref={dock} className="code-dock control-rail" role="toolbar" aria-label="Code tools" onMouseDown={keepFocus}>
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
            <Action icon={Play} label="Interact (Play)" keys="I" pressed={interactMode} disabled={!live} onClick={() => setBoardMode(interactMode ? 'design' : 'interact')} />
            <WorkspaceMode />
          </div>
          <div className="code-zoom control-rail">
            <Action
              icon={Minus}
              label="Zoom out"
              onClick={() => zoomBy((now) => now / 1.2)}
            />
            <RailMenu label="Zoom" name={`Zoom ${Math.round(camera.scale * 100)}%`} align="end" items={[
              { label: 'Zoom in', onSelect: () => zoomBy((now) => now * 1.2) },
              { label: 'Zoom out', onSelect: () => zoomBy((now) => now / 1.2) },
              { label: 'Zoom to 100%', onSelect: () => zoomBy(() => 1) },
              { label: 'Fit flow', keycap: '0', onSelect: fitAll },
            ]}>{Math.round(camera.scale * 100)}%</RailMenu>
            <Action
              icon={Plus}
              label="Zoom in"
              onClick={() => zoomBy((now) => now * 1.2)}
            />
            <ControlRailDivider />
            <Action icon={Maximize2} label="Fit flow" keys="0" onClick={fitAll} />
            {manualEditing && Object.keys(offsets).length > 0 && (
              <Action icon={LayoutGrid} label="Reset page positions" onClick={() => setOffsets({})} />
            )}
          </div>
        </div>
      </main>
      )}
      {errorText && (
        <div role="alert" className="code-error">
          {errorText}
          <IconButton icon={X} label="Dismiss error" onClick={() => (state.error ? state.setError('') : setSeenError(state.status.error))} />
        </div>
      )}
      {right && (
        <RightPanel
          state={state}
          pick={selection}
          canInspect={canInspect}
          board={boards?.find((b) => b.id === active)}
          boards={boards ?? []}
          systemMode={systemOpen}
          systemItem={activeSystemItem}
          pickedSystem={pickedSystem}
          onJumpBoard={(boardId, run) => {
            const board = boards?.find(b => b.id === boardId);
            const view = run && board && viewports(board).find(v => v.width === run.width && v.height === run.height);
            if (view) setResolutions(prev => ({ ...prev, [boardId]: view.label }));
            jump(boardId);
          }}
          onOpenSystemItem={openSystemItem}
          impact={manualEditing ? {
            ...impact,
            instances: selection ? (outlines[selection.boardId] ?? []).filter((n) => n.source === selection.source).length : 0,
            jumpShot,
          } : undefined}
          mount={live ? mount : undefined} inspectRequest={inspectRequest} example={example} options={options} chooseExample={chooseExample}
          forced={forced}
          force={(s) => {
            setForced(s);
            if (!example || current && exampleKey(current) === exampleKey(example)) send(active, 'state', { state: s });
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
          playback={{ live, reducedMotion, onReducedMotion: setReducedMotion }}
        />
      )}
      {trustGate && (
        <Dialog label={'Trust ' + fileName(file) + '?'} size="sm" className="code-trust" onClose={() => setPreviewOnly(true)}>
          <DialogHead title={`Trust ${fileName(file)}?`} onClose={() => setPreviewOnly(true)} />
          <DialogBody>
            <p>{state.project?.manifest.boards.some(board => board.module.endsWith('.astro'))
              ? 'Chort installs packages from the lockfile and runs Astro server code on your Mac. Trust only projects you know.'
              : 'Chort runs this folder’s dev server and packages on your Mac.'}</p>
            <div className="code-trust-info">
              <FolderOpen size={14} />
              <span>{state.project?.folder}</span>
              <Terminal size={14} />
              <span>Vite preview server</span>
              {state.project?.packages != null && (
                <>
                  <Box size={14} />
                  <span>{state.project.packages} packages</span>
                </>
              )}
            </div>
          </DialogBody>
          <DialogFoot error={state.error || undefined}>
            <Button variant="ghost" onClick={() => setPreviewOnly(true)}>Preview only</Button>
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
          </DialogFoot>
        </Dialog>
      )}
    </div>
  );
}
