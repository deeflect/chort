import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Node, Style } from '../src/shared/types.ts';
import { addEffect, addFilter, effects, filterAmount, knownFilter, moveEffect, removeEffect, toggleEffect, writeEffect, type FilterValue } from '../src/web/inspect/effects.ts';
import { mask, toggleMask, writeMask } from '../src/web/inspect/mask.ts';
import { toggleDeclaration, unclaimed } from '../src/web/inspect/model.ts';

let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } }); await vite.listen();
  browser = await launchBrowser(); page = await browser.newPage();
  await gotoWorker(page, `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
}, 30000);
afterAll(async () => { await page?.close(); await browser?.close(); await vite?.close(); });
const node = (styles: Style[], off: Style[] = []): Node => ({ id: 'n', type: 'frame', name: 'N', parent: 'p', order: 'a', styles, off });
function apply(original: Node, args: ReturnType<typeof toggleEffect>): Node {
  const update = args.updates![0];
  return { ...original, styles: [...original.styles.filter(([property]) => !update.remove?.includes(property)), ...(update.set ?? [])], off: update.off ?? original.off };
}
async function computed(styles: Style[]): Promise<{ shadow: string; filter: string; backdrop: string; mask: string }> {
  return page.evaluate(entries => {
    const element = document.createElement('div');
    element.style.width = '100px'; element.style.height = '100px';
    for (const [property, value] of entries) element.style.setProperty(property, value);
    document.body.append(element);
    const css = getComputedStyle(element);
    const result = { shadow: css.boxShadow, filter: css.filter, backdrop: css.backdropFilter, mask: css.maskImage };
    element.remove(); return result;
  }, styles);
}

describe('Effects and Mask rows in Chrome', () => {
  it('edits one shadow without changing other effects, and restores it after eye off/on', async () => {
    const start = node([['box-shadow', '0px 4px 12px 0px #000000, inset 1px 2px 3px 0px red'], ['filter', 'blur(8px)'], ['backdrop-filter', 'blur(4px)']]);
    expect(effects(start).map(row => row.type === 'filter' ? row.group : row.type)).toEqual(['drop-shadow', 'inner-shadow', 'layer', 'backdrop']);
    const before = await computed(start.styles);
    const edited = apply(start, writeEffect(start, 'shadow:0', { x: '2px', y: '4px', blur: '12px', spread: '0px', color: '#000000' }));
    const after = await computed(edited.styles);
    expect(after.shadow).not.toBe(before.shadow);
    expect(after.filter).toBe(before.filter);
    expect(after.backdrop).toBe(before.backdrop);
    expect(edited.styles.find(([name]) => name === 'box-shadow')?.[1]).toContain('inset 1px 2px 3px 0px red');
    expect(() => writeEffect(start, 'shadow:0', { x: 'url(evil)', y: '4px', blur: '12px', spread: '0px', color: '#000000' })).toThrow();
    const hidden = apply(start, toggleEffect(start, 'shadow:0'));
    expect(effects(hidden).map(row => [row.type === 'filter' ? row.group : row.type, row.on])).toEqual([['layer', true], ['backdrop', true], ['inner-shadow', true], ['drop-shadow', false]]);
    const restored = apply(hidden, toggleEffect(hidden, effects(hidden).at(-1)!.key));
    expect((await computed(restored.styles)).shadow).toBe(before.shadow);
    const lastHidden = apply(start, toggleEffect(start, 'shadow:1'));
    const lastRestored = apply(lastHidden, toggleEffect(lastHidden, effects(lastHidden).at(-1)!.key));
    expect((await computed(lastRestored.styles)).shadow).toBe(before.shadow);
  });

  it('restores original shadow slots across reload, both toggle orders, duplicates, and removal', async () => {
    const original = node([['box-shadow', '1px 2px 3px red, 4px 5px 6px blue, 7px 8px 9px green']]);
    const expected = (await computed(original.styles)).shadow;
    for (const order of [[0, 1], [1, 0]]) {
      let current = original;
      for (const liveIndex of order) current = apply(current, toggleEffect(current, `shadow:${liveIndex}`));
      expect((current.off ?? []).map(([, , slot]) => slot).sort()).toEqual([0, order[0] === 0 ? 2 : 1]);
      current = JSON.parse(JSON.stringify(current)) as Node;
      for (const slot of [1, 0]) {
        const row = effects(current).find(item => !item.on && current.off?.[Number(item.key.split(':')[1])]?.[2] === slot);
        if (row) current = apply(current, toggleEffect(current, row.key));
      }
      for (const row of effects(current).filter(item => !item.on)) current = apply(current, toggleEffect(current, row.key));
      expect((await computed(current.styles)).shadow).toBe(expected);
    }
    const dup = node([['box-shadow', '1px 2px 3px red, 1px 2px 3px red, 7px 8px 9px green']]);
    const hiddenMiddle = apply(dup, toggleEffect(dup, 'shadow:1'));
    const hiddenBoth = apply(hiddenMiddle, toggleEffect(hiddenMiddle, 'shadow:0'));
    const reloaded = JSON.parse(JSON.stringify(hiddenBoth)) as Node;
    const first = apply(reloaded, toggleEffect(reloaded, 'off-shadow:1:0'));
    const second = apply(first, toggleEffect(first, 'off-shadow:0:0'));
    expect((await computed(second.styles)).shadow).toBe((await computed(dup.styles)).shadow);
    const texts = node([['text-shadow', '1px 1px 1px red, 2px 2px 2px green']]);
    const textsHidden = apply(texts, toggleEffect(texts, 'text:0'));
    expect(textsHidden.off).toHaveLength(1);
    const textRemoved = apply(textsHidden, removeEffect(textsHidden, 'off-text:0:1'));
    expect(textRemoved.off).toEqual([['text-shadow', '1px 1px 1px red']]);
    expect(apply(textRemoved, removeEffect(textRemoved, 'off-text:0:0')).off).toEqual([]);
    const removed = apply(hiddenBoth, removeEffect(hiddenBoth, 'shadow:0'));
    expect(removed.off?.map(([, , slot]) => slot).sort()).toEqual([0, 1]);
    const lastHidden = apply(original, toggleEffect(original, 'shadow:2'));
    const middleRemoved = apply(lastHidden, removeEffect(lastHidden, 'shadow:1'));
    expect(middleRemoved.off?.[0][2]).toBe(1);
    const afterReload = JSON.parse(JSON.stringify(middleRemoved)) as Node;
    const lastRestored = apply(afterReload, toggleEffect(afterReload, 'off-shadow:0:0'));
    expect((await computed(lastRestored.styles)).shadow).toBe((await computed([['box-shadow', '1px 2px 3px red, 7px 8px 9px green']])).shadow);
    const legacy = node([['box-shadow', '1px 2px 3px red']], [['box-shadow', '4px 5px 6px blue']]);
    expect(apply(legacy, toggleEffect(legacy, 'off-shadow:0:0')).styles).toEqual([['box-shadow', '1px 2px 3px red, 4px 5px 6px blue']]);
  });

  it('shows a filter that is not a function list as one text row and reads a token shadow colour', () => {
    const raw = node([['filter', 'var(--f)'], ['box-shadow', '1px 2px 3px var(--shadow)']]);
    expect(effects(raw).map(row => row.key)).toEqual(['raw:filter', 'shadow:0']);
    expect(effects(raw)[0].value).toEqual({ property: 'filter', css: 'var(--f)' });
    expect(writeEffect(raw, 'raw:filter', { property: 'filter', css: 'grayscale(1)' }).updates![0].set).toEqual([['filter', 'grayscale(1)']]);
    expect(unclaimed(raw)).toEqual([]);
    expect(() => addFilter(raw, 'layer', 'blur')).toThrow();
    const added = apply(node([]), addFilter(node([]), 'backdrop', 'blur'));
    expect(effects(added).map(row => row.key)).toEqual(['backdrop-filter:0']);
    const hidden = apply(added, toggleEffect(added, 'backdrop-filter:0'));
    expect(effects(hidden)).toEqual([{ key: 'off-backdrop-filter:0:0', type: 'filter', group: 'backdrop', value: { name: 'blur', arg: '4px' }, on: false }]);
    expect(apply(hidden, toggleEffect(hidden, 'off-backdrop-filter:0:0')).styles).toEqual(added.styles);
  });

  it('reads each filter function as a row in both groups and keeps unknown functions verbatim', async () => {
    for (const [property, group] of [['filter', 'layer'], ['backdrop-filter', 'backdrop']] as const) {
      const start = node([[property, 'brightness(1.2) url(#f) blur(2px) drop-shadow(0 0 2px rgb(0 0 0 / 50%)) hue-rotate(30deg)']]);
      const rows = effects(start);
      expect(rows.map(row => row.key)).toEqual([0, 1, 2, 3, 4].map(i => `${property}:${i}`));
      expect(rows.every(row => row.type === 'filter' && row.group === group)).toBe(true);
      expect(rows.map(row => (row.value as FilterValue).name)).toEqual(['brightness', 'url', 'blur', 'drop-shadow', 'hue-rotate']);
      expect(filterAmount(rows[0].value as FilterValue)).toBe(120);
      expect(knownFilter(rows[1].value as FilterValue)).toBe(false);
      const edited = apply(start, writeEffect(start, `${property}:2`, { name: 'blur', arg: '6px' }));
      expect(edited.styles).toEqual([[property, 'brightness(1.2) url(#f) blur(6px) drop-shadow(0 0 2px rgb(0 0 0 / 50%)) hue-rotate(30deg)']]);
      const hidden = apply(edited, toggleEffect(edited, `${property}:0`));
      expect(hidden.styles).toEqual([[property, 'url(#f) blur(6px) drop-shadow(0 0 2px rgb(0 0 0 / 50%)) hue-rotate(30deg)']]);
      const restored = apply(hidden, toggleEffect(hidden, effects(hidden).at(-1)!.key));
      expect(restored.styles).toEqual(edited.styles);
      const moved = apply(restored, moveEffect(restored, `${property}:4`, 0));
      expect(moved.styles[0][1].startsWith('hue-rotate(30deg) brightness(1.2) url(#f)')).toBe(true);
      const added = apply(moved, addFilter(moved, group, 'sepia'));
      expect(added.styles[0][1].endsWith(' sepia(100%)')).toBe(true);
      expect(unclaimed(added)).toEqual([]);
      const css = await computed(added.styles);
      expect(property === 'filter' ? css.filter : css.backdrop).toContain('sepia');
    }
    expect(() => writeEffect(node([['filter', 'blur(1px)']]), 'filter:0', { name: 'blur', arg: '1px); x: (' })).toThrow();
  });

  it('splits drop and inner shadows over one box-shadow, keeping the other kind in place', () => {
    const start = node([['box-shadow', '1px 1px 1px red, inset 2px 2px 2px blue, 3px 3px 3px green, inset 4px 4px 4px black']]);
    const drops = effects(start).filter(row => row.type === 'drop-shadow').map(row => row.key);
    expect(drops).toEqual(['shadow:0', 'shadow:2']);
    const moved = apply(start, moveEffect(start, 'shadow:2', 0));
    expect(moved.styles).toEqual([['box-shadow', '3px 3px 3px green, 1px 1px 1px red, inset 2px 2px 2px blue, inset 4px 4px 4px black']]);
    const added = apply(start, addEffect(start, 'inner-shadow'));
    expect(effects(added).filter(row => row.type === 'inner-shadow').length).toBe(3);
    expect(effects(added).filter(row => row.type === 'drop-shadow').map(row => row.value)).toEqual(effects(start).filter(row => row.type === 'drop-shadow').map(row => row.value));
  });

  it('restores only the selected layer from a loaded multi-layer hidden declaration', () => {
    const loaded = node([], [['box-shadow', '1px 2px 3px red, inset 4px 5px 6px blue']]);
    expect(effects(loaded).map(row => row.key)).toEqual(['off-shadow:0:0', 'off-shadow:0:1']);
    const restored = apply(loaded, toggleEffect(loaded, 'off-shadow:0:1'));
    expect(restored.styles).toEqual([['box-shadow', 'inset 4px 5px 6px blue']]);
    expect(restored.off).toEqual([['box-shadow', '1px 2px 3px red']]);
  });

  it('reads image and fade masks in both modes and restores computed mask after eye off/on', async () => {
    for (const mode of ['alpha', 'luminance'] as const) {
      for (const value of [{ source: 'image', src: 'assets/abc.png', mode }, { source: 'fade', direction: 90, from: 20, to: 80, mode }] as const) {
        const start = apply(node([]), writeMask(node([]), value));
        expect(mask(start)[0]?.value).toEqual(value);
        expect(unclaimed(start)).toEqual([]);
        const before = await computed(start.styles);
        const hidden = apply(start, toggleMask(start));
        expect(mask(hidden)[0]?.on).toBe(false);
        expect((await computed(hidden.styles)).mask).toBe('none');
        const restored = apply(hidden, toggleMask(hidden));
        expect((await computed(restored.styles)).mask).toBe(before.mask);
      }
    }
  });

  it('toggles Fill and Border declarations while preserving their values', () => {
    for (const property of ['background-color', 'border'] as const) {
      const start = node([[property, property === 'border' ? '1px solid red' : 'red']]);
      const hidden = apply(start, toggleDeclaration(start, property));
      expect(hidden.styles).toEqual([]);
      expect(hidden.off).toEqual(start.styles);
      const restored = apply(hidden, toggleDeclaration(hidden, property));
      expect(restored.styles).toEqual(start.styles);
      expect(restored.off).toEqual([]);
    }
  });

  it('reads a lone mask gradient it cannot draw as an editable gradient row', () => {
    const raw = node([['mask-image', 'radial-gradient(black, transparent)'], ['mask-mode', 'alpha']]);
    expect(mask(raw)).toEqual([{ key: 'mask', on: true, type: 'gradient', value: { source: 'gradient', css: 'radial-gradient(black, transparent)', mode: 'alpha' } }]);
    expect(unclaimed(raw)).toEqual([]);
  });
});
