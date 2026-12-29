import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import type { Doc } from '../src/shared/types.ts';
import { check, containsFixed, type FixedContainingStyle } from '../src/web/worker/check.ts';

const setDraft = vi.fn();
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: unknown) => [initial, setDraft],
  useRef: (current: unknown) => ({ current }),
}));
vi.mock('../src/web/app/store.ts', () => ({}));

if (typeof globalThis.window === 'undefined') {
  vi.stubGlobal('window', {});
}
const { ColorField, hasExplicitAlpha } = await import('../src/web/app/editor/right/styles/ColorField.tsx');

afterEach(() => {
  setDraft.mockClear();
});

describe('hasExplicitAlpha', () => {
  it('detects 4-digit and 8-digit hex (with or without #) and transparent, rejecting 3/6-digit hex and opaque names', () => {
    for (const css of ['#1234', '1234', '#F0AF', '#11223344', '11223344', '#ff00aaff', 'transparent', 'TRANSPARENT']) {
      expect(hasExplicitAlpha(css), css).toBe(true);
    }
    for (const css of ['', '   ', '#123', '123', '#112233', '112233', 'red', 'currentColor', 'inherit', 'P3 FF0000', 'p3 #ff0000']) {
      expect(hasExplicitAlpha(css), css).toBe(false);
    }
  });

  it('handles CSS comments safely without false positives from / or , inside comments or token-splitting comments', () => {
    expect(hasExplicitAlpha('/* leading */ #112233ff /* trailing */')).toBe(true);
    expect(hasExplicitAlpha('/**/ #f00f /**/')).toBe(true);
    expect(hasExplicitAlpha('/* note */ transparent')).toBe(true);
    expect(hasExplicitAlpha('/* c1 */ rgba(255, 0, 0, /* alpha */ 1) /* c2 */')).toBe(true);
    expect(hasExplicitAlpha('rgb(255 0 0 /* sep */ / /* full */ 100%)')).toBe(true);
    expect(hasExplicitAlpha('oklch(/* l */ 0.7 /* c */ 0.2 /* h */ 140 / /* a */ 1)')).toBe(true);

    expect(hasExplicitAlpha('/* 1 / 2 */ #112233')).toBe(false);
    expect(hasExplicitAlpha('rgb(255 /* 1 / 2 */ 0 0)')).toBe(false);
    expect(hasExplicitAlpha('rgb(255, /* a, b, c */ 0, 0)')).toBe(false);
    expect(hasExplicitAlpha('rgb(255, 0, 0 /* , 1 */)')).toBe(false);
    expect(hasExplicitAlpha('oklch(0.6 0.2 240 /* / 0.5 */)')).toBe(false);
    expect(hasExplicitAlpha('#123/* split */4')).toBe(false);
    expect(hasExplicitAlpha('#1122/* split */3344')).toBe(false);
    expect(hasExplicitAlpha('rgb/* split */(255 0 0 / 1)')).toBe(false);
    expect(hasExplicitAlpha('rgb(255 0 0 /* unclosed / 1)')).toBe(false);
  });

  it('detects modern / alpha and 4-arg comma rgba/hsla while rejecting 3-arg forms and malformed separators', () => {
    for (const css of [
      'rgb(255 0 0 / 1)',
      'rgb(255 0 0 / 0.5)',
      'rgb(255 0 0 / 100%)',
      'rgba(255, 0, 0, 1)',
      'rgb(255, 0, 0, 1)',
      'hsl(120 100% 50% / 1)',
      'hsla(120, 100%, 50%, 1)',
      'hsl(120, 100%, 50%, 100%)',
      'hwb(120 10% 20% / 1)',
      'lab(50% 40 59.5 / 1)',
      'lch(50% 70 40 / 1)',
      'oklab(0.6 0.1 0.1 / 1)',
      'oklch(0.6 0.2 240 / 1)',
      'OKLCH(70% 0.2 140 / 1)',
      'color(display-p3 1 0 0 / 1)',
      'color(srgb 1 0 0 / 0.8)',
    ]) {
      expect(hasExplicitAlpha(css), css).toBe(true);
    }
    for (const css of [
      'rgb(255, 0, 0)',
      'rgba(255, 0, 0)',
      'rgb(255 0 0)',
      'hsl(120, 100%, 50%)',
      'hsla(120, 100%, 50%)',
      'hsl(120 100% 50%)',
      'hwb(120 10% 20%)',
      'lab(50% 40 59.5)',
      'lch(50% 70 40)',
      'oklab(0.6 0.1 0.1)',
      'oklch(0.6 0.2 240)',
      'color(display-p3 1 0 0)',
      'rgb(255 0 0 /)',
      'rgb(255 0 0 /   )',
      'rgba(255, 0, 0, )',
      'rgb(255, 0, 0 / 1)',
      'rgb(255 0 0) / 0.5',
    ]) {
      expect(hasExplicitAlpha(css), css).toBe(false);
    }
  });

  it('ignores / and , inside nested var(), calc(), and color-mix() unless a top-level alpha separator is present', () => {
    expect(hasExplicitAlpha('var(--brand, rgb(255 0 0 / 0.5))')).toBe(false);
    expect(hasExplicitAlpha('var(--a, var(--b, oklch(0.6 0.2 240 / 0.5)))')).toBe(false);
    expect(hasExplicitAlpha('oklch(from var(--fg, oklch(0.6 0.2 240 / 0.5)) l c h)')).toBe(false);
    expect(hasExplicitAlpha('oklch(from var(--fg, var(--alt, oklch(0.6 0.2 240 / 0.5))) l c h)')).toBe(false);
    expect(hasExplicitAlpha('rgb(var(--r, calc(255 / 2)) var(--g, 0) var(--b, 0))')).toBe(false);
    expect(hasExplicitAlpha('rgb(var(--r, 255), var(--g, 0), var(--b, 0))')).toBe(false);
    expect(hasExplicitAlpha('rgb(calc(255 / 2) 0 0)')).toBe(false);
    expect(hasExplicitAlpha('hsl(calc(360deg / 3) 100% 50%)')).toBe(false);
    expect(hasExplicitAlpha('color-mix(in oklch, rgb(255 0 0 / 0.5) 40%, blue)')).toBe(false);
    expect(hasExplicitAlpha('color-mix(in srgb, var(--a, rgb(1 2 3 / 0.5)) 50%, blue)')).toBe(false);
    expect(hasExplicitAlpha('rgb(from color-mix(in oklch, rgb(255 0 0 / 0.5) 50%, blue) r g b)')).toBe(false);
    expect(hasExplicitAlpha('light-dark(rgb(255 0 0 / 0.5), rgb(0 0 0 / 0.5))')).toBe(false);

    expect(hasExplicitAlpha('oklch(from var(--fg, oklch(0.6 0.2 240 / 0.5)) l c h / 1)')).toBe(true);
    expect(hasExplicitAlpha('rgba(var(--r, 255), var(--g, 0), var(--b, 0), var(--a, 1))')).toBe(true);
    expect(hasExplicitAlpha('rgb(calc(255 / 2) 0 0 / calc(1 / 1))')).toBe(true);
    expect(hasExplicitAlpha('rgb(from color-mix(in oklch, red 50%, blue) r g b / 1)')).toBe(true);
  });
});

describe('ColorField explicit alpha and opacity round-trip', () => {
  type InputElement = { props: { value: string; onBlur: (e: { currentTarget: { value: string } }) => void } };
  function mountField(value: string) {
    const onCommit = vi.fn(), onBind = vi.fn();
    const tree = ColorField({ label: 'Fill', value, tokens: { '--color-brand': '#112233' }, onCommit, onBind });
    const children = (tree.props as { children: InputElement[] }).children;
    const nameInput = children[1];
    const alphaInput = children[2];
    return {
      onCommit,
      onBind,
      nameValue: nameInput.props.value,
      alphaValue: alphaInput.props.value,
      blurName: (text: string) => nameInput.props.onBlur({ currentTarget: { value: text } }),
      blurAlpha: (text: string) => alphaInput.props.onBlur({ currentTarget: { value: text } }),
    };
  }

  it('preserves existing opacity on opaque colour edits, round-trips opacity edits, and honours explicit alpha 1', () => {
    const origCss = (globalThis as { CSS?: unknown }).CSS;
    (globalThis as { CSS?: unknown }).CSS = { supports: (_prop: string, val: string) => /^(?:var|color-mix|light-dark)\(/.test(val) };
    try {
      // Hex opacity round-trip when no explicit alpha is typed
      const halfHex = mountField('#FF000080');
      expect(halfHex.nameValue).toBe('#FF0000');
      expect(halfHex.alphaValue).toBe('50%');
      halfHex.blurName('#00ff00');
      expect(halfHex.onCommit).toHaveBeenLastCalledWith('#00FF0080');

      const movedHex = mountField('#00FF0080');
      expect(movedHex.alphaValue).toBe('50%');
      movedHex.blurAlpha('25%');
      expect(movedHex.onCommit).toHaveBeenLastCalledWith('#00FF0040');

      const quarterHex = mountField('#00FF0040');
      expect(quarterHex.alphaValue).toBe('25%');
      quarterHex.blurAlpha('100%');
      expect(quarterHex.onCommit).toHaveBeenLastCalledWith('#00FF00');

      // Explicit alpha = 1 overrides prior < 1 opacity across hex, rgba, rgb(/), hsla, oklch, and P3
      for (const [typed, expected] of [
        ['#00ff00ff', '#00FF00'],
        ['#0f0f', '#00FF00'],
        ['rgba(0, 255, 0, 1)', 'rgb(0 255 0)'],
        ['rgb(0 255 0 / 100%)', 'rgb(0 255 0)'],
        ['hsla(120, 100%, 50%, 1)', 'hsl(120 100% 50%)'],
        ['oklch(0.7 0.2 140 / 1)', 'oklch(70% 0.2 140)'],
        ['color(display-p3 1 0 0 / 1)', 'color(display-p3 1 0 0)'],
      ] as const) {
        const field = mountField('#FF000080');
        field.blurName(typed);
        expect(field.onCommit, typed).toHaveBeenLastCalledWith(expected);
      }

      // OKLCH without explicit alpha keeps existing opacity; with / 1 resets to opaque
      const halfOklch = mountField('oklch(60% 0.1 240 / 0.5)');
      expect(halfOklch.alphaValue).toBe('50%');
      halfOklch.blurName('oklch(70% 0.1 240)');
      expect(halfOklch.onCommit).toHaveBeenLastCalledWith('oklch(70% 0.1 240 / 0.5)');
      halfOklch.blurName('oklch(70% 0.1 240 / 1)');
      expect(halfOklch.onCommit).toHaveBeenLastCalledWith('oklch(70% 0.1 240)');

      // var() with / fallback is kept verbatim without double-slashing or sRGB fallback rewrites
      const withVar = mountField('#FF000080');
      withVar.blurName('var(--missing, rgb(1 2 3 / 0.5))');
      expect(withVar.onCommit).toHaveBeenLastCalledWith('var(--missing, rgb(1 2 3 / 0.5))');

      const unmodelled = mountField('var(--missing, var(--alt, oklch(0.6 0.2 240 / 0.4)))');
      expect(unmodelled.nameValue).toBe('var(--missing, var(--alt, oklch(0.6 0.2 240 / 0.4)))');
      unmodelled.blurAlpha('40%');
      expect(unmodelled.onCommit).not.toHaveBeenCalled();
    } finally {
      (globalThis as { CSS?: unknown }).CSS = origCss;
    }
  });
});

describe('containsFixed', () => {
  it('returns false for empty/undefined style objects and browser initial values', () => {
    expect(containsFixed({})).toBe(false);
    expect(containsFixed({
      display: 'block',
      transform: 'none',
      translate: 'none',
      rotate: 'none',
      scale: 'none',
      perspective: 'none',
      filter: 'none',
      backdropFilter: 'none',
      contain: 'none',
      willChange: 'auto',
      transformStyle: 'flat',
      zoom: '1',
    })).toBe(false);
    expect(containsFixed({ zoom: '100%' })).toBe(false);
    expect(containsFixed({ zoom: 'normal' })).toBe(false);
    expect(containsFixed({ contain: 'size' })).toBe(false);
    expect(containsFixed({ contain: 'inline-size style' })).toBe(false);
    expect(containsFixed({ willChange: 'opacity, scroll-position, contents' })).toBe(false);
    expect(containsFixed({ willChange: 'transform-origin, text-transform' })).toBe(false);
  });

  it('detects transform, perspective, filter, backdrop-filter, contain, will-change, transform-style: preserve-3d, and non-unit zoom', () => {
    const cases: FixedContainingStyle[] = [
      { transform: 'translate3d(0, 0, 0)' },
      { translate: '0px 8px' },
      { rotate: '5deg' },
      { scale: '0.95' },
      { perspective: '600px' },
      { filter: 'blur(4px)' },
      { backdropFilter: 'blur(12px)' },
      { 'backdrop-filter': 'saturate(180%)' },
      { webkitBackdropFilter: 'blur(6px)' },
      { getPropertyValue: prop => prop === 'backdrop-filter' ? 'blur(10px)' : '' },
      { contain: 'paint' },
      { contain: 'layout' },
      { contain: 'strict' },
      { contain: 'content' },
      { contain: 'size paint' },
      { contain: 'inline-size layout' },
      { willChange: 'transform' },
      { willChange: 'perspective' },
      { willChange: 'filter' },
      { willChange: 'backdrop-filter' },
      { willChange: 'transform-style' },
      { willChange: 'opacity, transform-style' },
      { 'will-change': 'transform-style' },
      { transformStyle: 'preserve-3d' },
      { 'transform-style': 'preserve-3d' },
      { zoom: '2' },
      { zoom: '0.5' },
      { zoom: '150%' },
    ];
    for (const style of cases) {
      expect(containsFixed(style), JSON.stringify(style)).toBe(true);
    }
  });

  it('returns false when display is contents even if containing-block properties are set', () => {
    expect(containsFixed({
      display: 'contents',
      transform: 'translateX(10px)',
      perspective: '500px',
      filter: 'blur(4px)',
      backdropFilter: 'blur(8px)',
      contain: 'strict',
      willChange: 'transform, transform-style',
      transformStyle: 'preserve-3d',
      zoom: '2',
    })).toBe(false);
  });
});

describe('check() fixed-position overflow and containing blocks', () => {
  it('skips non-containing intermediate clips/scrollers for position:fixed and traps at containing-block ancestors', () => {
    const doc: Doc = emptyDoc();
    doc.nodes = {
      board: { id: 'board', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [] },
      plainClip: { id: 'plainClip', type: 'frame', name: 'PlainClip', parent: 'board', order: 'b', styles: [] },
      fixedInBoard: { id: 'fixedInBoard', type: 'frame', name: 'FixedInBoard', parent: 'plainClip', order: 'a', styles: [] },
      plainScroll: { id: 'plainScroll', type: 'frame', name: 'PlainScroll', parent: 'board', order: 'c', styles: [] },
      fixedEscapesBoard: { id: 'fixedEscapesBoard', type: 'frame', name: 'FixedEscapesBoard', parent: 'plainScroll', order: 'a', styles: [] },
      contentsTransform: { id: 'contentsTransform', type: 'frame', name: 'ContentsTransform', parent: 'board', order: 'd', styles: [] },
      fixedUnderContents: { id: 'fixedUnderContents', type: 'frame', name: 'FixedUnderContents', parent: 'contentsTransform', order: 'a', styles: [] },
      preserve3dClip: { id: 'preserve3dClip', type: 'frame', name: 'Preserve3dClip', parent: 'board', order: 'e', styles: [] },
      fixedTrapped3d: { id: 'fixedTrapped3d', type: 'frame', name: 'FixedTrapped3d', parent: 'preserve3dClip', order: 'a', styles: [] },
      zoomClip: { id: 'zoomClip', type: 'frame', name: 'ZoomClip', parent: 'board', order: 'f', styles: [] },
      fixedTrappedZoom: { id: 'fixedTrappedZoom', type: 'frame', name: 'FixedTrappedZoom', parent: 'zoomClip', order: 'a', styles: [] },
      willChangeScroll: { id: 'willChangeScroll', type: 'frame', name: 'WillChangeScroll', parent: 'board', order: 'g', styles: [] },
      fixedScrolledByCb: { id: 'fixedScrolledByCb', type: 'frame', name: 'FixedScrolledByCb', parent: 'willChangeScroll', order: 'a', styles: [] },
      fixedMediaEscapes: { id: 'fixedMediaEscapes', type: 'image', name: 'FixedMediaEscapes', parent: 'plainClip', order: 'b', src: 'assets/a.png', styles: [] },
      backdropClip: { id: 'backdropClip', type: 'frame', name: 'BackdropClip', parent: 'board', order: 'h', styles: [] },
      fixedMediaCropped: { id: 'fixedMediaCropped', type: 'image', name: 'FixedMediaCropped', parent: 'backdropClip', order: 'a', src: 'assets/b.png', styles: [] },
    };
    const boxes: Record<string, { x: number; y: number; width: number; height: number }> = {
      board: { x: 0, y: 0, width: 400, height: 300 },
      plainClip: { x: 10, y: 10, width: 80, height: 80 },
      fixedInBoard: { x: 200, y: 180, width: 60, height: 40 },
      plainScroll: { x: 10, y: 100, width: 80, height: 80 },
      fixedEscapesBoard: { x: 380, y: 20, width: 60, height: 40 },
      contentsTransform: { x: 0, y: 0, width: 0, height: 0 },
      fixedUnderContents: { x: 200, y: 100, width: 60, height: 40 },
      preserve3dClip: { x: 10, y: 200, width: 80, height: 80 },
      fixedTrapped3d: { x: 120, y: 210, width: 60, height: 40 },
      zoomClip: { x: 100, y: 200, width: 80, height: 80 },
      fixedTrappedZoom: { x: 220, y: 210, width: 60, height: 40 },
      willChangeScroll: { x: 200, y: 200, width: 80, height: 80 },
      fixedScrolledByCb: { x: 380, y: 210, width: 60, height: 40 },
      fixedMediaEscapes: { x: 380, y: 80, width: 60, height: 40 },
      backdropClip: { x: 300, y: 200, width: 80, height: 80 },
      fixedMediaCropped: { x: 380, y: 210, width: 60, height: 40 },
    };
    const stylesById: Record<string, Record<string, string | undefined>> = {
      board: { overflow: 'visible' },
      plainClip: { overflow: 'hidden' },
      fixedInBoard: { position: 'fixed' },
      plainScroll: { overflow: 'auto' },
      fixedEscapesBoard: { position: 'fixed' },
      contentsTransform: { display: 'contents', overflow: 'hidden', transform: 'translateX(10px)' },
      fixedUnderContents: { position: 'fixed' },
      preserve3dClip: { overflow: 'hidden', transformStyle: 'preserve-3d' },
      fixedTrapped3d: { position: 'fixed' },
      zoomClip: { overflow: 'hidden', zoom: '2' },
      fixedTrappedZoom: { position: 'fixed' },
      willChangeScroll: { overflow: 'auto', willChange: 'transform-style' },
      fixedScrolledByCb: { position: 'fixed' },
      fixedMediaEscapes: { position: 'fixed' },
      backdropClip: { overflow: 'hidden', backdropFilter: 'blur(8px)' },
      fixedMediaCropped: { position: 'fixed' },
    };
    const fakeRoot = { elementsFromPoint: () => [] };
    const elements = new Map(Object.entries(boxes).map(([id, b]) => [id, {
      id,
      scrollWidth: b.width,
      clientWidth: b.width,
      scrollHeight: b.height,
      clientHeight: b.height,
      parentElement: null,
      getBoundingClientRect: () => ({ ...b, left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height }),
      scrollIntoView: () => {},
      getRootNode: () => fakeRoot,
      querySelector: () => null,
    } as unknown as HTMLElement]));
    const g = globalThis as Record<string, unknown>;
    const origWindow = g.window, origDoc = g.document, origGcs = g.getComputedStyle, origShadow = g.ShadowRoot;
    g.window = { innerWidth: 800, innerHeight: 600, scrollTo: () => {} };
    g.document = fakeRoot;
    g.ShadowRoot = class FakeShadowRoot {};
    g.getComputedStyle = (el: { id?: string }) => ({
      ...stylesById[el.id ?? ''],
      getPropertyValue: () => '',
    });
    try {
      const report = check({ doc, element: (id: string) => elements.get(id) ?? null } as unknown as Parameters<typeof check>[0], 'board');
      const overflow = report.issues.filter(i => i.rule === 'overflow').map(i => `${i.nodeId}: ${i.message}`);
      expect(overflow).toEqual([
        'fixedEscapesBoard: FixedEscapesBoard leaves Board; resize or wrap it, or let Board grow',
        'fixedTrapped3d: FixedTrapped3d leaves Preserve3dClip; resize or wrap it, or let Preserve3dClip grow',
        'fixedTrappedZoom: FixedTrappedZoom leaves ZoomClip; resize or wrap it, or let ZoomClip grow',
        'fixedMediaEscapes: FixedMediaEscapes leaves Board; resize or wrap it, or let Board grow',
      ]);
    } finally {
      g.window = origWindow;
      g.document = origDoc;
      g.getComputedStyle = origGcs;
      g.ShadowRoot = origShadow;
    }
  });
});
