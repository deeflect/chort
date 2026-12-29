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
// - Comments: per-view `thread` (selected thread id) and `drafts` (node + offset of an unposted pin, one per page).
//   selectThread selects the node and pans it into view; openThread (a pin click) only sets `thread`;
//   the set thread shows in the Comments tab and as a popover at its pin. startComment opens the draft composer.
//   Both belong to a page: setPage drops a thread from another page, and each page keeps its own draft (with its unsent text and images).
//   `replies` keeps each thread's unsent reply (text and images) by thread id, so the drawer, pin popover and page switches never drop it.
// - tab is the right panel tab, shared by all files; showTab also bumps tabSeq so the shell opens the panel.
import { useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { authoredPx, FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, type LayoutRect } from '../../../shared/layout.ts';
import type { Operation } from '../../../shared/ops.ts';
import { firstPage } from '../../../shared/pages.ts';
import { mainAt, statesOf } from '../../../shared/states.ts';
import type { Attachment, CommentRegion, Doc, Notice, Style } from '../../../shared/types.ts';
import { client, dots, getUi, useClient, useUi } from '../store.ts';
import { easeCamera, getAppliedCamera, getCamera, setCamera, setPageResolver, syncCamera } from './camera.ts';
import { watchDraftAnchors } from './draftAnchor.ts';
import { messageFor, type Message } from './components.ts';
import { setFillTokens } from '../../inspect/fill.ts';
import { durationMs } from '../ui/motion.ts';
import { clearDots } from './live.ts';
import { liveTurns } from '../logic.ts';
import { childrenOf, DEFAULT_PREFS, isLocked, openCount, pageOfNode, panIntoView, readPrefs, touchedWithin, type Prefs } from './logic.ts';

export type Tool = 'select' | 'hand' | 'frame' | 'rect' | 'pen' | 'text' | 'comment';
export type Tab = 'styles' | 'comments' | 'history';
export type Draft = { nodeId: string; offset: { x: number; y: number }; region?: CommentRegion; sizing?: boolean; text?: string; files?: Attachment[]; seq?: number };
type View = { page: string | null; selection: string[]; past: string[][]; removing: Set<string>; tool: Tool; reviewTool: 'select' | 'hand' | 'comment'; thread: string | null; drafts: Record<string, Draft>; replies: Record<string, Reply> };
export type Reply = { text: string; files: Attachment[] };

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
client.socket.onStatus(connected => { if (connected && /^Connection (unavailable|lost|closed)/.test(error)) { error = ''; emit(); } });
client.socket.onMessage(reply => { const file = active(); if (reply.type === 'result' && !reply.ok && ['undo', 'redo', 'undoTurn'].includes(reply.id) && file) { message = { text: reply.error ?? 'Operation failed', ids: [], undo: false, file }; emit(); } });

function view(file: string): View {
  let state = views.get(file);
  if (!state) views.set(file, state = { page: null, selection: [], past: [], removing: new Set(), tool: 'select', reviewTool: 'select', thread: null, drafts: {}, replies: {} });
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
  const { manualEditing } = useUi();
  useSyncExternalStore(subscribe, () => version);
  const file = active()!;
  useClient(file ?? undefined);
  const state = client.documents.get(file);
  const doc = state?.doc ?? null;
  const own = view(file), page = pageOf(file);
  setFillTokens(doc?.tokens ?? {});
  return {
    file, doc, page, manualEditing, tool: manualEditing ? own.tool : own.reviewTool,
    selection: doc ? own.selection.filter(id => doc.nodes[id]) : [],
    thread: own.thread && doc?.comments[own.thread] ? own.thread : null, draft: page && own.drafts[page] && doc && pageOfNode(doc, own.drafts[page].nodeId) === page ? own.drafts[page] : null, tab, tabSeq,
    textEdit, editing: editing?.file === file ? { main: editing.main, state: editing.state } : null, turn: state?.turn?.actor.kind === 'agent' ? state.turn : null, /* the person's edits are turns too; live state shows agents only */ turns: liveTurns(state?.turn, state?.turns), error,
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
  if (own.selection.length) own.past = [...own.past.slice(-19), own.selection];
  own.selection = ids;
  error = '';
  client.socket.select(file, ids);
  emit();
}

// An undo that removes everything selected (a duplicate, a group) goes back to the last selection that is still there.
client.onCommit(({ file, label }) => {
  const doc = client.documents.get(file)?.doc, own = view(file);
  if (file !== active() || !doc || !label.startsWith('Undo ') || !own.selection.length || own.selection.some(id => doc.nodes[id])) return;
  const back = own.past.filter(ids => ids.every(id => doc.nodes[id])).at(-1);
  if (back) select(back);
});
watchDraftAnchors(client, views, () => getAppliedCamera()?.zoom ?? getCamera()?.zoom ?? 0);

export function setTool(tool: Tool): void {
  const { active: file, manualEditing } = getUi();
  if (!file) return;
  const own = view(file);
  if (manualEditing) own.tool = tool;
  else if (tool === 'select' || tool === 'hand' || tool === 'comment') own.reviewTool = tool;
  else return;
  emit();
}
export function setPage(page: string): void {
  const file = active();
  const doc = file && client.documents.get(file)?.doc;
  if (!file) return;
  const own = view(file);
  own.page = page;
  own.selection = [];
  own.past = [];
  if (own.thread && (!doc || pageOfNode(doc, doc.comments[own.thread]?.nodeId ?? '') !== page)) own.thread = null;
  editing = null;
  syncEditing();
  syncCamera();
  client.socket.focus(file, page);
  client.socket.select(file, []);
  emit();
}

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
// Open threads for the comment badges, in the Comments filter's page scope; `scope` labels a count that spans every page.
export function useOpenCount(): { count: number; scope: string } {
  const { doc, page } = useEditor(), all = usePrefs().threads.scope === 'all';
  return { count: openCount(doc, all ? undefined : page), scope: all ? ' on all pages' : '' };
}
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

export function startComment(nodeId: string, offset = { x: 0, y: 0 }, region?: CommentRegion, sizing = false): Draft | undefined {
  const file = active(), doc = file && client.documents.get(file)?.doc, page = doc && pageOfNode(doc, nodeId);
  if (!file || !page) return undefined;
  const drafts = view(file).drafts, moved = drafts[page]; // a draft moved on its page keeps its unsent text and images
  const next: Draft = { nodeId, offset, region, sizing, text: moved?.text, files: moved?.files, seq: moved?.seq };
  drafts[page] = next;
  emit();
  return next;
}
// Ends the given draft (wherever it is, so a late post or close never ends another page's), or the current page's.
export function endComment(only?: Draft): void {
  const file = active(), page = file && pageOf(file);
  for (const [at, own] of views) for (const [where, draft] of Object.entries(own.drafts)) {
    if (only ? draft === only : at === file && where === page) { delete own.drafts[where]; emit(); }
  }
}
// The composer's unsent text and images, kept with its draft so they survive a page switch (no re-render).
export function keepDraft(draft: Draft, text: string, files: Attachment[]): void { draft.text = text; draft.files = files; }
const replyListeners = new Set<() => void>();
const subscribeReplies = (listener: () => void) => { replyListeners.add(listener); return () => replyListeners.delete(listener); };
export const useReply = (file: string, id?: string) => useSyncExternalStore(subscribeReplies, () => id ? replyOf(file,id) : undefined);
export const replyOf = (file: string, thread: string): Reply | undefined => view(file).replies[thread];
export function keepReply(file: string, thread: string, text: string, files: Attachment[]): void {
  const replies = view(file).replies;
  if (text || files.length) replies[thread] = { text, files }; else delete replies[thread];
  replyListeners.forEach(listener => listener());
}
// An area draft: its pin sits at the area's top-right corner.
export const startArea = (nodeId: string, region: CommentRegion, sizing = false) => startComment(nodeId, { x: region.x + region.width, y: region.y }, region, sizing);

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

// The live pill's jump while an agent runs: frames the board it works on and selects nothing, so the canvas goes on following it (shouldFollow).
export function followAgent(id: string): void {
  const file = active();
  const doc = file ? client.documents.get(file)?.doc : undefined;
  if (!file || !doc?.nodes[id]) return;
  const page = pageOfNode(doc, id);
  while (doc.nodes[doc.nodes[id].parent]) id = doc.nodes[id].parent;
  const fit = () => { window.dispatchEvent(new CustomEvent('chort:fit-page', { detail: [id] })); };
  if (!page || page === pageOf(file)) return fit();
  setPage(page);
  requestAnimationFrame(() => requestAnimationFrame(fit)); // once the page's boards are laid out
}

// Jump to a node (or board): switches page if needed, selects it unless told not to, and smoothly pans it into view.
export function jumpToNode(id: string, pick = true): void {
  const file = active();
  const doc = file && client.documents.get(file)?.doc;
  if (!file || !doc || !doc.nodes[id]) return;
  const page = pageOfNode(doc, id);
  const switched = !!page && page !== pageOf(file);
  if (switched) setPage(page);
  if (pick) select([id]);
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
    if (smooth) easeCamera(next, durationMs('--duration-slow'));
    else setCamera(next);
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
export const lastError = () => error;
export function fail(message: string): void { error = message; emit(); }

// The message pill for the person's own op that detached instances or dropped changes; it stays until closed, replaced, or the person's next operation or undo.
let message: (Message & { file: string }) | null = null;
export function importWarnings(file: string, warnings: string[]) {
  if (!warnings.length || active() !== file) return;
  message = { text: warnings.join(' · '), file, ids: [] };
  emit();
}
export function boxExtra(boxSizing: string, offsetWidth: number, offsetHeight: number, width: string, height: string): [number, number] {
  if (boxSizing === 'border-box') return [0, 0];
  const w = parseFloat(width), h = parseFloat(height);
  return [Number.isFinite(w) ? offsetWidth - w : 0, Number.isFinite(h) ? offsetHeight - h : 0];
}

export async function run(operation: Operation, target = active()): Promise<string[] | null> {
  if (!target) return null;
  if (target === active()) { error = ''; message = null; emit(); }
  const before = client.documents.get(target)?.doc;
  const onNotices = (notices: Notice[]) => {
    const next = before && notices.map(notice => messageFor(before, operation, notice)).find(Boolean);
    if (next) { message = { ...next, file: target }; emit(); }
  };
  try { return await client.op(target, operation, onNotices); }
  catch (failure) { if (target === active()) { error = failure instanceof Error ? failure.message : String(failure); emit(); } return null; }
}

export async function removeLayers(ids: string[], target = active()): Promise<void> {
  const state = target && client.documents.get(target);
  if (!target || !state) return;
  const own = view(target);
  const free = ids.filter(id => !isLocked(state.doc, id));
  if (free.length < ids.length) flash(free.length ? 'Locked layers were kept' : 'Unlock the layer to delete it');
  const removing = free.filter(id => !own.removing.has(id));
  if (!removing.length) return;
  for (const id of removing) own.removing.add(id);
  try {
    // The commit removes the canvas nodes before the result arrives. Keep the selection until then.
    if (!await run({ name: 'removeNodes', args: { ids: removing } }, target) || client.documents.get(target) !== state) return;
    const remaining = own.selection.filter(id => state.doc.nodes[id]);
    if (remaining.length === own.selection.length) return;
    if (active() === target) select(remaining);
    else own.selection = remaining;
  } finally {
    for (const id of removing) own.removing.delete(id);
  }
}

export const useMessage = () => { useSyncExternalStore(subscribe, () => version); return message && message.file === active() ? message : null; };
export function closeMessage(): void { message = null; emit(); }
// A pill with Undo for the person's own quick action (resolving a comment).
export function notify(text: string): void { const file = active(); if (file) { message = { text, file, ids: [] }; emit(); } }

// A pill that says something and leaves by itself: a copy, a blocked key.
export function flash(text: string): void {
  const file = active();
  if (!file) return;
  const shown = message = { text, file, ids: [], undo: false };
  emit();
  setTimeout(() => { if (message === shown) closeMessage(); }, 4000);
}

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
