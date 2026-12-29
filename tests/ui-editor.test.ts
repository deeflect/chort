import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Doc, Node, Turn } from '../src/shared/types.ts';
import { stepIssue, type CheckRun } from '../src/web/app/editor/boardChecks.ts';
import { changedDots, childMap, childrenOf, createdRoots, dotRows, touchedWithin, footerState, pageColor, copyableStyles, DEFAULT_PREFS, dropTarget, filterShortcuts, fit, flattenLayers, groupPlan, hitPath, inLayerOrder, isLocked, landCamera, layerRange, nudgeStep, nudgeValue, opacityDigit, opacityKey, readPrefs, setDocRev, SHORTCUTS, pasteStylesUpdate, pasteTarget, replaceOps, resize, roundPlacement, shouldFollow, single, sizeStep, stepMarks, styleObject, textStyleOf, ungroupPlan, wheelZooms, zKey, zOrder, zoomAt } from '../src/web/app/editor/logic.ts';
import { placeNextBoard, tidyBoards } from '../src/shared/layout.ts';
import { penBack, penDown, penMove, penNode } from '../src/web/app/editor/pen.tsx';
import { holdStatus } from '../src/web/app/ui/glyph/hold.ts';

const node = (id: string, parent: string, order: string, type: Node['type'] = 'frame'): Node => ({ id, type, name: id, parent, order, styles: [] });
const doc = {
  schema: 1, nextId: 1, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
  pages: { p: { id: 'p', name: 'Page', order: 'a', background: '' } },
  nodes: Object.fromEntries([
    node('home', 'p', 'a'), node('nav', 'home', 'a'), node('hero', 'home', 'b'), node('title', 'hero', 'a', 'text'), node('footer', 'home', 'c'),
    node('mobile', 'p', 'b'),
  ].map(item => [item.id, item])),
} as Doc;

describe('live marks', () => {
  it('keeps created roots in source order and ignores descendants and missing nodes', () => {
    expect(createdRoots(doc, ['title', 'mobile', 'missing', 'home', 'hero'])).toEqual(['mobile', 'home']);
  });

  it('holds a target outline 600 ms, fades it 300 ms, and keeps it up across calls on the same node', () => {
    let step = stepMarks({}, ['a'], 0);
    expect(step).toEqual({ marks: { a: { since: 0, ended: null } }, leaving: [], wake: null });
    step = stepMarks(step.marks, [], 50); // a 50 ms call still shows until 600
    expect(step.leaving).toEqual([]);
    expect(step.wake).toBe(600);
    expect(stepMarks(step.marks, [], 600)).toMatchObject({ leaving: ['a'], wake: 900 });
    expect(stepMarks(step.marks, [], 900).marks).toEqual({});
    // Named again inside the hold: same mark, never leaving.
    expect(stepMarks(step.marks, ['a'], 400)).toEqual({ marks: { a: { since: 0, ended: null } }, leaving: [], wake: null });
    // A long call: the fade starts when it ends.
    const long = stepMarks(stepMarks({}, ['b'], 0).marks, [], 2000);
    expect(long).toMatchObject({ leaving: ['b'], wake: 2300 });
    // Board outlines: no hold, the fade starts at once.
    expect(stepMarks(stepMarks({}, ['c'], 0, 0).marks, [], 10, 0)).toMatchObject({ leaving: ['c'], wake: 310 });
  });

  it('holds a shown status a second, and Waiting until it has lasted 2 s', () => {
    let step = holdStatus<string>(null, 'drawing', 0);
    step = holdStatus(step.held, 'reading', 300);
    expect(step).toMatchObject({ held: { shown: 'drawing' }, wake: 1000 });
    expect(holdStatus(step.held, 'reading', 1000).held.shown).toBe('reading');
    step = holdStatus(step.held, 'waiting', 1500); // a burst: waiting between calls never shows
    expect(step).toMatchObject({ held: { shown: 'drawing' }, wake: 3500 });
    expect(holdStatus(step.held, 'drawing', 2700)).toMatchObject({ held: { shown: 'drawing' }, wake: null });
    expect(holdStatus(step.held, 'waiting', 3500).held.shown).toBe('waiting');
  });
});

describe('follow', () => {
  const cam = { x: 0, y: 0, zoom: 0.5 };
  const base = {
    label: 'Write html', board: { x: 0, y: 0, width: 1440, height: 3000 }, view: { x: 0, y: 0, width: 1600, height: 1600 },
    camera: cam, fitted: { ...cam }, touched: false, selected: false, editing: false, dragging: false, onPage: true,
  };
  it('re-fits when the board grows past the view and the camera is still the last automatic fit', () => {
    expect(shouldFollow(base)).toBe(true);
    expect(shouldFollow({ ...base, board: { x: 0, y: 0, width: 1440, height: 1200 } })).toBe(false); // still inside
  });
  it('never moves the camera the person has, or when they are busy', () => {
    expect(shouldFollow({ ...base, camera: { ...cam, x: 40 } })).toBe(false); // panned
    expect(shouldFollow({ ...base, camera: { ...cam, zoom: 0.6 } })).toBe(false); // zoomed
    expect(shouldFollow({ ...base, fitted: null })).toBe(false); // never auto-fitted
    expect(shouldFollow({ ...base, touched: true })).toBe(false);
    expect(shouldFollow({ ...base, selected: true })).toBe(false);
    expect(shouldFollow({ ...base, editing: true })).toBe(false);
    expect(shouldFollow({ ...base, dragging: true })).toBe(false);
    expect(shouldFollow({ ...base, onPage: false })).toBe(false);
    for (const label of ['Undo Write html', 'Redo Write html', 'Restored Landing']) expect(shouldFollow({ ...base, label })).toBe(false);
  });
});

describe('camera', () => {
  it('zooms at a point and keeps that canvas point under it', () => {
    const camera = { x: 100, y: 50, zoom: 0.5 };
    const point = { x: 300, y: 200 };
    const before = { x: (point.x - camera.x) / camera.zoom, y: (point.y - camera.y) / camera.zoom };
    const next = zoomAt(camera, point, 2);
    expect(next.zoom).toBe(2);
    expect((point.x - next.x) / next.zoom).toBeCloseTo(before.x);
    expect((point.y - next.y) / next.zoom).toBeCloseTo(before.y);
    expect(zoomAt(camera, point, 1000).zoom).toBe(64);
    expect(zoomAt(camera, point, 0.001).zoom).toBe(0.02);
  });

  it('fits bounds centred inside the insets, never above 100%', () => {
    const inset = { top: 96, right: 48, bottom: 72, left: 48 };
    const camera = fit({ x: 0, y: 0, width: 1280, height: 960 }, { width: 900, height: 720 }, inset);
    expect(camera.zoom).toBeCloseTo(552 / 960);
    expect(camera.y).toBeCloseTo(96);
    expect(camera.x + 1280 * camera.zoom / 2).toBeCloseTo(48 + 804 / 2);
    expect(fit({ x: 0, y: 0, width: 100, height: 100 }, { width: 900, height: 720 }, inset).zoom).toBe(1);
    // An empty fit-content board arrives 0 tall: fit its width, not 100 %.
    expect(fit({ x: 0, y: 0, width: 1440, height: 0 }, { width: 900, height: 720 }, inset).zoom).toBeLessThan(1);
  });

  it('lands ultra-tall single boards width-fitted and top-aligned, while keeping normal and multi-board pages centered', () => {
    const inset = { top: 72, right: 48, bottom: 72, left: 48 };
    const view = { width: 900, height: 720 };
    const tall = landCamera({ x: 0, y: 0, width: 1440, height: 4800 }, 1, view, inset);
    expect(tall.zoom).toBeCloseTo((900 - 96) / 1440);
    expect(tall.y).toBe(72);
    const mobile = landCamera({ x: 0, y: 0, width: 393, height: 852 }, 1, view, inset);
    expect(mobile).toEqual(fit({ x: 0, y: 0, width: 393, height: 852 }, view, inset));
    const multi = landCamera({ x: 0, y: 0, width: 1440, height: 4800 }, 2, view, inset);
    expect(multi).toEqual(fit({ x: 0, y: 0, width: 1440, height: 4800 }, view, inset));
  });
});

describe('board layout', () => {
  it('places next boards along the last visual row, ignoring stray upward boards and wrapping on row width or count', () => {
    expect(placeNextBoard([])).toEqual({ x: 0, y: 0 });
    expect(placeNextBoard([
      { x: 200, y: -500, width: 300, height: 120 },
      { x: 0, y: 0, width: 1280, height: 960 },
    ], { width: 1280, height: 960 })).toEqual({ x: 1380, y: 0 });
    const row = Array.from({ length: 5 }, (_, i) => ({ x: i * 500, y: 0, width: 400, height: 600 }));
    expect(placeNextBoard(row, { width: 400, height: 600 })).toEqual({ x: 0, y: 720 });
    expect(placeNextBoard([{ x: 0, y: 0, width: 4500, height: 600 }], { width: 800, height: 600 })).toEqual({ x: 0, y: 720 });
  });

  it('tidies stacked or scattered boards into non-overlapping rows', () => {
    const stacked = [
      { id: 'a', rect: { x: 0, y: 0, width: 1280, height: 960 } },
      { id: 'b', rect: { x: 0, y: 0, width: 1280, height: 960 } },
      { id: 'c', rect: { x: 0, y: 0, width: 1280, height: 960 } },
      { id: 'd', rect: { x: 0, y: 0, width: 1280, height: 960 } },
    ];
    expect(tidyBoards(stacked, { startY: 100 })).toEqual([
      { id: 'a', x: 0, y: 100 },
      { id: 'b', x: 1380, y: 100 },
      { id: 'c', x: 2760, y: 100 },
      { id: 'd', x: 0, y: 1180 },
    ]);
  });
});

describe('layers', () => {
  it('flattens expanded frames depth first in order', () => {
    const rows = flattenLayers(doc, 'p', new Set(['home', 'hero']));
    expect(rows.map(row => `${row.depth}:${row.node.id}`)).toEqual(['0:home', '1:nav', '1:hero', '2:title', '1:footer', '0:mobile']);
    expect(flattenLayers(doc, 'p', new Set()).map(row => row.node.id)).toEqual(['home', 'mobile']);
  });

  it('shares one child map between the rows and the dots, in childrenOf order', () => {
    // Inserted out of order so the map has to sort.
    const shuffled = { ...doc, nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()) } as Doc;
    const kids = childMap(shuffled);
    for (const parent of ['p', 'home', 'hero']) expect(kids.get(parent)!.map(item => item.id)).toEqual(childrenOf(shuffled, parent).map(item => item.id));
    const open = new Set(['home', 'hero']);
    expect(flattenLayers(shuffled, 'p', open, kids)).toEqual(flattenLayers(doc, 'p', open));
    expect(flattenLayers(shuffled, 'p', open, kids).map(row => `${row.depth}:${row.node.id}:${row.hasChildren}`))
      .toEqual(['0:home:true', '1:nav:false', '1:hero:true', '2:title:false', '1:footer:false', '0:mobile:false']);
    const touched: Turn['touched'] = { title: ['color'], nav: '*' };
    expect(dotRows(shuffled, 'p', touched, new Set(['home']), kids)).toEqual(dotRows(doc, 'p', touched, new Set(['home'])));
  });

  it('caches childMap and childrenOf per doc revision and invalidates on setDocRev', () => {
    const tracked = structuredClone(doc);
    setDocRev(tracked, 1);
    const first = childMap(tracked);
    expect(childMap(tracked)).toBe(first);
    const kids = childrenOf(tracked, 'home');
    expect(kids.map(item => item.id)).toEqual(['nav', 'hero', 'footer']);
    kids.pop(); // mutating the returned copy must not corrupt the cached index
    expect(childrenOf(tracked, 'home').map(item => item.id)).toEqual(['nav', 'hero', 'footer']);
    delete tracked.nodes.footer;
    expect(childrenOf(tracked, 'home').map(item => item.id)).toEqual(['nav', 'hero', 'footer']);
    setDocRev(tracked, 2);
    expect(childMap(tracked)).not.toBe(first);
    expect(childrenOf(tracked, 'home').map(item => item.id)).toEqual(['nav', 'hero']);
  });

  it('selects the visible rows between the anchor and the clicked row', () => {
    const rows = flattenLayers(doc, 'p', new Set(['home']));
    expect(layerRange(rows, 'nav', 'footer')).toEqual(['nav', 'hero', 'footer']);
    expect(layerRange(rows, 'mobile', 'hero')).toEqual(['hero', 'footer', 'mobile']);
    expect(layerRange(rows, 'title', 'hero')).toEqual(['hero']);
    expect(layerRange(rows, null, 'nav')).toEqual(['nav']);
    // A drag moves layers in list order, whatever order they were picked in.
    expect(inLayerOrder(doc, 'p', ['footer', 'title', 'nav'])).toEqual(['nav', 'title', 'footer']);
    expect(inLayerOrder(doc, 'p', ['mobile', 'missing', 'title', 'home'])).toEqual(['missing', 'home', 'title', 'mobile']);
  });

  it('computes drop targets and refuses drops into the dragged subtree', () => {
    const rows = flattenLayers(doc, 'p', new Set(['home', 'hero']));
    const at = (id: string) => rows.findIndex(row => row.node.id === id);
    expect(dropTarget(doc, rows, at('hero'), 0.1, ['footer'])).toMatchObject({ parent: 'home', before: 'hero', inside: false });
    expect(dropTarget(doc, rows, at('nav'), 0.5, ['footer'])).toMatchObject({ parent: 'nav', inside: true });
    expect(dropTarget(doc, rows, at('nav'), 0.9, ['footer'])).toMatchObject({ parent: 'home', before: 'hero' });
    expect(dropTarget(doc, rows, at('hero'), 0.9, ['footer'])).toMatchObject({ parent: 'hero', before: 'title' });
    expect(dropTarget(doc, rows, at('title'), 0.5, ['nav'])).toMatchObject({ parent: 'hero', before: undefined, inside: false });
    expect(dropTarget(doc, rows, at('title'), 0.1, ['hero'])).toBeNull();
    expect(dropTarget(doc, rows, at('hero'), 0.5, ['home'])).toBeNull();
  });
});

describe('resize', () => {
  const start = { x: 10, y: 20, width: 200, height: 100 };
  it('moves only the dragged edges', () => {
    expect(resize(start, 'se', 20, 10, false)).toEqual({ x: 10, y: 20, width: 220, height: 110 });
    expect(resize(start, 'nw', 20, 10, false)).toEqual({ x: 30, y: 30, width: 180, height: 90 });
    expect(resize(start, 'e', 50, 999, false)).toEqual({ x: 10, y: 20, width: 250, height: 100 });
  });
  it('keeps the ratio with shift', () => {
    expect(resize(start, 'se', 100, 0, true)).toEqual({ x: 10, y: 20, width: 300, height: 150 });
    expect(resize(start, 'nw', 0, -50, true)).toEqual({ x: -90, y: -30, width: 300, height: 150 });
    expect(resize(start, 'e', 100, 0, true)).toEqual({ x: 10, y: -5, width: 300, height: 150 });
  });
  it('never goes below 1px', () => {
    expect(resize(start, 'se', -500, -500, false)).toMatchObject({ width: 1, height: 1 });
    expect(resize(start, 'nw', 500, 500, true)).toMatchObject({ width: 1, height: 1 });
    expect(resize(start, 'w', 999, 0, false)).toEqual({ x: 209, y: 20, width: 1, height: 100 });
  });
});

describe('hit test and group', () => {
  it('skips locked and hidden nodes so the click falls through', () => {
    const locked = { ...doc, nodes: { ...doc.nodes, title: { ...doc.nodes.title, locked: true } } } as Doc;
    expect(hitPath(locked, ['title', 'hero', 'home'])).toEqual(['hero', 'home']);
    const hidden = { ...doc, nodes: { ...doc.nodes, hero: { ...doc.nodes.hero, styles: [['display', 'none']] as [string, string][] } } } as Doc;
    expect(hitPath(hidden, ['title', 'hero', 'home'])).toEqual(['home']);
    expect(hitPath(doc, ['title', 'hero', 'home'])).toEqual(['title', 'hero', 'home']);
  });

  it('rebases absolute children to the group box, or flows them in flex', () => {
    const items = [
      { id: 'a', rect: { x: 40, y: 10, width: 20, height: 20 }, absolute: true },
      { id: 'b', rect: { x: 10, y: 50, width: 20, height: 30 }, absolute: true },
    ];
    expect(groupPlan(items, false)).toEqual({
      ids: ['a', 'b'],
      styles: [['position', 'absolute'], ['left', '10px'], ['top', '10px'], ['width', '50px'], ['height', '70px']],
      updates: [{ id: 'a', set: [['left', '30px'], ['top', '0px']] }, { id: 'b', set: [['left', '0px'], ['top', '40px']] }],
    });
    const flex = groupPlan(items, true);
    expect(flex.ids).toEqual(['b', 'a']);
    expect(flex.styles).toContainEqual(['flex-direction', 'row']);
    expect(flex.updates).toEqual([{ id: 'a', remove: ['position', 'left', 'top'] }, { id: 'b', remove: ['position', 'left', 'top'] }]);
    expect(groupPlan([{ ...items[0], rect: { x: 0, y: 0, width: 50, height: 10 } }, { ...items[1], rect: { x: 10, y: 20, width: 50, height: 10 } }], true).styles).toContainEqual(['flex-direction', 'column']);
  });

  it('ungroupPlan adds the group offset back to absolute children', () => {
    const items = [{ id: 'a', rect: { x: 30, y: 0, width: 20, height: 20 }, absolute: true }, { id: 'b', rect: { x: 0, y: 40, width: 20, height: 20 }, absolute: false }];
    expect(ungroupPlan({ x: 10, y: 10 }, items)).toEqual({ ids: ['a', 'b'], updates: [{ id: 'a', set: [['left', '40px'], ['top', '10px']] }] });
  });
});

describe('keyboard rules', () => {
  const siblings = ['a', 'b', 'c', 'd'];
  it('zOrder moves the selected block one step or to an end, keeping its order', () => {
    expect(zOrder(siblings, ['b'], 'forward')).toEqual({ ids: ['b'], before: 'd' });
    expect(zOrder(siblings, ['c'], 'forward')).toEqual({ ids: ['c'] });
    expect(zOrder(siblings, ['c', 'b'], 'backward')).toEqual({ ids: ['b', 'c'], before: 'a' });
    expect(zOrder(siblings, ['a', 'c'], 'front')).toEqual({ ids: ['a', 'c'] });
    expect(zOrder(siblings, ['c'], 'back')).toEqual({ ids: ['c'], before: 'a' });
    expect(zOrder(siblings, ['d'], 'front')).toBeNull();
    expect(zOrder(siblings, ['a', 'b'], 'backward')).toBeNull();
  });
  it('z-order keys: ] front, [ back, ⌘] forward, ⌘[ backward', () => {
    expect([zKey(']', false), zKey('[', false), zKey(']', true), zKey('[', true), zKey('x', false)]).toEqual(['front', 'back', 'forward', 'backward', null]);
    expect(zOrder(siblings, ['b'], zKey(']', false)!)).toEqual({ ids: ['b'] });
    expect(zOrder(siblings, ['c'], zKey('[', false)!)).toEqual({ ids: ['c'], before: 'a' });
    expect(zOrder(siblings, ['b'], zKey(']', true)!)).toEqual({ ids: ['b'], before: 'd' });
    expect(zOrder(siblings, ['c'], zKey('[', true)!)).toEqual({ ids: ['c'], before: 'b' });
  });
  it('paste on top goes right after the last selected node; replace is one batch at each place', () => {
    expect(pasteTarget(doc, ['footer', 'nav'])).toEqual({ parent: 'home', before: 'hero' });
    expect(pasteTarget(doc, ['footer'])).toEqual({ parent: 'home', before: undefined });
    expect(pasteTarget(doc, ['home'])).toBeNull();
    expect(pasteTarget(doc, [])).toBeNull();
    const nodes = [{ type: 'frame' as const, name: 'X', styles: [] }];
    expect(replaceOps(doc, ['nav', 'home', 'title'], nodes)).toEqual([
      { name: 'insertNodes', args: { parent: 'home', nodes, before: 'nav' } },
      { name: 'insertNodes', args: { parent: 'hero', nodes, before: 'title' } },
      { name: 'removeNodes', args: { ids: ['nav', 'title'] } },
    ]);
    expect(replaceOps(doc, ['home'], nodes)).toBeNull();
    expect(replaceOps(doc, ['nav'], [])).toBeNull();
  });
  it('pasted placement is rounded to whole pixels', () => {
    expect(roundPlacement([['left', '10.6px'], ['top', '-3.4px'], ['width', '10.5px'], ['left', '50%']])).toEqual([['left', '11px'], ['top', '-3px'], ['width', '10.5px'], ['left', '50%']]);
  });
  it('styleObject is a camelCase style object with string values', () => {
    expect(styleObject([['background-color', '#FFF'], ['--brand', 'red'], ['font-size', '12px'], ['font-size', '14px'], ['-webkit-line-clamp', '2']]))
      .toBe('{\n  "backgroundColor": "#FFF",\n  "--brand": "red",\n  "fontSize": "14px",\n  "WebkitLineClamp": "2"\n}');
    expect(styleObject([])).toBe('{}');
  });
  it('textStyleOf keeps the last value of the six text properties', () => {
    expect(textStyleOf([['left', '1px'], ['color', 'red'], ['font-size', '12px'], ['color', 'blue'], ['font-weight', '600']])).toEqual([['font-size', '12px'], ['font-weight', '600'], ['color', 'blue']]);
  });
  it('opacity digits need the canvas to own the keyboard', () => {
    expect(opacityKey({ key: '5', shiftKey: false }, true)).toBe(true);
    expect(opacityKey({ key: '5', shiftKey: false }, false)).toBe(false); // a number field committed with Enter left focus on body
    expect(opacityKey({ key: '5', shiftKey: true }, true)).toBe(false);
    expect(opacityKey({ key: 'a', shiftKey: false }, true)).toBe(false);
  });
  it('opacityDigit reads one digit as tens and two quick digits as the exact value', () => {
    expect(opacityDigit('5', null, 0).percent).toBe(50);
    expect(opacityDigit('0', null, 0).percent).toBe(100);
    const first = opacityDigit('0', null, 1000);
    expect(opacityDigit('5', first.last, 1400)).toEqual({ percent: 5, last: null });
    expect(opacityDigit('0', opacityDigit('0', null, 0).last, 100).percent).toBe(0);
    expect(opacityDigit('5', first.last, 1600).percent).toBe(50);
  });
  it('copied styles leave out placement and size; paste replaces the rest', () => {
    const styles: [string, string][] = [['position', 'absolute'], ['left', '4px'], ['width', '10px'], ['min-width', '2px'], ['flex-grow', '1'], ['color', 'red'], ['opacity', '0.5']];
    expect(copyableStyles(styles)).toEqual([['color', 'red'], ['opacity', '0.5']]);
    expect(pasteStylesUpdate({ ...node('x', 'p', 'a'), styles: [['top', '1px'], ['gap', '4px']] }, [['color', 'red']])).toEqual({ id: 'x', remove: ['gap'], set: [['color', 'red']] });
  });
  it('sizeStep changes only px sizes and stops at 1px', () => {
    expect(sizeStep('10px', 1)).toBe('11px');
    expect(sizeStep('5px', -10)).toBe('1px');
    expect(sizeStep('50%', 1)).toBeNull();
    expect(sizeStep('', 1)).toBeNull();
  });
});

describe('view prefs', () => {
  it('reads stored prefs, falling back per field', () => {
    expect(readPrefs(null)).toEqual(DEFAULT_PREFS);
    expect(readPrefs({ pixelGrid: true, wheel: 'zoom', nudge: [2, 'x'], snap: 'no' })).toEqual({ ...DEFAULT_PREFS, pixelGrid: true, wheel: 'zoom', nudge: [2, 10] });
  });
  it('defaults the background and board colour, and migrates an old chort.view', () => {
    expect(DEFAULT_PREFS).toMatchObject({ background: 'dots', boardColor: '#ECECEC' });
    const old = { pixelGrid: true, snap: false, deep: true, wheel: 'zoom', nudge: [2, 20], comments: false, threads: DEFAULT_PREFS.threads };
    expect(readPrefs(old)).toEqual({ ...old, background: 'dots', boardColor: '#ECECEC', rulers: false, guides: true, layoutGrids: true });
    expect(readPrefs({ background: 'grid', boardColor: 'ff0000' })).toMatchObject({ background: 'grid', boardColor: '#FF0000' });
    expect(readPrefs({ background: 'stripes', boardColor: 'red' })).toMatchObject({ background: 'dots', boardColor: '#ECECEC' });
  });
  it('takes whole nudge values of at least 1', () => {
    expect(nudgeValue('5', 1)).toBe(5);
    expect(nudgeValue(' 12 ', 1)).toBe(12);
    for (const bad of ['0', '-3', '1.5', '', 'abc']) expect(nudgeValue(bad, 7)).toBe(7);
    expect(nudgeStep([2, 20], false)).toBe(2);
    expect(nudgeStep([2, 20], true)).toBe(20);
  });
  it('picks zoom or pan for the wheel', () => {
    const plain = { ctrlKey: false, metaKey: false }, ctrl = { ctrlKey: true, metaKey: false }, meta = { ctrlKey: false, metaKey: true };
    expect(wheelZooms('pan', plain, true)).toBe(false);
    expect(wheelZooms('pan', ctrl, true)).toBe(true);
    expect(wheelZooms('zoom', plain, true)).toBe(true);
    expect(wheelZooms('zoom', meta, true)).toBe(false);
    expect(wheelZooms('zoom', ctrl, false)).toBe(false);
  });
  it('resizes to 0.01px with snap off', () => {
    const start = { x: 0, y: 0, width: 100, height: 100 };
    expect(resize(start, 'se', 10.256, 3.333, false, false)).toEqual({ x: 0, y: 0, width: 110.26, height: 103.33 });
  });
});

describe('isLocked', () => {
  it('follows the lock up the tree', () => {
    const locked = { ...doc, nodes: { ...doc.nodes, hero: { ...doc.nodes.hero, locked: true } } };
    expect(isLocked(locked, 'title')).toBe(true);
    expect(isLocked(locked, 'nav')).toBe(false);
  });
});

describe('filterShortcuts', () => {
  it('keeps matching rows and drops empty groups', () => {
    expect(filterShortcuts(SHORTCUTS, '')).toEqual(SHORTCUTS);
    const zoom = filterShortcuts(SHORTCUTS, 'ZOOM');
    expect(zoom.map(group => group.group)).toEqual(['View']);
    expect(zoom[0].items.every(item => item.label.toLowerCase().includes('zoom'))).toBe(true);
    expect(filterShortcuts(SHORTCUTS, 'nothing like this')).toEqual([]);
  });
});

describe('pen tool', () => {
  const parent = () => 'board';
  it('adds corner and smooth points, constrains with shift, closes on the first point and finishes on the last', () => {
    let { pen } = penDown(null, { x: 0, y: 0 }, false, 1, parent);
    pen = { ...penMove(pen, { x: 0, y: 0.5 }, false, 1), dragging: null };
    expect(pen.path.points[0]).toEqual({ x: 0, y: 0 }); // inside the tolerance: a corner
    ({ pen } = penDown(pen, { x: 10, y: 1 }, true, 1, parent));
    expect(pen.path.points[1].y).toBeCloseTo(0);
    pen = { ...penMove(pen, { x: 15, y: 5 }, false, 1), dragging: null };
    const { x, in: into, out } = pen.path.points[1];
    expect([out, into!.x, into!.y]).toEqual([{ x: 15, y: 5 }, 2 * x - 15, -5]); // the in handle mirrors the drag
    expect(penDown(pen, { x: 10.5, y: 0 }, false, 1, parent).finish).toBe(true);
    const closed = penDown(pen, { x: 0.5, y: 0 }, false, 1, parent);
    expect([closed.finish, closed.pen.path.closed, closed.pen.parent]).toEqual([true, true, 'board']);
    expect(penBack(penBack(pen)!)).toBeNull();
  });
  it('becomes one svg node fitted to its stroke, wrapped in a frame on the page', () => {
    expect(penNode({ closed: false, points: [{ x: 5, y: 5 }] }, { x: 0, y: 0 }, false)).toBeNull();
    const node = penNode({ closed: false, points: [{ x: 15, y: 25 }, { x: 35, y: 25 }] }, { x: 10, y: 20 }, false)!;
    expect(node.svg).toBe('<svg viewBox="0 0 22 2" width="100%" height="100%" overflow="visible"><path d="M1 1L21 1"/></svg>');
    expect(node.styles).toEqual([['position', 'absolute'], ['left', '4px'], ['top', '4px'], ['width', '22px'], ['height', '2px'], ['fill', 'none'], ['stroke', '#000000'], ['stroke-width', '2px']]);
    const board = penNode({ closed: true, points: [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 10 }] }, { x: 0, y: 0 }, true)!;
    expect(board).toMatchObject({ type: 'frame', styles: [['left', '-1px'], ['top', '-1px'], ['width', '12px'], ['height', '12px'], ['background-color', 'transparent'], ['overflow', 'visible']] });
    expect(board.children![0].styles).toContainEqual(['fill', '#D9D9D9']);
  });
});

describe('live state', () => {
  const at = Date.parse('2026-11-14T10:00:00Z');
  const turn = (ended?: { at: string; by: 'done' | 'stopped' }) => ({ id: 't', state: ended ? 'idle' : 'running', status: 'waiting', actor: { kind: 'agent', id: 'a' }, artboards: ['b'], touched: { x: '*', y: ['color'] }, ended }) as never;
  const done = turn({ at: new Date(at).toISOString(), by: 'done' });

  it('keeps changed dots while running, drops cleared ones after the end, and all after 5 minutes', () => {
    expect(changedDots(turn(), new Set(['x']), at)).toEqual({ x: '*', y: ['color'] });
    expect(changedDots(done, new Set(['x']), at + 60_000)).toEqual({ y: ['color'] });
    expect(changedDots(done, new Set(), at + 5 * 60_000)).toEqual({});
    expect(changedDots(null, new Set(), at)).toEqual({});
  });

  describe('changed dot rows', () => {
    // Page p: board b holds frames f1..f5; f1 and f2 each hold two leaves. Board c holds frame g.
    const tree = {
      ...doc, nodes: Object.fromEntries([
        node('b', 'p', 'a'), node('f1', 'b', 'a'), node('f2', 'b', 'b'), node('f3', 'b', 'c'), node('f4', 'b', 'd'), node('f5', 'b', 'e'),
        node('l1', 'f1', 'a', 'text'), node('l2', 'f1', 'b', 'text'), node('l3', 'f2', 'a', 'text'), node('l4', 'f2', 'b', 'text'),
        node('c', 'p', 'b'), node('g', 'c', 'a'),
      ].map(item => [item.id, item])),
    } as Doc;
    const all = new Set(['b', 'f1', 'f2', 'c']);
    const t = (...ids: string[]) => Object.fromEntries(ids.map(id => [id, '*' as const]));
    const rows = (touched: ReturnType<typeof t>, open: Set<string> = all) => [...dotRows(tree, 'p', touched, open)].sort();

    it('shows only the highest touched layer of a branch', () => {
      expect(rows(t('f1', 'l1', 'l2'))).toEqual(['f1']);
    });
    it('rolls more than three dots in a board up to the board row', () => {
      expect(rows(t('f1', 'f2', 'f3', 'f4'))).toEqual(['b']);
      expect(rows(t('f1', 'f2', 'f3'))).toEqual(['f1', 'f2', 'f3']);
      expect(rows(t('f1', 'f2', 'f3', 'f4', 'g'))).toEqual(['b', 'g']);
    });
    it('carries a dot inside a collapsed row to that row, once', () => {
      expect(rows(t('l1'), new Set(['b', 'c']))).toEqual(['f1']);
      expect(rows(t('l1', 'l2'), new Set(['b', 'c']))).toEqual(['f1']);
      expect(rows(t('g'), new Set())).toEqual(['c']);
    });
    it('shows a touched board on the board row only', () => {
      expect(rows(t('b', 'f1', 'l1'))).toEqual(['b']);
    });
    it('applies highest-only, then the roll-up, then collapsed rows', () => {
      // Five leaves under two collapsed frames: five dots after step 1, so one on the board.
      expect(rows(t('l1', 'l2', 'l3', 'l4', 'f3'), new Set(['b']))).toEqual(['b']);
      // Three leaves under two collapsed frames stay three dots, carried by two rows.
      expect(rows(t('l1', 'l2', 'l3'), new Set(['b']))).toEqual(['f1', 'f2']);
    });
    it('clears a layer and every touched layer inside it on select', () => {
      expect(touchedWithin(tree, t('f1', 'l1', 'l3', 'g'), ['b']).sort()).toEqual(['f1', 'l1', 'l3']);
      expect(touchedWithin(tree, t('f1', 'l1', 'gone'), ['l1', 'gone']).sort()).toEqual(['gone', 'l1']);
    });
  });

  it('says the held status while running and shows the end for 5 s, never for an old turn', () => {
    const base = { turn: turn(), status: 'drawing' as const, noAgent: false, now: at };
    expect(footerState(base)).toEqual({ glyph: 'drawing', word: 'Drawing' });
    expect(footerState({ ...base, status: 'waiting' })).toEqual({ glyph: 'waiting', word: 'Thinking' });
    // Done's ended.at is the last call, ~30 s before idle: shown from when the end was seen.
    expect(footerState({ ...base, turn: done, now: at + 31_000, endSeenAt: at + 30_000 })).toEqual({ glyph: 'done', word: 'Done · 2 changed' });
    expect(footerState({ ...base, turn: done, now: at + 36_000, endSeenAt: at + 30_000 })).toEqual({ glyph: 'idle', word: 'Idle' });
    expect(footerState({ ...base, turn: done, now: at + 31_000 })).toEqual({ glyph: 'idle', word: 'Idle' });
    expect(footerState({ ...base, turn: turn({ at: new Date(at).toISOString(), by: 'stopped' }), now: at + 1000 })).toEqual({ glyph: 'stopped', word: 'Stopped' });
    expect(footerState({ ...base, turn: null, noAgent: true })).toEqual({ glyph: 'asleep', word: 'No agent' });
  });

  it('resolves a page background through the tokens', () => {
    expect(pageColor('var(--bg)', { '--bg': 'var(--white)', '--white': '#fff' })).toBe('#fff');
    expect(pageColor('var(--none, #111)', {})).toBe('#111');
    expect(pageColor('var(--none)', {})).toBe('');
  });
});

describe('single', () => {
  it('drops calls while one is pending and reports busy', async () => {
    let finish!: (ids: string[]) => void, calls = 0;
    const busy: boolean[] = [];
    const add = single(() => { calls++; return new Promise<string[]>(done => { finish = done; }); }, on => busy.push(on));
    const first = add();
    expect(await Promise.all([add(), add(), add(), add()])).toEqual([null, null, null, null]);
    finish(['a']);
    expect(await first).toEqual(['a']);
    expect(calls).toBe(1);
    expect(busy).toEqual([true, false]);
    const again = add(); finish(['b']);
    expect(await again).toEqual(['b']);
    expect(calls).toBe(2);
  });
  it('frees itself after a failure', async () => {
    let calls = 0;
    const fail = single(async () => { calls++; throw new Error('no'); });
    await expect(fail()).rejects.toThrow('no');
    await expect(fail()).rejects.toThrow('no');
    expect(calls).toBe(2);
  });
});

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

describe('editor state isolation and sidebar agent controls', () => {
  it('isolates setTextRange so caret movement never bumps main useEditor version', async () => {
    stubBrowserGlobals();
    const state = await import('../src/web/app/editor/state.ts');
    const before = state.getEditorVersion();
    state.setTextEdit({ id: 'title', start: 0, end: 5, html: 'Hello', after: () => {}, finish: () => {} });
    expect(state.getEditorVersion()).toBe(before);
    state.setTextRange(1, 3);
    expect(state.getEditorVersion()).toBe(before);
    expect(state.getTextEdit()).toMatchObject({ id: 'title', start: 1, end: 3 });
    state.setTextRange(3, 3);
    expect(state.getEditorVersion()).toBe(before);
    expect(state.getTextEdit()).toMatchObject({ start: 3, end: 3 });
    state.setTextEdit(null);
    expect(state.getEditorVersion()).toBe(before);
    expect(state.getTextEdit()).toBeNull();
  });

  it('resolves agent targets, hovers without bumping editor version, jumps across pages, and renders Status/FileChip controls', async () => {
    stubBrowserGlobals();
    const state = await import('../src/web/app/editor/state.ts');
    const store = await import('../src/web/app/store.ts');
    const { agentTargetInfo, FileChipView, StatusView } = await import('../src/web/app/editor/LeftPanel.tsx');
    const multiDoc: Doc = {
      ...doc,
      pages: {
        p: { id: 'p', name: 'Page 1', order: 'a', background: '' },
        p2: { id: 'p2', name: 'Page 2', order: 'b', background: '' },
      },
      nodes: { ...doc.nodes, p2board: node('p2board', 'p2', 'a') },
    };
    const runningTurn: Turn = {
      id: 't1', file: 'demo.chort', state: 'running', status: 'drawing', actor: { kind: 'agent', id: 'claude-code', name: 'Claude' },
      startedAt: new Date().toISOString(), artboards: ['home'], targets: ['hero'], touched: { hero: ['color'] },
    };
    expect(agentTargetInfo(multiDoc, runningTurn)).toEqual({ ids: ['hero', 'home'], jumpId: 'hero', label: 'hero' });
    expect(agentTargetInfo(multiDoc, { ...runningTurn, state: 'idle', targets: [], artboards: [], touched: { title: '*' } })).toEqual({ ids: ['title'], jumpId: 'title', label: 'title' });

    const beforeHover = state.getEditorVersion();
    state.setAgentHover(['hero', 'home']);
    expect(state.getAgentHover()).toEqual(['hero', 'home']);
    expect(state.getEditorVersion()).toBe(beforeHover);
    state.setAgentHover([]);

    const focusSpy = vi.spyOn(store.client.socket, 'focus').mockImplementation(() => {});
    const selectSpy = vi.spyOn(store.client.socket, 'select').mockImplementation(() => {});
    store.client.documents.set('demo.chort', { doc: multiDoc, rev: 1, turn: runningTurn, undo: false, redo: false });
    store.openTab('demo.chort');
    state.setPage('p');
    state.jumpToNode('p2board');
    expect(state.pageOf('demo.chort')).toBe('p2');
    expect(selectSpy).toHaveBeenLastCalledWith('demo.chort', ['p2board']);
    focusSpy.mockRestore();
    selectSpy.mockRestore();

    const statusHtml = renderToStaticMarkup(createElement(StatusView, { file: 'demo.chort', doc: multiDoc, turn: runningTurn, error: '', noAgent: false }));
    expect(statusHtml).toContain('Drawing · hero');
    expect(statusHtml).toContain('aria-label="Drawing: hero"');
    expect(statusHtml).toContain('aria-label="Stop Claude"');

    const chipHtml = renderToStaticMarkup(createElement(FileChipView, { file: 'demo.chort', doc: multiDoc, turn: runningTurn, onExpand: () => {} }));
    expect(chipHtml).toContain('aria-label="Jump to hero"');
    expect(chipHtml).toContain('aria-label="Stop Claude"');

    const { Layers } = await import('../src/web/app/editor/Layers.tsx');
    const layersHtml = renderToStaticMarkup(createElement(Layers, { doc: multiDoc, rev: 1, page: 'p', selection: [], turn: null }));
    expect(layersHtml).toContain('aria-expanded="false"');
    expect(layersHtml).not.toContain('>hero<');
  });

  it('drops what does not apply from the layer menu, with the submenus and separators it leaves empty', async () => {
    stubBrowserGlobals();
    const { applicable } = await import('../src/web/app/editor/NodeMenu.tsx');
    const off = { label: 'Off', disabled: true };
    expect(applicable(['separator', off, 'separator', { label: 'Copy' }, 'separator', off, 'separator', { label: 'Arrange', submenu: [off] },
      { label: 'Group', submenu: [off, 'separator', { label: 'Ungroup' }] }, 'separator', off]))
      .toEqual([{ label: 'Copy' }, 'separator', { label: 'Group', submenu: [{ label: 'Ungroup' }] }]);
  });

  it('lists the pages, then the linked Code flows and System, in the location menu, and shows the live pill only while an agent runs', async () => {
    stubBrowserGlobals();
    const { LiveStatusView } = await import('../src/web/app/editor/Review.tsx');
    const { projectLocationItems } = await import('../src/web/app/LocationPill.tsx');
    type Items = ReturnType<typeof projectLocationItems>;
    const labels = (items: Items) => items.map(item => item === 'separator' ? '—' : item.label);
    const checked = (items: Items) => items.flatMap(item => item !== 'separator' && 'checked' in item && item.checked ? [item.label] : []);
    expect(labels(projectLocationItems({ draftDoc: doc, activeDraftPage: 'p' }))).toEqual(['Pages', 'Page']);
    const twoPages = { ...doc, pages: { ...doc.pages, q: { id: 'q', name: 'Second', order: 'b', background: '' } } } as Doc;
    const picked: string[] = [];
    const items = projectLocationItems({ draftDoc: twoPages, activeDraftPage: 'p', onSelectDraftPage: id => picked.push(id) });
    expect(labels(items)).toEqual(['Pages', 'Page', 'Second']);
    expect(checked(items)).toEqual(['Page']);
    const second = items[2];
    if (second === 'separator' || 'content' in second) throw new Error('expected a page row');
    second.onSelect?.();
    expect(picked).toEqual(['q']);

    const flows: [string, number][] = [['Checkout', 3], ['Account', 1]];
    const code = projectLocationItems({ codeFlows: flows, activeCodeFlow: 'Account' });
    expect(labels(code)).toEqual(['Code', 'All flows', 'Checkout', 'Account', 'System']);
    expect(checked(code)).toEqual(['Account']);
    expect(checked(projectLocationItems({ codeFlows: flows, activeCodeFlow: 'system' }))).toEqual(['System']);
    expect(labels(projectLocationItems({ codeFlows: [['Checkout', 3]] }))).toEqual(['Code', 'Checkout', 'System']);

    const marked = (turn: Turn) => projectLocationItems({ draftDoc: twoPages, activeDraftPage: 'p', turn }).flatMap(item => item !== 'separator' && 'preview' in item && item.preview ? [item.label] : []);
    const onQ = { id: 't', file: 'f', actor: { kind: 'agent', id: 'a', name: 'Agent' }, startedAt: '', state: 'running', status: 'drawing', artboards: [], targets: ['q'], touched: {} } as Turn;
    expect(marked(onQ)).toEqual(['Second']);
    expect(marked({ ...onQ, state: 'idle' })).toEqual([]);

    const turn: Turn = {
      id: 't2', file: 'demo.chort', state: 'running', status: 'checking', actor: { kind: 'agent', id: 'claude-code', name: 'Claude' },
      startedAt: new Date(Date.now() - 8000).toISOString(), artboards: ['home'], targets: ['hero'], touched: {},
    };
    const live = renderToStaticMarkup(createElement(LiveStatusView, { file: 'demo.chort', doc, turn }));
    expect(live).toContain('Checking · hero');
    expect(live).toContain('aria-label="Checking: hero"');
    expect(live).toMatch(/live-timer">0:0[89]</);
    expect(live).toContain('aria-label="Stop Claude"');
    expect(renderToStaticMarkup(createElement(LiveStatusView, { file: 'demo.chort', doc, turn: null }))).toBe('');
    const ended: Turn = { ...turn, state: 'idle', ended: { at: new Date().toISOString(), by: 'done' } };
    expect(renderToStaticMarkup(createElement(LiveStatusView, { file: 'demo.chort', doc, turn: ended }))).toBe('');
  });
});

it('steps through check findings past layers that were deleted since', () => {
  const run = { issues: ['a', 'gone', 'c'].map(nodeId => ({ nodeId })), current: 0, last: 0 } as CheckRun, exists = (id: string) => id !== 'gone';
  expect(stepIssue(run, 1, exists)).toBe(2);
  expect(stepIssue({ ...run, current: 2 }, -1, exists)).toBe(0);
  expect(stepIssue({ ...run, current: 2 }, 1, exists)).toBe(0);
  expect(stepIssue(run, 1, () => false)).toBe(0);
});
