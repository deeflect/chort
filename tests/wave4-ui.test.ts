import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Doc } from '../src/shared/types.ts';

function stubBrowserGlobals() {
  if (typeof globalThis.window === 'undefined') {
    (globalThis as Record<string, unknown>).window = { addEventListener() {}, removeEventListener() {} };
  }
  if (typeof globalThis.document === 'undefined') {
    const el = () => ({ className: '', dataset: {} as Record<string, string>, style: { setProperty() {} }, append() {}, remove() {}, replaceChildren() {}, getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }) });
    (globalThis as Record<string, unknown>).document = { createElement: el, documentElement: { style: {} }, head: { append() {} }, addEventListener() {}, removeEventListener() {} };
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
  if (typeof globalThis.requestAnimationFrame === 'undefined') {
    (globalThis as Record<string, unknown>).requestAnimationFrame = () => 0;
    (globalThis as Record<string, unknown>).cancelAnimationFrame = () => {};
  }
}

describe('Wave 4C UI', () => {
  it('transitions interactive preview state across startPreview, setPreviewWidth, and stopPreview', async () => {
    stubBrowserGlobals();
    const state = await import('../src/web/app/editor/state.ts');
    state.stopPreview();
    expect(state.getPreview()).toBeNull();

    // No-op when not previewing.
    state.setPreviewWidth(375);
    expect(state.getPreview()).toBeNull();

    const v0 = state.getEditorVersion();
    state.startPreview('board-1');
    expect(state.getPreview()).toEqual({ boardId: 'board-1', width: null });
    expect(state.getEditorVersion()).toBeGreaterThan(v0);

    state.setPreviewWidth(375);
    expect(state.getPreview()).toEqual({ boardId: 'board-1', width: 375 });

    state.setPreviewWidth(1280);
    expect(state.getPreview()).toEqual({ boardId: 'board-1', width: 1280 });

    state.setPreviewWidth(null);
    expect(state.getPreview()).toEqual({ boardId: 'board-1', width: null });

    state.stopPreview();
    expect(state.getPreview()).toBeNull();
  });

  it('renders the Brief field in Notes even when the page has no node notes', async () => {
    stubBrowserGlobals();
    const { NotesView } = await import('../src/web/app/editor/right/Notes.tsx');

    const doc: Doc = {
      schema: 2, nextId: 2, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      brief: 'Keep typography crisp and minimal.',
      pages: { p1: { id: 'p1', name: 'Home', order: 'a', background: '' } },
      nodes: { b1: { id: 'b1', type: 'frame', name: 'Hero', parent: 'p1', order: 'a', styles: [] } },
    };
    const html = renderToStaticMarkup(createElement(NotesView, { file: 'brief-test.chort', doc, page: 'p1', selection: [] }));
    expect(html).toContain('Brief');
    expect(html).toContain('aria-label="Brief"');
    expect(html).toContain('Keep typography crisp and minimal.');
    expect(html).toContain('Goal, direction, tone');
    expect(html).toContain('No notes on this page');
  });

  it('exposes starter template options and renders template & Paper import triggers in Home', async () => {
    stubBrowserGlobals();
    const { HomeActionsView, TEMPLATES, templateMenuItems } = await import('../src/web/app/home/Home.tsx');

    expect(TEMPLATES.map(t => t.value)).toEqual(['blank', 'landing', 'dashboard', 'mobile']);
    expect(TEMPLATES.map(t => t.label)).toEqual(['Blank', 'Landing page', 'Dashboard', 'Mobile app']);

    const picked: string[] = [];
    const items = templateMenuItems(async template => { picked.push(template); });
    expect(items).toHaveLength(4);
    for (const item of items) {
      if (item !== 'separator' && !('content' in item)) item.onSelect?.();
    }
    expect(picked).toEqual(['blank', 'landing', 'dashboard', 'mobile']);

    let imported = false;
    const withImport = templateMenuItems(async () => {}, () => { imported = true; });
    expect(withImport).toHaveLength(6);
    expect(withImport[4]).toBe('separator');
    const importItem = withImport[5];
    if (importItem === 'separator' || 'content' in importItem) throw new Error('expected an import row');
    expect(importItem.label).toBe('Import from Paper…');
    importItem.onSelect?.();
    expect(imported).toBe(true);

    const html = renderToStaticMarkup(createElement(HomeActionsView, {
      layout: 'grid', empty: false, templateMenuOpen: false,
      onLayout: () => {}, onNewFile: () => {}, onTemplateMenu: () => {},
    }));
    expect(html).not.toContain('Import from Paper');
    expect(html).toContain('aria-label="New from template"');
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('New file');
  });
});
