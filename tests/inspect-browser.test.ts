import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Node } from '../src/shared/types.ts';
import { align, controls, read, unclaimed, write } from '../src/web/inspect/model.ts';
import { readSize, writeSize } from '../src/web/inspect/size.ts';

let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } }); await vite.listen();
  browser = await launchBrowser(); page = await browser.newPage();
  await gotoWorker(page, `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
}, 30000);
afterAll(async () => { await page?.close(); await browser?.close(); await vite?.close(); });
const node = (type: Node['type'], styles: Node['styles'] = []): Node => ({ id: 'n', type, name: 'N', parent: 'p', order: 'a', styles });

describe('inspector controls in Chrome', () => {
  it('round trips every owned declaration and preserves raw CSS outside its control', async () => {
    const values: Record<string, string> = {
      x: '10px', y: '12px', width: '80px', height: '40px', clip: 'hidden', direction: 'column', gap: '8px', padding: '4px', justify: 'center', items: 'flex-end',
      fontFamily: 'Arial', fontWeight: '700', fontSize: '16px', lineHeight: '1.4', letterSpacing: '1px', textAlign: 'center', objectFit: 'cover',
      radius: '6px', opacity: '0.5', blend: 'multiply', fill: '#123456', svgFill: '#123456', color: '#123456', border: '1px solid #123456', stroke: '#123456', strokeWidth: '3px',
      wrap: 'wrap', rotate: '15deg', 'min-width': '40px', 'max-width': '200px', 'min-height': '20px', 'max-height': '300px', fontStyle: 'italic', textDecoration: 'underline line-through', textTransform: 'uppercase',
      right: '5px', bottom: '6px', translate: '-50% -50%', scale: '-1 1', rowGap: '4px', columnGap: '6px',
      features: '"tnum", "liga" 0', textWrap: 'balance', verticalAlign: 'center',
      textColor: '#123456', smoothing: 'antialiased', synthesis: 'none', overflowWrap: 'anywhere', wordBreak: 'break-all', whiteSpace: 'pre-wrap', numbers: 'tabular-nums', paintOrder: 'stroke fill',
      imageRendering: 'pixelated', alignSelf: 'center', zIndex: '2',
      display: 'inline-block', flexGrow: '2', flexShrink: '0', flexBasis: '120px', layoutGap: '8px', gridColumns: 'repeat(2, 1fr)', gridRows: '40px auto', alignContent: 'center', order: '2',
      aspectRatio: '16 / 9', transform: 'scale(2)', transformOrigin: 'left top', offset: '10px 4px', scaleAll: '2', zoom: '1.5', pointerEvents: 'none', boxSizing: 'border-box', clipPath: 'circle(40%)',
      gridAlign: 'center', gridJustify: 'center', gridRowGap: '4px', gridColumnGap: '6px', fontVariant: 'small-caps', fontVariantCaps: 'all-small-caps', fontVariantLigatures: 'none', featureList: '"ss01"',
      frameRendering: 'pixelated', svgColor: '#123456', fontStretch: 'condensed', textIndent: '12px', fontVariation: '"wght" 600', underlinePosition: 'under', writingMode: 'vertical-rl', textAlignLast: 'center', objectPosition: 'left top',
    };
    for (const control of controls.filter(control => control.id !== 'position')) {
      const type = control.types?.[0] ?? 'frame';
      const original = node(type, [['will-change', 'opacity']]);
      const args = write(control.id, values[control.id], [original]);
      const updated = node(type, original.styles.filter(([property]) => !args.remove!.includes(property)).concat(args.set!));
      expect(read(control.id, [updated]).value, control.id).toBe(values[control.id]);
      expect(unclaimed(updated), control.id).toContainEqual(['will-change', 'opacity']);
      const browserValue = await page.evaluate(({ property, value }) => {
        const element = document.createElement('div'); element.style.position = 'absolute'; element.style.setProperty(property, value); document.body.append(element);
        const result = { supports: CSS.supports(property, value), computed: getComputedStyle(element).getPropertyValue(property) }; element.remove(); return result;
      }, { property: control.property, value: values[control.id] });
      expect(browserValue.supports, control.id).toBe(true);
      expect(browserValue.computed, control.id).not.toBe('');
    }
  });

  it('applies fixed, fill, and hug on both axes for row, column, and plain parents', async () => {
    for (const axis of ['width', 'height'] as const) for (const direction of ['row', 'column', 'plain'] as const) for (const mode of ['fixed', 'fill', 'hug'] as const) {
      const parent = direction === 'plain' ? node('frame') : node('frame', [['display', 'flex'], ['flex-direction', direction]]);
      const child = node('frame', [[axis, '30px']]);
      const args = writeSize(child, parent, axis, mode, 60);
      const updated = node('frame', child.styles.filter(([property]) => !args.remove!.includes(property)).concat(args.set!));
      expect(readSize(updated, parent, axis), `${axis} ${direction} ${mode}`).toBe(mode);
      const pixels = await page.evaluate(({ parentStyles, childStyles, axis }) => {
        const parent = document.createElement('div'); parent.style.cssText = 'width:200px;height:120px;';
        for (const [property, value] of parentStyles) parent.style.setProperty(property, value);
        const child = document.createElement('div'); child.textContent = 'X';
        for (const [property, value] of childStyles) child.style.setProperty(property, value);
        parent.append(child); document.body.append(parent);
        const value = axis === 'width' ? child.getBoundingClientRect().width : child.getBoundingClientRect().height;
        parent.remove(); return value;
      }, { parentStyles: parent.styles, childStyles: updated.styles, axis });
      expect(pixels, `${axis} ${direction} ${mode}`).toBeGreaterThan(0);
      if (mode === 'fixed') expect(pixels, `${axis} ${direction} fixed`).toBeCloseTo(60, 0);
    }
  });

  it('places an absolute child on each of the six parent edges and centers', async () => {
    const boxes = await page.evaluate(() => {
      const parent = document.createElement('div'); parent.id = 'align-parent'; parent.style.cssText = 'position:relative;width:200px;height:120px';
      const child = document.createElement('div'); child.id = 'align-child'; child.style.cssText = 'position:absolute;left:20px;top:30px;width:20px;height:10px';
      parent.append(child); document.body.append(parent);
      const p = parent.getBoundingClientRect(), c = child.getBoundingClientRect();
      return { parent: { x: p.x, y: p.y, width: p.width, height: p.height }, child: { x: c.x, y: c.y, width: c.width, height: c.height } };
    });
    for (const direction of ['left', 'center', 'right', 'top', 'middle', 'bottom'] as const) {
      const args = align(direction, [{ id: 'n', type: 'frame', name: 'N', parent: 'p', order: 'a', styles: [['position', 'absolute']] }], { parentBox: boxes.parent, boxes: { n: boxes.child } });
      const position = await page.evaluate(({ update, direction }) => {
        const child = document.getElementById('align-child')!;
        for (const [property, value] of update.set!) (child as HTMLElement).style.setProperty(property, value);
        const box = child.getBoundingClientRect();
        return direction === 'left' || direction === 'center' || direction === 'right' ? box.x : box.y;
      }, { update: args.updates![0], direction });
      const expected = direction === 'left' ? boxes.parent.x : direction === 'center' ? boxes.parent.x + 90 : direction === 'right' ? boxes.parent.x + 180 : direction === 'top' ? boxes.parent.y : direction === 'middle' ? boxes.parent.y + 55 : boxes.parent.y + 110;
      expect(position, direction).toBeCloseTo(expected, 0);
    }
    await page.evaluate(() => document.getElementById('align-parent')?.remove());
  });
});
