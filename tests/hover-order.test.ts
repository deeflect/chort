import { createRequire } from 'node:module';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile } from 'tailwindcss';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { getJsx } from '../src/shared/jsx.ts';

it('preserves ordered state declarations after Tailwind compiles the JSX utilities', async () => {
  const doc = emptyDoc();
  doc.nodes.n2 = { id: 'n2', parent: 'p1', order: 'a', type: 'frame', tag: 'button', name: 'Save', component: true,
    styles: [['width', '160px'], ['height', '48px']], states: {
      hover: [['transition', 'transform'], ['transition-duration', 'var(--speed)'], ['transition-timing-function', 'linear'],
        ['transition-delay', '30ms'], ['transform', 'scale(0.8)'], ['color', 'red;}body{color:blue']],
      disabled: [['transition-duration', '0s']],
    } };
  doc.nodes.n3 = { id: 'n3', parent: 'n2', order: 'a', type: 'frame', tag: 'span', name: 'Label', styles: [],
    states: { hover: [['padding', '2px'], ['padding-top', '6px'], ['opacity', '0.8']],
      disabled: [['padding-top', '8px'], ['padding', '4px']] } };
  const jsx = getJsx(doc, 'n2', {}, { format: 'tailwind', includeNodeIds: false, tokenMap: new Map([['--speed', '--duration']]) });
  expect(jsx).toContain('color is not exported');
  expect(jsx).not.toContain('body{');
  expect(jsx).toContain('group-hover/cn2:[opacity:0.8]!');
  const { outputText } = ts.transpileModule(`module.exports = (${jsx});`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const mod = { exports: {} as Parameters<typeof renderToStaticMarkup>[0] };
  new Function('require', 'module', 'exports', outputText)(createRequire(import.meta.url), mod, mod.exports);
  const html = renderToStaticMarkup(mod.exports);
  const classes = [...html.matchAll(/class="([^"]+)"/g)].flatMap(m => m[1].split(' '));
  const css = (await compile('@tailwind utilities;')).build(classes);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setContent(`<!doctype html><style>:root{--duration:300ms}${css}</style>${html}`);
    await page.hover('button');
    const timing = () => page.$eval('button', el => {
      const style = getComputedStyle(el);
      return [style.transitionProperty, style.transitionDuration, style.transitionTimingFunction, style.transitionDelay,
        getComputedStyle(el.querySelector('span')!).paddingTop];
    });
    expect(await timing()).toEqual(['transform', '0.3s', 'linear', '0.03s', '6px']);
    await page.$eval('button', el => el.setAttribute('aria-disabled', 'true'));
    expect(await timing()).toEqual(['transform', '0s', 'linear', '0.03s', '4px']);
  } finally { await browser.close(); }
});
