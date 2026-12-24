import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Component, Diamond, Frame, Hand, Lock, MessageCircle, Minus, MousePointer2, PenTool, Plus, Redo2, Square, StickyNote, Type, Undo2, type LucideIcon } from 'lucide-react';
import { type NewNode, type Operation } from '../../../shared/ops.ts';
import { BOARD_GAP_Y, tidyBoards } from '../../../shared/layout.ts';
import type { Doc, Node, Style } from '../../../shared/types.ts';
import type { CanvasMenuCommand } from '../../desktop.d.ts';
import { readBorder, writeBorder, writeSides, type Four } from '../../inspect/box.ts';
import { COLOR, editFill, readFill } from '../../inspect/fill.ts';
import { authored, read, write } from '../../inspect/model.ts';
import { textOf, toHtml } from '../../inspect/richtext.ts';
import { canvas, client, dots, getUi, setUi } from '../store.ts';
import { agentStatus } from '../ui/Agents.tsx';
import { create as createPreset } from './right/Presets.tsx';
import { StartBoard } from './StartBoard.tsx';
import { leaveFinding } from './BoardCheck.tsx';
import type { Preset } from '../../inspect/presets.ts';
import { ControlRail, ControlRailValue, IconButton, keepFocus, WorkingOutline } from '../ui/controls.tsx';
import { Glyph, LiveGlyph } from '../ui/glyph/Glyph.tsx';
import { Tooltip } from '../ui/Tooltip.tsx';
import { WorkspaceMode } from '../ui/WorkspaceMode.tsx';
import { Menu } from '../ui/Menu.tsx';
import { readSize, writeSize } from '../../inspect/size.ts';
import { place as placePins, readPins, type Pins as PinModes } from '../../inspect/position.ts';
import { areaBetween, blocked, childrenOf, classifyPaste, coveredLabels, createdRoots, deleteKey, dropSlot, worldLines, type Lines, fit, hitPath, inLayerOrder, isHidden, isLocked, landCamera, nudgeStep, measure, opacityDigit, opacityKey, pageStep, resize, scaleRect, shouldFollow, sizeStep, single, SNAP_DISTANCE, snapMove, stepZoom, union, wheelZooms, zKey, zoomAt, type Camera, type Digit, type Flow, type Handle, type Line, type Rect, type SpacingGuide, pasteTarget, type ImportWhere } from './logic.ts';
import { arrange, canArrange, canGroup, canPaste, canUngroup, copy, copyAsJsx, copyAsStyle, copyStyles, cut, duplicate, frameSelection, group, hideUpdate, NodeMenu, paste, pasteOnTop, pasteReplace, pasteStyles, removeFlex, requestRename, selectChildren, selectParent, toggleHidden, toggleLocked, ungroup } from './NodeMenu.tsx';
import { isLight, useTurnMarks } from './live.ts';
import { Pins } from './Pins.tsx';
import { ImportUrl, importData, writeClipboard } from './Import.tsx';
import { apply, merge, toggleText } from './right/styles/context.ts';
import { Shortcuts } from './Shortcuts.tsx';
import { exportNode } from './right/styles/Css.tsx';
import { openSettings } from '../ui/Settings.tsx';
import { constrain, penBack, penDown, penMove, penNode, PenMarks, PointMarks, type Pen } from './pen.tsx';
import { fit as fitPath, toD, type Path, type Pt } from '../../inspect/path.ts';
import { editablePath, hitSegment, insertPoint, mapPath, moveAnchor, moveHandle, removePoint, replacePath, toggleSmooth, viewBoxOf } from '../../inspect/pathedit.ts';
import { readRuns, selectionOffsets, selectOffsets } from './richdom.ts';
import { applyCamera, easeCamera, getAppliedCamera, getCamera, getTargetCamera, setCamera, setMotionSink, syncCamera, useHasCamera } from './camera.ts';
import { durationMs, useModeMotion, useScreenAnchor } from '../ui/motion.ts';
import { PanFollow, PixelGrid, ZoomFollow } from './Follow.tsx';
import { clearGuidePick, removePickedGuide, Rulers } from './Rulers.tsx';
import { isMotionPlaying, MotionPlay } from './Motion.tsx';
import { ErrorNotice } from '../ui/ErrorNotice.tsx';
import { ComponentChips, ComponentsButton, createComponent, detach, MessagePill } from './Components.tsx';
import { componentIndex, isInstance, stateLabel } from './components.ts';
import { boardRects, boxExtra, closeMessage, editState, fail, getPrefs, getTextEdit, lastTextStyle, pageOf, removeLayers, run, select, setTextEdit, setTextRange, setOverlayHost, setPage, setPrefs, setTool, endComment, flash, startArea, startComment, toggleUi, useAgentHover, useBare, useEditor, usePrefs, type Draft, type Tool } from './state.ts';
import './canvas-overlay.css';

export type Inset = { top: number; right: number; bottom: number; left: number };
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl ';
const renderer = client.mirror.renderer;
const COMMENT_DRAG = 6; // screen px a comment press must travel before it draws an area instead of pinning
const MENU_PREFS = ['rulers', 'guides', 'layoutGrids', 'comments', 'pixelGrid', 'snap'] as const;
const togglePref = (key: typeof MENU_PREFS[number]) => setPrefs({ [key]: !getPrefs()[key] });

// The one canvas hit test: node ids at a screen point, deepest first up to the artboard. Locked and hidden
// nodes are skipped so the click lands on what is behind them (elementsFromPoint, inside each artboard's shadow root).
export function hit(doc: Doc, x: number, y: number): string[] {
  return hitPath(doc, stackAt(x, y));
}
// Node ids under a screen point, topmost first, locked and hidden included.
function stackAt(x: number, y: number): string[] {
  const stack: string[] = [];
  for (const el of document.elementsFromPoint(x, y)) {
    const root = (el as HTMLElement).shadowRoot;
    for (const inner of root ? root.elementsFromPoint(x, y) : [el]) {
      const id = (inner as HTMLElement).dataset?.nodeId;
      if (id && !stack.includes(id)) stack.push(id);
    }
  }
  return stack;
}

type Item = { id: string; target: HTMLElement; left: number; top: number; saved: string; pin?: Pinned };
// A resize member: rect is its start box (its own left / top when alone, else screen / zoom) scaled with the union.
type Sized = { id: string; el: HTMLElement; host?: HTMLElement; left: number; top: number; movable: boolean; rect: Rect; saved: [string, string]; last?: Rect; extra: [number, number]; pin?: Pinned };
type Pointer = Pick<PointerEvent, 'clientX' | 'clientY' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>;
type Side = 'top' | 'right' | 'bottom' | 'left';
const SIDES: Side[] = ['top', 'right', 'bottom', 'left'];
type Drop = { parent: string; before?: string; noop: boolean; box: Rect; line: Rect };
type Drag =
  | { kind: 'pan'; x: number; y: number; camera: Camera }
  | { kind: 'move'; x: number; y: number; items: Item[]; moved: boolean; copy: boolean; start: Rect; others: Rect[]; lines: Lines; dx: number; dy: number; guides: Line[]; spacings?: SpacingGuide[] }
  | { kind: 'resize'; x: number; y: number; handle: Handle; items: Sized[]; from: Rect; screen: Rect; others: Rect[]; lines: Lines; guides: Line[]; pointer?: Pointer }
  | { kind: 'pad'; x: number; y: number; id: string; el: HTMLElement; side: Side; start: Four; saved: string; last?: Four; pointer?: Pointer }
  | { kind: 'gap'; x: number; y: number; id: string; el: HTMLElement; row: boolean; start: number; saved: string; last?: number }
  | { kind: 'reorder'; x: number; y: number; ids: string[]; dimmed: { el: HTMLElement; opacity: string; priority: string }[]; grab: HTMLElement; base: Rect; ghost?: HTMLElement; moved: boolean; drop?: Drop }
  | { kind: 'box'; x: number; y: number; candidates: string[]; base: string[]; click: () => void; moved: boolean; rect?: Rect; hits: string[] }
  | { kind: 'draw'; x: number; y: number; tool: Tool; parent: string | null; last?: { x: number; y: number } }
  | { kind: 'pen'; x: number; y: number }
  | { kind: 'comment'; x: number; y: number; click: () => void; anchor: string; moved: boolean; draft?: Draft }
  | { kind: 'point'; x: number; y: number; index: number; part: 'anchor' | 'in' | 'out'; start: Path; saved: string; el: SVGPathElement; toPath: (x: number, y: number) => Pt; from: Pt; moved: boolean; last?: Path };
// Point editing of one svg node's path (its own coordinates); svg is the markup the path was read from.
type Points = { id: string; svg: string; path: Path; selected: number | null };
const PX = /^-?\d*\.?\d+px$/;
const px2 = (value: number) => `${Math.round(value * 100) / 100}px`;
// The node's path element and its screen matrix both ways (zoom, viewBox scale, rotation and flips).
function pathGeometry(id: string) {
  const el = client.mirror.renderer.element(id)?.querySelector('path'), matrix = el?.getScreenCTM();
  if (!el || !matrix) return null;
  const inverse = matrix.inverse(), map = (m: DOMMatrix, x: number, y: number) => { const q = new DOMPoint(x, y).matrixTransform(m); return { x: q.x, y: q.y }; };
  return { el, toScreen: (p: Pt) => map(matrix, p.x, p.y), toPath: (x: number, y: number) => map(inverse, x, y) };
}

const TOOLS: { tool: Tool; icon: LucideIcon; label: string; key: string }[] = [
  { tool: 'select', icon: MousePointer2, label: 'Move', key: 'v' },
  { tool: 'hand', icon: Hand, label: 'Hand', key: 'h' },
  { tool: 'frame', icon: Frame, label: 'Frame', key: 'a' },
  { tool: 'rect', icon: Square, label: 'Rectangle', key: 'r' },
  { tool: 'pen', icon: PenTool, label: 'Pen', key: 'p' },
  { tool: 'text', icon: Type, label: 'Text', key: 't' },
  { tool: 'comment', icon: MessageCircle, label: 'Comment', key: 'c' },
];

// Review says once per session why an edit key did nothing.
let told = false;
const tellReview = () => { if (!told) { told = true; flash('Review is for comments. Switch to Edit to change layers.'); } };

const REVIEW_TOOLS = TOOLS.filter(item => item.tool === 'select' || item.tool === 'hand' || item.tool === 'comment')
  .map(item => item.tool === 'select' ? { ...item, label: 'Select' } : item);

// Deep select (Settings) or ⌘-click picks the deepest layer under the cursor.
const deep = (event: { metaKey: boolean; ctrlKey: boolean }) => getPrefs().deep || (MAC ? event.metaKey : event.ctrlKey);
const isArtboard = (doc: Doc, id: string) => !!doc.pages[doc.nodes[id]?.parent];
// Where a drawn node goes: the deepest artboard or positioned frame under the point.
const drawParent = (doc: Doc, ids: string[]) => ids.find(id => doc.nodes[id].type === 'frame' && (isArtboard(doc, id) || getComputedStyle(renderer.element(id)!).position !== 'static')) ?? null;
// ⌘ arrows: which size and which way.
const SIZES: Record<string, ['width' | 'height', number]> = { ArrowRight: ['width', 1], ArrowLeft: ['width', -1], ArrowDown: ['height', 1], ArrowUp: ['height', -1] };

// ⇧X: one solid fill and a plain-colour border trade colours; anything else is left alone.
function swapUpdate(node: Node) {
  const fill = node.type === 'text' ? null : readFill(node), border = readBorder(node.styles), layer = fill?.[0]?.layer;
  if (!fill || fill.length !== 1 || !fill[0].on || layer?.type !== 'solid' || !border || !COLOR.test(border.color)) return [];
  const a = editFill(node, 0, { type: 'solid', color: border.color }).updates![0], b = writeBorder(node, { ...border, color: layer.color }).updates![0];
  return [{ id: node.id, set: [...a.set!, ...b.set!], remove: [...a.remove!, ...b.remove!], off: a.off }];
}
// Snap to pixel (Settings) rounds placement and size to whole pixels; off, to 0.01px.
const px = (value: number) => `${getPrefs().snap ? Math.round(value) : Math.round(value * 100) / 100}px`;

// Start geometry of a node: artboards move by their host, absolute nodes by left/top, others only resize.
function geometry(id: string) {
  const el = renderer.element(id)!;
  const host = renderer.hosts.get(id);
  if (host) return { el, host, left: host.offsetLeft, top: host.offsetTop, movable: true };
  const style = getComputedStyle(el);
  return { el, host: undefined, left: parseFloat(style.left) || 0, top: parseFloat(style.top) || 0, movable: style.position === 'absolute' || style.position === 'fixed' };
}

// An absolute node pinned other than left/top: its shown box in its containing block, so moves and resizes commit in its own pins.
type Pinned = { node: Node; pins: PinModes; box: Rect; room: { width: number; height: number } };
function pinnedOf(node: Node | undefined, el: HTMLElement): Pinned | undefined {
  if (!node || renderer.hosts.has(node.id) || !el.offsetParent) return undefined;
  const pins = readPins(node);
  if (pins.x === 'start' && pins.y === 'start') return undefined;
  const parent = el.offsetParent as HTMLElement;
  const box = { x: el.offsetLeft - (pins.x === 'center' ? el.offsetWidth / 2 : 0), y: el.offsetTop - (pins.y === 'center' ? el.offsetHeight / 2 : 0), width: el.offsetWidth, height: el.offsetHeight };
  return { node, pins, box, room: { width: parent.clientWidth, height: parent.clientHeight } };
}
const snapped = (value: number) => parseFloat(px(value));
// Moved by (dx, dy) and, when resized, `size` is the new border box; written sizes leave out content-box extras.
function pinTo(pin: Pinned, dx: number, dy: number, size?: { width: number; height: number; extra: [number, number] }) {
  const box = { x: snapped(pin.box.x + dx), y: snapped(pin.box.y + dy), width: size ? snapped(size.width) : pin.box.width, height: size ? snapped(size.height) : pin.box.height };
  const out = placePins(pin.node, pin.pins, box, pin.room);
  if (size) for (const [axis, dimension, extra] of [['x', 'width', size.extra[0]], ['y', 'height', size.extra[1]]] as const) if (pin.pins[axis] !== 'both') out.set.push([dimension, px(box[dimension] - extra)]);
  return out;
}
function preview(el: HTMLElement, out: { set: Style[]; remove: string[] }) {
  for (const property of out.remove) el.style.removeProperty(property);
  for (const [property, value] of out.set) el.style.setProperty(property, value);
}

// In-flow children of a container, document order: rendered and not absolute / fixed.
function inFlow(doc: Doc, id: string): { id: string; el: HTMLElement }[] {
  return childrenOf(doc, id).flatMap(node => {
    const el = renderer.element(node.id);
    if (!el?.isConnected) return [];
    const style = getComputedStyle(el);
    return style.display === 'none' || style.position === 'absolute' || style.position === 'fixed' ? [] : [{ id: node.id, el }];
  });
}
// Main axis of a container that lays children out in flow; null for grid, inline and the rest.
const flowOf = (style: CSSStyleDeclaration): Flow | null => style.display === 'flex' || style.display === 'inline-flex' ? style.flexDirection as Flow : style.display === 'block' || style.display === 'flow-root' ? 'column' : null;
const pads = (style: CSSStyleDeclaration): Four => [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].map(value => parseFloat(value) || 0) as Four;
const intersects = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

// Reorder ghost: a copy of the node in its own shadow root (app styles stay out), with the inherited text
// styles and the artboard's tokens, scaled to the zoom.
const INHERITED = ['font-family', 'font-size', 'font-weight', 'font-style', 'line-height', 'letter-spacing', 'color', 'text-align', 'white-space'];
function ghostOf(el: HTMLElement, tokens: CSSStyleDeclaration | undefined, zoom: number): HTMLElement {
  const host = document.createElement('div');
  host.className = 'ghost';
  const style = getComputedStyle(el);
  for (const name of INHERITED) host.style.setProperty(name, style.getPropertyValue(name));
  if (tokens) for (let i = 0; i < tokens.length; i++) if (tokens[i].startsWith('--')) host.style.setProperty(tokens[i], tokens.getPropertyValue(tokens[i]));
  host.style.transform = `scale(${zoom})`;
  const clone = el.cloneNode(true) as HTMLElement;
  for (const node of [clone, ...clone.querySelectorAll('[data-node-id]')]) node.removeAttribute('data-node-id');
  Object.assign(clone.style, { position: 'relative', left: '0', top: '0', margin: '0', boxSizing: 'border-box', width: `${el.offsetWidth}px`, height: `${el.offsetHeight}px` });
  host.attachShadow({ mode: 'open' }).append(clone);
  return host;
}

// Pure camera-space transforms so Follow overlays project cached world rects without layout reads.
export const worldToScreen = (rect: Rect, camera: Camera): Rect => ({
  x: rect.x * camera.zoom + camera.x,
  y: rect.y * camera.zoom + camera.y,
  width: rect.width * camera.zoom,
  height: rect.height * camera.zoom,
});
export const screenToWorld = (rect: Rect, camera: Camera): Rect => ({
  x: (rect.x - camera.x) / camera.zoom,
  y: (rect.y - camera.y) / camera.zoom,
  width: rect.width / camera.zoom,
  height: rect.height / camera.zoom,
});
type WorldBox = { rect: Rect; width: number; height: number };
type BoxInfo = { values: Four; row: boolean; gap: number; kids: string[] };

// Click target: stays at the depth of the current selection, else the artboard's direct child.
export function pick(doc: Doc, ids: string[], selection: string[], deep: boolean): string | undefined {
  if (!ids.length || deep) return ids[0];
  const parents = new Set(selection.map(id => doc.nodes[id]?.parent));
  return ids.find(id => selection.includes(id) || parents.has(doc.nodes[id]?.parent)) ?? ids[Math.max(0, ids.length - 2)];
}

export function Canvas({ panels, background, inset, onCanvas, onEscape }: { panels: string; background: string; inset: Inset; onCanvas: () => void; onEscape: () => boolean }) {
  const editor = useEditor();
  const { file, doc, page, selection, tool, turn, turns, manualEditing } = editor;
  const viewport = useRef<HTMLDivElement>(null);
  const overlay = useRef<HTMLDivElement>(null);
  const drag = useRef<Drag | null>(null);
  const pen = useRef<Pen | null>(null);
  const points = useRef<Points | null>(null);  const editing = useRef<string | null>(null);
  const digit = useRef<Digit>(null);
  const owned = useRef(false); // the last press or focus landed on the canvas
  const zoomKey = useRef(false);
  const latest = useRef(editor);
  latest.current = editor;
  // Set during render, before the marks measure: in an effect they would trail the canvas by a frame (pan and zoom write it in camera.ts).
  applyCamera();
  const [, setTick] = useState(0);
  const [hover, setHover] = useState<string | null>(null);
  const agentHover = useAgentHover();
  const agentHoverKey = agentHover.join();
  const labelWidths = useRef(new Map<string, number>());
  const [locked, setLocked] = useState<string | null>(null);
  const [alt, setAlt] = useState(false);
  const [boxHover, setBoxHover] = useState<Side | 'gap' | null>(null);
  const [padZone, setPadZone] = useState<Side | 'gap' | null>(null);
  const ghostSlot = useRef<HTMLDivElement>(null);
  // A handle can go away under the pointer (selection change), so its pointerleave never comes.
  useEffect(() => { setBoxHover(null); setPadZone(null); }, [selection.join()]);
  const [space, setSpace] = useState(false);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [menu, setMenu] = useState<{ anchor: DOMRect; stack: string[] } | null>(null);
  const [shortcuts, setShortcuts] = useState(false);
  const [canvasMenu, setCanvasMenu] = useState<DOMRect | null>(null);
  const [importUrl, setImportUrl] = useState(false);
  const prefs = usePrefs();
  const bare = useBare();
  const [zoomMenu, setZoomMenu] = useState<DOMRect | null>(null);
  // Selection marks hide while a nudge key is held and for 300 ms after undo / redo.
  const [quiet, setQuiet] = useState(false);
  const quietTimer = useRef(0);
  const history = (redo: boolean) => { const file = latest.current.file; clearGuidePick(); closeMessage(); if (redo) client.redo(file); else client.undo(file); setQuiet(true); clearTimeout(quietTimer.current); quietTimer.current = window.setTimeout(() => setQuiet(false), 300); };
  const selectAll = () => {
    const { doc, page, selection } = latest.current;
    if (doc && page) select(childrenOf(doc, selection.length ? doc.nodes[selection[0]].parent : page).map(node => node.id));
  };
  const exportSelected = () => {
    const { doc, file, selection } = latest.current;
    if (doc && selection.length === 1) void exportNode(file, doc.nodes[selection[0]]).catch(failure => fail(failure instanceof Error ? failure.message : String(failure)));
  };
  const frame = useRef(0);
  const redraw = useCallback(() => { if (!frame.current) frame.current = requestAnimationFrame(() => { frame.current = 0; setTick(tick => tick + 1); }); }, []);
  // Hover hit-tests once a frame at the latest pointer; the frame runs the newest render's hoverNow so its state is current.
  const hoverAt = useRef<Pointer | null>(null);
  const hoverFrame = useRef(0);
  const wheelUntil = useRef(0);
  const hoverRun = useRef(hoverNow);
  hoverRun.current = hoverNow;
  const { rev, undo, redo } = client.documents.get(file) ?? {};
  const mounted = client.mirror.file === file;
  const selectionKey = selection.join();
  const cacheKey = `${file}\0${mounted ? 1 : 0}\0${rev}\0${page ?? ''}\0${selectionKey}\0${editor.editing?.main ?? ''}\0${editor.editing?.state ?? ''}`;
  const worldCache = useRef<{ key: string; boxes: Map<string, WorldBox>; layouts: Map<string, BoxInfo>; boards?: ReturnType<typeof boardRects> }>({ key: '', boxes: new Map(), layouts: new Map() });
  if (worldCache.current.key !== cacheKey) {
    worldCache.current = { key: cacheKey, boxes: new Map(), layouts: new Map() };
    labelWidths.current.clear();
  }
  const artboards = doc && page ? childrenOf(doc, page) : [];
  // Rulers, guides and grids mount only when something would show, so the plain canvas does no per-frame work for them.
  const showRulers = manualEditing && !!doc && !!page && (prefs.rulers || prefs.guides && (!!doc.pages[page]?.guides || artboards.some(node => node.guides)) || prefs.layoutGrids && artboards.some(node => node.grids));

  useLayoutEffect(() => {
    viewport.current!.append(dots, canvas);
    setOverlayHost(overlay.current);
    return () => { dots.remove(); canvas.remove(); setOverlayHost(null); cancelAnimationFrame(frame.current); cancelAnimationFrame(hoverFrame.current); };
  }, []);
  useLayoutEffect(() => {
    client.showPage(page ?? null);
    // The overlay rendered before this effect, so it measured the previous page's boards (still mounted then) or fallback bounds.
    worldCache.current.boxes.clear();
    worldCache.current.layouts.clear();
    worldCache.current.boards = undefined;
    redraw();
  }, [doc, page, redraw]);
  // Drop stale hover/locked ids when the document changes, without re-triggering redraw() on every hover change.
  useLayoutEffect(() => {
    if (hover && !doc?.nodes[hover]) setHover(null);
    if (locked && !doc?.nodes[locked]) setLocked(null);
  }, [doc, rev, page, hover, locked]);
  // useEditor returns a fresh selection array even on a redraw. Compare the IDs to avoid scheduling another frame.
  useLayoutEffect(() => {
    const d = drag.current;
    if (d?.kind === 'reorder' && d.ids.some(id => !doc?.nodes[id])) {
      cancel();
      setTick(tick => tick + 1); // Clear the drop markers before the next paint.
    }
    redraw();
  }, [mounted, file, rev, page, selectionKey, turn, agentHoverKey, redraw]);

  // World bounds of the given boards (default: every board on the page).
  const boardsRect = useCallback((ids?: string[]) => {
    const { doc, page } = latest.current;
    if (!doc || !page) return null;
    return union((ids ?? childrenOf(doc, page).map(node => node.id)).flatMap(id => {
      const host = renderer.hosts.get(id), el = renderer.element(id);
      // A fit-content board leaves its host 0 tall, so the size comes from the board element.
      return host && el ? [{ x: host.offsetLeft, y: host.offsetTop, width: el.offsetWidth || host.offsetWidth, height: el.offsetHeight || host.offsetHeight }] : [];
    }));
  }, []);
  // Fits the given boards; `ease` glides there (the automatic fits) and remembers it, so follow knows the camera is its own.
  const autoFit = useRef<Camera | null>(null);
  const fitBoards = useCallback((ids?: string[], ease = false, land = false) => {
    const box = viewport.current, current = latest.current;
    if (!box || !box.clientWidth || !box.clientHeight || !current.page) return;
    const count = ids ? ids.length : current.doc ? childrenOf(current.doc, current.page).length : 0;
    const bounds = boardsRect(ids), view = { width: box.clientWidth, height: box.clientHeight };
    const to = land ? landCamera(bounds, count, view, inset) : fit(bounds, view, inset);
    autoFit.current = to;
    if (!ease) return setCamera(to);
    easeCamera(to, durationMs('--duration-slow')); // 0 under reduced motion
  }, [inset, boardsRect]);
  const fitPage = useCallback(() => fitBoards(), [fitBoards]);
  const hasCamera = useHasCamera();
  useLayoutEffect(() => { if (!hasCamera && doc && page && mounted) fitBoards(undefined, false, true); }, [hasCamera, doc, page, mounted, fitBoards]);
  useEffect(() => {
    const onFit = (event: Event) => {
      const boards = (event as CustomEvent<string[] | null>).detail ?? undefined;
      if (boards) touchedAt.current = 0; // the person asked to follow the agent again
      fitBoards(boards, true, !boards);
    };
    window.addEventListener('chort:fit-page', onFit);
    return () => window.removeEventListener('chort:fit-page', onFit);
  }, [fitBoards]);
  // Live view of the agent turns: a call's targets keep their outline at least 600 ms and fade out (stepMarks); a turn's
  // boards keep theirs until the turn ends, then it fades. Glyphs are held (ui/glyph/hold.ts).
  const outlines = useTurnMarks(turns, 'targets');
  const boardMarks = useTurnMarks(turns, 'artboards', 0);
  const touchedAt = useRef(0); // the last press or wheel on the canvas area
  // Agent commits: new subtrees fade in (app layer only, so captures never animate), and the page is fitted once when
  // its first board arrives. Undo, redo and restores stay still.
  useEffect(() => client.onCommit(commit => {
    const doc = client.documents.get(commit.file)?.doc, page = latest.current.page;
    if (commit.actor.kind !== 'agent' || commit.file !== latest.current.file || !doc || /^(Undo|Redo|Restored) /.test(commit.label)) return;
    const duration = durationMs('--duration-fade'); // reduced motion keeps this fade
    // No end keyframe: opacity settles on the node's own value.
    const roots = new Set(createdRoots(doc, commit.created));
    if (duration) for (const id of roots) renderer.element(id)?.animate([{ opacity: 0, offset: 0 }], { duration, easing: 'ease-out' });
    const boards = page ? childrenOf(doc, page) : [];
    if (boards.length && boards.every(node => roots.has(node.id))) return requestAnimationFrame(() => fitBoards(undefined, true, true));
    // The turn's boards grew past the view: follow them, unless the person has the camera (shouldFollow).
    requestAnimationFrame(() => {
      const { turns, selection, page } = latest.current, turn = turns.find(({ actor }) => actor.id === commit.actor.id), camera = getCamera(), box = viewport.current;
      if (!turn || !camera || !box || !page) return;
      const ids = turn.artboards.filter(id => doc.nodes[id]);
      const room = { width: box.clientWidth - inset.left - inset.right, height: box.clientHeight - inset.top - inset.bottom };
      if (shouldFollow({
        label: commit.label, board: boardsRect(ids), camera: getTargetCamera() ?? camera, fitted: autoFit.current,
        view: { x: (inset.left - camera.x) / camera.zoom, y: (inset.top - camera.y) / camera.zoom, width: room.width / camera.zoom, height: room.height / camera.zoom },
        touched: touchedAt.current >= Date.parse(turn.startedAt), selected: selection.length > 0, editing: !!editing.current || !!points.current, dragging: !!drag.current,
        onPage: ids.length > 0 && ids.every(id => doc.nodes[id].parent === page),
      })) fitBoards(ids, true);
    });
  }), [fitBoards, boardsRect, inset]);
  // Frames the selection's union box with fit's insets.
  const fitSelection = useCallback(() => {
    const { selection } = latest.current, camera = getCamera();
    const box = viewport.current;
    if (!selection.length || !camera || !box) return;
    const origin = box.getBoundingClientRect();
    const rects = selection.flatMap(id => {
      const rect = renderer.element(id)?.getBoundingClientRect();
      return rect ? [{ x: (rect.left - origin.left - camera.x) / camera.zoom, y: (rect.top - origin.top - camera.y) / camera.zoom, width: rect.width / camera.zoom, height: rect.height / camera.zoom }] : [];
    });
    if (rects.length) setCamera(fit(union(rects), { width: box.clientWidth, height: box.clientHeight }, inset));
  }, [inset]);

  // Keep close-ups anchored. Only reframe a fitted page when docking would clip it.
  const viewSize = useRef({ width: 0, height: 0 });
  const viewRect = useRef<DOMRect | null>(null);
  useEffect(() => {
    setMotionSink((zoom, moving) => renderer.setCamera(zoom, moving));
    return () => setMotionSink(null);
  }, []);
  useEffect(() => {
    const box = viewport.current!;
    const refreshRect = () => { viewRect.current = box.getBoundingClientRect(); };
    viewSize.current = { width: box.clientWidth, height: box.clientHeight };
    refreshRect();
    const observer = new ResizeObserver(() => {
      refreshRect();
      const next = { width: box.clientWidth, height: box.clientHeight }, size = viewSize.current;
      const cam = getCamera();
      if (cam && (next.width !== size.width || next.height !== size.height)) setCamera({ ...cam, x: cam.x + (next.width - size.width) / 2, y: cam.y + (next.height - size.height) / 2 });
      viewSize.current = next;
    });
    observer.observe(box);
    window.addEventListener('resize', refreshRect);
    return () => { observer.disconnect(); window.removeEventListener('resize', refreshRect); };
  }, []);
  useScreenAnchor(viewport, panels, (dx, dy) => {
    const cam = getCamera(), box = viewport.current!;
    const previous = viewSize.current;
    viewSize.current = { width: box.clientWidth, height: box.clientHeight };
    viewRect.current = box.getBoundingClientRect();
    if (!cam) return;
    const anchored = { ...cam, x: cam.x + dx, y: cam.y + dy };
    const bounds = box.clientWidth < previous.width ? boardsRect() : null;
    const fitted = fit(bounds, previous, inset);
    const target = getTargetCamera();
    if (bounds && target && target.zoom === fitted.zoom && target.x === fitted.x && target.y === fitted.y &&
        (anchored.x + bounds.x * cam.zoom < inset.left ||
         anchored.x + (bounds.x + bounds.width) * cam.zoom > box.clientWidth - inset.right)) fitPage();
    else setCamera(anchored);
    syncCamera();
  });
  const toolsRow = useRef<HTMLDivElement>(null), dock = useRef<HTMLDivElement>(null);
  useModeMotion(toolsRow, manualEditing, { move: false, leave: '.history-pill' });
  useModeMotion(dock, manualEditing, { size: true });

  // Scroll wheel pans or zooms at cursor depending on prefs.wheel.
  useEffect(() => {
    const box = viewport.current!;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      wheelUntil.current = performance.now() + 120;
      if (hoverFrame.current) { cancelAnimationFrame(hoverFrame.current); hoverFrame.current = 0; }
      const cam = getCamera();
      if (!cam) return;
      const scale = event.deltaMode === 1 ? 16 : 1;
      if (wheelZooms(getPrefs().wheel, event, MAC)) {
        const rect = viewRect.current ?? (viewRect.current = box.getBoundingClientRect());
        setCamera(zoomAt(cam, { x: event.clientX - rect.left, y: event.clientY - rect.top }, cam.zoom * Math.exp(-event.deltaY * scale * 0.01)));
      } else setCamera({ ...cam, x: cam.x - event.deltaX * scale, y: cam.y - event.deltaY * scale });
    };
    // The overlay too: a title or handle that slides under the cursor mid-pan would otherwise swallow the wheel and stop the pan.
    const targets = [box, overlay.current!];
    for (const target of targets) target.addEventListener('wheel', wheel, { passive: false });
    return () => { for (const target of targets) target.removeEventListener('wheel', wheel); };
  }, []);

  const toCanvas = (clientX: number, clientY: number) => {
    const rect = viewport.current!.getBoundingClientRect();
    const cam = getCamera()!;
    return { x: (clientX - rect.left - cam.x) / cam.zoom, y: (clientY - rect.top - cam.y) / cam.zoom };
  };
  // An area comment between the drag start and the pointer, in whole px of its anchor (the board, or canvas px on a page).
  const commentArea = (d: Extract<Drag, { kind: 'comment' }>, clientX: number, clientY: number) => {
    const box = latest.current.doc?.nodes[d.anchor] ? renderer.element(d.anchor)?.getBoundingClientRect() : null, zoom = getCamera()!.zoom;
    const at = (x: number, y: number) => box ? { x: (x - box.left) / zoom, y: (y - box.top) / zoom } : toCanvas(x, y);
    return areaBetween(at(d.x, d.y), at(clientX, clientY));
  };

  function finish() {
    const kind = drag.current?.kind;
    drag.current = null;
    window.removeEventListener('pointermove', listeners.move);
    window.removeEventListener('pointerup', listeners.up);
    window.removeEventListener('pointercancel', listeners.cancel);
    setDraft(null);
    if (kind && kind !== 'pan') { worldCache.current.boxes.clear(); worldCache.current.layouts.clear(); worldCache.current.boards = undefined; }
    redraw();
  }

  // Puts back every inline style a drag changed (Esc, a failed op, or before a reorder op re-renders).
  function restore(d: Drag | null) {
    if (d?.kind === 'move') for (const item of d.items) item.target.style.cssText = item.saved;
    if (d?.kind === 'resize') for (const item of d.items) { item.el.style.cssText = item.saved[0]; if (item.host) item.host.style.cssText = item.saved[1]; }
    if (d?.kind === 'pad' || d?.kind === 'gap') d.el.style.cssText = d.saved;
    if (d?.kind === 'reorder') {
      for (const { el, opacity, priority } of d.dimmed) if (el.style.opacity === '0.3') el.style.setProperty('opacity', opacity, priority);
      d.ghost?.remove();
    }
    if (d?.kind === 'point') { d.el.setAttribute('d', d.saved); if (points.current) points.current.path = d.start; }
  }

  const ownerNow = () => { const active = getUi().active; return active ? `${active}\n${pageOf(active) ?? ''}` : ''; };

  function cancel() {
    const d = drag.current;
    restore(d);
    if (d?.kind === 'pan' && dragOwner.current === ownerNow()) setCamera(d.camera);
    if (d?.kind === 'pen' && pen.current) pen.current = { ...pen.current, dragging: null };
    if (d?.kind === 'comment' && d.moved) endComment(d.draft);
    finish();
  }

  // Snap candidates for nodes being moved or resized: the boxes of their siblings and of their parent, on screen.
  function snapTargets(ids: string[]): Rect[] {
    const doc = latest.current.doc!, parent = doc.nodes[ids[0]]?.parent ?? '';
    return [...childrenOf(doc, parent).filter(node => !ids.includes(node.id)).map(node => node.id), ...(doc.nodes[parent] ? [parent] : [])]
      .flatMap(id => { const rect = screen(id); return rect && rect.width && rect.height ? [rect] : []; });
  }
  // Ruler guides and layout grid edges on screen; a moved board's own lines move with it, so they are left out.
  function snapLines(ids: string[]): Lines {
    const { doc, page } = latest.current, camera = getCamera(), prefs = getPrefs();
    if (!doc || !page || !camera) return { x: [], y: [] };
    const world = worldLines(doc, page, boardRects(doc, page).filter(board => !ids.includes(board.id)), { guides: prefs.guides, grids: prefs.layoutGrids });
    return { x: world.x.map(x => x * camera.zoom + camera.x), y: world.y.map(y => y * camera.zoom + camera.y) };
  }

  // Reorder target: the dragged node's own parent while the pointer is inside it (so siblings reorder instead of nesting);
  // elsewhere, or with ⌘ held, the deepest flow container under the pointer that is not a dragged node or inside one.
  function dropAt(d: Extract<Drag, { kind: 'reorder' }>, event: Pointer): Drop | undefined {
    const doc = latest.current.doc!, zoom = getCamera()!.zoom;
    const inside = (id: string) => { for (let node = doc.nodes[id]; node; node = doc.nodes[node.parent]) if (d.ids.includes(node.id)) return true; return false; };
    const stack = hit(doc, event.clientX, event.clientY), home = doc.nodes[d.ids[0]]?.parent ?? '';
    for (const parent of !event.metaKey && stack.includes(home) ? [home] : stack) {
      const el = renderer.element(parent);
      if (doc.nodes[parent].type !== 'frame' || inside(parent) || blocked(doc, parent) || !el) continue;
      const style = getComputedStyle(el), flow = flowOf(style), box = screen(parent);
      if (!flow || !box) continue;
      const view = viewport.current!.getBoundingClientRect();
      const children = inFlow(doc, parent).flatMap(child => { const rect = screen(child.id); return rect ? [{ id: child.id, rect }] : []; });
      const slot = dropSlot(children, { x: event.clientX - view.left, y: event.clientY - view.top }, flow, d.ids);
      const [top, right, bottom, left] = pads(style).map(value => value * zoom);
      const row = flow.startsWith('row');
      const at = slot.at ?? (row ? box.x + left : box.y + top);
      const line = row ? { x: at - 1, y: box.y + top, width: 2, height: box.height - top - bottom } : { x: box.x + left, y: at - 1, width: box.width - left - right, height: 2 };
      return { parent, before: slot.before, noop: slot.noop, box, line };
    }
    return undefined;
  }

  function onMove(event: Pointer) {
    const d = drag.current;
    if (!d) return;
    if (dragOwner.current !== ownerNow()) { cancel(); return; }
    const zoom = getCamera()!.zoom;
    const dx = event.clientX - d.x, dy = event.clientY - d.y;
    const snapping = getPrefs().snap && !event.ctrlKey;
    if (d.kind === 'pan') { setCamera({ ...d.camera, x: d.camera.x + dx, y: d.camera.y + dy }); return; }
    else if (d.kind === 'move') {
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true;
      const snap = snapping ? snapMove({ ...d.start, x: d.start.x + dx, y: d.start.y + dy }, d.others, SNAP_DISTANCE, undefined, d.lines) : { dx: 0, dy: 0, guides: [], spacings: [] };
      d.dx = dx + snap.dx; d.dy = dy + snap.dy; d.guides = snap.guides; d.spacings = snap.spacings;
      for (const item of d.items) {
        if (item.pin) preview(item.target, pinTo(item.pin, d.dx / zoom, d.dy / zoom));
        else { item.target.style.left = px(item.left + d.dx / zoom); item.target.style.top = px(item.top + d.dy / zoom); }
      }
    } else if (d.kind === 'resize') {
      d.pointer = event;
      const size = (ddx: number, ddy: number) => resize(d.from, d.handle, ddx, ddy, event.shiftKey, getPrefs().snap, event.altKey);
      const onScreen = (rect: Rect) => ({ x: d.screen.x + (rect.x - d.from.x) * zoom, y: d.screen.y + (rect.y - d.from.y) * zoom, width: rect.width * zoom, height: rect.height * zoom });
      // Only the dragged edges snap; the pointer delta shifts by the snap so ⇧ and ⌥ still apply.
      const use = { x: d.handle.includes('e') ? [2] : d.handle.includes('w') ? [0] : [], y: d.handle.includes('s') ? [2] : d.handle.includes('n') ? [0] : [] };
      let next = size(dx / zoom, dy / zoom);
      d.guides = [];
      if (snapping) {
        const snap = snapMove(onScreen(next), d.others, SNAP_DISTANCE, use, d.lines);
        if (snap.dx || snap.dy) next = size((dx + snap.dx) / zoom, (dy + snap.dy) / zoom);
        d.guides = snapMove(onScreen(next), d.others, 0, use, d.lines).guides;
      }
      for (const item of d.items) {
        const rect = item.last = scaleRect(item.rect, d.from, next);
        if (item.pin) { preview(item.el, pinTo(item.pin, rect.x - item.rect.x, rect.y - item.rect.y, { ...rect, extra: item.extra })); continue; }
        for (const target of item.host ? [item.el, item.host] : [item.el]) { target.style.width = px(rect.width - item.extra[0]); target.style.height = px(rect.height - item.extra[1]); }
        if (item.movable) { const target = item.host ?? item.el; target.style.left = px(item.left + rect.x - item.rect.x); target.style.top = px(item.top + rect.y - item.rect.y); }
      }
    } else if (d.kind === 'pad') {
      d.pointer = event;
      const sign = { top: dy, bottom: -dy, left: dx, right: -dx }[d.side];
      const value = Math.max(0, Math.round(d.start[SIDES.indexOf(d.side)] + sign / zoom));
      const opposite = SIDES[(SIDES.indexOf(d.side) + 2) % 4];
      const next = d.start.map((start, i) => event.altKey && (event.shiftKey || SIDES[i] === opposite) || SIDES[i] === d.side ? value : start) as Four;
      d.last = next;
      d.el.style.padding = next.map(n => `${n}px`).join(' ');
    } else if (d.kind === 'gap') {
      d.last = Math.max(0, Math.round(d.start + (d.row ? dx : dy) / zoom));
      d.el.style.gap = `${d.last}px`;
    } else if (d.kind === 'reorder') {
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      if (!d.moved) {
        d.moved = true;
        const doc = latest.current.doc!;
        d.ghost = ghostOf(d.grab, renderer.hosts.get(artboardOf(doc, d.ids[0]))?.style, zoom);
        ghostSlot.current?.append(d.ghost);
        for (const item of d.dimmed) item.el.style.opacity = '0.3';
      }
      d.ghost!.style.left = `${d.base.x + dx}px`; d.ghost!.style.top = `${d.base.y + dy}px`;
      d.drop = dropAt(d, event);
    } else if (d.kind === 'box') {
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true;
      const view = viewport.current!.getBoundingClientRect();
      const rect = d.rect = { x: Math.min(d.x, event.clientX) - view.left, y: Math.min(d.y, event.clientY) - view.top, width: Math.abs(dx), height: Math.abs(dy) };
      d.hits = d.candidates.filter(id => { const box = screen(id); return box && intersects(box, rect); });
    } else if (d.kind === 'comment') {
      if (!d.moved && Math.hypot(dx, dy) < COMMENT_DRAG) return;
      d.moved = true;
      d.draft = startArea(d.anchor, commentArea(d, event.clientX, event.clientY), true);
    } else if (d.kind === 'pen') {
      if (pen.current) pen.current = penMove(pen.current, toCanvas(event.clientX, event.clientY), event.shiftKey, 3 / zoom);
    } else if (d.kind === 'point') {
      if (!d.moved && Math.hypot(dx, dy) < 3) return;
      d.moved = true;
      // Live feedback on the rendered path only; the op goes on pointer up.
      const p = d.toPath(event.clientX, event.clientY), a = d.start.points[d.index], handle = d.part === 'anchor' ? a : a[d.part]!;
      const to = { x: handle.x + p.x - d.from.x, y: handle.y + p.y - d.from.y };
      d.last = d.part === 'anchor' ? moveAnchor(d.start, d.index, event.shiftKey ? constrain(a, to) : to) : moveHandle(d.start, d.index, d.part, to, event.altKey);
      d.el.setAttribute('d', toD(d.last));
      if (points.current) points.current.path = d.last;
    } else {
      const rect = viewport.current!.getBoundingClientRect();
      d.last = { x: event.clientX, y: event.clientY };
      setDraft({ x: Math.min(d.x, event.clientX) - rect.left, y: Math.min(d.y, event.clientY) - rect.top, width: Math.abs(dx), height: Math.abs(dy) });
    }
    redraw();
  }

  async function onUp(event: PointerEvent) {
    const d = drag.current;
    if (!d) return;
    // A gesture commits only to the file and page it started on.
    if (dragOwner.current !== ownerNow()) { cancel(); return; }
    finish();
    if (d.kind === 'move' && d.moved) {
      const zoom = getCamera()!.zoom;
      const dx = d.dx / zoom, dy = d.dy / zoom;
      const moved = d.items.map(item => item.pin ? { id: item.id, ...pinTo(item.pin, dx, dy) } : { id: item.id, set: [['left', px(item.left + dx)], ['top', px(item.top + dy)]] as Style[] });
      if (d.copy) {
        // ⌥ drag: originals go back, their copies take the new place, in one op (one undo step).
        for (const item of d.items) item.target.style.cssText = item.saved;
        const created = await run({ name: 'duplicateNodes', args: { ids: d.items.map(item => item.id), styles: moved.map(({ id: _, ...style }) => style) } });
        const now = client.documents.get(latest.current.file)?.doc;
        if (created && now) select(createdRoots(now, created));
        return;
      }
      const ok = await run({ name: 'setStyles', args: { updates: moved } });
      if (!ok) for (const item of d.items) item.target.style.cssText = item.saved;
    } else if (d.kind === 'resize' && d.items.every(item => item.last)) {
      const updates = d.items.map(item => {
        if (item.pin) return { id: item.id, ...pinTo(item.pin, item.last!.x - item.rect.x, item.last!.y - item.rect.y, { ...item.last!, extra: item.extra }) };
        const rect = item.last!, set: Style[] = [['width', px(rect.width - item.extra[0])], ['height', px(rect.height - item.extra[1])]];
        if (item.movable) set.push(['left', px(item.left + rect.x - item.rect.x)], ['top', px(item.top + rect.y - item.rect.y)]);
        return { id: item.id, set };
      });
      if (!await run({ name: 'setStyles', args: { updates } })) restore(d);
    } else if (d.kind === 'pad' && d.last?.some((value, i) => value !== d.start[i])) {
      const node = latest.current.doc?.nodes[d.id];
      if (!node || !await run({ name: 'setStyles', args: writeSides([node], 'padding', d.last) })) restore(d);
    } else if (d.kind === 'gap' && d.last !== undefined && d.last !== d.start) {
      if (!await run({ name: 'setStyles', args: { ids: [d.id], set: [['gap', `${d.last}px`]] } })) restore(d);
    } else if (d.kind === 'reorder') {
      restore(d);
      const { doc, page } = latest.current;
      if (doc && page && d.moved && d.drop && !d.drop.noop) await run({ name: 'moveNodes', args: { ids: inLayerOrder(doc, page, d.ids), parent: d.drop.parent, ...(d.drop.before ? { before: d.drop.before } : {}) } });
    } else if (d.kind === 'box') {
      if (!d.moved) d.click();
      else select(d.base.length ? [...d.base, ...d.hits.filter(id => !d.base.includes(id))] : d.hits);
    } else if (d.kind === 'draw') await insert(d, event);
    else if (d.kind === 'comment') {
      if (d.moved) startArea(d.anchor, commentArea(d, event.clientX, event.clientY));
      else d.click();
    } else if (d.kind === 'pen' && pen.current) pen.current = { ...pen.current, dragging: null };
    else if (d.kind === 'point' && d.moved && d.last && !await writePoints(d.last)) restore(d);
  }

  // Window listeners stay the same functions across renders so finish() can remove them.
  const impl = useRef({ onMove, onUp, cancel });
  impl.current = { onMove, onUp, cancel };
  const listeners = useRef({
    move: (event: PointerEvent) => impl.current.onMove(event),
    up: (event: PointerEvent) => void impl.current.onUp(event),
    cancel: () => impl.current.cancel(),
  }).current;
  const dragOwner = useRef('');
  useLayoutEffect(() => () => { if (drag.current) impl.current.cancel(); if (editing.current) getTextEdit()?.finish(); }, [file, page, manualEditing]);
  useLayoutEffect(() => {
    if (manualEditing) return;
    // Discard unfinished geometry before leaving the pen can commit it. Keep the pin composer mounted.
    if (pen.current || points.current) redraw();
    pen.current = points.current = digit.current = null;
    if (latest.current.editing) editState(null);
    if (latest.current.tool === 'hand') setTool('select');
    setHover(null); setLocked(null); setPadZone(null); setBoxHover(null);
    setMenu(null); setCanvasMenu(null); setImportUrl(false); setShortcuts(false);
  }, [manualEditing, redraw]);
  function begin(next: Drag) {
    drag.current = next;
    dragOwner.current = ownerNow();
    window.addEventListener('pointermove', listeners.move);
    window.addEventListener('pointerup', listeners.up);
    window.addEventListener('pointercancel', listeners.cancel);
  }

  // The pen's path as one insert (one undo step) into the frame under its first point, else the page.
  async function penFinish() {
    const { doc, page } = latest.current, drawn = pen.current, el = drawn?.parent ? renderer.element(drawn.parent) : null;
    pen.current = null; redraw();
    if (!drawn || !doc || !page) return;
    const box = el?.getBoundingClientRect(), node = penNode(drawn.path, box ? toCanvas(box.left, box.top) : { x: 0, y: 0 }, !el);
    if (!node) return;
    const ids = await run({ name: 'insertNodes', args: { parent: el ? drawn.parent! : page, nodes: [node] } });
    setTool('select');
    if (ids?.length) select([ids.at(-1)!]);
  }
  // Leaving the pen finishes the path.
  useEffect(() => { if (tool !== 'pen' && pen.current) void penFinish(); }, [tool]);

  // Point editing: one unlocked svg node whose markup is a single path fromD can read.
  function enterPoints(id: string) {
    if (!getUi().manualEditing) return;
    const doc = latest.current.doc, node = doc?.nodes[id];
    const path = node?.svg && !isLocked(doc!, id) ? editablePath(node.svg) : null;
    if (!path || !pathGeometry(id)) return;
    if (latest.current.selection.join() !== id) select([id]);
    points.current = { id, svg: node!.svg!, path, selected: null };
    redraw();
  }
  const exitPoints = () => { if (points.current) { points.current = null; redraw(); } };
  useEffect(() => { const pe = points.current; if (pe && (selection.length !== 1 || selection[0] !== pe.id)) exitPoints(); }, [selection.join()]);
  useEffect(() => { if (tool !== 'select') exitPoints(); }, [tool]);
  useEffect(() => {
    const on = (event: Event) => enterPoints((event as CustomEvent<string>).detail);
    window.addEventListener('chort:edit-points', on);
    return () => window.removeEventListener('chort:edit-points', on);
  }, []);

  // One edit as one undo step. The pen's own vectors (viewBox the size of the box, no transform) re-fit: new viewBox and d,
  // the box moved and resized by the change (a page-level vector's wrapper frame takes it). Anything else changes only the d.
  async function writePoints(next: Path): Promise<boolean> {
    const state = points.current, doc = latest.current.doc, node = state && doc?.nodes[state.id];
    if (!state || !doc || !node?.svg || node.svg !== state.svg) return false;
    const parent = doc.nodes[node.parent];
    const wrapped = !!parent && !!doc.pages[parent.parent] && childrenOf(doc, parent.id).length === 1 && authored(node, 'left') === '0px' && authored(node, 'top') === '0px';
    const box = wrapped ? parent : node;
    if (next.points.length < 2) { exitPoints(); void removeLayers([box.id]); return true; }
    const g = pathGeometry(node.id), view = viewBoxOf(node.svg), el = renderer.element(node.id);
    const plain = !!g && !!view && !!el && Math.abs(view.width - el.offsetWidth) <= 0.5 && Math.abs(view.height - el.offsetHeight) <= 0.5
      && ![node, box].some(item => ['rotate', 'scale', 'transform'].some(property => authored(item, property))) && PX.test(authored(box, 'left')) && PX.test(authored(box, 'top'));
    let op: Operation = { name: 'setSvg', args: { id: node.id, svg: replacePath(node.svg, toD(next)) } };
    if (plain) {
      const fitted = fitPath(next, (Number.parseFloat(getComputedStyle(g!.el).strokeWidth) || 0) / 2);
      const width = Math.round(fitted.box.width * 100) / 100, height = Math.round(fitted.box.height * 100) / 100, size: Style[] = [['width', px2(width)], ['height', px2(height)]];
      const placed: Style[] = [['left', px2(Number.parseFloat(authored(box, 'left')) + fitted.box.x - view!.x)], ['top', px2(Number.parseFloat(authored(box, 'top')) + fitted.box.y - view!.y)], ...size];
      op = { name: 'batch', args: { operations: [
        { name: 'setSvg', args: { id: node.id, svg: replacePath(node.svg, toD(fitted.path), `0 0 ${width} ${height}`) } },
        { name: 'setStyles', args: { updates: wrapped ? [{ id: box.id, set: placed }, { id: node.id, set: size }] : [{ id: node.id, set: placed }] } },
      ] } };
    }
    if (await run(op)) return true;
    if (points.current) points.current.svg = ''; // read the path back from the doc on the next render
    redraw();
    return false;
  }

  // A press while editing points: the selected anchor's handle knobs, then anchors, then a segment (inserts); elsewhere exits.
  function pointsDown(event: React.PointerEvent) {
    const state = points.current!, g = pathGeometry(state.id);
    if (!g) { exitPoints(); return; }
    const at = { x: event.clientX, y: event.clientY }, near = (p: Pt) => Math.hypot(p.x - at.x, p.y - at.y) <= 6, path = state.path;
    const drag = (index: number, part: 'anchor' | 'in' | 'out') => begin({ kind: 'point', x: at.x, y: at.y, index, part, start: path, saved: g.el.getAttribute('d') ?? '', el: g.el, toPath: g.toPath, from: g.toPath(at.x, at.y), moved: false });
    const selected = state.selected === null ? null : path.points[state.selected];
    const side = selected && (['in', 'out'] as const).find(name => selected[name] && near(g.toScreen(selected[name]!)));
    if (side) { drag(state.selected!, side); return; }
    const index = path.points.findIndex(p => near(g.toScreen(p)));
    if (index >= 0) { state.selected = index; redraw(); drag(index, 'anchor'); return; }
    const hit = hitSegment(mapPath(path, g.toScreen), at, 6);
    if (!hit) { exitPoints(); return; }
    const next = insertPoint(path, hit.index, hit.t);
    state.path = next; state.selected = hit.index + 1; redraw();
    void writePoints(next);
  }
  const editPoints = (next: Path, selected: number | null) => { const state = points.current!; state.path = next; state.selected = selected; redraw(); void writePoints(next); };

  async function insert(d: Extract<Drag, { kind: 'draw' }>, event: PointerEvent) {
    const { page, doc } = latest.current;
    if (!page || !doc) return;
    const start = toCanvas(d.x, d.y), end = toCanvas(event.clientX, event.clientY);
    const dragged = Math.abs(event.clientX - d.x) > 2 || Math.abs(event.clientY - d.y) > 2;
    let x = Math.min(start.x, end.x), y = Math.min(start.y, end.y);
    const width = dragged ? Math.abs(end.x - start.x) : 100, height = dragged ? Math.abs(end.y - start.y) : 100;
    let parent = page;
    if (d.parent) {
      const box = renderer.element(d.parent)!.getBoundingClientRect();
      const origin = toCanvas(box.left, box.top);
      x -= origin.x; y -= origin.y;
      parent = d.parent;
    }
    const inside = parent !== page;
    const place: [string, string][] = [...(inside ? [['position', 'absolute'] as [string, string]] : []), ['left', px(x)], ['top', px(y)]];
    let node: NewNode;
    const text = lastTextStyle() ?? [];
    if (d.tool === 'text') node = { type: 'text', name: 'Text', text: 'Text', styles: [...place, ...(dragged ? [['width', px(width)] as [string, string]] : []), ...text, ...(text.some(([name]) => name === 'color') ? [] : [['color', '#000000'] as [string, string]])] };
    else node = { type: 'frame', name: d.tool === 'rect' ? 'Rectangle' : 'Frame', styles: [...place, ['width', px(width)], ['height', px(height)],
      ...(d.tool === 'rect' ? [['background-color', '#D9D9D9'] as [string, string]] : [['background-color', inside ? '#FFFFFF' : getPrefs().boardColor] as [string, string]])] };
    if (d.tool === 'text' && !inside) return;
    const ids = await run({ name: 'insertNodes', args: { parent, nodes: [node] } });
    setTool('select');
    if (!ids?.length) return;
    select(ids);
    if (d.tool === 'text') requestAnimationFrame(() => editText(ids[0], true));
  }

  function editText(id: string, fresh = false) {
    const el = renderer.element(id), { file: owner, doc } = latest.current, node = doc?.nodes[id];
    if (!getUi().manualEditing || !el || editing.current || !owner || !node || client.mirror.file !== owner) return;
    const reveal = isHidden(node) ? hideUpdate(node, false) : null;
    const show = () => { if (reveal) el.style.setProperty('display', reveal.set?.find(([name]) => name === 'display')?.[1] ?? ''); };
    show();
    editing.current = id;
    // Rich editing: inline formatting survives; Chrome's leftovers (div, font, nbsp) are normalised by readRuns.
    el.contentEditable = 'true';
    el.focus();
    const root = el.getRootNode();
    const sel = (root as ShadowRoot & { getSelection?: () => Selection | null }).getSelection?.() ?? getSelection();
    // Entering edit mode selects all the text. The artboard stylesheet re-enables user-select on [contenteditable="true"].
    const range = document.createRange();
    range.selectNodeContents(el);
    sel?.removeAllRanges();
    sel?.addRange(range);
    let restore = el.innerHTML, done = false, bt = 0, dt = 0;
    const focused = () => (el.getRootNode() as ShadowRoot | Document).activeElement === el;
    const track = () => { const at = focused() && selectionOffsets(el); if (at) setTextRange(Math.min(at.start, at.end), Math.max(at.start, at.end)); };
    const key = (event: KeyboardEvent) => {
      event.stopPropagation();
      if (event.isComposing || event.keyCode === 229) return;
      const mod = event.metaKey || event.ctrlKey, letter = event.key.toLowerCase();
      // Enter, ⌘Enter and Escape commit (an emptied fresh text is removed); Shift+Enter is a line break.
      if (event.key === 'Escape') finish();
      else if (event.key === 'Enter' && event.shiftKey && !mod) { event.preventDefault(); document.execCommand('insertLineBreak'); }
      else if (event.key === 'Enter') { event.preventDefault(); finish(); }
      else if (mod && !event.altKey && (letter === 'x' ? event.shiftKey : !event.shiftKey && ['b', 'i', 'u'].includes(letter))) {
        event.preventDefault(); // never Chrome's own <b>/<i>; a collapsed caret does nothing
        track();
        toggleText(({ b: 'bold', i: 'italic', u: 'underline', x: 'strike' } as const)[letter as 'b' | 'i' | 'u' | 'x']);
      }
    };
    const paste = (event: ClipboardEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData?.getData('text/plain');
      if (text) document.execCommand('insertText', false, text);
    };
    // Focus moving into the inspector (fields, menus, popovers, the colour picker) keeps the edit; a click anywhere else ends it.
    const INSPECTOR = '.panel-right, .ins-pop, .menu, .colour, .picker, .tooltip';
    const blur = (event: FocusEvent) => {
      const to = event.relatedTarget as HTMLElement | null;
      if (to) { if (!to.closest(INSPECTOR)) finish(); }
      else { clearTimeout(bt); bt = window.setTimeout(() => { const now = document.activeElement as HTMLElement | null; if (!done && !focused() && document.hasFocus() && !now?.closest(INSPECTOR)) finish(); }); }
    };
    const down = (event: PointerEvent) => { const target = event.composedPath()[0] as HTMLElement; if (!el.contains(target) && !target.closest?.(INSPECTOR)) { clearTimeout(dt); dt = window.setTimeout(finish); } };
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(bt); clearTimeout(dt);
      el.removeEventListener('keydown', key);
      el.removeEventListener('blur', blur);
      el.removeEventListener('paste', paste);
      document.removeEventListener('selectionchange', track);
      document.removeEventListener('pointerdown', down, true);
      const runs = readRuns(el).runs, text = textOf(runs), html = toHtml(runs), before = getTextEdit()?.html;
      el.removeAttribute('contenteditable');
      editing.current = null;
      worldCache.current.boxes.clear();
      worldCache.current.layouts.clear();
      worldCache.current.boards = undefined;
      setTextEdit(null);
      const show = reveal ? [{ name: 'setStyles' as const, args: { updates: [reveal] } }] : [];
      if (fresh && !text.trim()) void removeLayers([id], owner);
      else if (text.trim() && html !== before) void run(show.length ? { name: 'batch', args: { operations: [...show, { name: 'setText', args: { id, text: html } }] } } : { name: 'setText', args: { id, text: html } }, owner).then(ok => { if (!ok) { el.innerHTML = restore; if (reveal) el.style.display = 'none'; } });
      else { if (!text.trim()) el.innerHTML = restore; if (show.length) void run(show[0], owner).then(ok => { if (!ok) el.style.display = 'none'; }); }
      if (getUi().active === owner) viewport.current?.focus();
    };
    const read = readRuns(el);
    setTextEdit({ id, start: 0, end: read.length, html: toHtml(read.runs), finish, after: () => {
      // A range write re-rendered the text: the edit goes on with the same range, unless focus is typing in a field.
      show();
      restore = el.innerHTML;
      const edit = getTextEdit(), active = document.activeElement as HTMLElement | null;
      if (!edit || active?.matches('input, textarea, [role="slider"]')) return;
      el.focus({ preventScroll: true });
      selectOffsets(el, edit.start, edit.end);
    } });
    el.addEventListener('keydown', key);
    el.addEventListener('blur', blur);
    el.addEventListener('paste', paste);
    document.addEventListener('selectionchange', track);
    document.addEventListener('pointerdown', down, true);
  }

  // Artboards and absolute nodes move by left / top; when every node is in flow, the drag reorders or reparents them.
  function startMove(event: React.PointerEvent, ids: string[], grab: string) {
    const doc = latest.current.doc;
    if (!doc) return;
    const items = ids.filter(id => !blocked(doc, id)).flatMap(id => {
      const g = geometry(id);
      if (!g.movable) return [];
      const target = g.host ?? g.el;
      return [{ id, target, left: g.left, top: g.top, saved: target.style.cssText, pin: pinnedOf(doc.nodes[id], g.el) }];
    });
    if (items.length) {
      const start = union(items.flatMap(item => { const rect = screen(item.id); return rect ? [rect] : []; })) ?? { x: 0, y: 0, width: 0, height: 0 };
      begin({ kind: 'move', x: event.clientX, y: event.clientY, items, moved: false, copy: event.altKey, start, others: snapTargets(items.map(item => item.id)), lines: snapLines(items.map(item => item.id)), dx: 0, dy: 0, guides: [] });
      return;
    }
    const base = screen(grab), el = renderer.element(grab);
    if (!base || !el || !ids.includes(grab) || ids.some(id => blocked(doc, id) || !doc.nodes[doc.nodes[id].parent])) return;
    const dimmed = ids.flatMap(id => { const el = renderer.element(id); return el ? [{ el, opacity: el.style.opacity, priority: el.style.getPropertyPriority('opacity') }] : []; });
    begin({ kind: 'reorder', x: event.clientX, y: event.clientY, ids, dimmed, grab: el, base, moved: false });
  }

  function pointerDown(event: React.PointerEvent) {
    if (editing.current) return;
    onCanvas();
    viewport.current!.focus({ preventScroll: true });
    const { doc, selection, tool } = latest.current, camera = getCamera();
    if (!doc || !camera) return;
    if (zoomKey.current && event.button === 0) {
      event.preventDefault();
      const rect = viewport.current!.getBoundingClientRect();
      setCamera(zoomAt(camera, { x: event.clientX - rect.left, y: event.clientY - rect.top }, stepZoom(camera.zoom, event.altKey ? -1 : 1)));
      return;
    }
    if (event.button === 1 || space || tool === 'hand') { event.preventDefault(); begin({ kind: 'pan', x: event.clientX, y: event.clientY, camera }); return; }
    if (event.button !== 0) return;
    if (points.current && tool === 'select') { pointsDown(event); return; }
    if (tool === 'pen') {
      const next = penDown(pen.current, toCanvas(event.clientX, event.clientY), event.shiftKey, 6 / camera.zoom, () => drawParent(doc, hit(doc, event.clientX, event.clientY)));
      pen.current = next.pen; redraw();
      if (next.finish) void penFinish(); else begin({ kind: 'pen', x: event.clientX, y: event.clientY });
      return;
    }
    // Locked layers still accept feedback in Review.
    const ids = manualEditing ? hit(doc, event.clientX, event.clientY) : stackAt(event.clientX, event.clientY).filter(id => doc.nodes[id]);
    if (tool === 'frame' || tool === 'rect' || tool === 'text') {
      begin({ kind: 'draw', x: event.clientX, y: event.clientY, tool, parent: drawParent(doc, ids) });
      return;
    }
    if (tool === 'comment') {
      event.preventDefault(); // keeps focus off the viewport so the composer field keeps it
      const id = ids[0], page = latest.current.page;
      const click = () => {
        const rect = id && renderer.element(id)?.getBoundingClientRect();
        if (rect) startComment(id, { x: Math.round((event.clientX - rect.left) / camera.zoom), y: Math.round((event.clientY - rect.top) / camera.zoom) });
        else if (page) {
          const at = toCanvas(event.clientX, event.clientY);
          startComment(page, { x: Math.round(at.x), y: Math.round(at.y) });
        }
      };
      // A click pins the target; a drag draws an area kept on the board under its start (the page off boards).
      let board = id;
      while (board && doc.nodes[doc.nodes[board]?.parent]) board = doc.nodes[board].parent;
      const anchor = board && doc.nodes[board] ? board : page;
      if (anchor) begin({ kind: 'comment', x: event.clientX, y: event.clientY, click, anchor, moved: false });
      else click();
      return;
    }
    if (tool !== 'select') return;
    const target = pick(doc, ids, selection, !manualEditing || deep(event));
    const toggle = (id: string) => select(selection.includes(id) ? selection.filter(item => item !== id) : [...selection, id]);
    if (!manualEditing) {
      if (target && event.shiftKey) toggle(target);
      else if (!event.shiftKey) select(target ? [target] : []);
      return;
    }
    // Box select: from the empty canvas, an unselected artboard's own background, or anywhere with ⌘. A click keeps the click.
    if (!target || (MAC ? event.metaKey : event.ctrlKey) || ids.length === 1 && isArtboard(doc, target) && !selection.includes(target)) {
      if (!target && !event.shiftKey) select([]);
      const container = !target ? latest.current.page! : (MAC ? event.metaKey : event.ctrlKey) ? ids.find(id => doc.nodes[id].type === 'frame' && childrenOf(doc, id).length) ?? latest.current.page! : target;
      const click = () => { if (!target) return; if (event.shiftKey) toggle(target); else select(selection.includes(target) ? selection : [target]); };
      begin({ kind: 'box', x: event.clientX, y: event.clientY, candidates: childrenOf(doc, container).filter(node => !blocked(doc, node.id)).map(node => node.id),
        base: event.shiftKey ? selection : [], click, moved: false, hits: [] });
      return;
    }
    if (event.shiftKey) { toggle(target); return; }
    const next = selection.includes(target) ? selection : [target];
    select(next);
    startMove(event, next, target);
  }

  function contextMenu(event: React.MouseEvent) {
    event.preventDefault();
    const { doc, selection, tool } = latest.current;
    if (!doc || manualEditing && tool !== 'select' || editing.current) return;
    // Review reaches locked layers, as its click does, and has no canvas menu.
    const stack = manualEditing ? hit(doc, event.clientX, event.clientY) : stackAt(event.clientX, event.clientY).filter(id => doc.nodes[id]);
    const target = pick(doc, stack, selection, !manualEditing || deep(event));
    if (!target && !manualEditing) return;
    if (!target) { select([]); setCanvasMenu(new DOMRect(event.clientX, event.clientY, 0, 0)); return; }
    if (!selection.includes(target)) select([target]);
    setMenu({ anchor: new DOMRect(event.clientX, event.clientY, 0, 0), stack });
  }

  function doubleClick(event: React.MouseEvent) {
    const { doc, selection, tool } = latest.current;
    if (!manualEditing || !doc || tool !== 'select') return;
    const pe = points.current;
    if (pe) {
      // Double-click an anchor: corner ↔ smooth.
      const g = pathGeometry(pe.id), index = g ? pe.path.points.findIndex(p => { const q = g.toScreen(p); return Math.hypot(q.x - event.clientX, q.y - event.clientY) <= 6; }) : -1;
      if (index >= 0) editPoints(toggleSmooth(pe.path, index), index);
      return;
    }
    const ids = hit(doc, event.clientX, event.clientY);
    const current = ids.findIndex(id => selection.includes(id));
    const id = current > 0 ? ids[current - 1] : ids[0];
    if (!id) return;
    if (doc.nodes[id].type === 'text' && (current === 0 || current > 0 && ids[current - 1] === id)) { select([id]); editText(id); }
    else { select([id]); if (doc.nodes[id].type === 'svg') enterPoints(id); }
  }

  function pointerHover(event: React.PointerEvent) {
    if (pen.current && !drag.current) { pen.current = penMove(pen.current, toCanvas(event.clientX, event.clientY), event.shiftKey, 0); redraw(); }
    const { clientX, clientY, shiftKey, altKey, ctrlKey, metaKey } = event;
    hoverAt.current = { clientX, clientY, shiftKey, altKey, ctrlKey, metaKey };
    if (drag.current || latest.current.tool !== 'select' || !latest.current.doc) hoverNow();
    else if (!hoverFrame.current) hoverFrame.current = requestAnimationFrame(() => { hoverFrame.current = 0; hoverRun.current(); });
  }
  function hoverNow() {
    cancelAnimationFrame(hoverFrame.current);
    hoverFrame.current = 0;
    if (performance.now() < wheelUntil.current) return;
    const event = hoverAt.current!;
    if (drag.current || latest.current.tool !== 'select' || !latest.current.doc) { if (hover) setHover(null); if (locked) setLocked(null); return; }
    const doc = latest.current.doc, stack = stackAt(event.clientX, event.clientY);
    if (!latest.current.manualEditing) {
      setHover(stack.find(id => doc.nodes[id]) ?? null);
      return;
    }
    const ids = hitPath(doc, stack);
    // Padding handles show only while the pointer is in the selected frame's padding, at least 12px deep so zero padding stays reachable;
    // gap handles only while it is over the frame's own box between its children.
    const selId = latest.current.selection.length === 1 ? latest.current.selection[0] : null;
    const el = selId ? renderer.element(selId) : null;
    let zone: Side | 'gap' | null = null;
    if (el && selId) {
      const cam = getCamera(), zoom = cam?.zoom ?? 1;
      const cached = cam && viewRect.current ? worldCache.current.boxes.get(selId) : null;
      const r = cached && cam && viewRect.current
        ? { left: viewRect.current.left + cached.rect.x * zoom + cam.x, top: viewRect.current.top + cached.rect.y * zoom + cam.y, width: cached.rect.width * zoom, height: cached.rect.height * zoom }
        : el.getBoundingClientRect();
      const x = event.clientX - r.left, y = event.clientY - r.top;
      if (x >= 0 && y >= 0 && x <= r.width && y <= r.height) {
        const padValues = worldCache.current.layouts.get(selId)?.values ?? pads(getComputedStyle(el));
        const [top, right, bottom, left] = padValues.map(value => Math.max(12, value * zoom));
        zone = y <= top ? 'top' : x >= r.width - right ? 'right' : y >= r.height - bottom ? 'bottom' : x <= left ? 'left' : stack[0] === selId ? 'gap' : null;
      }
    }
    if (zone !== padZone) setPadZone(zone);
    if (event.altKey !== alt) setAlt(event.altKey);
    // ⌥ measures to the deepest node under the pointer.
    const id = (event.altKey ? ids[0] : pick(doc, ids, latest.current.selection, deep(event))) ?? null;
    if (id !== hover) setHover(id);
    // Locked hover: the nearest locked node at the top of the stack (clicks still go through it).
    let lock: string | null = null;
    for (let node = doc.nodes[stack[0]]; node && !lock; node = doc.nodes[node.parent]) if (node.locked) lock = node.id;
    if (lock !== locked) setLocked(lock);
  }

  // Resize scales the whole selection with its union box: one node by its own left / top, several by their screen boxes.
  function startResize(event: React.PointerEvent, handle: Handle) {
    event.stopPropagation();
    const { doc, selection } = latest.current, camera = getCamera();
    if (event.button !== 0 || !doc || !camera || selection.some(id => blocked(doc, id))) return;
    const zoom = camera.zoom;
    const items: Sized[] = selection.flatMap(id => {
      const g = geometry(id), s = screen(id);
      if (!s) return [];
      const rect = selection.length === 1 ? { x: g.left, y: g.top, width: g.el.offsetWidth, height: g.el.offsetHeight } : { x: s.x / zoom, y: s.y / zoom, width: s.width / zoom, height: s.height / zoom };
      const style = getComputedStyle(g.el), extra = boxExtra(style.boxSizing, g.el.offsetWidth, g.el.offsetHeight, style.width, style.height);
      return [{ id, el: g.el, host: g.host, left: g.left, top: g.top, movable: g.movable, rect, saved: [g.el.style.cssText, g.host?.style.cssText ?? ''] as [string, string], extra, pin: g.movable ? pinnedOf(doc.nodes[id], g.el) : undefined }];
    });
    const from = union(items.map(item => item.rect)), rect = union(items.flatMap(item => screen(item.id) ?? []));
    if (!from || !rect) return;
    begin({ kind: 'resize', x: event.clientX, y: event.clientY, handle, items, from, screen: rect, others: snapTargets(selection), lines: snapLines(selection), guides: [] });
  }

  // Double-click a resize handle: fit (hug) on the handle's axes, not for artboards.
  function fitHandle(event: React.MouseEvent, handle: Handle) {
    event.stopPropagation();
    const { doc, selection } = latest.current;
    if (!doc) return;
    const axes = [...(/[ew]/.test(handle) ? ['width' as const] : []), ...(/[ns]/.test(handle) ? ['height' as const] : [])];
    const updates = selection.filter(id => !isArtboard(doc, id) && !blocked(doc, id)).map(id => {
      const node = doc.nodes[id], parent = doc.nodes[node.parent];
      const both = axes.map(axis => readSize(node, parent, axis) === 'hug' ? { ids: [id] } : writeSize(node, parent, axis, 'hug', 0)).reduce(merge);
      return { id, set: both.set ?? [], remove: both.remove ?? [] };
    }).filter(update => update.set.length);
    if (updates.length) void run({ name: 'setStyles', args: { updates } });
  }

  // Padding and gap handles: drag along the side's axis; one setStyles on release.
  function startPad(event: React.PointerEvent, id: string, side: Side) {
    event.stopPropagation();
    const doc = latest.current.doc, el = renderer.element(id);
    if (event.button !== 0 || !doc || !el || blocked(doc, id)) return;
    begin({ kind: 'pad', x: event.clientX, y: event.clientY, id, el, side, start: pads(getComputedStyle(el)), saved: el.style.cssText });
  }
  function startGap(event: React.PointerEvent, id: string) {
    event.stopPropagation();
    const doc = latest.current.doc, el = renderer.element(id);
    if (event.button !== 0 || !doc || !el || blocked(doc, id)) return;
    const style = getComputedStyle(el), row = style.flexDirection.startsWith('row');
    begin({ kind: 'gap', x: event.clientX, y: event.clientY, id, el, row, start: parseFloat(row ? style.columnGap : style.rowGap) || 0, saved: el.style.cssText });
  }

  // Where a paste from outside lands: after the selection (pasteTarget), else a new artboard centred in the view.
  function pasteWhere(): ImportWhere & { room?: { width: number; height: number } } {
    const { doc, selection, page } = latest.current, cam = getCamera(), target = doc && pasteTarget(doc, selection), el = target && renderer.element(target.parent);
    if (target) return { ...target, page: false, room: el ? { width: el.clientWidth, height: el.clientHeight } : undefined };
    const rect = viewport.current!.getBoundingClientRect(), zoom = cam?.zoom ?? 1;
    return { parent: page!, page: true, point: toCanvas(rect.left + rect.width / 2, rect.top + rect.height / 2), center: true, room: { width: rect.width / zoom, height: rect.height / zoom } };
  }
  // Image and SVG files dropped on the canvas: into the deepest frame under the pointer at that point, else on the page.
  function drop(event: React.DragEvent) {
    if (!manualEditing) { event.preventDefault(); return; }
    const { doc, page } = latest.current, files = [...event.dataTransfer.files];
    if (!doc || !page || !files.length) return;
    event.preventDefault();
    const plan = classifyPaste({ html: '', text: '', files }, () => false);
    if (plan?.kind !== 'images' && plan?.kind !== 'svg') return;
    const frame = hit(doc, event.clientX, event.clientY).find(id => doc.nodes[id].type === 'frame' && !isLocked(doc, id)), el = frame && renderer.element(frame);
    const at = toCanvas(event.clientX, event.clientY);
    if (!frame || !el) { void importData({ html: '', text: '', files }, { parent: page, page: true, point: at }); return; }
    const box = el.getBoundingClientRect(), origin = toCanvas(box.left, box.top);
    void importData({ html: '', text: '', files }, { parent: frame, page: false, point: { x: at.x - origin.x, y: at.y - origin.y }, room: { width: el.clientWidth, height: el.clientHeight } });
  }

  // System clipboard: copy, cut and paste events (so the page gets real clipboard data). Not while typing or in a menu or dialog.
  useEffect(() => {
    // A canvas text field sits in a board's shadow root: document.activeElement and event.target are its host.
    const FIELD = 'input, textarea, [contenteditable], [role="dialog"], [role="menu"]';
    const skip = (event: ClipboardEvent) => {
      let focused = document.activeElement;
      while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
      const origin = event.composedPath()[0] as HTMLElement | undefined;
      return !latest.current.doc || !!editing.current || !!focused?.closest?.(FIELD) || !!origin?.closest?.(FIELD) || !!document.querySelector('.menu');
    };
    const write = (event: ClipboardEvent, kind: 'copy' | 'cut') => {
      if (kind === 'cut' && !getUi().manualEditing) return;
      if (skip(event) || !event.clipboardData || !getSelection()?.isCollapsed && !viewport.current!.contains(getSelection()!.anchorNode)) return;
      const { doc, selection } = latest.current, ids = kind === 'cut' ? selection.filter(id => !isLocked(doc!, id)) : selection;
      if (!ids.length) return;
      event.preventDefault();
      writeClipboard(event.clipboardData, ids);
      if (kind === 'cut') cut(ids); else copy(ids);
    };
    const onCopy = (event: ClipboardEvent) => write(event, 'copy'), onCut = (event: ClipboardEvent) => write(event, 'cut');
    const onPaste = (event: ClipboardEvent) => {
      if (!getUi().manualEditing || event.defaultPrevented || skip(event) || !event.clipboardData || !latest.current.page) return;
      event.preventDefault();
      const data = event.clipboardData;
      void importData({ html: data.getData('text/html'), text: data.getData('text/plain'), files: [...data.files] }, pasteWhere());
    };
    document.addEventListener('copy', onCopy); document.addEventListener('cut', onCut); document.addEventListener('paste', onPaste);
    return () => { document.removeEventListener('copy', onCopy); document.removeEventListener('cut', onCut); document.removeEventListener('paste', onPaste); };
  }, []);

  // A field that blurs on Enter leaves focus on body, which onCanvas alone reads as the canvas.
  useEffect(() => {
    const track = (event: Event) => { const at = event.target as globalThis.Node; owned.current = !!(viewport.current?.contains(at) || overlay.current?.contains(at)); };
    document.addEventListener('pointerdown', track, true); document.addEventListener('focusin', track, true);
    return () => { document.removeEventListener('pointerdown', track, true); document.removeEventListener('focusin', track, true); };
  }, []);

  // Shortcuts. Ignored while typing in a field, editing text, or with a menu open.
  useEffect(() => {
    const down = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement;
      const d = drag.current;
      if (event.key === 'Alt') setAlt(true);
      if ((event.key === 'Shift' || event.key === 'Alt') && (d?.kind === 'resize' || d?.kind === 'pad') && d.pointer) { impl.current.onMove({ ...d.pointer, shiftKey: event.shiftKey, altKey: event.altKey }); return; }
      if (event.defaultPrevented || editing.current || target.closest?.('input, textarea, [contenteditable], [role="dialog"], [role="menu"]') || document.querySelector('.menu')) return;
      const { selection, doc, manualEditing } = latest.current;
      const mod = MAC ? event.metaKey : event.ctrlKey;
      const key = event.key.toLowerCase();
      const onCanvas = target === document.body || viewport.current!.contains(target);
      if (event.key === ' ' && !event.repeat) { if (onCanvas) { event.preventDefault(); setSpace(true); } return; }
      // Drawing: Enter finishes, Esc / Backspace drop the last point (the whole path when it is the only one).
      if (pen.current && !mod && ['Enter', 'Escape', 'Backspace', 'Delete'].includes(event.key)) {
        event.preventDefault();
        if (event.key === 'Enter') void penFinish();
        else { if (drag.current) impl.current.cancel(); pen.current = penBack(pen.current); redraw(); }
        return;
      }
      // Editing points: Esc (a drag first) and Enter leave; Delete and arrows act on the selected anchor, not the node.
      const pe = points.current;
      if (pe && !mod && !event.altKey) {
        if (event.key === 'Escape' || event.key === 'Enter') { event.preventDefault(); if (drag.current) impl.current.cancel(); if (event.key === 'Enter' || !d) exitPoints(); return; }
        if (pe.selected !== null && (event.key === 'Delete' || event.key === 'Backspace')) { event.preventDefault(); if (!drag.current) editPoints(removePoint(pe.path, pe.selected), null); return; }
        const step = event.shiftKey ? 10 : 1, arrow = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
        if (pe.selected !== null && arrow) {
          event.preventDefault();
          const a = pe.path.points[pe.selected];
          if (!drag.current) editPoints(moveAnchor(pe.path, pe.selected, { x: a.x + arrow[0], y: a.y + arrow[1] }), pe.selected);
          return;
        }
      }
      if (event.key === 'Escape') {
        if (drag.current) impl.current.cancel();
        else if (!onEscape() && !leaveFinding(latest.current.file, selection)) {
          if (!manualEditing) { if (latest.current.tool !== 'select') setTool('select'); else select([]); }
          else if (latest.current.tool !== 'select') setTool('select');
          else selectParent(selection);
        }
        return;
      }
      if (mod && key === 'z') { event.preventDefault(); if (manualEditing) history(event.shiftKey); else tellReview(); return; }
      if (event.code === 'KeyZ') { if (!mod) zoomKey.current = true; return; } // held Z: a click zooms (pointerDown)
      if (mod && (event.key === '\\' || event.key === '.')) { event.preventDefault(); toggleUi(); return; }
      if (mod && event.shiftKey && !event.altKey && key === 'c') { event.preventDefault(); if (selection.length === 1) copyAsJsx(selection[0]); return; }
      if (mod && event.shiftKey && !event.altKey && key === 'e') { event.preventDefault(); exportSelected(); return; }
      const cam = getCamera();
      if (mod && cam && (key === '0' || key === '=' || key === '+' || key === '-')) { event.preventDefault(); zoomStep(zoom => key === '0' ? 1 : stepZoom(zoom, key === '-' ? -1 : 1)); return; }
      const step = nudgeStep(getPrefs().nudge, event.shiftKey);
      const arrow = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[event.key];
      if (arrow && (!selection.length || !manualEditing) && cam && !mod && !event.altKey) { event.preventDefault(); const pan = event.shiftKey ? 200 : 50; setCamera({ ...cam, x: cam.x - Math.sign(arrow[0]) * pan, y: cam.y - Math.sign(arrow[1]) * pan }); return; }
      if (!mod && !event.altKey) {
        if (event.shiftKey && event.code === 'Digit1') { fitPage(); return; }
        if (event.shiftKey && event.code === 'Digit2') { fitSelection(); return; }
        if (event.shiftKey && event.code === 'KeyC') { togglePref('comments'); return; }
        if (event.key === 'PageUp' || event.key === 'PageDown') {
          event.preventDefault();
          const next = doc && latest.current.page ? pageStep(doc, latest.current.page, event.key === 'PageDown' ? 1 : -1) : null;
          if (next) setPage(next);
          return;
        }
        const tool = !event.shiftKey && (manualEditing ? TOOLS : REVIEW_TOOLS).find(item => item.key === key || (manualEditing && item.tool === 'frame' && key === 'f'));
        if (tool) { setTool(tool.tool); return; }
      }
      if (event.key === '?') { event.preventDefault(); setShortcuts(true); return; }
      if (!manualEditing) {
        const edits = mod ? key === 'd' || key === 'g'
          : event.key === 'Delete' || event.key === 'Backspace' || event.key === 'F2' ? !!selection.length
          : !event.altKey && !event.shiftKey && (key === 'f' || TOOLS.some(item => item.key === key));
        if (edits) tellReview();
        return;
      }
      // Keys that change nodes leave locked ones (and anything inside them) alone.
      const free = doc ? selection.filter(id => !isLocked(doc, id)) : [];
      const nodes = free.map(id => doc!.nodes[id]);
      if (mod && event.altKey && event.code === 'KeyC') { event.preventDefault(); if (selection.length === 1 && free.length === 1) copyStyles(free[0]); return; }
      if (mod && event.altKey && event.code === 'KeyV') { event.preventDefault(); pasteStyles(free); return; }
      // ⌥⇧⌘R fit (hug) and ⌥⇧⌘F fill, both axes: the W / H size menu's write.
      if (mod && event.altKey && event.shiftKey && (event.code === 'KeyR' || event.code === 'KeyF') && doc) {
        event.preventDefault();
        const mode = event.code === 'KeyR' ? 'hug' : 'fill';
        const updates = nodes.filter(node => mode === 'hug' || doc.nodes[node.parent]).map(node => {
          const parent = doc.nodes[node.parent], size = (axis: 'width' | 'height') => readSize(node, parent, axis) === mode ? {} : writeSize(node, parent, axis, mode, 0);
          const both = merge(size('width'), size('height'));
          return { id: node.id, set: both.set!, remove: both.remove! };
        }).filter(update => update.set.length);
        if (updates.length) void run({ name: 'setStyles', args: { updates } });
        return;
      }
      if (mod && event.shiftKey && !event.altKey && event.code === 'KeyR') { event.preventDefault(); pasteReplace(free); return; }
      if (mod && event.shiftKey && !event.altKey && key === 'v') { event.preventDefault(); pasteOnTop(selection); return; }
      if (event.altKey && !mod && !event.shiftKey && event.code === 'KeyT') { event.preventDefault(); if (selection.length === 1) copyAsJsx(selection[0], 'tailwind'); return; }
      if (event.altKey && !mod && !event.shiftKey && event.code === 'KeyR') { event.preventDefault(); if (selection.length === 1) copyAsStyle(selection[0]); return; }
      if ((event.key === ']' || event.key === '[') && !event.altKey && !event.shiftKey) { event.preventDefault(); arrange(selection, zKey(event.key, mod)!); return; }
      const size = SIZES[event.key];
      if (mod && !event.altKey && size && doc) {
        event.preventDefault();
        const updates = nodes.flatMap(node => { const next = sizeStep(authored(node, size[0]), size[1] * (event.shiftKey ? 10 : 1)); return next ? [{ id: node.id, set: [[size[0], next]] as Style[] }] : []; });
        if (updates.length) void run({ name: 'setStyles', args: { updates } });
        return;
      }
      if (mod && key === 'd') { event.preventDefault(); if (selection.length) duplicate(selection); return; }
      if (mod && key === 'a' && doc && latest.current.page) { event.preventDefault(); selectAll(); return; }
      if (mod && event.shiftKey && key === 'h') { event.preventDefault(); toggleHidden(selection); return; }
      if (mod && event.shiftKey && key === 'l') { event.preventDefault(); toggleLocked(selection); return; }
      if (mod && event.shiftKey && key === 'g') { event.preventDefault(); ungroup(selection); return; }
      if (mod && !event.shiftKey && key === 'g') { event.preventDefault(); if (canGroup(doc ?? undefined, selection)) group(selection, false); return; }
      if (event.altKey && event.shiftKey && !mod && event.code === 'KeyA') { event.preventDefault(); removeFlex(selection); return; }
      if (event.altKey && !event.shiftKey && !mod && event.code === 'KeyC') {
        event.preventDefault();
        const frames = nodes.filter(node => node.type === 'frame'), clip = frames.length ? read('clip', frames) : null;
        if (clip) apply(() => write('clip', !clip.mixed && clip.value === 'hidden' ? '' : 'hidden', frames));
        return;
      }
      if (event.altKey && !mod && event.code === 'KeyL') { event.preventDefault(); window.dispatchEvent(new Event('chort:collapse-layers')); return; }
      if (event.altKey && mod && !event.shiftKey && event.code === 'KeyK') { event.preventDefault(); createComponent(selection); return; }
      if (event.altKey && mod && !event.shiftKey && event.code === 'KeyB') { event.preventDefault(); detach(selection); return; }
      if (event.shiftKey && !mod && !event.altKey && event.code === 'KeyI') { event.preventDefault(); window.dispatchEvent(new Event('chort:components')); return; }
      if (mod || event.altKey) return;
      if (event.key === 'F2' && onCanvas && selection.length === 1) { event.preventDefault(); requestRename(selection[0]); return; }
      // Enter goes into the node (text editing, or the first visible unlocked child); ⇧Enter up to the parent; Tab across siblings.
      if (event.key === 'Enter' && doc && selection.length && !target.closest?.('button, a, [role]')) {
        event.preventDefault();
        const node = doc.nodes[selection[0]];
        if (event.shiftKey) { if (selection.some(id => doc.nodes[doc.nodes[id].parent])) selectParent(selection); }
        else if (selection.length === 1 && node.type === 'text') { if (!isLocked(doc, node.id)) editText(node.id); }
        else if (selection.length === 1 && node.type === 'svg') enterPoints(node.id);
        else selectChildren(selection);
        return;
      }
      if (event.key === 'Tab' && !event.ctrlKey && onCanvas && doc && selection.length) {
        event.preventDefault();
        const node = doc.nodes[selection.at(-1)!];
        const siblings = childrenOf(doc, node.parent).filter(item => item.id === node.id || !item.locked && !isHidden(item));
        select([siblings[(siblings.indexOf(node) + (event.shiftKey ? siblings.length - 1 : 1)) % siblings.length].id]);
        return;
      }
      if (opacityKey(event, onCanvas && owned.current) && nodes.length) {
        event.preventDefault();
        const next = opacityDigit(event.key, digit.current, event.timeStamp);
        digit.current = next.last;
        apply(() => write('opacity', String(next.percent / 100), nodes));
        return;
      }
      // Same ownership as the opacity digits (the layers list counts too), so a key after a field blurred to body does nothing.
      if (deleteKey(event, onCanvas && owned.current || !!target.closest?.('.layers'))) {
        if (!selection.length && removePickedGuide()) { event.preventDefault(); return; }
        if (selection.length) { event.preventDefault(); void removeLayers(selection); return; }
      }
      if (event.shiftKey && !mod && !event.altKey && event.code === 'KeyR') { togglePref('rulers'); return; }
      if (event.shiftKey && !mod && !event.altKey && event.code === 'KeyG') { togglePref('layoutGrids'); return; }
      if (arrow && selection.length && doc) {
        event.preventDefault();
        setQuiet(true);
        const updates = free.flatMap(id => {
          const g = geometry(id);
          if (!g.movable) return [];
          const pin = pinnedOf(doc.nodes[id], g.el);
          return [pin ? { id, ...pinTo(pin, arrow[0], arrow[1]) } : { id, set: [['left', px(g.left + arrow[0])], ['top', px(g.top + arrow[1])]] as [string, string][] }];
        });
        if (updates.length) void run({ name: 'setStyles', args: { updates } });
        return;
      }
      if (event.shiftKey && key === 'a') { if (canGroup(doc ?? undefined, selection)) group(selection, true); return; }
      if (event.shiftKey && key === 'f') { frameSelection(selection); return; }
      if (event.shiftKey && key === 'x') { const updates = nodes.flatMap(swapUpdate); if (updates.length) void run({ name: 'setStyles', args: { updates } }); return; }
    };
    const up = (event: KeyboardEvent) => {
      if (event.key === ' ') setSpace(false);
      if (event.code === 'KeyZ') zoomKey.current = false;
      if (event.key.startsWith('Arrow')) setQuiet(false);
      const d = drag.current;
      if (event.key === 'Alt') setAlt(false);
      if ((event.key === 'Shift' || event.key === 'Alt') && (d?.kind === 'resize' || d?.kind === 'pad') && d.pointer) impl.current.onMove({ ...d.pointer, shiftKey: event.shiftKey, altKey: event.altKey });
    };
    const blur = () => { setAlt(false); setSpace(false); zoomKey.current = false; setQuiet(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, [onEscape, fitPage, fitSelection]);

  // Screen-space marks, read from the DOM after the camera transform is applied (one rAF pass).
  function screen(id: string): Rect | null {
    const el = renderer.element(id), doc = latest.current.doc, box = viewport.current?.getBoundingClientRect();
    if (!box || !doc || !el || !el.isConnected) return null;
    const host = renderer.hosts.get(doc.nodes[id] ? artboardOf(doc, id) : '');
    if (!host || host.hidden) return null;
    const rect = el.getBoundingClientRect();
    return { x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height };
  }
  const marked = outlines.shown.filter(id => doc?.nodes[id] && !isArtboard(doc, id) && !selection.includes(id));
  const empty = !!doc && !!page && artboards.length === 0;
  // The first write to a file waits for the export worker to start (seconds), so repeat clicks are dropped and the button holds its pressed state.
  const [adding, setAdding] = useState(false);
  const newArtboard = useMemo(() => single(async (preset: Preset) => {
    const { doc, page } = latest.current;
    if (!doc || !page) return;
    if (!getUi().manualEditing) { setUi({ manualEditing: true }); flash('Switched to Edit'); }
    await createPreset(doc, page, preset);
  }, setAdding), []);
  // Review with an agent connected stays quiet (click to comment); otherwise an empty draft offers board sizes. Never while an agent draws or on Archive.
  const connected = empty && client.agents.some(agent => agentStatus(agent.id, [agent], !!agent.turn).kind !== 'stale');
  const startBoard = empty && !turns.length && !doc.pages[page].archive && (manualEditing ? tool === 'select' : !connected && tool !== 'hand');
  const tidyPage = useCallback(() => {
    const { doc, page } = latest.current;
    if (!doc || !page) return;
    const all = boardRects(doc, page);
    const unlocked = all.filter(board => !board.locked);
    if (unlocked.length < 2) return;
    const locked = all.filter(board => board.locked);
    const startY = locked.length ? Math.max(...locked.map(board => board.y + board.height)) + BOARD_GAP_Y : 0;
    const placed = tidyBoards(unlocked.map(({ id, x, y, width, height }) => ({ id, rect: { x, y, width, height } })), { startX: 0, startY });
    const updates = placed.flatMap(({ id, x, y }) => {
      const cur = unlocked.find(board => board.id === id)!;
      return Math.round(cur.x) === x && Math.round(cur.y) === y ? [] : [{ id, set: [['left', `${x}px`], ['top', `${y}px`]] as Style[] }];
    });
    if (!updates.length) { fitPage(); return; }
    void run({ name: 'setStyles', args: { updates } }).then(ok => { if (ok) requestAnimationFrame(() => fitBoards(undefined, true)); });
  }, [fitBoards, fitPage]);
  const light = useMemo(() => isLight(background), [background]);
  const center = useCallback(() => ({ x: (viewport.current?.clientWidth ?? 0) / 2, y: (viewport.current?.clientHeight ?? 0) / 2 }), []);
  const zoomStep = (to: (zoom: number) => number) => { const cam = getCamera(); if (cam) setCamera(zoomAt(cam, center(), to(cam.zoom))); };
  const desktop = window.chortDesktop;
  const layerCommands = useMemo((): CanvasMenuCommand[] => {
    if (!desktop || !mounted || !doc || !selection.length) return [];
    if (!manualEditing) return selection.length === 1 ? ['exportSelection'] : [];
    const available: CanvasMenuCommand[] = ['duplicate'];
    if (selection.length === 1) available.push('rename', 'exportSelection');
    if (canGroup(doc, selection)) available.push('group', 'flex');
    if (canUngroup(doc, selection)) available.push('ungroup');
    if (canArrange(doc, selection, 'front')) available.push('front', 'forward');
    if (canArrange(doc, selection, 'back')) available.push('back', 'backward');
    return available;
  }, [desktop, mounted, doc, rev, selection.join(), manualEditing]);
  const menuAvailability = useMemo(() => {
    const available: CanvasMenuCommand[] = [];
    if (desktop && mounted && page) {
      available.push('hideUi', ...layerCommands);
      if (manualEditing) {
        available.push('importUrl', 'selectAll', ...MENU_PREFS);
        if (undo) available.push('undo');
        if (redo) available.push('redo');
      } else available.push('comments');
      if (hasCamera) {
        available.push('fit', 'actualSize', 'zoomIn', 'zoomOut');
        if (selection.length) available.push('fitSelection');
      }
    }
    return available;
  }, [desktop, mounted, page, layerCommands, undo, redo, hasCamera, manualEditing, selection.length]);
  const lastMenuState = useRef('');
  useEffect(() => {
    if (!desktop) return;
    const checked: CanvasMenuCommand[] = MENU_PREFS.filter(key => prefs[key] && (manualEditing || key === 'comments'));
    if (bare) checked.push('hideUi');
    const state = { mode: 'canvas' as const, file, available: menuAvailability, checked };
    const snapshot = JSON.stringify(state);
    if (snapshot !== lastMenuState.current) {
      lastMenuState.current = snapshot;
      desktop.menuState(state);
    }
  }, [desktop, file, menuAvailability, prefs.rulers, prefs.guides, prefs.layoutGrids, prefs.comments, prefs.pixelGrid, prefs.snap, bare, manualEditing]);
  const menuAction = useRef<(command: CanvasMenuCommand) => void>(() => {});
  menuAction.current = command => {
    if (getUi().active !== file || !menuAvailability.includes(command) || document.querySelector('[aria-modal="true"], .menu')) return;
    const actions: Record<CanvasMenuCommand, () => void> = {
      undo: () => history(false), redo: () => history(true), selectAll,
      fit: fitPage, fitSelection, actualSize: () => zoomStep(() => 1),
      zoomIn: () => zoomStep(zoom => stepZoom(zoom, 1)), zoomOut: () => zoomStep(zoom => stepZoom(zoom, -1)),
      rulers: () => togglePref('rulers'), guides: () => togglePref('guides'), layoutGrids: () => togglePref('layoutGrids'),
      comments: () => togglePref('comments'), pixelGrid: () => togglePref('pixelGrid'), snap: () => togglePref('snap'), hideUi: toggleUi,
      rename: () => requestRename(selection[0]), duplicate: () => duplicate(selection),
      group: () => group(selection, false), ungroup: () => ungroup(selection), flex: () => group(selection, true),
      front: () => arrange(selection, 'front'), back: () => arrange(selection, 'back'),
      forward: () => arrange(selection, 'forward'), backward: () => arrange(selection, 'backward'),
      importUrl: () => setImportUrl(true), exportSelection: exportSelected,
    };
    actions[command]();
  };
  useEffect(() => desktop?.onMenuCommand(command => menuAction.current(command as CanvasMenuCommand)), [desktop, file]);

  // Selection chrome: one union box with handles and a size pill; several selected also outline each member.
  const d = drag.current;
  // Placed by transform from the overlay's corner so panning writes no layout properties (same as Rulers.tsx).
  const place = (rect: Rect) => ({ left: 0, top: 0, transform: `translate(${rect.x}px, ${rect.y}px)`, width: rect.width, height: rect.height });
  const lineRect = (line: Line): Rect => ({ x: Math.min(line.x1, line.x2), y: Math.min(line.y1, line.y2), width: Math.max(1, Math.abs(line.x2 - line.x1)), height: Math.max(1, Math.abs(line.y2 - line.y1)) });
  // Point editing reads its path back from the doc after each edit (undo included) and hides the selection box.
  const pe = points.current;
  if (pe && !d) {
    const node = doc?.nodes[pe.id], path = node?.svg && !isLocked(doc!, pe.id) ? (node.svg === pe.svg ? pe.path : editablePath(node.svg)) : null;
    points.current = path ? { ...pe, svg: node!.svg!, path, selected: pe.selected !== null && pe.selected < path.points.length ? pe.selected : null } : null;
  }
  // Screen-space marks follow the camera: <Follow> re-runs these on pan and zoom without re-rendering the canvas.
  const boxLookup = (camera: Camera) => {
    const d = drag.current;
    const liveLayout = !!(d && d.kind !== 'pan') || !!editing.current;
    const viewportBox = () => viewRect.current ?? viewport.current?.getBoundingClientRect() ?? null;
    const measureBox = (id: string): WorldBox | null => {
      const el = renderer.element(id), box = viewport.current?.getBoundingClientRect() ?? viewportBox();
      const domCamera = getAppliedCamera() ?? camera;
      if (!box || !doc || !el || !el.isConnected || !domCamera.zoom) return null;
      const host = renderer.hosts.get(doc.nodes[id] ? artboardOf(doc, id) : '');
      if (!host || host.hidden) return null;
      const rect = el.getBoundingClientRect();
      return { rect: screenToWorld({ x: rect.left - box.left, y: rect.top - box.top, width: rect.width, height: rect.height }, domCamera), width: el.offsetWidth, height: el.offsetHeight };
    };
    // While a drag or text edit reshapes layout, only the boards it touches need fresh boxes; null means any board may change (draw, pen, points).
    const live = (() => {
      if (!liveLayout || !doc) return null;
      const ids = !d ? [] : d.kind === 'move' || d.kind === 'resize' ? d.items.map(item => item.id) : d.kind === 'reorder' ? d.ids : d.kind === 'pad' || d.kind === 'gap' ? [d.id] : null;
      return ids && new Set([...ids, ...(editing.current ? [editing.current] : [])].filter(id => doc.nodes[id]).map(id => artboardOf(doc, id)));
    })();
    const frame = new Map<string, WorldBox | null>(); // one measurement per node per render pass
    const cachedBox = (id: string): WorldBox | null => {
      // Playing moves: measure live, no cache.
      if (isMotionPlaying() || liveLayout && (!live || !doc?.nodes[id] || live.has(artboardOf(doc, id)))) {
        if (!frame.has(id)) frame.set(id, measureBox(id));
        return frame.get(id)!;
      }
      const hit = worldCache.current.boxes.get(id) ?? measureBox(id);
      if (hit) worldCache.current.boxes.set(id, hit);
      return hit;
    };
    const rectOf = (id: string): Rect | null => {
      const entry = cachedBox(id);
      return entry ? worldToScreen(entry.rect, camera) : null;
    };
    return { cachedBox, rectOf, liveLayout };
  };
  const underlay = (camera: Camera) => {
    const { rectOf } = boxLookup(camera);
    if (!doc) return null;
    return <>
      {artboards.map(node => {
        const rect = rectOf(node.id);
        return rect ? <div key={node.id} className="board-edge" style={place(rect)} /> : null;
      })}
    </>;
  };
  const marks = (camera: Camera) => {
    const zoom = camera.zoom, d = drag.current;
    const { cachedBox, rectOf, liveLayout } = boxLookup(camera);
    const sizeOf = (id: string): { width: number; height: number } => {
      const entry = cachedBox(id);
      if (entry) return { width: entry.width, height: entry.height };
      const el = renderer.element(id);
      return { width: el?.offsetWidth ?? 0, height: el?.offsetHeight ?? 0 };
    };
    const members = quiet || !doc || points.current ? [] : selection.flatMap(id => { const rect = rectOf(id); return rect ? [{ id, rect }] : []; });
    const sel = union(members.map(member => member.rect));
    const free = manualEditing && !!doc && selection.every(id => !blocked(doc, id));
    const single = members.length === 1 ? members[0].id : null;
    const parentId = manualEditing && single && doc && !d ? doc.nodes[single].parent : '';
    const parent = parentId && doc!.nodes[parentId] ? rectOf(parentId) : null;
    const sizeText = () => {
      if (!single || d?.kind === 'resize') return `${Math.round(sel!.width / zoom)} × ${Math.round(sel!.height / zoom)}`;
      const node = doc!.nodes[single], size = sizeOf(single);
      const side = (axis: 'width' | 'height', value: number) => ({ hug: `Fit ${value}`, fill: `Fill ${value}` } as Record<string, string>)[readSize(node, doc!.nodes[node.parent], axis)] ?? String(value);
      return `${side('width', size.width)} × ${side('height', size.height)}`;
    };
    // Padding and gap handles: one free container with children, at least 48 screen px each way, no other drag.
    const box = (() => {
      if (!single || !sel || !free || sel.width < 48 || sel.height < 48 || d && d.kind !== 'pad' && d.kind !== 'gap') return null;
      const node = doc!.nodes[single], el = renderer.element(single);
      if (node.type !== 'frame' || !el) return null;
      let info = liveLayout ? undefined : worldCache.current.layouts.get(single);
      if (!info) {
        if (!childrenOf(doc!, single).length) return null;
        const style = getComputedStyle(el), values = pads(style);
        const row = style.flexDirection.startsWith('row');
        const flex = (style.display === 'flex' || style.display === 'inline-flex') && style.flexWrap === 'nowrap' && !style.justifyContent.startsWith('space-');
        info = { values, row, gap: parseFloat(row ? style.columnGap : style.rowGap) || 0, kids: flex ? inFlow(doc!, single).map(child => child.id) : [] };
        if (!liveLayout) worldCache.current.layouts.set(single, info);
      }
      const { values, row, gap, kids: kidIds } = info;
      const [top, right, bottom, left] = values.map(value => value * zoom);
      const { width: w, height: h } = sel;
      const sides = SIDES.map((side, i) => ({ side, value: values[i],
        band: [{ x: 0, y: 0, width: w, height: top }, { x: w - right, y: 0, width: right, height: h }, { x: 0, y: h - bottom, width: w, height: bottom }, { x: 0, y: 0, width: left, height: h }][i],
        at: [{ x: w / 2, y: top / 2 }, { x: w - right / 2, y: h / 2 }, { x: w / 2, y: h - bottom / 2 }, { x: left / 2, y: h / 2 }][i],
        pill: [{ x: w / 2, y: -6 }, { x: w + 6, y: h / 2 }, { x: w / 2, y: h + 6 }, { x: -6, y: h / 2 }][i] }));
      const kids = kidIds.flatMap(id => { const rect = rectOf(id); return rect ? [{ ...rect, x: rect.x - sel.x, y: rect.y - sel.y }] : []; })
        .sort((a, b) => row ? a.x - b.x : a.y - b.y);
      const gaps = kids.slice(1).map((b, i) => {
        const a = kids[i];
        const band = row ? { x: a.x + a.width, y: top, width: Math.max(0, b.x - a.x - a.width), height: h - top - bottom } : { x: left, y: a.y + a.height, width: w - left - right, height: Math.max(0, b.y - a.y - a.height) };
        return { band, at: { x: band.x + band.width / 2, y: band.y + band.height / 2 } };
      });
      return { pads: sides, row, gaps, gap };
    })();
    // The size pill steps aside only for a value pill that would sit on it (bottom padding, row gap).
    const boxActive = !!box && (boxHover === 'bottom' || d?.kind === 'pad' && d.side === 'bottom' || box.row && (boxHover === 'gap' || d?.kind === 'gap'));
    // ⌥ measure: from the selection box to the hovered node's box.
    const measured = alt && sel && hover && !d && !selection.includes(hover) ? (() => { const rect = rectOf(hover); return rect ? measure(sel, rect) : []; })() : [];
    // Overlapping board labels: the hovered board's wins, then the selected, then the board on top.
    let hovered = hover ? doc?.nodes[hover] : undefined;
    while (hovered && !doc!.pages[hovered.parent]) hovered = doc!.nodes[hovered.parent];
    const first = (node: Node) => selection.includes(node.id) || node === hovered;
    const covered = coveredLabels([...hovered ? [hovered] : [], ...artboards.filter(node => first(node) && node !== hovered), ...[...artboards].reverse().filter(node => !first(node))].flatMap(board => {
      const at = rectOf(board.id);
      return at ? [{ ...at, id: board.id, label: labelWidths.current.get(board.id) ?? Math.max(at.width, 40) }] : [];
    }));
    const labels = doc && artboards.map(node => {
      const rect = rectOf(node.id);
      if (!rect) return null;
      const working = turns.find(({ artboards }) => artboards.includes(node.id));
      const size = sizeOf(node.id);
      // A main or instance on the page reads as the component chip (board 31): icon, the whole name, the instance count.
      const comp = node.component || isInstance(doc, node);
      return <div key={node.id}>
        <MotionPlay doc={doc} id={node.id} rect={rect} covered={covered.has(node.id)} />
        <div aria-hidden ref={el => { if (el && !labelWidths.current.has(node.id)) labelWidths.current.set(node.id, el.offsetWidth); }} className={`artboard-label${working || selection.includes(node.id) ? ' is-live' : ''}${selection.includes(node.id) || node === hovered ? ' has-size' : ''}${covered.has(node.id) ? ' is-covered' : ''}`} style={{ left: 0, top: 0, transform: `translate(${rect.x}px, ${rect.y - 24}px)`, maxWidth: comp ? undefined : Math.max(rect.width, 40) }} title={node.name}
          onPointerDown={event => {
            event.stopPropagation();
            if (space || event.button === 1 || tool === 'hand') return pointerDown(event);
            if (event.button !== 0) return;
            onCanvas(); select([node.id]);
            if (manualEditing) startMove(event, [node.id], node.id);
          }}
          onContextMenu={event => { event.preventDefault(); event.stopPropagation(); select([node.id]); setMenu({ anchor: new DOMRect(event.clientX, event.clientY, 0, 0), stack: [node.id] }); }}>
          <LiveGlyph state={working?.status} end={turn?.ended?.by} size={16} />
          {comp && (node.component ? <Component size={12} strokeWidth={1.5} /> : <Diamond size={12} strokeWidth={1.5} />)}
          <span className="artboard-text"><span className="artboard-name">{node.name}{node.component && editor.editing?.main === node.id ? ` · ${stateLabel(editor.editing.state)}` : ''}</span>
          {node.note && <Tooltip label="Has a note"><span className="note-mark"><StickyNote size={12} strokeWidth={1.5} aria-hidden /></span></Tooltip>}
          {!comp ? <span className="artboard-size">{size.width} × {size.height}</span> : node.component && <span className="artboard-size is-count">{componentIndex(doc, rev).counts.get(node.id) ?? 0}</span>}</span>
        </div>
        {boardMarks.shown.includes(node.id) && <WorkingOutline status={boardMarks.by.get(node.id)?.status} done={boardMarks.leaving.includes(node.id)} style={place(rect)} />}
      </div>;
    });
    return <>
      {labels}
      {marked.map(id => {
        const rect = rectOf(id);
        return rect && <div key={id} className={`agent-outline${outlines.leaving.includes(id) ? ' is-leaving' : ''}`} aria-hidden style={place(rect)}>
          <span className="agent-tag"><Glyph state={outlines.by.get(id)?.status ?? 'drawing'} size={14} /></span>
        </div>;
      })}
      {agentHover.map(id => {
        const rect = rectOf(id);
        return rect && <div key={`ah:${id}`} className="hover-outline" aria-hidden style={place(rect)} />;
      })}
      {hover && !locked && !selection.includes(hover) && (() => { const rect = rectOf(hover); return rect && <div className="hover-outline" aria-hidden style={place(rect)} />; })()}
      {manualEditing && doc && !d && <ComponentChips doc={doc} rev={rev} ids={[single, hover]} screen={rectOf} camera={camera} />}
      {locked && !d && (() => { const rect = rectOf(locked); return rect && <div className="lock-outline" aria-hidden style={place(rect)}><span className="lock-chip"><Lock size={12} strokeWidth={1.5} /></span></div>; })()}
      {parent && <div className="parent-outline" aria-hidden style={place(parent)} />}
      {members.length > 1 && members.map(({ id, rect }) => <div key={id} className="member-outline" aria-hidden style={place(rect)} />)}
      {sel && <div className="selection" aria-hidden style={place(sel)}>
        {free && (['n', 's', 'e', 'w', 'nw', 'ne', 'sw', 'se'] as Handle[]).map(handle =>
          <span key={handle} className={`handle handle-${handle}`} onPointerDown={event => startResize(event, handle)} onDoubleClick={event => fitHandle(event, handle)} />)}
        {(manualEditing || tool === 'select') && !boxActive && <span className="size-pill">{sizeText()}</span>}
      </div>}
      {sel && box && <div className="box-handles" aria-hidden style={place(sel)}>
        {box.pads.map(({ side, band, at, pill, value }) => {
          const active = boxHover === side || d?.kind === 'pad' && d.side === side;
          return <span key={side}>
            {active && <span className="pad-band" style={place(band)} />}
            {(active || padZone === side) && <span className={`pad-handle${side === 'top' || side === 'bottom' ? ' is-x' : ''}${active ? ' is-active' : ''}`} style={{ left: at.x, top: at.y }}
              onPointerDown={event => startPad(event, single!, side)} onPointerEnter={() => setBoxHover(side)} onPointerLeave={() => setBoxHover(null)} />}
            {active && <span className={`mark-pill pill-${side}`} style={{ left: pill.x, top: pill.y }}>{value}</span>}
          </span>;
        })}
        {box.gaps.length > 0 && (() => {
          const active = boxHover === 'gap' || d?.kind === 'gap';
          return <span>
            {active && box.gaps.map((gap, i) => <span key={i} className="gap-band" style={place(gap.band)} />)}
            {(active || padZone === 'gap') && box.gaps.map((gap, i) => <span key={i} className={`gap-handle${box.row ? '' : ' is-x'}${active ? ' is-active' : ''}`} style={{ left: gap.at.x, top: gap.at.y }}
              onPointerDown={event => startGap(event, single!)} onPointerEnter={() => setBoxHover('gap')} onPointerLeave={() => setBoxHover(null)} />)}
            {active && <span className={`mark-pill is-dark pill-${box.row ? 'bottom' : 'right'}`} style={box.row ? { left: sel.width / 2, top: sel.height + 8 } : { left: sel.width + 8, top: sel.height / 2 }}>{box.gap}</span>}
          </span>;
        })()}
      </div>}
      {(d?.kind === 'move' || d?.kind === 'resize') && d.guides.map((line, i) => <div key={i} className="guide" aria-hidden style={place(lineRect(line))} />)}
      {d?.kind === 'move' && (d.spacings ?? []).map((line, i) => <div key={'sp' + i} aria-hidden className="measure">
        <div className="guide" style={place(lineRect(line))} />
        <span className="mark-pill" style={{ left: (line.x1 + line.x2) / 2, top: (line.y1 + line.y2) / 2 }}>{Math.round(line.value / zoom)}</span>
      </div>)}
      {d?.kind === 'reorder' && d.moved && d.drop && <><div className="drop-box" aria-hidden style={place(d.drop.box)} /><div className="drop-line" aria-hidden style={place(d.drop.line)} /></>}
      {d?.kind === 'box' && d.rect && <>
        {d.hits.map(id => { const rect = rectOf(id); return rect && <div key={id} className="member-outline" aria-hidden style={place(rect)} />; })}
        <div className="marquee" aria-hidden style={place(d.rect)} />
      </>}
      {measured.map((line, i) => <div key={i} aria-hidden className="measure">
        <div className="guide" style={place(lineRect(line))} />
        <span className="mark-pill" style={{ left: (line.x1 + line.x2) / 2, top: (line.y1 + line.y2) / 2 }}>{Math.round(line.value / zoom)}</span>
      </div>)}
      <div ref={ghostSlot} className="ghost-slot" aria-hidden />
      {doc && <Pins screen={rectOf} camera={camera} rev={rev} />}
      {draft && <div className="draft" aria-hidden style={{ left: draft.x, top: draft.y, width: draft.width, height: draft.height }} />}
      {pen.current && <PenMarks pen={pen.current} camera={camera} />}
      {points.current && (() => {
        const g = pathGeometry(points.current.id), view = viewport.current?.getBoundingClientRect();
        return g && view && <PointMarks path={mapPath(points.current.path, p => { const q = g.toScreen(p); return { x: q.x - view.left, y: q.y - view.top }; })} selected={points.current.selected} />;
      })()}
    </>;
  };

  const rulerSelWorld = (() => {
    const cam = getCamera();
    if (!showRulers || quiet || !doc || points.current || !selection.length || !cam) return null;
    const { cachedBox } = boxLookup(cam);
    return union(selection.flatMap(id => { const entry = cachedBox(id); return entry ? [entry.rect] : []; }));
  })();
  const rulerBoards = showRulers && doc && page
    ? (d && d.kind !== 'pan' || editing.current ? boardRects(doc, page) : worldCache.current.boards ??= boardRects(doc, page))
    : [];
  const rulerView = () => viewRect.current ?? viewport.current?.getBoundingClientRect() ?? null;

  return <div onPointerDownCapture={() => { touchedAt.current = Date.now(); }} onWheelCapture={() => { touchedAt.current = Date.now(); }} className={`canvas-area-inner tool-${tool}${space ? ' is-panning' : ''}${light ? ' is-light' : ''}${showRulers && prefs.rulers ? ' has-rulers' : ''}`}>
    <div className="underlay" aria-hidden>
      <PanFollow>{underlay}</PanFollow>
    </div>
    <div ref={viewport} className="viewport" tabIndex={0} aria-label="Canvas"
      onPointerDown={pointerDown} onPointerMove={pointerHover} onPointerLeave={event => { cancelAnimationFrame(hoverFrame.current); hoverFrame.current = 0; setHover(null); setLocked(null); const to = event.relatedTarget; /* the Window when the pointer leaves it */ if (!(to instanceof globalThis.Node && overlay.current?.contains(to))) setPadZone(null); }} onDoubleClick={doubleClick} onContextMenu={contextMenu}
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = manualEditing ? 'copy' : 'none'; } }} onDrop={drop} />
    {menu && selection.length > 0 && <NodeMenu kind="canvas" anchor={menu.anchor} stack={menu.stack} ids={selection} onClose={() => setMenu(null)} onExport={manualEditing ? undefined : exportSelected} />}
    <div ref={overlay} className="overlay">
      <PixelGrid show={manualEditing && prefs.pixelGrid} />
      <PanFollow>{marks}</PanFollow>
      {showRulers && <Rulers doc={doc!} file={file} page={page!} selection={selection} selWorld={rulerSelWorld} boards={rulerBoards} prefs={prefs} view={rulerView} />}
    </div>
    <MessagePill />
    <ErrorNotice />
    {empty && !editor.draft && !editor.thread && <div className="new-artboard-slot empty-state">
      {startBoard ? <StartBoard key={page} busy={adding} onCreate={preset => void newArtboard(preset)} onConnectAgent={connected ? undefined : () => openSettings('agents')} />
        : tool === 'comment' && !Object.values(doc.comments).some(c => c.nodeId === page && c.status === 'open') && <span className="empty-state-line">Click to comment</span>}
    </div>}
    {zoomMenu && <Menu anchor={zoomMenu} align="end" label="Zoom" className="menu-wide" onClose={() => setZoomMenu(null)} items={[
      { label: 'Zoom in', keycap: `${MOD}+`, onSelect: () => zoomStep(zoom => stepZoom(zoom, 1)) },
      { label: 'Zoom out', keycap: `${MOD}−`, onSelect: () => zoomStep(zoom => stepZoom(zoom, -1)) },
      { label: 'Zoom to 100%', keycap: `${MOD}0`, onSelect: () => zoomStep(() => 1) },
      { label: 'Zoom to fit', keycap: '⇧1', onSelect: fitPage },
      { label: 'Zoom to selection', keycap: '⇧2', disabled: !selection.length, onSelect: fitSelection },
      'separator',
      { label: 'Hide UI', keycap: `${MOD}\\`, onSelect: toggleUi },
      { label: 'Keyboard shortcuts', keycap: '?', onSelect: () => setShortcuts(true) },
    ]} />}
    {canvasMenu && <Menu anchor={canvasMenu} label="Canvas" onClose={() => setCanvasMenu(null)} items={[
      { label: 'Paste', keycap: `${MOD}V`, disabled: !canPaste(), onSelect: paste },
      { label: 'Import from URL…', onSelect: () => setImportUrl(true) },
      { label: 'Tidy up boards', disabled: artboards.filter(node => !node.locked).length < 2, onSelect: tidyPage },
    ]} />}
    {importUrl && page && <ImportUrl page={page} onClose={() => { setImportUrl(false); viewport.current?.focus({ preventScroll: true }); }} />}
    {shortcuts && <Shortcuts onClose={() => { setShortcuts(false); viewport.current?.focus({ preventScroll: true }); }} />}
    <div className="canvas-tools">
      <div ref={toolsRow} className="canvas-tools-row">
        {manualEditing && <ControlRail label="Undo and redo" className="history-pill">
          <Tooltip label="Undo" keys={`${MOD}Z`}><IconButton icon={Undo2} label="Undo" className="dock-button" disabled={!undo} onClick={() => history(false)} /></Tooltip>
          <Tooltip label="Redo" keys={`⇧${MOD}Z`}><IconButton icon={Redo2} label="Redo" className="dock-button" disabled={!redo} onClick={() => history(true)} /></Tooltip>
        </ControlRail>}
        <ControlRail ref={dock} label="Tools" role="toolbar" className="dock" onMouseDown={keepFocus}>
          {(manualEditing ? TOOLS : REVIEW_TOOLS).map(item => <Tooltip key={item.tool} label={item.label} keys={item.key.toUpperCase()}>
            <IconButton icon={item.icon} label={item.label} pressed={tool === item.tool} className="dock-button" onClick={() => setTool(item.tool)} />
          </Tooltip>)}
          {manualEditing && <ComponentsButton doc={doc} rev={rev} selected={selection.length === 1 ? selection[0] : null} center={center} />}
          <WorkspaceMode />
        </ControlRail>
        <ControlRail label="Zoom" className="zoom-pill">
          <Tooltip label="Zoom out" keys={`${MOD}−`}><IconButton icon={Minus} label="Zoom out" className="dock-button" disabled={!hasCamera} onClick={() => zoomStep(zoom => stepZoom(zoom, -1))} /></Tooltip>
          <ZoomFollow>{percent => <ControlRailValue className="zoom-value" aria-haspopup="menu" aria-expanded={!!zoomMenu} aria-label={`Zoom ${percent}%`}
            onClick={event => setZoomMenu(zoomMenu ? null : event.currentTarget.getBoundingClientRect())}>{percent}%</ControlRailValue>}</ZoomFollow>
          <Tooltip label="Zoom in" keys={`${MOD}+`}><IconButton icon={Plus} label="Zoom in" className="dock-button" disabled={!hasCamera} onClick={() => zoomStep(zoom => stepZoom(zoom, 1))} /></Tooltip>
        </ControlRail>
      </div>
    </div>
  </div>;
}

function artboardOf(doc: Doc, id: string): string {
  let node = doc.nodes[id];
  while (node && !doc.pages[node.parent]) node = doc.nodes[node.parent];
  return node?.id ?? '';
}
