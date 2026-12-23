import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { FileInfo } from '../src/shared/types.ts';
import { closeTabsPlan, projectTabs, relativeTime, tabScrollMetrics, visibleFiles } from '../src/web/app/logic.ts';

const now = new Date(2026, 10, 14, 15, 0);
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const file = (name: string, modifiedAt: string, openedAt: string | null = null, archived = false): FileInfo =>
  ({ file: `${archived ? 'archive/' : ''}${name}.chort`, name, parent: null, archived, modifiedAt, openedAt, pages: 1, artboards: 1, thumb: null });

describe('relativeTime', () => {
  it('formats minutes, hours, yesterday and dates', () => {
    expect(relativeTime(ago(10000), now)).toBe('Now');
    expect(relativeTime(ago(2 * 60000), now)).toBe('2m ago');
    expect(relativeTime(ago(65 * 60000), now)).toBe('1h ago');
    expect(relativeTime(new Date(2026, 10, 13, 23, 0).toISOString(), now)).toBe('Yesterday');
    expect(relativeTime(new Date(2026, 10, 11, 23, 59).toISOString(), now)).toBe('3d ago');
    expect(relativeTime(new Date(2026, 10, 7, 12).toISOString(), now)).toBe('Nov 7');
    expect(relativeTime(new Date(2025, 0, 3).toISOString(), now)).toBe('Jan 3, 2025');
  });
});

describe('visibleFiles', () => {
  const files = [file('Bravo', ago(10e6)), file('alpha', ago(5e6), ago(1e3)), file('Charlie', ago(1e6)), file('Old', ago(1), null, true)];
  it('sorts Recents by max(openedAt, modifiedAt) and leaves archived out', () => {
    expect(visibleFiles(files, 'recents', '').map(f => f.name)).toEqual(['alpha', 'Charlie', 'Bravo']);
  });
  it('sorts All files by name and filters by query', () => {
    expect(visibleFiles(files, 'all', '').map(f => f.name)).toEqual(['alpha', 'Bravo', 'Charlie']);
    expect(visibleFiles(files, 'all', 'AR').map(f => f.name)).toEqual(['Charlie']);
    expect(visibleFiles(files, 'archive', '').map(f => f.name)).toEqual(['Old']);
    expect(visibleFiles(files, 'recents', 'zzz')).toEqual([]);
  });
  it('shows a linked Draft and Code as one item that sorts and searches by either side', () => {
    const draft = file('Layout', ago(100)), code: FileInfo = { ...file('App', ago(9e6)), kind: 'code', file: 'App.chort-code', draftFile: draft.file };
    const items = visibleFiles([...files, code, draft], 'recents', '');
    expect(items.map(f => f.name)).toEqual(['App', 'alpha', 'Charlie', 'Bravo']);
    expect(items[0].draft).toEqual(draft);
    expect(visibleFiles([...files, code, draft], 'all', 'layout').map(f => f.file)).toEqual([code.file]);
  });
});

describe('tabScrollMetrics', () => {
  it('reports no overflow when all tabs fit', () => {
    expect(tabScrollMetrics(0, 600, 500)).toEqual({ overflow: false, canLeft: false, canRight: false, thumbWidth: 0, thumbLeft: 0 });
  });
  it('reports edge availability and thumb geometry as the strip scrolls', () => {
    expect(tabScrollMetrics(0, 500, 1000)).toEqual({ overflow: true, canLeft: false, canRight: true, thumbWidth: 50, thumbLeft: 0 });
    expect(tabScrollMetrics(250, 500, 1000)).toEqual({ overflow: true, canLeft: true, canRight: true, thumbWidth: 50, thumbLeft: 25 });
    expect(tabScrollMetrics(500, 500, 1000)).toEqual({ overflow: true, canLeft: true, canRight: false, thumbWidth: 50, thumbLeft: 50 });
  });
});

describe('linked project tabs', () => {
  const draft = file('Layout', ago(0));
  const code: FileInfo = { ...file('App', ago(0)), kind: 'code', file: 'App.chort-code', draftFile: draft.file };
  const other = { ...code, file: 'Other.chort-code', draftFile: undefined };
  const tabs = [draft.file, other.file, code.file];

  it('preserves the first slot, the active editor and the separate standalone project', () => {
    const groups = projectTabs(tabs, code.file, [draft, code, other]);
    expect(groups.map(t => t.file)).toEqual([code.file, other.file]);
    expect(groups[0].members).toEqual([draft.file, code.file]);
    expect(projectTabs([code.file], null, [draft, code])[0].link).toEqual({ draft: draft.file, code: code.file });
  });

  it('never guesses a link from matching names, a missing source or competing projects', () => {
    for (const files of [[code, other], [{ ...draft, archived: true }, code, other], [draft, code, { ...other, draftFile: draft.file }]]) {
      expect(projectTabs(tabs, null, files).map(t => t.file)).toEqual(tabs);
    }
  });
});

describe('closeTabsPlan', () => {
  const tabs = ['a', 'b', 'c', 'd'];
  it('closes one tab and shifts active to neighbour when closing the active tab', () => {
    expect(closeTabsPlan(tabs, 'b', 'one', 'b')).toEqual({ tabs: ['a', 'c', 'd'], active: 'c', closed: ['b'] });
    expect(closeTabsPlan(tabs, 'd', 'one', 'd')).toEqual({ tabs: ['a', 'b', 'c'], active: 'c', closed: ['d'] });
    expect(closeTabsPlan(['a'], 'a', 'one', 'a')).toEqual({ tabs: [], active: null, closed: ['a'] });
    expect(closeTabsPlan(tabs, 'a', 'one', 'c')).toEqual({ tabs: ['a', 'b', 'd'], active: 'a', closed: ['c'] });
    expect(closeTabsPlan(tabs, 'a', 'one', 'missing')).toEqual({ tabs, active: 'a', closed: [] });
  });
  it('closes other tabs and keeps active on target or Home', () => {
    expect(closeTabsPlan(tabs, 'd', 'others', 'b')).toEqual({ tabs: ['b'], active: 'b', closed: ['a', 'c', 'd'] });
    expect(closeTabsPlan(tabs, null, 'others', 'b')).toEqual({ tabs: ['b'], active: null, closed: ['a', 'c', 'd'] });
    expect(closeTabsPlan(['b'], 'b', 'others', 'b')).toEqual({ tabs: ['b'], active: 'b', closed: [] });
  });
  it('closes tabs to the right and updates active only if closed', () => {
    expect(closeTabsPlan(tabs, 'a', 'right', 'b')).toEqual({ tabs: ['a', 'b'], active: 'a', closed: ['c', 'd'] });
    expect(closeTabsPlan(tabs, 'd', 'right', 'b')).toEqual({ tabs: ['a', 'b'], active: 'b', closed: ['c', 'd'] });
    expect(closeTabsPlan(tabs, null, 'right', 'b')).toEqual({ tabs: ['a', 'b'], active: null, closed: ['c', 'd'] });
    expect(closeTabsPlan(tabs, 'b', 'right', 'd')).toEqual({ tabs, active: 'b', closed: [] });
  });
  it('closes all tabs and clears active', () => {
    expect(closeTabsPlan(tabs, 'b', 'all')).toEqual({ tabs: [], active: null, closed: ['a', 'b', 'c', 'd'] });
    expect(closeTabsPlan([], null, 'all')).toEqual({ tabs: [], active: null, closed: [] });
  });
});

function stubDom() {
  if (typeof globalThis.document === 'undefined') {
    const el = () => ({ className: '', dataset: {} as Record<string, string>, style: { setProperty() {} }, append() {}, remove() {}, replaceChildren() {} });
    (globalThis as Record<string, unknown>).document = { createElement: el, head: { append() {} }, addEventListener() {}, removeEventListener() {} };
  }
  if (typeof globalThis.localStorage === 'undefined') {
    const mem = new Map<string, string>();
    (globalThis as Record<string, unknown>).localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    (globalThis as Record<string, unknown>).IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (typeof globalThis.ResizeObserver === 'undefined') {
    (globalThis as Record<string, unknown>).ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  }
  if (typeof globalThis.matchMedia === 'undefined') {
    (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  }
}

describe('General updates, Onboarding inline errors, agent status & Home folders', () => {
  const sampleInfo = {
    version: '0.1.2',
    system: { version: '0.1.2', commit: 'abc', os: 'darwin', arch: 'arm64' },
    browser: { found: true, name: 'Chrome' },
    workspace: { id: 'local' as const, name: 'chort', path: '/Users/dee/Documents/chort' },
    port: 4117,
    defaultPort: 4117,
    mcpUrl: 'http://127.0.0.1:4117/mcp',
    clients: [{ id: 'claude-code', name: 'Claude Code', command: 'claude mcp add chort', found: true }],
    apps: [],
  };

  it('restores and closes Code tabs without subscribing them to Classic documents', async () => {
    stubDom();
    const { client, closeTabs, getUi, setUi } = await import('../src/web/app/store.ts');
    const previous = getUi(), before = client.files, loaded = client.filesLoaded;
    const canvas = file('Canvas', ago(1000)), code = { ...canvas, name:'Code', file:'Code.chort-code', kind:'code' };
    const watch = vi.spyOn(client.socket,'watch').mockImplementation(()=>{});
    const close = vi.spyOn(client,'close').mockImplementation(()=>{});
    vi.stubGlobal('fetch',vi.fn().mockResolvedValue(Response.json([canvas,code])));
    try {
      setUi({tabs:[canvas.file,code.file],active:code.file});
      await client.refreshFiles();
      expect(getUi().active).toBe(code.file);
      expect(watch.mock.calls).toEqual([[canvas.file]]);
      closeTabs('all');
      expect(close.mock.calls).toEqual([[canvas.file]]);
    } finally {
      watch.mockRestore(); close.mockRestore(); vi.unstubAllGlobals();
      client.files=before; client.filesLoaded=loaded; setUi(previous);
    }
  });

  it('wires General Check for updates to window.chortDesktop and hides it outside desktop', async () => {
    stubDom();
    const { General, runUpdateCheck } = await import('../src/web/app/ui/settings/General.tsx');
    const prevWindow = globalThis.window;
    try {
      (globalThis as Record<string, unknown>).window = {};
      const webHtml = renderToStaticMarkup(createElement(General, { info: sampleInfo }));
      expect(webHtml).toContain('Updates come with the desktop app');
      expect(webHtml).not.toContain('Check for updates');

      const checkForUpdates = vi.fn().mockResolvedValue(undefined);
      (globalThis as Record<string, unknown>).window = { chortDesktop: { checkForUpdates, showNotes: vi.fn() } };
      const deskHtml = renderToStaticMarkup(createElement(General, { info: sampleInfo }));
      expect(deskHtml).toContain('What’s new');
      expect(deskHtml).not.toContain('Updates come with the desktop app');
      expect(deskHtml).toMatch(/<button(?![^>]*disabled)[^>]*><span>Check for updates<\/span><\/button>/);

      expect(await runUpdateCheck({ checkForUpdates })).toEqual({ state: 'idle', error: null });
      expect(checkForUpdates).toHaveBeenCalledTimes(1);
      expect(await runUpdateCheck({ checkForUpdates: vi.fn().mockRejectedValue(new Error('Offline')) })).toEqual({ state: 'error', error: 'Offline' });
    } finally {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
  });

  it('shows Onboarding connect errors on the row, as an alert icon and Retry, instead of global error state', async () => {
    stubDom();
    const store = await import('../src/web/app/store.ts');
    const { OnboardingRowView } = await import('../src/web/app/onboarding/Onboarding.tsx');
    store.client.error = '';
    const html = renderToStaticMarkup(createElement(OnboardingRowView, {
      row: sampleInfo.clients[0], seen: false, busy: false, ok: false, note: 'Claude Code CLI not found', onConnect: () => {},
    }));
    expect(html).toContain('aria-label="Claude Code CLI not found"');
    expect(html).toContain('<span>Retry</span>');
    expect(store.client.error).toBe('');
  });

  it('distinguishes active, recent, stale historical, and disconnected agents', async () => {
    stubDom();
    const { agentStatus } = await import('../src/web/app/ui/Agents.tsx');
    const agents = [
      { id: 'claude-code', name: 'Claude', firstSeen: ago(10 * 60_000), lastSeen: ago(2 * 60_000), turn: null },
      { id: 'codex', name: 'Codex', firstSeen: ago(5 * 86_400_000), lastSeen: ago(3 * 86_400_000), turn: null },
    ];
    expect(agentStatus('claude-code', agents, true, now)).toMatchObject({ kind: 'active', label: 'Active now' });
    expect(agentStatus('claude-code', agents, false, now)).toMatchObject({ kind: 'recent', label: 'Connected' });
    expect(agentStatus('codex', agents, false, now)).toMatchObject({ kind: 'stale', label: 'Last seen 3d ago' });
    expect(agentStatus('cursor', agents, false, now)).toMatchObject({ kind: 'none', label: 'Not connected' });
  });

  it('derives folders from file parent paths and exposes Export JSON in file menu', async () => {
    stubDom();
    const { emptyHome, foldersOf, menuItems } = await import('../src/web/app/home/Home.tsx');
    const items: FileInfo[] = [
      { ...file('One', ago(1000)), parent: 'Marketing/Q4' },
      { ...file('Two', ago(1000)), parent: 'Product' },
      { ...file('Old', ago(1000), null, true), parent: 'ArchivedFolder' },
    ];
    expect(foldersOf(items, ['Empty'])).toEqual(['Empty', 'Marketing', 'Marketing/Q4', 'Product']);
    const menu = menuItems(items[0], () => {});
    const exportItem = menu.find(item => item !== 'separator' && item.label === 'Export JSON');
    expect(exportItem && exportItem !== 'separator' && !('content' in exportItem) && !exportItem.disabled).toBe(true);
    const none = { query: '', folder: false, archive: false, agents: true };
    expect([{ query: 'x', folder: true }, { folder: true }, { archive: true, agents: false }, {}, { agents: false }].map(state => emptyHome({ ...none, ...state }).title))
      .toEqual(['No matches', 'Folder is empty', 'Archive is empty', 'No files yet', 'No agent connected']);
    const move = menuItems(items[0], () => {}, undefined, ['Marketing/Q4', 'Product']).find(item => item !== 'separator' && item.label === 'Move to folder');
    if (!move || move === 'separator' || 'content' in move) throw Error('Expected the folder submenu');
    expect(move.submenu?.flatMap(item => item === 'separator' || 'content' in item ? [] : [[item.label, item.checked]])).toEqual([['No folder', false], ['Marketing/Q4', true], ['Product', false]]);
    expect(menu.some(item => item !== 'separator' && item.label === 'Move to folder')).toBe(false);
    // The file menu offers the three named handoffs and carries the chosen one; nothing sends a whole page from here.
    const chosen: string[] = [];
    const code = menuItems(items[0], () => {}, (picked, intent) => chosen.push(`${picked.name}:${intent}`)).find(item => item !== 'separator' && item.label === 'Code');
    if (!code || code === 'separator' || 'content' in code) throw Error('Expected the Code submenu');
    expect(code.submenu?.map(item => item !== 'separator' && item.label)).toEqual(['Create from draft…', 'Comment on existing screen…', 'Open implementation']);
    for (const item of code.submenu ?? []) if (item !== 'separator' && !('content' in item)) item.onSelect?.();
    expect(chosen).toEqual(['One:implement', 'One:suggest', 'One:open']);
  });

  it('gates the one-time star prompt on onboarding + usage and exposes maker/GitHub links in About', async () => {
    stubDom();
    const { shouldShowStarPrompt } = await import('../src/web/app/home/Sidebar.tsx');
    const { About } = await import('../src/web/app/ui/settings/About.tsx');
    expect(shouldShowStarPrompt({ onboarded: false, starDismissed: false, portNoticeVisible: false, agentCount: 1, fileCount: 3 })).toBe(false);
    expect(shouldShowStarPrompt({ onboarded: true, starDismissed: true, portNoticeVisible: false, agentCount: 1, fileCount: 3 })).toBe(false);
    expect(shouldShowStarPrompt({ onboarded: true, starDismissed: false, portNoticeVisible: true, agentCount: 1, fileCount: 3 })).toBe(false);
    expect(shouldShowStarPrompt({ onboarded: true, starDismissed: false, portNoticeVisible: false, agentCount: 0, fileCount: 1 })).toBe(false);
    expect(shouldShowStarPrompt({ onboarded: true, starDismissed: false, portNoticeVisible: false, agentCount: 1, fileCount: 0 })).toBe(true);
    expect(shouldShowStarPrompt({ onboarded: true, starDismissed: false, portNoticeVisible: false, agentCount: 0, fileCount: 2 })).toBe(true);

    const html = renderToStaticMarkup(createElement(About, { version: '0.1.18' }));
    expect(html).toContain('https://github.com/deeflect/chort');
    expect(html).toContain('https://github.com/deeflect/chort/issues');
    expect(html).toContain('https://deeflect.com');
    expect(html).toContain('Made by Dee');
    expect(html).toContain('Team working sessions');
  });
});
