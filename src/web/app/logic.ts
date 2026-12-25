import { projectLinks } from '../../shared/project-nav.ts';
// Pure Home and tab-bar logic, kept free of the DOM so tests can import it.
import type { FileInfo, Turn } from '../../shared/types.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function relativeTime(iso: string, now = new Date()): string {
  const then = new Date(iso);
  const minutes = Math.floor((now.getTime() - then.getTime()) / 60000);
  if (minutes < 1) return 'Now';
  if (minutes < 60) return `${minutes}m ago`;
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (then.getTime() >= startOfToday) return `${Math.floor(minutes / 60)}h ago`;
  if (then.getTime() >= startOfToday - 86400000) return 'Yesterday';
  // Calendar days, so every time on one day reads the same (History groups by this label).
  const days = Math.round((startOfToday - new Date(then.getFullYear(), then.getMonth(), then.getDate()).getTime()) / 86400000);
  if (days < 7) return `${days}d ago`;
  const label = `${MONTHS[then.getMonth()]} ${then.getDate()}`;
  return then.getFullYear() === now.getFullYear() ? label : `${label}, ${then.getFullYear()}`;
}

export type View = 'recents' | 'all' | 'archive';

// A linked Draft and Code pair is one item on Home: the Code project, which names the pair in the tab and panel too, with its draft.
export type HomeFile = FileInfo & { draft?: FileInfo };
export const touched = ({ draft, ...file }: HomeFile): number => Math.max(Date.parse(file.modifiedAt), file.openedAt ? Date.parse(file.openedAt) : 0, draft ? touched(draft) : 0);

// When either side last changed on disk; opening a file is not an edit.
export const edited = ({ draft, ...file }: HomeFile): number => Math.max(Date.parse(file.modifiedAt), draft ? edited(draft) : 0);

export function visibleFiles(files: FileInfo[], view: View, query: string): HomeFile[] {
  const q = query.trim().toLowerCase(), links = projectLinks(files);
  const list = files.flatMap((file): HomeFile[] => {
    const link = links.get(file.file);
    if ((view === 'archive') !== file.archived || link?.draft === file.file) return [];
    const draft = link && files.find(item => item.file === link.draft);
    return !q || [file, draft].some(item => item?.name.toLowerCase().includes(q)) ? [draft ? { ...file, draft } : file] : [];
  });
  return view === 'recents' ? list.sort((a, b) => touched(b) - touched(a)) : list.sort((a, b) => a.name.localeCompare(b.name));
}

export type TabScrollState = {
  overflow: boolean;
  canLeft: boolean;
  canRight: boolean;
  thumbWidth: number;
  thumbLeft: number;
};

export function tabScrollMetrics(scrollLeft: number, clientWidth: number, scrollWidth: number): TabScrollState {
  const overflow = clientWidth > 0 && scrollWidth > clientWidth + 1;
  if (!overflow) return { overflow: false, canLeft: false, canRight: false, thumbWidth: 0, thumbLeft: 0 };
  const maxScroll = Math.max(1, scrollWidth - clientWidth);
  const clamped = Math.min(maxScroll, Math.max(0, scrollLeft));
  const thumbWidth = Math.max(12, Math.min(100, (clientWidth / scrollWidth) * 100));
  const thumbLeft = (clamped / maxScroll) * (100 - thumbWidth);
  return {
    overflow: true,
    canLeft: clamped > 1,
    canRight: clamped < maxScroll - 1,
    thumbWidth,
    thumbLeft,
  };
}

export type ProjectTab = { file: string; members: string[]; link?: { draft: string; code: string } };

// Keep each editor's stored file identity. Only unambiguous, live pairs share a slot.
export function projectTabs(tabs: string[], active: string | null, files: FileInfo[]): ProjectTab[] {
  const links = projectLinks(files);
  const slots = new Map<string, ProjectTab>();
  for (const file of tabs) {
    const link = links.get(file);
    const key = link?.draft ?? file;
    const slot = slots.get(key) ?? { file, members: [file], link };
    if (slot.file !== file) slot.members.push(file);
    if (file === active) slot.file = file;
    slots.set(key, slot);
  }
  return [...slots.values()];
}

export type CloseTabsKind = 'one' | 'others' | 'right' | 'all';

export function closeTabsPlan(tabs: string[], active: string | null, kind: CloseTabsKind, file?: string): { tabs: string[]; active: string | null; closed: string[] } {
  if (kind === 'all') return { tabs: [], active: null, closed: [...tabs] };
  const index = file ? tabs.indexOf(file) : -1;
  if (index < 0) return { tabs, active, closed: [] };
  if (kind === 'one') {
    const next = tabs.filter(tab => tab !== file);
    return { tabs: next, active: active === file ? next[index] ?? next[index - 1] ?? null : active, closed: [file!] };
  }
  const next = kind === 'others' ? [file!] : tabs.slice(0, index + 1);
  const closed = kind === 'others' ? tabs.filter(tab => tab !== file) : tabs.slice(index + 1);
  const nextActive = active === null ? null : next.includes(active) ? active : file!;
  return { tabs: next, active: nextActive, closed };
}

export function boardLabel(name: string, project?: string) {
  const prefix = project + ' · ';
  return project && name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
}

// The agent turns running in a file, oldest first. An older server sends only the one turn.
export const liveTurns = (turn: Turn | null | undefined, turns?: Turn[]): Turn[] =>
  (turns?.length ? turns : turn ? [turn] : []).filter(({ state, actor }) => state === 'running' && actor.kind === 'agent');
