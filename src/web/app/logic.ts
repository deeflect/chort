// Pure Home and tab-bar logic, kept free of the DOM so tests can import it.
import type { FileInfo } from '../../shared/types.ts';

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

export const touched = (file: FileInfo): number => Math.max(Date.parse(file.modifiedAt), file.openedAt ? Date.parse(file.openedAt) : 0);

export function visibleFiles(files: FileInfo[], view: View, query: string): FileInfo[] {
  const q = query.trim().toLowerCase();
  const list = files.filter(file => (view === 'archive') === file.archived && (!q || file.name.toLowerCase().includes(q)));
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
