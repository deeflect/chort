// Editor state for the active file tab.
// - useEditor() returns { file, doc, page, selection, tool, turn, error } and re-renders on any change.
//   doc and turn come straight from client.documents (the server's copy); nothing here mirrors them.
// - Per-file view state (page, selection, tool) lives in a module Map, so switching tabs keeps it
//   for the session. The camera has its own channel (camera.ts) so pan and zoom do not re-render here.
// - select(ids) replaces the selection and mirrors it to the server (`select` socket message), which is
//   what agents read through get_selection. setPage also sends `focus` with the page.
// - setTool / setPage are plain setters. Tools: select, hand, frame, rect, pen, text, comment.
// - run(op) sends one operation and resolves to the created ids, or null when it failed; the failure
//   message is kept in `error` until the next run or selection, and the left panel footer shows it.
//   run passes notices on: instancesDetached and overridesLost become `message` (useMessage), a pill with Undo and Show.
// - nodeRect(id) is the node's on-screen DOMRect (getBoundingClientRect on the rendered element), or null.
//   Callers convert to viewport space themselves; the overlay recomputes all rects in one rAF pass.
// - <Overlay> portals its children into the canvas's screen-space overlay layer (above artboards,
//   below the dock), for panels or tools that need to draw on the canvas (comments, later slices).
// - The renderer container `canvas` (store.ts) carries the camera transform; hosts of other pages are hidden.
// - Comments: per-view `thread` (selected thread id) and `draft` (node + offset of an unposted pin).
//   selectThread selects the node and pans it into view; openThread (a pin click) only sets `thread`;
//   the set thread shows in the Comments tab and as a popover at its pin. startComment opens the draft composer.
// - tab is the right panel tab, shared by all files; showTab also bumps tabSeq so the shell opens the panel.
import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { authoredPx, FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, type LayoutRect } from '../../../shared/layout.ts';
import type { Operation } from '../../../shared/ops.ts';
import { firstPage } from '../../../shared/pages.ts';
import { mainAt, statesOf } from '../../../shared/states.ts';
import type { Doc, Notice, Style } from '../../../shared/types.ts';
import { client, dots, getUi, useClient, useUi } from '../store.ts';
import { easeCamera, getCamera, setCamera, setPageResolver, syncCamera } from './camera.ts';
import { messageFor, type Message } from './components.ts';
import { setFillTokens } from '../../inspect/fill.ts';
import { clearDots } from './live.ts';
import { childrenOf, DEFAULT_PREFS, pageOfNode, panIntoView, readPrefs, touchedWithin, type Prefs } from './logic.ts';

export type Tool = 'select' | 'hand' | 'frame' | 'rect' | 'pen' | 'text' | 'comment';
export type Tab = 'styles' | 'comments' | 'notes' | 'history';
type Draft = { nodeId: string; offset: { x: number; y: number } };
type View = { page: string | null; selection: string[]; removing: Set<string>; tool: Tool; thread: string | null; draft: Draft | null };

const views = new Map<string, View>();
let error = '';
let tab: Tab = 'styles', tabSeq = 0;
let overlayHost: HTMLElement | null = null;
let version = 0;
const listeners = new Set<() => void>();
const emit = () => { version++; listeners.forEach(listener => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); };
export const getEditorVersion = () => version;
// A refused undo / redo / undoTurn answers with its type as the result id (core/socket.ts); it shows in the message pill, without its Undo.
client.socket.onMessage(reply => { const file = active(); if (reply.type === 'result' && !reply.ok && ['undo', 'redo', 'undoTurn'].includes(reply.id) && file) { message = { text: reply.error ?? 'Operation failed', ids: [], undo: false, file }; emit(); } });

function view(file: string): View {
  let state = views.get(file);
  if (!state) views.set(file, state = { page: null, selection: [], removing: new Set(), tool: 'select', thread: null, draft: null });
  return state;
}
const active = () => getUi().active;

export function pageOf(file: string): string | null {
  const doc = client.documents.get(file)?.doc;
  if (!doc) return null;
  const page = view(file).page;
  if (page && doc.pages[page]) return page;
  return firstPage(doc)?.id ?? null;
}
setPageResolver(pageOf);

export function useEditor() {
  useClient();
  useUi();
  useSyncExternalStore(subscribe, () => version);
  const file = active()!;
  const state = client.documents.get(file);
  const doc = state?.doc ?? null;
  const own = view(file);
  setFillTokens(doc?.tokens ?? {});
  return {
    file, doc, page: pageOf(file),
    selection: doc ? own.selection.filter(id => doc.nodes[id]) : [],
    thread: own.thread && doc?.comments[own.thread] ? own.thread : null, draft: own.draft && (doc?.nodes[own.draft.nodeId] || doc?.pages[own.draft.nodeId]) ? own.draft : null, tab, tabSeq,
    textEdit, editing: editing?.file === file ? { main: editing.main, state: editing.state } : null, tool: own.tool, turn: state?.turn?.actor.kind === 'agent' ? state.turn : null, /* the person's edits are turns too; live state shows agents only */ error,
  };
}

export function select(ids: string[]): void {
  const file = active();
  if (!file) return;
  const own = view(file);
  const state = client.documents.get(file);
  const cleared = clearDots(state?.turn, state?.turn ? touchedWithin(state.doc, state.turn.touched, ids) : ids);
  if (editing && !(ids.length && state && ids.every(id => mainAt(state.doc.nodes, id)?.id === editing!.main))) { editing = null; syncEditing(); emit(); }
  if (ids.length === own.selection.length && ids.every((id, index) => own.selection[index] === id)) { if (cleared) emit(); return; }
  own.selection = ids;
  error = '';
  client.socket.select(file, ids);
  emit();
}

export function setTool(tool: Tool): void { const file = active(); if (file) { view(file).tool = tool; emit(); } }
export function setPage(page: string): void {
  const file = active();
  if (!file) return;
  view(file).page = page;
  view(file).selection = [];
  editing = null;
  preview = null;
  syncEditing();
  syncCamera();
  client.socket.focus(file, page);
  client.socket.select(file, []);
  emit();
}

// Interactive preview mode: disables edit interception on one artboard and optionally overrides its displayed width.
export type Preview = { boardId: string; width: number | null };
let preview: Preview | null = null;
export const getPreview = () => preview;
export const usePreview = () => useSyncExternalStore(subscribe, () => preview, () => preview);
export function startPreview(boardId: string): void { preview = { boardId, width: null }; emit(); }
export function setPreviewWidth(width: number | null): void { if (!preview || preview.width === width) return; preview = { ...preview, width }; emit(); }
export function stopPreview(): void { if (!preview) return; preview = null; emit(); }

export function showTab(next: Tab): void { tab = next; tabSeq++; emit(); }
// Hide UI (⌘\): the panels and the tab bar go, canvas and toolbars stay. Session only, all files.
let bare = false;
export const toggleUi = () => { bare = !bare; emit(); };
export const revealUi = () => { if (bare) toggleUi(); };
export const useBare = () => useSyncExternalStore(subscribe, () => bare);
// View settings from the zoom menu (pixel grid, snap, deep select, wheel, nudge, comments): per user, all files, kept in localStorage.
const PREFS = 'chort.view';
let prefs: Prefs = (() => { try { return readPrefs(JSON.parse(localStorage.getItem(PREFS) ?? localStorage.getItem('aiui.view') ?? 'null')); } catch { return DEFAULT_PREFS; } })();
export const getPrefs = () => prefs;
export const usePrefs = () => useSyncExternalStore(subscribe, getPrefs);
// The canvas background (dots, grid, none) is an attribute on the dots layer itself, never on an ancestor of the boards.
dots.dataset.background = prefs.background;
export function setPrefs(next: Partial<Prefs>): void {
  prefs = { ...prefs, ...next };
  dots.dataset.background = prefs.background;
  try { localStorage.setItem(PREFS, JSON.stringify(prefs)); } catch { /* storage unavailable */ }
  emit();
}

// The text node being edited on the canvas: its selected character range (start === end for a caret), the HTML last
// committed, and `after`, which the canvas runs once a write re-rendered the text (restores the range and focus).
// Isolated on its own channel so caret movement never re-renders Canvas, LeftPanel, Pins, or RightPanel.
export type TextEdit = { id: string; start: number; end: number; html: string; after: () => void; finish: () => void };
let textEdit: TextEdit | null = null;
let textEditVersion = 0;
const textEditListeners = new Set<() => void>();
const emitTextEdit = () => { textEditVersion++; textEditListeners.forEach(listener => listener()); };
const subscribeTextEdit = (listener: () => void) => { textEditListeners.add(listener); return () => textEditListeners.delete(listener); };
export const getTextEdit = () => textEdit;
export const useTextEdit = (): TextEdit | null => { useSyncExternalStore(subscribeTextEdit, () => textEditVersion); return textEdit; };
export function setTextEdit(next: TextEdit | null): void { textEdit = next; emitTextEdit(); }
export function setTextRange(start: number, end: number): void {
  if (!textEdit || textEdit.start === start && textEdit.end === end) return;
  textEdit = { ...textEdit, start, end };
  emitTextEdit();
}

// Sidebar agent status hover highlight: isolated channel so hovering status only redraws canvas outlines.
let agentHover: string[] = [];
const agentHoverListeners = new Set<() => void>();
const subscribeAgentHover = (listener: () => void) => { agentHoverListeners.add(listener); return () => agentHoverListeners.delete(listener); };
export const getAgentHover = () => agentHover;
export function setAgentHover(ids: string[]): void {
  if (ids.length === agentHover.length && ids.every((id, index) => agentHover[index] === id)) return;
  agentHover = ids;
  agentHoverListeners.forEach(listener => listener());
}
export const useAgentHover = () => useSyncExternalStore(subscribeAgentHover, getAgentHover);

// The state being edited on a main (States section, Default = null): inspector writes to the main's layers land in it and the
// canvas previews it. It ends on another selection, page or file, and when the state is gone (undo, an agent).
export type Editing = { main: string; state: string };
let editing: (Editing & { file: string }) | null = null;
let previewed: string | null = null;
export const getEditing = (): Editing | null => editing && editing.file === active() ? editing : null;
export function editState(next: Editing | null): void {
  const file = active();
  editing = next && file ? { ...next, file } : null;
  syncEditing();
  emit();
}
// The edited state when every id is one of its main's own layers.
export function editingIn(ids: string[]): string | undefined {
  const doc = editing && client.documents.get(editing.file)?.doc;
  return doc && ids.length && ids.every(id => mainAt(doc.nodes, id)?.id === editing!.main) ? editing!.state : undefined;
}
function syncEditing(): void {
  const doc = editing && client.current === editing.file && active() === editing.file ? client.documents.get(editing.file)?.doc : undefined;
  if (editing && !(doc?.nodes[editing.main]?.component && statesOf(doc.nodes, editing.main).includes(editing.state))) { editing = null; emit(); }
  const key = editing && `${editing.main}:${editing.state}`;
  if (key !== previewed) { previewed = key; client.mirror.renderer.previewState(editing?.main ?? null, editing?.state); }
}
client.onChange(syncEditing);

// Last text style edited in the Text section (session, all files); new text nodes take it.
let textStyle: Style[] | null = null;
export const rememberText = (styles: Style[]) => { textStyle = styles; };
export const lastTextStyle = () => textStyle;

export function startComment(nodeId: string, offset = { x: 0, y: 0 }): void {
  const file = active();
  if (file) { view(file).draft = { nodeId, offset }; emit(); }
}
export function endComment(): void { const file = active(); if (file) { view(file).draft = null; emit(); } }

// Open a thread from its pin on the canvas (or close it with null): no pan, no tab switch, the layer selection stays.
export function openThread(id: string | null): void { const file = active(); if (file) { view(file).thread = id; emit(); } }

// Select a thread and its node (or pan to a canvas comment); pan (no zoom) when its pin is off-screen.
export function selectThread(id: string | null): void {
  const file = active();
  const doc = file && client.documents.get(file)?.doc;
  if (!file || !doc) return;
  const own = view(file);
  own.thread = id;
  const nodeId = id ? doc.comments[id]?.nodeId : undefined;
  if (!nodeId || (!doc.nodes[nodeId] && !doc.pages[nodeId])) { emit(); return; }
  const page = pageOfNode(doc, nodeId);
  if (page && page !== pageOf(file)) setPage(page);
  select(doc.nodes[nodeId] ? [nodeId] : []);
  emit();
  reveal(nodeId, doc.comments[id!].offset);
}

// Jump to a node (or board): switches page if needed, selects it, and smoothly pans it into view.
export function jumpToNode(id: string): void {
  const file = active();
  const doc = file && client.documents.get(file)?.doc;
  if (!file || !doc || !doc.nodes[id]) return;
  const page = pageOfNode(doc, id);
  const switched = !!page && page !== pageOf(file);
  if (switched) setPage(page);
  select([id]);
  if (switched) requestAnimationFrame(() => reveal(id, undefined, true));
  else reveal(id, undefined, true);
}

// Pan (no zoom) on the next frame so the node (or canvas pin) is on screen; with `point`, only the 24px pin centred there.
export function reveal(nodeId: string, point?: { x: number; y: number }, smooth = false): void {
  const file = active();
  requestAnimationFrame(() => {
    const doc = file ? client.documents.get(file)?.doc : undefined;
    const box = overlayHost?.getBoundingClientRect(), camera = getCamera();
    if (!box || !camera || active() !== file) return;
    let target: { x: number; y: number; width: number; height: number };
    if (doc?.pages[nodeId]) {
      if (!point) return;
      target = { x: point.x * camera.zoom + camera.x - 12, y: point.y * camera.zoom + camera.y - 12, width: 24, height: 24 };
    } else {
      const rect = nodeRect(nodeId);
      if (!rect) return;
      const x = rect.left - box.left, y = rect.top - box.top;
      target = point ? { x: x + point.x * camera.zoom - 12, y: y + point.y * camera.zoom - 12, width: 24, height: 24 } : { x, y, width: rect.width, height: rect.height };
    }
    const next = panIntoView(camera, target, box);
    if (next === camera) return;
    if (smooth) {
      const ms = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--duration-slow'));
      easeCamera(next, Number.isFinite(ms) ? ms : 220);
    } else setCamera(next);
  });
}

export function boardRects(doc: Doc, page: string): (LayoutRect & { id: string; locked: boolean })[] {
  const renderer = client.mirror.renderer;
  return childrenOf(doc, page).map(node => {
    const host = renderer.hosts.get(node.id), el = renderer.element(node.id);
    return {
      id: node.id,
      locked: !!node.locked,
      x: host ? host.offsetLeft : authoredPx(node.styles, 'left') ?? 0,
      y: host ? host.offsetTop : authoredPx(node.styles, 'top') ?? 0,
      width: el?.offsetWidth || host?.offsetWidth || authoredPx(node.styles, 'width') || FALLBACK_BOARD_WIDTH,
      height: el?.offsetHeight || host?.offsetHeight || authoredPx(node.styles, 'height') || FALLBACK_BOARD_HEIGHT,
    };
  });
}

// A failed action outside run (an import, an upload): the same footer message.
export function fail(message: string): void { error = message; emit(); }

// The message pill for the person's own op that detached instances or dropped changes; it stays until closed, replaced, or the person's next operation or undo.
let message: (Message & { file: string }) | null = null;
export async function run(operation: Operation): Promise<string[] | null> {
  const file = active();
  if (!file) return null;
  error = '';
  message = null;
  emit();
  const before = client.documents.get(file)?.doc;
  const onNotices = (notices: Notice[]) => {
    const next = before && notices.map(notice => messageFor(before, operation, notice)).find(Boolean);
    if (next) { message = { ...next, file }; emit(); }
  };
  try { return await client.op(file, operation, onNotices); }
  catch (failure) { error = failure instanceof Error ? failure.message : String(failure); emit(); return null; }
}

export async function removeLayers(ids: string[]): Promise<void> {
  const file = active();
  const state = file && client.documents.get(file);
  if (!file || !state) return;
  const own = view(file);
  const removing = ids.filter(id => !own.removing.has(id));
  if (!removing.length) return;
  for (const id of removing) own.removing.add(id);
  try {
    // The commit removes the canvas nodes before the result arrives. Keep the selection until then.
    if (!await run({ name: 'removeNodes', args: { ids: removing } }) || client.documents.get(file) !== state) return;
    const remaining = own.selection.filter(id => state.doc.nodes[id]);
    if (remaining.length === own.selection.length) return;
    if (active() === file) select(remaining);
    else own.selection = remaining;
  } finally {
    for (const id of removing) own.removing.delete(id);
  }
}

export const useMessage = () => { useSyncExternalStore(subscribe, () => version); return message && message.file === active() ? message : null; };
export function closeMessage(): void { message = null; emit(); }

export function nodeRect(id: string): DOMRect | null {
  return client.mirror.renderer.element(id)?.getBoundingClientRect() ?? null;
}

export function setOverlayHost(host: HTMLElement | null): void { overlayHost = host; emit(); }
export function Overlay({ children }: { children: ReactNode }) {
  useSyncExternalStore(subscribe, () => version);
  return overlayHost ? createPortal(children, overlayHost) : null;
}

export const childIds = (file: string, parent: string) => {
  const doc = client.documents.get(file)?.doc;
  return doc ? childrenOf(doc, parent).map(node => node.id) : [];
};
