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
  it('keeps no Draft Interact preview state (Canvas / Interact is Code only)', async () => {
    stubBrowserGlobals();
    const state = await import('../src/web/app/editor/state.ts');
    for (const name of ['getPreview', 'usePreview', 'startPreview', 'setPreviewWidth', 'stopPreview']) expect(state).not.toHaveProperty(name);
  });

  it('folds the brief and page notes under Brief & notes and shows a layer note inline', async () => {
    stubBrowserGlobals();
    const { BriefNotes, LayerNote } = await import('../src/web/app/editor/right/Notes.tsx');

    const doc: Doc = {
      schema: 2, nextId: 3, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      brief: 'Keep typography crisp and minimal.',
      pages: { p1: { id: 'p1', name: 'Home', order: 'a', background: '', note: 'Keep the game area at 16:9.' } },
      nodes: {
        b1: { id: 'b1', type: 'frame', name: 'Hero', parent: 'p1', order: 'a', styles: [] },
        t1: { id: 't1', type: 'text', name: 'Win', parent: 'b1', order: 'a', styles: [], note: 'Count up once, then hold.' },
      },
    };
    const folded = renderToStaticMarkup(createElement(BriefNotes, { file: 'brief-test.chort', doc, page: 'p1' }));
    expect(folded).toContain('Brief &amp; notes');
    expect(folded).toContain('aria-expanded="false"');
    expect(folded).toContain('>2<');
    expect(folded).not.toContain('Keep typography crisp and minimal.');
    const noted = renderToStaticMarkup(createElement(LayerNote, { doc, node: doc.nodes.t1 }));
    expect(noted).toContain('aria-label="Layer note"');
    expect(noted).toContain('Count up once, then hold.');
    const board = renderToStaticMarkup(createElement(LayerNote, { doc, node: doc.nodes.b1 }));
    expect(board).toContain('aria-label="Add board note"');
    expect(board).not.toContain('<textarea');
  });

  it('exposes starter template options and renders template & Paper import triggers in Home', async () => {
    stubBrowserGlobals();
    const { HomeActionsView } = await import('../src/web/app/home/Home.tsx');
    const { TEMPLATES, templateMenuItems } = await import('../src/web/app/NewFile.tsx');

    expect(TEMPLATES.map(t => t.value)).toEqual(['landing', 'dashboard', 'mobile']);
    expect(TEMPLATES.map(t => t.label)).toEqual(['Landing page', 'Dashboard', 'Mobile app']);

    const picked: string[] = [];
    const items = templateMenuItems(async template => { picked.push(template); });
    expect(items).toHaveLength(3);
    for (const item of items) {
      if (item !== 'separator' && !('content' in item)) item.onSelect?.();
    }
    expect(picked).toEqual(['landing', 'dashboard', 'mobile']);

    let imported = false;
    const withImport = templateMenuItems(async () => {}, () => { imported = true; });
    expect(withImport).toHaveLength(5);
    expect(withImport[3]).toBe('separator');
    const importItem = withImport[4];
    if (importItem === 'separator' || 'content' in importItem) throw new Error('expected an import row');
    expect(importItem.label).toBe('Import from Paper…');
    importItem.onSelect?.();
    expect(imported).toBe(true);

    const html = renderToStaticMarkup(createElement(HomeActionsView, {
      layout: 'grid', empty: false, menuOpen: false,
      onLayout: () => {}, onNewFile: () => {},
    }));
    expect(html).not.toContain('Import from Paper');
    expect(html.match(/<button/g)).toHaveLength(3); // Grid, List and one New file button
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('New file');
  });
});
