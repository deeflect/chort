import { useSyncExternalStore } from 'react';
import { WorkspaceClient } from '../client/state.ts';
import { closeTabsPlan, projectTabs, type CloseTabsKind, type View } from './logic.ts';
import { isCodePath } from '../../shared/document-path.ts';
import type { Turn } from '../../shared/types.ts';
import { track } from './telemetry.tsx';

// One client for the whole app. Its canvas container lives off-DOM until the editor adopts it.
export const canvas = document.createElement('div');
canvas.className = 'editor-canvas';
export const client = new WorkspaceClient(canvas);
// The dot grid behind the boards: interface, not document, so it sits beside the world element and never inside it.
export const dots = document.createElement('div');
dots.className = 'canvas-dots';
if (dots.style) dots.style.willChange = 'transform';

let clientVersion = 0, sharedVersion = 0;
const fileVersions = new Map<string, number>();
const clientListeners = new Set<() => void>();
client.onChange(file => {
  clientVersion++;
  if (file === undefined) sharedVersion++; else fileVersions.set(file, (fileVersions.get(file) ?? 0) + 1);
  clientListeners.forEach(listener => listener());
});
const subscribeClient = (listener: () => void) => { clientListeners.add(listener); return () => clientListeners.delete(listener); };
// With a file, changes that only concern other open files are skipped: an agent at work in a background tab does not redraw this one.
export function useClient(file?: string): WorkspaceClient {
  const version = () => file === undefined ? clientVersion : sharedVersion + (fileVersions.get(file) ?? 0);
  useSyncExternalStore(subscribeClient, version, version);
  return client;
}

export type UiState = { manualEditing: boolean; reviewLeft: boolean; tabs: string[]; active: string | null; view: View; layout: 'grid' | 'list'; onboarded: boolean; starDismissed: boolean };
const KEY = 'chort.ui';
const DEFAULT: UiState = { manualEditing: false, reviewLeft: false, tabs: [], active: null, view: 'recents', layout: 'grid', onboarded: false, starDismissed: false };

function load(): UiState {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? localStorage.getItem('aiui.ui') ?? 'null');
    if (!raw || !Array.isArray(raw.tabs)) return DEFAULT;
    return {
      manualEditing: raw.manualEditing === true,
      reviewLeft: raw.reviewLeft === true,
      tabs: raw.tabs.filter((tab: unknown) => typeof tab === 'string'),
      active: typeof raw.active === 'string' ? raw.active : null,
      view: ['recents', 'all', 'archive'].includes(raw.view) ? raw.view : 'recents',
      layout: raw.layout === 'list' ? 'list' : 'grid',
      onboarded: raw.onboarded !== false, // stored before onboarding existed: not a first run
      starDismissed: raw.starDismissed === true,
    };
  } catch { return DEFAULT; }
}

let ui = load();
const uiListeners = new Set<() => void>();
export function setUi(next: Partial<UiState>): void {
  const prevManual = ui.manualEditing;
  ui = { ...ui, ...next };
  if (next.manualEditing !== undefined && next.manualEditing !== prevManual) {
    track('feature_used', { feature: next.manualEditing ? 'mode_edit' : 'mode_review' });
  }
  if (ui.active && !ui.tabs.includes(ui.active)) ui.active = null;
  // Keep the last active editor first in its slot when leaving for Home or another tab.
  if (next.active && ui.active) {
    const slot = projectTabs(ui.tabs, ui.active, client.files).find(tab => tab.file === ui.active);
    if (slot && slot.members[0] !== ui.active) {
      const first = slot.members[0];
      ui.tabs = ui.tabs.map(file => file === first ? slot.file : file === slot.file ? first : file);
    }
  }
  try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* storage unavailable */ }
  uiListeners.forEach(listener => listener());
}
export const getUi = () => ui;
export const useUi = () => useSyncExternalStore(listener => { uiListeners.add(listener); return () => uiListeners.delete(listener); }, getUi, getUi);

export function openTab(file: string, focus = true): void {
  const tabs = ui.tabs.includes(file) ? ui.tabs : [...ui.tabs, file];
  setUi(focus ? { tabs, active: file } : { tabs });
}
export function closeTabs(kind: CloseTabsKind, file?: string): void {
  const groups = projectTabs(ui.tabs, ui.active, client.files);
  const target = groups.find(tab => tab.members.includes(file ?? ''));
  const plan = closeTabsPlan(groups.map(tab => tab.file), ui.active, kind, target?.file);
  const closed = new Set(groups.filter(tab => plan.closed.includes(tab.file)).flatMap(tab => tab.members));
  if (!plan.closed.length) return;
  for (const tab of closed) if (!isCodePath(tab)) client.close(tab);
  setUi({ tabs: ui.tabs.filter(tab => !closed.has(tab)), active: plan.active });
}
export function closeTab(file: string): void { closeTabs('one', file); }

// Stored tabs can name files that were deleted or moved while the app was closed.
let validated = false;
client.onChange(() => {
  if (validated || !client.filesLoaded) return;
  validated = true;
  const known = new Map<string, string>();
  for (const { file, archived, legacyFile } of client.files) if (!archived) {
    known.set(file, file);
    if (legacyFile) known.set(legacyFile, file);
  }
  const tabs = [...new Set(ui.tabs.map(tab => known.get(tab)).filter((tab): tab is string => tab !== undefined))];
  const active = ui.active ? known.get(ui.active) ?? null : null;
  setUi({ tabs, active });
  tabs.filter(tab => !isCodePath(tab)).forEach(tab => client.socket.watch(tab)); // keeps every tab's turn state live
});

client.socket.onMessage(message => {
  if (message.type === 'fileMoved') {
    if (!ui.tabs.includes(message.from)) return;
    if (!message.to || message.to.startsWith('archive/')) {
      const next = closeTabsPlan(ui.tabs, ui.active, 'one', message.from);
      setUi({ tabs: next.tabs, active: next.active });
      if (message.to && !isCodePath(message.to)) client.close(message.to);
    }
    else setUi({ tabs: ui.tabs.map(tab => tab === message.from ? message.to! : tab), active: ui.active === message.from ? message.to : ui.active });
  } else if (message.type === 'opened') {
    // Editor watches (ours included) also emit `opened` with by 'editor'; only agent opens add a tab.
    if (message.by === 'editor' || message.file.startsWith('archive/') || ui.tabs.includes(message.file)) return;
    openTab(message.file, false);
    if (!isCodePath(message.file)) client.socket.watch(message.file);
  }
});

// A file is running when its open document has a running turn, or an agent reports a turn in it.
// task: the name of the first artboard the turn works on, known only while the file is open here.
export function running(file: string): { state: 'working' | Turn['status']; agent: string; task?: string } | null {
  const open = client.documents.get(file), turn = open?.turn;
  if (turn?.state === 'running' && turn.actor.kind === 'agent') return { state: turn.status, agent: turn.actor.name, task: open?.doc.nodes[turn.artboards[0]]?.name };
  const agent = client.agents.find(row => row.turn?.file === file);
  return agent ? { state: agent.turn?.status ?? 'working', agent: agent.name } : null;
}
