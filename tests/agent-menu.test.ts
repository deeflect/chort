import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Doc, Turn } from '../src/shared/types.ts';

function stubBrowserGlobals() {
  const g = globalThis as Record<string, unknown>;
  const el = () => ({ className: '', dataset: {}, style: { setProperty() {} }, append() {}, remove() {}, replaceChildren() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) });
  g.window ??= { addEventListener() {}, removeEventListener() {} };
  g.document ??= { createElement: el, documentElement: { style: {} }, head: { append() {} }, addEventListener() {}, removeEventListener() {} };
  const mem = new Map<string, string>();
  g.localStorage ??= { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); } };
  g.IntersectionObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  g.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  g.matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  g.requestAnimationFrame ??= () => 0;
  g.cancelAnimationFrame ??= () => {};
}

const doc = {
  pages: { p: { id: 'p', name: 'Home', order: 'a', background: '' } },
  nodes: {
    board: { id: 'board', name: 'Hero board', parent: 'p' },
    title: { id: 'title', name: 'Title', parent: 'board' },
  },
} as unknown as Doc;

describe('agent menu', () => {
  it('copies a prompt naming the live file, page and the selected node\'s board', async () => {
    stubBrowserGlobals();
    const { boardPrompt, codePrompt } = await import('../src/web/app/ui/AgentMenu.tsx');
    expect(boardPrompt('Site.chort', doc, 'p', ['title'])).toBe('In chort, work on fileId "Site.chort", page "Home", board "Hero board" (nodeId "board"). Call get_basic_info with that fileId first.');
    expect(boardPrompt('Site.chort', doc, 'p', [])).not.toContain('board "');
    expect(codePrompt('App.chort-code', { id: 'b1', name: 'Pricing' })).toContain('fileId "App.chort-code", board "Pricing" (id "b1")');
  });

  it('shows real client status, settings, and Go to its work only for work in another file', async () => {
    stubBrowserGlobals();
    const { agentMenuItems } = await import('../src/web/app/ui/AgentMenu.tsx');
    const { client } = await import('../src/web/app/store.ts');
    const now = new Date().toISOString();
    const agents = [{ id: 'claude-code', name: 'Claude Code', lastSeen: now }] as never[];
    const copied: string[] = [];
    const build = (file: string) => agentMenuItems({ file, agents, live: () => false, prompt: () => 'P', copy: value => copied.push(value) });
    const labels = (file: string) => build(file).map(item => item === 'separator' ? '—' : item.label);

    expect(labels('a.chort')).toEqual(['Claude Code, connected', '—', 'Copy board prompt', 'Agent settings…']);
    const html = renderToStaticMarkup(createElement('div', null, ...build('a.chort').flatMap(item => item !== 'separator' && 'content' in item ? [item.content] : [])));
    expect(html).toContain('class="dot"');
    const offline = agentMenuItems({ file: 'a.chort', agents: [], live: () => false, prompt: () => '', copy() {} });
    expect(offline[0]).toMatchObject({ label: 'Agent, not connected' });

    client.agents = [{ id: 'claude-code', name: 'Claude Code', lastSeen: now, turn: { file: 'b.chort' } }] as never;
    expect(labels('a.chort')).toContain('Go to its work');
    expect(labels('b.chort')).not.toContain('Go to its work');
    client.agents = [];

    const copy = build('a.chort').find(item => item !== 'separator' && item.label === 'Copy board prompt');
    (copy as { onSelect: () => void }).onSelect();
    expect(copied).toEqual(['P']);
  });

  it('opens the menu from the idle footer and keeps jump and stop while a turn runs', async () => {
    stubBrowserGlobals();
    const { StatusView } = await import('../src/web/app/editor/LeftPanel.tsx');
    const idle = renderToStaticMarkup(createElement(StatusView, { file: 'a.chort', doc, turn: null, error: '', noAgent: false }));
    expect(idle).toContain('aria-haspopup="menu"');
    const running: Turn = { id: 't', file: 'a.chort', state: 'running', status: 'drawing', actor: { kind: 'agent', id: 'claude-code', name: 'Claude' },
      startedAt: new Date().toISOString(), artboards: ['board'], targets: ['title'], touched: {} };
    const busy = renderToStaticMarkup(createElement(StatusView, { file: 'a.chort', doc, turn: running, error: '', noAgent: false }));
    expect(busy).not.toContain('aria-haspopup');
    expect(busy).toContain('aria-label="Drawing: Title"');
    expect(busy).toContain('aria-label="Stop Claude"');
  });
});
