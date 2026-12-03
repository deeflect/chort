import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createServer } from 'vite';
import ts from 'typescript';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import { getJsx } from '../src/shared/jsx.ts';
import type { Doc, Node } from '../src/shared/types.ts';

const run = promisify(execFile);
const corpus = resolve('fixtures/corpus');
const all = (await readdir(corpus)).filter(name => name.endsWith('.html')).sort();
const chosen: string[] = [];
for (let i = 0; i < all.length && chosen.length < 50; i += Math.max(1, Math.floor(all.length / 100))) {
  const html = await readFile(join(corpus, all[i]), 'utf8');
  if (!/<x-(?:paper-)?clone\b/i.test(html)) chosen.push(all[i]);
}
if (chosen.length < 50) throw Error(`Need 50 corpus payloads; found ${chosen.length}`);
const temp = await mkdtemp(join(tmpdir(), 'chort-tailwind-'));
const vite = await createServer({ server: { host: '127.0.0.1', port: 0, hmr: false } });
await vite.listen();
const port = (vite.httpServer!.address() as { port: number }).port;
const browser = await launchBrowser();
const page = await browser.newPage();
const cases: { file: string; inline: string; tailwind: string; nodeCount: number }[] = [];
try {
  await gotoWorker(page, `http://127.0.0.1:${port}/worker.html`);
  await page.evaluate(() => import('/client/tailwind-test.ts'));
  await page.waitForFunction(() => !!(window as any).chortTailwindTest);
  for (const file of chosen) {
    const html = (await readFile(join(corpus, file), 'utf8')).replace(/paper-asset:[^"'\s)]+/g, 'assets/placeholder.png');
    const normalized = await page.evaluate(html => window.chortWorker.normalize(html, { parent: 'p', mode: 'insert-children' }), html);
    const nodes: Record<string, Node> = { a: { id: 'a', type: 'frame', name: 'Artboard', parent: 'p', order: '0', styles: [['width', '800px'], ['min-height', '600px']] } };
    const sanitized: Record<string, { text?: string; svg?: string }> = {};
    let id = 0;
    const add = (item: any, parent: string) => {
      const key = `n${++id}`;
      nodes[key] = { ...item, id: key, parent, order: String(id).padStart(6, '0') };
      delete (nodes[key] as any).children;
      if (item.text !== undefined || item.svg !== undefined) sanitized[key] = { text: item.text, svg: item.svg };
      for (const child of item.children ?? []) add(child, key);
    };
    for (const item of normalized.nodes) add(item, 'a');
    const doc = { schema: 2, nextId: id + 1, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, nodes, tokens: {}, tokenMeta: {}, comments: {} } as Doc;
    cases.push({ file, inline: getJsx(doc, 'a', sanitized), tailwind: getJsx(doc, 'a', sanitized, { format: 'tailwind' }), nodeCount: id + 1 });
  }
  const fixtureNodes: Record<string, Node> = {
    a: { id: 'a', type: 'frame', name: 'Cascade', parent: 'p', order: '0', styles: [['display', 'flex'], ['gap', '12px'], ['width', '320px'], ['color', 'green']] },
    b: { id: 'b', type: 'frame', name: 'Shorthand first', parent: 'a', order: 'a', styles: [['padding', '12px'], ['padding-left', '4px'], ['font-family', '"A_B", "Instrument Serif"'], ['color', 'var(--ink, #345)']] },
    c: { id: 'c', type: 'frame', name: 'Shorthand last', parent: 'a', order: 'b', styles: [['padding-left', '4px'], ['padding', '12px'], ['background-color', 'red!important']] },
    d: { id: 'd', type: 'text', name: 'Text', parent: 'a', order: 'c', styles: [['font-family', '"Instrument Serif"'], ['color', 'blue!important']], text: 'Hello' },
    e: { id: 'e', type: 'text', name: 'Underscore', parent: 'a', order: 'd', styles: [['font-family', 'A_B']], text: 'Under' },
    s: { id: 's', type: 'svg', name: 'Sized SVG', parent: 'a', order: 'e', styles: [['max-width', '50px'], ['opacity', '.5']], svg: '<svg width="100" height="20" viewBox="0 0 100 20"><rect width="100" height="20" fill="red"/></svg>' },
    g: { id: 'g', type: 'frame', name: 'Named grid lines', parent: 'a', order: 'f', styles: [['display', 'grid'], ['grid-template-columns', '[left] 1fr [right]']] },
    h: { id: 'h', type: 'frame', name: 'Cross shorthand', parent: 'a', order: 'g', styles: [['display', 'flex'], ['border-top-left-radius', '1px'], ['border-radius', '10px'], ['row-gap', '4px'], ['gap', '12px'], ['line-height', '14px'], ['font', 'italic 16px/20px Arial'], ['flex-direction', 'column'], ['flex-flow', 'row wrap']] },
    r: { id: 'r', type: 'frame', name: 'All initial', parent: 'a', order: 'h', styles: [['color', 'red'], ['all', 'initial']] },
  };
  const fixture = { schema: 2, nextId: 10, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, nodes: fixtureNodes, tokens: { '--ink': '#234' }, tokenMeta: {}, comments: {} } as Doc;
  cases.push({ file: 'cascade-fixture', inline: getJsx(fixture, 'a', { d: { text: 'Hello' }, e: { text: 'Under' }, s: { svg: fixtureNodes.s.svg } }), tailwind: getJsx(fixture, 'a', { d: { text: 'Hello' }, e: { text: 'Under' }, s: { svg: fixtureNodes.s.svg } }, { format: 'tailwind' }), nodeCount: 9 });
  if (!cases.at(-1)!.tailwind.includes('"all": "initial"')) throw Error('Authored all value was not preserved in inline fallback');
  const source = join(temp, 'samples.tsx');
  await writeFile(source, cases.map(item => item.tailwind).join('\n'));
  const cssInput = join(temp, 'input.css'), cssOutput = join(temp, 'output.css');
  await writeFile(cssInput, `@import "${resolve('node_modules/tailwindcss/index.css')}";\n@source "${source}";\n`);
  await run(resolve('node_modules/.bin/tailwindcss'), ['-i', cssInput, '-o', cssOutput, '--minify']);
  const css = await readFile(cssOutput, 'utf8');
  if (!css.includes('all:unset') || !css.includes('padding:12px')) throw Error('Tailwind did not compile generated classes');
  await page.addStyleTag({ content: css });
  const failures: { file: string; node: string; property: string; inline: string; tailwind: string }[] = [];
  let propertiesCompared = 0;
  for (const item of cases) {
    const compile = (jsx: string) => ts.transpileModule(`const output = (${jsx});`, { compilerOptions: { jsx: ts.JsxEmit.React, jsxFactory: 'React.createElement', target: ts.ScriptTarget.ES2020 } }).outputText;
    const inlineJs = compile(item.inline);
    const tailwindJs = compile(item.tailwind);
    const comparison = await page.evaluate(({ inlineJs, tailwindJs }) => {
      const { React, createRoot, flushSync } = (window as any).chortTailwindTest;
      const left = document.createElement('div'), right = document.createElement('div');
      document.body.append(left, right);
      const a = createRoot(left), b = createRoot(right);
      flushSync(() => { a.render(new Function('React', `${inlineJs}; return output`)(React)); b.render(new Function('React', `${tailwindJs}; return output`)(React)); });
      if (left.querySelector('#s')) {
        for (const root of [left, right]) {
          const wrapper = root.querySelector<HTMLElement>('#s')!, svg = wrapper.querySelector('svg')!;
          if (svg.getBoundingClientRect().width !== 50 || getComputedStyle(wrapper).opacity !== '0.5' || getComputedStyle(svg).opacity !== '1') throw Error('Exported SVG sizing or opacity differs from renderer');
        }
      }
      const result: { node: string; property: string; inline: string; tailwind: string }[] = [];
      let compared = 0;
      for (const el of left.querySelectorAll<HTMLElement>('[id]')) {
        const other = right.querySelector<HTMLElement>(`[id="${el.id}"]`);
        if (!other) { result.push({ node: el.id, property: 'missing', inline: 'present', tailwind: 'missing' }); continue; }
        const x = getComputedStyle(el), y = getComputedStyle(other);
        for (let i = 0; i < x.length; i++) {
          const property = x.item(i);
          compared++;
          if (x.getPropertyValue(property) !== y.getPropertyValue(property)) result.push({ node: el.id, property, inline: x.getPropertyValue(property), tailwind: y.getPropertyValue(property) });
        }
      }
      flushSync(() => { a.unmount(); b.unmount(); }); left.remove(); right.remove();
      return { result, compared };
    }, { inlineJs, tailwindJs });
    propertiesCompared += comparison.compared;
    failures.push(...comparison.result.map(diff => ({ file: item.file, ...diff })));
  }
  if (propertiesCompared < 1000) throw Error('Computed-style comparison inspected too few properties');
  const report = { corpus: chosen.length, fixtureNodes: 9, nodes: cases.reduce((count, item) => count + item.nodeCount, 0), propertiesCompared, failures: failures.length, first: failures.slice(0, 50) };
  console.log(JSON.stringify(report));
  if (failures.length) process.exitCode = 1;
} finally { await page.close(); await browser.close(); await vite.close(); await rm(temp, { recursive: true, force: true }); }
