import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { readFile } from 'node:fs/promises';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { write } from '../src/web/inspect/model.ts';
import { toHtml } from '../src/web/inspect/richtext.ts';
import { getJsx } from '../src/shared/jsx.ts';

let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  browser = await launchBrowser();
  page = await browser.newPage();
  await gotoWorker(page, `http://127.0.0.1:${vite.httpServer!.address() && (vite.httpServer!.address() as { port: number }).port}/worker.html`);
  await page.waitForFunction(() => !!window.chortWorker);
}, 30000);
afterAll(async () => { await page?.close(); await browser?.close(); await vite?.close(); });

describe('browser worker', () => {
  it('roundtrips input attributes and image alt through the canvas and JSX', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const nodes = window.chortWorker.normalize('<input type="email" placeholder="Your email" style="border:1px solid red"><img src="assets/a.png" alt="A red kite">', { parent: 'a', mode: 'insert-children' }).nodes;
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [] },
        b: { ...nodes[0], id: 'b', parent: 'a', order: 'a' },
        c: { ...nodes[1], id: 'c', parent: 'a', order: 'b' },
      } };
      renderer.mount(doc as any);
      const canvas = { input: renderer.element('b')?.outerHTML, alt: (renderer.element('c') as HTMLImageElement)?.alt };
      renderer.apply([{ op: 'replace', path: ['nodes', 'b'], value: { id: 'b', type: 'text', tag: 'div', name: 'Text', text: 'Done', parent: 'a', order: 'a', styles: [] } }]);
      const replaced = renderer.element('b')?.tagName;
      renderer.clear(); container.remove();
      return { nodes, canvas, replaced };
    });
    expect(result.nodes[0]).toMatchObject({ tag: 'input', inputType: 'email', placeholder: 'Your email' });
    expect(result.nodes[1]).toMatchObject({ type: 'image', alt: 'A red kite' });
    expect(result.canvas.input).toContain('placeholder="Your email"');
    expect(result.canvas.alt).toBe('A red kite');
    expect(result.replaced).toBe('DIV');
    const doc = { pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, nodes: { a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [] }, b: { ...result.nodes[0], id: 'b', parent: 'a', order: 'a' }, c: { ...result.nodes[1], id: 'c', parent: 'a', order: 'b' }, d: { id: 'd', type: 'frame', tag: 'hr', name: 'Rule', parent: 'a', order: 'c', styles: [] } }, tokens: {}, tokenMeta: {}, comments: {}, dividers: {}, schema: 2, nextId: 5 } as any;
    const jsx = getJsx(doc, 'a', {});
    expect(jsx).toContain('type={"email"} placeholder={"Your email"} />');
    expect(jsx).toContain('alt={"A red kite"} />');
    expect(jsx).toMatch(/<hr[^>]*\/>/);
  });
  it('keeps app custom properties out of document token fallbacks', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const before = document.body.style.cssText;
      document.body.style.setProperty('--board-fill', 'red');
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 2, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [['width', '20px'], ['height', '20px'], ['background', 'var(--board-fill, blue)']] },
      } };
      const color = () => getComputedStyle(renderer.element('a')!).backgroundColor;
      try {
        return [false, true].map(editor => {
          renderer.mount(doc as any, { editor });
          const fallback = color();
          renderer.apply([{ op: 'add', path: ['tokens', '--board-fill'], value: 'green' }]);
          const token = color();
          renderer.apply([{ op: 'remove', path: ['tokens', '--board-fill'] }]);
          return { fallback, token, restored: color() };
        });
      } finally { renderer.clear(); container.remove(); document.body.style.cssText = before; }
    });
    expect(result).toEqual(Array(2).fill({ fallback: 'rgb(0, 0, 255)', token: 'rgb(0, 128, 0)', restored: 'rgb(0, 0, 255)' }));
  });

  it('renders the same board pixels under editor typography and worker defaults', async () => {
    const setup = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div');
      container.style.cssText = 'position:fixed;left:0;top:0;z-index:9999';
      document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: { '--board-fill': '#f0f0f0' }, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [['width', '320px'], ['height', 'fit-content'], ['background', 'var(--board-fill)']] },
        b: { id: 'b', type: 'frame', name: 'Card', parent: 'a', order: 'a', styles: [['padding', '20px'], ['width', '320px']] },
        c: { id: 'c', type: 'text', name: 'Text', parent: 'b', order: 'a', text: 'A long line of text that wraps across the card twice and changes its total height.', styles: [['font-family', 'Arial'], ['font-size', '16px']] },
      } };
      renderer.mount(doc as any);
      const board = () => renderer.element('a')!;
      const metrics = () => ({ height: board().offsetHeight, lineHeight: getComputedStyle(renderer.element('c')!).lineHeight, background: getComputedStyle(board()).backgroundColor });
      return { initial: metrics(), doc, css: document.body.style.cssText };
    });
    const before = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: setup.initial.height } });
    const after = await page.evaluate(async ({ doc }) => {
      const container = document.body.lastElementChild as HTMLElement;
      document.body.style.cssText = 'font:13px/20px Inter, sans-serif;color:white;text-align:center;letter-spacing:2px;font-synthesis:none;-webkit-font-smoothing:antialiased';
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const renderer = new Renderer(container);
      renderer.mount(doc as any);
      const board = renderer.element('a')!;
      return { height: board.offsetHeight, lineHeight: getComputedStyle(renderer.element('c')!).lineHeight, background: getComputedStyle(board).backgroundColor };
    }, setup);
    const changed = await page.screenshot({ clip: { x: 0, y: 0, width: 320, height: setup.initial.height } });
    await page.evaluate(css => { document.body.style.cssText = css; document.body.lastElementChild?.remove(); }, setup.css);
    expect(after).toEqual(setup.initial);
    expect(changed).toEqual(before);
  });

  it('applies existing tokens to a newly added artboard', async () => {
    const color = await page.evaluate(() => {
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: { '--color-brand': '#ff0000' }, tokenMeta: {}, comments: {}, nodes: {} } as any);
      window.chortWorker.apply([{ op: 'add', path: ['nodes', 'a'], value: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '20px'], ['height', '20px'], ['background-color', 'var(--color-brand)']] } }]);
      const board = document.querySelector<HTMLElement>('[data-artboard-id="a"]')!;
      return getComputedStyle(board.shadowRoot!.querySelector('[data-node-id="a"]')!).backgroundColor;
    });
    expect(color).toBe('rgb(255, 0, 0)');
  });

  it('blockifies SVGs in flex and grid while keeping inline baselines elsewhere', async () => {
    const displays = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const svg = '<svg width="20" height="20" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/></svg>';
      const doc = { schema: 2, nextId: 8, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [] },
        f: { id: 'f', type: 'frame', name: 'Flex', parent: 'a', order: 'a', styles: [['display', 'flex']] },
        g: { id: 'g', type: 'frame', name: 'Grid', parent: 'a', order: 'b', styles: [['display', 'grid']] },
        b: { id: 'b', type: 'frame', name: 'Block', parent: 'a', order: 'c', styles: [] },
        s1: { id: 's1', type: 'svg', name: 'Flex icon', parent: 'f', order: 'a', styles: [], svg },
        s2: { id: 's2', type: 'svg', name: 'Grid icon', parent: 'g', order: 'a', styles: [], svg },
        s3: { id: 's3', type: 'svg', name: 'Inline icon', parent: 'b', order: 'a', styles: [], svg },
        s4: { id: 's4', type: 'svg', name: 'Authored inline icon', parent: 'f', order: 'b', styles: [], svg: svg.replace('<svg ', '<svg style="display:inline" ') },
      } };
      renderer.mount(doc as any);
      const display = (id: string) => getComputedStyle(renderer.element(id)!.querySelector('svg')!).display;
      const before = [display('s1'), display('s2'), display('s3'), display('s4')];
      const flexSvg = renderer.element('s1')!.querySelector('svg');
      renderer.apply([{ op: 'replace', path: ['nodes', 'f', 'styles'], value: [] }]);
      const afterParent = display('s1');
      const retained = flexSvg === renderer.element('s1')!.querySelector('svg');
      renderer.apply([{ op: 'replace', path: ['nodes', 's3', 'styles'], value: [['display', 'block']] }]);
      const authored = display('s3');
      renderer.clear(); container.remove();
      return { before, afterParent, retained, authored };
    });
    expect(displays).toEqual({ before: ['block', 'block', 'inline', 'inline'], afterParent: 'inline', retained: true, authored: 'block' });
  });

  it('owns SVG root opacity once and keeps SVG dimensions', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<svg width="88" height="17" viewBox="0 0 88 17" style="position:absolute;left:0;opacity:.5"><rect width="88" height="17" fill="red"/></svg>', { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes[0].styles).toContainEqual(['opacity', '.5']);
    expect(result.nodes[0].svg).toContain('viewBox="0 0 88 17"');
    expect(result.nodes[0].svg).not.toContain('style=');
    const sized = await page.evaluate(() => {
      const svg = window.chortWorker.normalize('<svg viewBox="0 0 24 24" style="width:24px;height:24px;opacity:.5"><rect width="24" height="24" fill="red"/></svg>', { parent: 'a', mode: 'insert-children' }).nodes[0];
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['display', 'flex'], ['width', '100px'], ['height', '40px']] },
        s: { ...svg, id: 's', parent: 'a', order: 'a' },
      } } as any);
      const wrapper = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="s"]')!;
      const inner = wrapper.querySelector('svg')!;
      return { width: inner.getBoundingClientRect().width, height: inner.getBoundingClientRect().height, opacity: getComputedStyle(wrapper).opacity, innerOpacity: getComputedStyle(inner).opacity };
    });
    expect(sized).toEqual({ width: 24, height: 24, opacity: '0.5', innerOpacity: '1' });
    const constrained = await page.evaluate(() => {
      const svg = window.chortWorker.normalize('<svg width="100" height="20" viewBox="0 0 100 20" style="max-width:50px"><rect width="100" height="20" fill="red"/></svg>', { parent: 'a', mode: 'insert-children' }).nodes[0];
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['display', 'flex'], ['width', '100px'], ['height', '40px']] },
        s: { ...svg, id: 's', parent: 'a', order: 'a' },
      } } as any);
      const wrapper = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="s"]')!;
      return { wrapper: wrapper.getBoundingClientRect().width, svg: wrapper.querySelector('svg')!.getBoundingClientRect().width };
    });
    expect(constrained).toEqual({ wrapper: 50, svg: 50 });
  });

  it('renders rich text runs exactly as toHtml wrote them', async () => {
    const html = toHtml([{ text: 'Tom & <Jerry>\n', style: {} }, { text: 'bold', style: { 'font-weight': '700', 'font-family': '"Inter Tight", sans-serif' } }, { text: ' x', style: { 'text-decoration-line': 'underline line-through', color: 'rgb(255, 0, 0)', 'letter-spacing': '0.1em', 'font-size': '20px', 'font-style': 'italic' } }]);
    const rendered = await page.evaluate(text => {
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '40px']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [], text },
      } } as any);
      return document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="t"]')!.innerHTML;
    }, html);
    expect(rendered).toBe(html);
  });

  it('write_html keeps an empty styled div a frame named Frame and a div with text a text node', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<div style="width:20px;height:20px;background:#d6453d"></div><div style="font-size:14px">Label</div>', { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes.map(node => [node.type, node.name])).toEqual([['frame', 'Frame'], ['text', expect.any(String)]]);
  });

  it('allows multiple roots when replacing the children of a frame', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<p>First</p><p>Second</p>', {parent:'frame',mode:'replace'}));
    expect(result.nodes).toHaveLength(2);
    expect(result.warnings).toEqual([]);
  });

  it('names layers from layer-name, falling back to data-name', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<div data-name="Hero"><div style="width:4px"></div></div><div layer-name="Footer" data-name="Ignored"><div style="width:4px"></div></div><svg data-name="Logo" viewBox="0 0 1 1"></svg>', { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes.map(node => node.name)).toEqual(['Hero', 'Footer', 'Logo']);
    expect(result.nodes[2]).toMatchObject({ type: 'svg' });
    expect((result.nodes[2] as { svg: string }).svg).not.toContain('data-name');
  });

  it('keeps adjacent inline elements as separate flex items', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<div style="display:flex;gap:8px"><span style="color:red">One</span><span style="color:blue">Two</span></div>', { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes[0].children).toHaveLength(2);
    expect(result.nodes[0].children?.map(node => node.styles)).toEqual([[['color', 'red']], [['color', 'blue']]]);
    const overwritten = await page.evaluate(() => window.chortWorker.normalize('<div style="display:flex;display:block"><span>One</span><span>Two</span></div>', { parent: 'p', mode: 'insert-children' }));
    expect(overwritten.nodes[0].type).toBe('text');
    const important = await page.evaluate(() => window.chortWorker.normalize('<div style="display:flex!important;display:block"><span>One</span><span>Two</span></div>', { parent: 'p', mode: 'insert-children' }));
    expect(important.nodes[0].children).toHaveLength(2);
  });
  it('keeps authored style order, rich text, and SVG masks while rejecting scripts and unsafe URLs', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize(`<div style="margin:1px;background-image:url('https://evil.test/x');color:red!important;color:blue;display:grid;bad-value:abc"><span style="color: green">Safe</span><script>alert(1)</script><svg viewBox="0 0 10 10"><defs><mask id="m"><rect width="10" height="10" fill="white"/></mask></defs><rect mask="url(#m)" width="10" height="10"/></svg></div>`, { parent: 'a', mode: 'insert-children' }));
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].styles).toEqual([['margin', '1px'], ['color', 'red!important'], ['color', 'blue'], ['display', 'grid']]);
    expect(result.nodes[0].children?.[0].text).toContain('Safe');
    expect(result.nodes[0].children?.[1].svg).toContain('url(#m)');
    expect(JSON.stringify(result)).not.toContain('alert(1)');
    expect(result.ignoredStyles['input-1']).toContain('background-image');
    const literal = await page.evaluate(() => window.chortWorker.normalize('<div>&lt;b&gt;literal&lt;/b&gt;</div>', { parent: 'a', mode: 'insert-children' }));
    expect(literal.nodes[0].text).toContain('&lt;b&gt;literal&lt;/b&gt;');
  });

  it('splits authored CSS around quotes and URL semicolons and reports invalid declarations', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize(`<div style="content:'a;b';background-image:url('assets/a;b.png');color:red!important;color:var(--missing);color:blue;--custom:1;display:bogus"></div><div style=""></div>`, { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes[0].styles).toEqual([['content', "'a;b'"], ['color', 'red!important'], ['color', 'var(--missing)'], ['color', 'blue'], ['--custom', '1']]);
    expect(result.nodes[1].styles).toEqual([]);
    expect(result.ignoredStyles['input-1']).toEqual(['background-image', 'display']);
  });

  it('patches existing nodes, moves across artboards, and applies whole-map undo', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
        b: { id: 'b', type: 'frame', name: 'B', parent: 'p', order: 'b', styles: [['width', '200px'], ['height', '100px']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['color', 'red']], text: '<b>hello</b>' },
      } } as any;
      window.chortWorker.mount(doc);
      const original = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="t"]');
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 't', 'styles', 0, 1], value: 'blue' }]);
      const sameElement = original === document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="t"]');
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 't', 'parent'], value: 'b' }]);
      const moved = !!document.querySelector('[data-artboard-id="b"]')!.shadowRoot!.querySelector('[data-node-id="t"]');
      window.chortWorker.apply([{ op: 'replace', path: ['pages', 'p', 'background'], value: '#000' }, { op: 'add', path: ['tokens', '--color-brand'], value: '#abc' }]);
      const boardWhite = getComputedStyle(document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="a"]')!).backgroundColor === 'rgb(255, 255, 255)';
      const tokenUpdated = (document.querySelector('[data-artboard-id="a"]') as HTMLElement).style.getPropertyValue('--color-brand') === '#abc';
      window.chortWorker.apply([{ op: 'replace', path: ['nodes'], value: doc.nodes }]);
      const restored = !!document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="t"]');
      return { sameElement, moved, restored, boardWhite, tokenUpdated };
    });
    expect(result).toEqual({ sameElement: true, moved: true, restored: true, boardWhite: true, tokenUpdated: true });
  });

  it('matches a fresh mount after style array edits and fractional-order reordering', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
        x: { id: 'x', type: 'text', name: 'X', parent: 'a', order: 'a0V', styles: [['color', 'red'], ['font-size', '12px']], text: 'X' },
        y: { id: 'y', type: 'text', name: 'Y', parent: 'a', order: 'a0l', styles: [], text: 'Y' },
      } } as any;
      window.chortWorker.mount(doc);
      const patches = [
        { op: 'remove', path: ['nodes', 'x', 'styles', 0] },
        { op: 'add', path: ['nodes', 'x', 'styles', 1], value: ['color', 'blue'] },
        { op: 'replace', path: ['nodes', 'y', 'order'], value: 'a0A' },
      ] as any;
      window.chortWorker.apply(patches);
      const host = document.querySelector('[data-artboard-id="a"]')!;
      const updated = host.shadowRoot!.innerHTML;
      const expected = structuredClone(doc);
      expected.nodes.x.styles.splice(0, 1);
      expected.nodes.x.styles.splice(1, 0, ['color', 'blue']);
      expected.nodes.y.order = 'a0A';
      window.chortWorker.mount(expected);
      return { same: updated === document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.innerHTML, first: document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id]')!.children[0].getAttribute('data-node-id') };
    });
    expect(result).toEqual({ same: true, first: 'y' });
  });

  it('matches a fresh mount after structural add/remove patches', async () => {
    const same = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px']] },
        x: { id: 'x', type: 'text', name: 'X', parent: 'a', order: 'a', styles: [], text: 'Old' },
      } } as any;
      window.chortWorker.mount(doc);
      const host = document.querySelector('[data-artboard-id="a"]');
      const y = { id: 'y', type: 'text', name: 'Y', parent: 'a', order: 'b', styles: [['color', 'blue']], text: 'New' };
      window.chortWorker.apply([{ op: 'add', path: ['nodes', 'y'], value: y }, { op: 'remove', path: ['nodes', 'x'] }]);
      const patched = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.innerHTML;
      const preserved = host === document.querySelector('[data-artboard-id="a"]');
      const expected = structuredClone(doc); delete expected.nodes.x; expected.nodes.y = y;
      window.chortWorker.mount(expected);
      return preserved && patched === document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.innerHTML;
    });
    expect(same).toBe(true);
  });

  it('normalizes the selected Recipe card payload', async () => {
    const html = await readFile(new URL('../fixtures/cases/recipe.html', import.meta.url), 'utf8');
    const result = await page.evaluate(html => window.chortWorker.normalize(html, { parent: 'p', mode: 'insert-children' }), html);
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].styles).toContainEqual(['width', '800px']);
    expect(JSON.stringify(result.nodes)).toContain('Shakshuka with feta');
    expect(JSON.stringify(result.nodes)).not.toContain('Claude');
  });

  it('normalizes grid, loose rich text, SVG gradients and masks, and rejected markup', async () => {
    const html = await readFile(new URL('../fixtures/cases/normalize.html', import.meta.url), 'utf8');
    const result = await page.evaluate(html => window.chortWorker.normalize(html, { parent: 'p', mode: 'insert-children' }), html);
    expect(result.nodes[0].styles).toContainEqual(['margin', '12px']);
    expect(result.nodes[0].styles).toContainEqual(['display', 'grid']);
    expect(result.nodes[0].children?.some(node => node.text?.includes('<b>rich</b>'))).toBe(true);
    const svg = result.nodes[0].children?.find(node => node.type === 'svg')?.svg ?? '';
    expect(svg).toContain('linearGradient');
    expect(svg).toContain('mask');
    expect(svg).toContain('url(#g)');
    expect(JSON.stringify(result.nodes)).not.toMatch(/Rejected|class=|onclick|alert\(1\)/);
    expect(result.warnings).toEqual(expect.arrayContaining(['table removed', 'style removed', 'script removed', 'class removed', 'event attribute removed']));
  });

  it('reports the seven design rules and marks gradient contrast unchecked', async () => {
    const report = await page.evaluate(() => {
      const make = (id: string, type: string, parent: string, styles: [string, string][], text?: string) => ({ id, type, parent, styles, text, name: id, order: id });
      const doc = { schema: 2, nextId: 20, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: { '--color-brand': '#123456' }, comments: {}, nodes: {
        a: make('a', 'frame', 'p', [['width', '100px'], ['height', '100px'], ['position', 'relative'], ['overflow', 'hidden']]),
        b: make('b', 'text', 'a', [['position', 'absolute'], ['top', '110px'], ['width', '20px'], ['font-size', '10px'], ['color', '#eeeeee'], ['font-family', 'MissingFace']], 'Too long to fit'),
        c: make('c', 'text', 'a', [['position', 'absolute'], ['top', '10px'], ['background-image', 'linear-gradient(red, blue)']], 'Gradient'),
        r1: make('r1', 'frame', 'a', [['position', 'absolute'], ['top', '35px'], ['display', 'flex']]),
        r2: make('r2', 'frame', 'a', [['position', 'absolute'], ['top', '55px'], ['display', 'flex']]),
        r3: make('r3', 'frame', 'a', [['position', 'absolute'], ['top', '75px'], ['display', 'flex']]),
        t1: make('t1', 'text', 'r1', [['margin-left', '0px']], 'A'),
        t2: make('t2', 'text', 'r2', [['margin-left', '4px']], 'B'),
        t3: make('t3', 'text', 'r3', [['margin-left', '0px']], 'C'),
        u1: make('u1', 'text', 'r1', [], 'X'), u2: make('u2', 'text', 'r2', [], 'Y'), u3: make('u3', 'text', 'r3', [], 'Z'),
      } } as any;
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a', { b: ['Arial'] });
    });
    const rules = report.issues.map(issue => issue.rule);
    for (const rule of ['overflow', 'artboard-fit', 'tiny-text', 'contrast', 'lanes', 'off-token', 'missing-font']) expect(rules).toContain(rule);
    expect(report.issues.some(issue => issue.rule === 'contrast' && issue.status === 'unchecked')).toBe(true);
  });

  it('accepts system font aliases while reporting a genuinely missing family', async () => {
    const results = await page.evaluate(() => ['-apple-system', 'BlinkMacSystemFont', 'system-ui', 'Missing Face'].map(family => {
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '60px']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', family], ['font-size', '16px'], ['color', '#000']], text: 'Label' },
      } } as any);
      return window.chortWorker.check('a', { t: ['.SF NS'] }).issues.some(issue => issue.rule === 'missing-font');
    }));
    expect(results).toEqual([false, false, false, true]);
  });

  it('marks an empty platform font list as unverified instead of an empty fallback', async () => {
    const issues = await page.evaluate(() => {
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '60px']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', 'Inter'], ['font-size', '16px'], ['color', '#000']], text: '<span>Label</span>' },
      } } as any);
      return window.chortWorker.check('a', { t: [] }).issues.filter(issue => issue.rule === 'missing-font');
    });
    expect(issues).toEqual([{ rule: 'missing-font', nodeId: 't', message: 'Inter is unverified: the browser reported no rendered font for this text', status: 'unchecked' }]);
  });

  it('skips hidden layers and the right edge of left-aligned text', async () => {
    const issues = await page.evaluate(() => {
      const node = (id: string, type: string, parent: string, styles: [string, string][], text = '') => ({ id, type, name: id, parent, order: id, styles, text });
      const doc = { schema: 2, nextId: 20, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: node('a', 'frame', 'p', [['position', 'relative'], ['width', '300px'], ['height', '200px'], ['background-color', '#fff']]),
        h: node('h', 'frame', 'a', [['display', 'none']]),
        hidden: node('hidden', 'text', 'h', [['font-size', '10px'], ['position', 'absolute'], ['left', '400px']], 'Gone'),
        invisible: node('invisible', 'text', 'a', [['visibility', 'hidden'], ['font-size', '10px']], 'Ghost'),
        tiny: node('tiny', 'text', 'a', [['font-size', '10px'], ['color', '#000']], 'Tiny'),
      } } as any;
      for (const [i, word] of ['i', 'ii', 'iii'].entries()) {
        doc.nodes[`r${i}`] = node(`r${i}`, 'frame', 'a', [['display', 'flex'], ['gap', '4px']]);
        doc.nodes[`l${i}`] = node(`l${i}`, 'text', `r${i}`, [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#000']], word);
        doc.nodes[`c${i}`] = { ...node(`c${i}`, 'text', `r${i}`, [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#000'], ['text-align', 'center']], word), order: `z${i}` };
      }
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a').issues;
    });
    expect(issues.filter(issue => ['h', 'hidden', 'invisible'].includes(issue.nodeId))).toEqual([]);
    expect(issues.some(issue => issue.nodeId === 'tiny' && issue.rule === 'tiny-text')).toBe(true);
    expect(issues.filter(issue => issue.rule === 'lanes' && /^l/.test(issue.nodeId) && issue.message.includes('right'))).toEqual([]);
    expect(issues.some(issue => issue.rule === 'lanes' && /^c/.test(issue.nodeId))).toBe(true);
  });

  it('flags each planted design defect in an otherwise clean artboard', async () => {
    for (const rule of ['overflow', 'artboard-fit', 'tiny-text', 'contrast', 'lanes', 'off-token', 'spread', 'missing-font'] as const) {
      const found = await page.evaluate(rule => {
        const node = (id: string, type: string, parent: string, styles: [string, string][], text = '') => ({ id, type, name: id, parent, order: id, styles, text });
        const doc = { schema: 2, nextId: 20, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
          a: node('a', 'frame', 'p', [['position', 'relative'], ['width', '100px'], ['height', '100px'], ['background-color', '#fff']]),
          t: node('t', 'text', 'a', [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#000']], 'Clean'),
        } } as any;
        if (rule === 'overflow') doc.nodes.t.styles.push(['position', 'absolute'], ['left', '90px'], ['width', '30px']);
        if (rule === 'artboard-fit') doc.nodes.t.styles.push(['height', '150px']);
        if (rule === 'tiny-text') doc.nodes.t.styles[1] = ['font-size', '10px'];
        if (rule === 'contrast') doc.nodes.t.styles[2] = ['color', '#ddd'];
        if (rule === 'off-token') { doc.tokens['--color-brand'] = '#000'; doc.nodes.t.styles[2] = ['color', '#123456']; }
        if (rule === 'missing-font') doc.nodes.t.styles[0] = ['font-family', 'Missing Face'];
        if (rule === 'spread') for (let i = 0; i < 7; i++) doc.nodes[`s${i}`] = node(`s${i}`, 'text', 'a', [['font-size', `${13 + i}px`]], 'S');
        if (rule === 'lanes') {
          delete doc.nodes.t;
          for (let i = 0; i < 3; i++) {
            doc.nodes[`r${i}`] = node(`r${i}`, 'frame', 'a', [['display', 'flex'], ['height', '20px']]);
            doc.nodes[`l${i}`] = node(`l${i}`, 'text', `r${i}`, i === 1 ? [['margin-left', '4px']] : [], 'L');
            doc.nodes[`x${i}`] = node(`x${i}`, 'text', `r${i}`, [], 'X');
          }
        }
        window.chortWorker.mount(doc);
        return window.chortWorker.check('a', { t: rule === 'missing-font' ? ['Arial'] : ['Arial'] }).issues.map(issue => issue.rule);
      }, rule);
      expect(found, rule).toContain(rule);
    }
  });

  it('checks a label on its own dark fill far off screen, and accepts a face name of the family', async () => {
    const issues = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', parent: 'p', name: 'A', order: 'a', styles: [['left', '4000px'], ['top', '3000px'], ['width', '200px'], ['height', '100px']] },
        t: { id: 't', type: 'text', parent: 'a', name: 'T', order: 'a', styles: [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#fff'], ['background-color', '#111']], text: 'Label' },
      } } as any;
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a', { t: ['Arial Bold'] }).issues.map(issue => issue.rule);
    });
    expect(issues).toEqual([]);
  });

  it('checks contrast against overlapping sibling fill and translucent foreground', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', parent: 'p', name: 'A', order: 'a', styles: [['position', 'relative'], ['width', '100px'], ['height', '100px']] },
        bg: { id: 'bg', type: 'frame', parent: 'a', name: 'BG', order: 'a', styles: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['width', '100px'], ['height', '100px'], ['background-color', '#000']] },
        t: { id: 't', type: 'text', parent: 'a', name: 'T', order: 'b', styles: [['position', 'absolute'], ['left', '10px'], ['top', '10px'], ['color', 'rgba(255,255,255,0.3)']], text: 'Contrast' },
      } } as any;
      window.chortWorker.mount(doc);
      const low = window.chortWorker.check('a', { t: ['Times New Roman'] }).issues.some(issue => issue.rule === 'contrast' && issue.nodeId === 't' && issue.status !== 'unchecked');
      doc.nodes.t.styles[3] = ['color', '#fff'];
      window.chortWorker.mount(doc);
      const high = window.chortWorker.check('a', { t: ['Times New Roman'] }).issues.some(issue => issue.rule === 'contrast' && issue.nodeId === 't' && issue.status !== 'unchecked');
      return { low, high };
    });
    expect(result).toEqual({ low: true, high: false });
  });

  it('checks contrast of CSS Color 4 values like oklch() on text and fill', async () => {
    const result = await page.evaluate(() => [
      ['oklch(1 0 0)', 'oklch(0.2 0.02 260)'], ['oklch(0.62 0 0)', 'oklch(0.7 0 0)'], ['color(display-p3 1 1 1)', 'lab(10 0 0)'],
    ].map(([fg, bg]) => {
      window.chortWorker.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px'], ['background-color', bg]] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', 'Arial'], ['font-size', '16px'], ['color', fg]], text: 'Readable text' },
      } } as any);
      return window.chortWorker.check('a', { t: ['Arial'] }).issues.map(issue => issue.rule);
    }));
    expect(result).toEqual([[], ['contrast'], []]);
  });

  it('leaves scroll containers, ellipsis truncation and unrelated stacked blocks alone', async () => {
    const issues = await page.evaluate(() => {
      const node = (id: string, type: string, parent: string, styles: [string, string][], text = '') => ({ id, type, name: id, parent, order: id, styles, text });
      const text: [string, string][] = [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#000']];
      const doc = { schema: 2, nextId: 30, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: node('a', 'frame', 'p', [['position', 'relative'], ['width', '300px'], ['height', 'fit-content'], ['background-color', '#fff']]),
        s: node('s', 'frame', 'a', [['height', '40px'], ['overflow', 'auto']]),
        below: node('below', 'text', 's', [...text, ['margin-top', '60px']], 'Scrolled'),
        e: node('e', 'text', 'a', [...text, ['width', '60px'], ['white-space', 'nowrap'], ['overflow', 'hidden'], ['text-overflow', 'ellipsis']], 'Truncated on purpose'),
        k: node('k', 'frame', 'a', [['display', 'flex'], ['flex-direction', 'column']]),
        b0: node('b0', 'frame', 'k', [['display', 'flex'], ['gap', '8px']]),
        b1: node('b1', 'frame', 'k', [['display', 'flex'], ['gap', '8px'], ['padding-left', '4px']]),
        b2: node('b2', 'frame', 'k', [['display', 'flex'], ['gap', '8px']]),
        h0: node('h0', 'text', 'b0', text, 'Heading'), h1: node('h1', 'text', 'b0', text, 'Sub'),
        i0: node('i0', 'frame', 'b1', [['width', '20px'], ['height', '20px']]), i1: node('i1', 'text', 'b1', text, 'Icon row'),
        p0: node('p0', 'text', 'b2', text, 'One'), p1: node('p1', 'text', 'b2', text, 'Two'), p2: node('p2', 'text', 'b2', text, 'Three'),
      } } as any;
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a', Object.fromEntries(Object.keys(doc.nodes).map(id => [id, ['Arial']]))).issues;
    });
    expect(issues).toEqual([]);
  });

  it('reports no issues for a clean artboard with platform font data', async () => {
    const report = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px'], ['background-color', '#fff']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', 'Arial'], ['font-size', '16px'], ['color', '#000']], text: 'Readable text' },
      } } as any;
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a', { t: ['Arial'] });
    });
    expect(report.issues).toEqual([]);
  });

  it('does not claim generic font families are missing', async () => {
    const report = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', 'sans-serif'], ['font-size', '16px'], ['color', '#000']], text: 'Readable' },
      } } as any;
      window.chortWorker.mount(doc);
      return window.chortWorker.check('a');
    });
    expect(report.issues.some(issue => issue.rule === 'missing-font')).toBe(false);
  });

  it('sanitizes externally loaded doc content before rendering', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: { '--bad': 'url(https://evil.test/x)' }, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px'], ['background-image', 'url(https://evil.test/x)']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [], text: '<img src=x onerror=alert(1)><b onclick=alert(1)>safe</b>' },
        s: { id: 's', type: 'svg', name: 'S', parent: 'a', order: 'b', styles: [], svg: '<svg><foreignObject><script>alert(1)</script></foreignObject><rect fill="url(https://evil.test/x)"/></svg>' },
      } } as any;
      window.chortWorker.mount(doc);
      const host = document.querySelector<HTMLElement>('[data-artboard-id="a"]')!;
      return { html: host.shadowRoot!.innerHTML, background: getComputedStyle(host.shadowRoot!.querySelector('[data-node-id="a"]')!).backgroundImage, token: host.style.getPropertyValue('--bad') };
    });
    expect(result.html).not.toMatch(/onerror|onclick|foreignObject|evil\.test|<script|<img/i);
    expect(result.background).toBe('none');
    expect(result.token).toBe('');
  });

  it('sanitizes markup for worker export and browser JSX copy', async () => {
    await page.addScriptTag({ type: 'module', content: "import { getSafeJsx } from '/client/jsx.ts'; window.TestSafeJsx = getSafeJsx;" });
    await page.waitForFunction(() => !!(window as any).TestSafeJsx);
    const result = await page.evaluate(() => {
      const text = '<b onclick="alert(1)">Safe</b><img src=x onerror="alert(1)">';
      const svg = '<svg viewBox="0 0 10 10" onload="alert(1)"><defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><mask id="m"><rect width="10" height="10" fill="white"/></mask></defs><rect fill="url(#g)" mask="url(#m)"/><foreignObject><script>alert(1)</script></foreignObject></svg>';
      const worker = window.chortWorker.sanitizeMarkup({ text, svg });
      const doc = { schema: 2, nextId: 4, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [], off: [['background-color', 'rgb(255, 0, 0)']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [], text },
        s: { id: 's', type: 'svg', name: 'S', parent: 'a', order: 'b', styles: [], svg },
      } } as any;
      return { worker, jsx: (window as any).TestSafeJsx(doc, 'a') as string };
    });
    expect(JSON.stringify(result)).not.toMatch(/onclick|onerror|onload|foreignObject|<script|<img/);
    expect(result.worker.svg).toContain('linearGradient');
    expect(result.worker.svg).toContain('mask');
    expect(result.jsx).toContain('url(#g)');
    expect(result.jsx).not.toContain('rgb(255, 0, 0)');
  });

  it('flags undefined variables but accepts fallbacks and ancestor variables', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px'], ['--custom', '#000']] },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [['font-family', 'Arial'], ['color', 'var(--missing)']], text: 'Text' },
      } } as any;
      window.chortWorker.mount(doc);
      const missing = window.chortWorker.check('a', { t: ['Arial'] }).issues.some(issue => issue.rule === 'off-token' && issue.message.includes('--missing'));
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 't', 'styles', 1, 1], value: 'var(--missing, #000)' }]);
      const fallback = window.chortWorker.check('a', { t: ['Arial'] }).issues.some(issue => issue.rule === 'off-token' && issue.message.includes('--missing'));
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 't', 'styles', 1, 1], value: 'var(--custom)' }]);
      const inherited = window.chortWorker.check('a', { t: ['Arial'] }).issues.some(issue => issue.rule === 'off-token' && issue.message.includes('--custom'));
      return { missing, fallback, inherited };
    });
    expect(result).toEqual({ missing: true, fallback: false, inherited: false });
  });

  it('uses content visibility only in the editor mirror', async () => {
    await page.addScriptTag({ type: 'module', content: "import { ClientMirror } from '/client/mirror.ts'; window.TestMirror = ClientMirror;" });
    await page.waitForFunction(() => !!(window as any).TestMirror);
    const result = await page.evaluate(async () => {
      const doc = { schema: 2, nextId: 2, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
        b: { id: 'b', type: 'frame', name: 'B', parent: 'p', order: 'b', styles: [['width', '20px'], ['height', '10px'], ['overflow', 'visible']] },
        c: { id: 'c', type: 'frame', name: 'C', parent: 'p', order: 'c', styles: [['position', 'absolute'], ['width', '20px'], ['height', 'fit-content']] },
        ct: { id: 'ct', type: 'text', name: 'CT', parent: 'c', order: 'a', styles: [['height', '24px']], text: 'Hi' },
      } } as any;
      window.chortWorker.mount(doc);
      const worker = (document.querySelector('[data-artboard-id="a"]') as HTMLElement).style.contentVisibility;
      const container = document.createElement('div'); document.body.append(container);
      new (window as any).TestMirror(container).snapshot('file', doc, 1);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const editor = (container.querySelector('[data-artboard-id="a"]') as HTMLElement).style.contentVisibility;
      const overflowing = (container.querySelector('[data-artboard-id="b"]') as HTMLElement).style.contentVisibility;
      const hugHost = container.querySelector('[data-artboard-id="c"]') as HTMLElement;
      const hug = hugHost.style.contentVisibility;
      const hugHeight = hugHost.offsetHeight;
      container.remove();
      return { worker, editor, overflowing, hug, hugHeight };
    });
    expect(result).toEqual({ worker: '', editor: 'auto', overflowing: 'visible', hug: 'auto', hugHeight: 24 });
  });

  it('imports <video> as a video node and renders a muted, paused <video> that drops its source on remove', async () => {
    const result = await page.evaluate(() => window.chortWorker.normalize('<video src="assets/a.mp4" loop muted autoplay controls poster="p.png" style="width:40px;height:30px"><track src="t.vtt"></video><video><source src="https://example.com/b.webm" type="video/webm"></video><video src="javascript:alert(1)"></video><video><source src="data:video/mp4;base64,AAAA"></video>', { parent: 'p', mode: 'insert-children' }));
    expect(result.nodes).toEqual([
      { type: 'video', name: 'Video', tag: 'video', src: 'assets/a.mp4', styles: [['width', '40px'], ['height', '30px']], video: { loop: true, muted: true, autoplay: true } },
      { type: 'video', name: 'Video', tag: 'video', src: 'https://example.com/b.webm', styles: [] },
    ]);
    expect(result.warnings.filter((warning: string) => warning.startsWith('video source removed'))).toHaveLength(2);
    const rendered = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px']] },
        v: { id: 'v', type: 'video', name: 'V', parent: 'a', order: 'a', styles: [['width', '20px']], src: 'assets/clip.mp4', video: { autoplay: true, muted: false } },
      } } as any;
      window.chortWorker.mount(doc, { assetPrefix: '/files/example/assets/' });
      const el = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="v"]') as HTMLVideoElement;
      const before = { tag: el.tagName, src: el.getAttribute('src'), muted: el.muted, inline: el.playsInline, autoplay: el.autoplay, controls: el.controls, preload: el.preload, loop: el.loop };
      window.chortWorker.apply([{ op: 'replace', path: ['nodes', 'v', 'video'], value: { loop: true } }]);
      const same = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector('[data-node-id="v"]') === el;
      const looped = el.loop;
      window.chortWorker.apply([{ op: 'remove', path: ['nodes', 'v'] }]);
      return { before, same, looped, removed: { src: el.getAttribute('src'), paused: el.paused, attached: el.isConnected } };
    });
    expect(rendered).toEqual({ before: { tag: 'VIDEO', src: '/files/example/assets/clip.mp4', muted: true, inline: true, autoplay: false, controls: false, preload: 'metadata', loop: false }, same: true, looped: true, removed: { src: null, paused: true, attached: false } });
  });

  it('imports data-shader on frames only when valid, never throwing', async () => {
    const json = '{"kind":"waves","colors":["#112233","#445566"],"speed":1,"scale":2}';
    const result = await page.evaluate(json => window.chortWorker.normalize(`<div data-shader='${json}' style="width:10px"><p>Hi</p></div><div data-shader='${json}'></div><div data-shader='{"kind":"waves"' style="width:10px"></div><div data-shader='{"kind":"x","colors":["#000000","#ffffff"],"speed":1,"scale":1}' style="width:10px"></div>`, { parent: 'p', mode: 'insert-children' }), json);
    const shader = JSON.parse(json);
    expect(result.nodes.map(node => [node.type, node.shader])).toEqual([['frame', shader], ['frame', shader], ['frame', undefined], ['frame', undefined]]);
    expect(result.warnings.filter((warning: string) => warning.startsWith('shader removed'))).toHaveLength(2);
  });

  it('paints a shader canvas under the frame children, frozen by setTime, and drops it with the shader', async () => {
    const result = await page.evaluate(async () => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '120px'], ['padding', '10px'], ['border-radius', '16px'], ['background-color', '#ff0000']], shader: { kind: 'mesh', colors: ['#5B8CFF', '#FF7A59', '#FFD166'], speed: 1, scale: 1 } },
        t: { id: 't', type: 'text', name: 'T', parent: 'a', order: 'a', styles: [], text: 'Hello' },
        u: { id: 'u', type: 'text', name: 'U', parent: 'a', order: 'b', styles: [], text: 'World' },
      } } as any;
      window.chortWorker.mount(doc);
      const frame = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!.querySelector<HTMLElement>('[data-node-id="a"]')!;
      const pixels = async (time: number) => { await window.chortWorker.setTime(time); const canvas = frame.firstElementChild as HTMLCanvasElement; return Array.from(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data); };
      const zero = await pixels(0), one = await pixels(1);
      const canvas = frame.firstElementChild as HTMLCanvasElement;
      const { pointerEvents, borderRadius, zIndex } = getComputedStyle(canvas);
      const order = Array.from(frame.children).map(el => (el as HTMLElement).dataset.nodeId ?? el.tagName);
      window.chortWorker.apply([{ op: 'add', path: ['nodes', 'v'], value: { id: 'v', type: 'text', name: 'V', parent: 'a', order: 'aa', styles: [], text: '!' } }]);
      const after = Array.from(frame.children).map(el => (el as HTMLElement).dataset.nodeId ?? el.tagName);
      const host = { isolation: frame.style.isolation, position: frame.style.position };
      window.chortWorker.apply([{ op: 'remove', path: ['nodes', 'a', 'shader'] }]);
      await window.chortWorker.setTime(null);
      const gl = !!document.createElement('canvas').getContext('webgl2');
      return { gl, dpr: devicePixelRatio, order, after, host, removed: { canvas: frame.querySelector('canvas'), isolation: frame.style.isolation, position: frame.style.position },
        box: [canvas.width, canvas.height], pointer: pointerEvents, radius: borderRadius, z: zIndex, node: canvas.hasAttribute('data-node-id'),
        varied: new Set(zero.filter((_, i) => i % 4 === 0)).size > 8, changed: zero.some((v, i) => v !== one[i]) };
    });
    console.info(`shader test path: ${result.gl ? 'WebGL' : '2D fallback'}`);
    expect(result).toMatchObject({ order: ['CANVAS', 't', 'u'], after: ['CANVAS', 't', 'v', 'u'], host: { isolation: 'isolate', position: 'relative' }, removed: { canvas: null, isolation: '', position: '' },
      box: [220 * result.dpr, 140 * result.dpr], pointer: 'none', radius: '16px', z: '-1', node: false, varied: true, changed: result.gl });
  });

  it('stops static fallback frames, restores a lost context, and clears detached shaders', async () => {
    const result = await page.evaluate(async () => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const el = document.createElement('div');
      el.style.cssText = 'width:30px;height:30px';
      document.body.append(el);
      const shader = { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 };
      const originalContext = HTMLCanvasElement.prototype.getContext;
      const originalFill = CanvasRenderingContext2D.prototype.fillRect;
      let fills = 0;
      CanvasRenderingContext2D.prototype.fillRect = function (...args) { fills++; return originalFill.apply(this, args as [number, number, number, number]); };
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: any, ...args: any[]) { return kind === 'webgl2' || kind === 'webgl' ? null : originalContext.call(this, kind, ...args); } as any;
      const fallback = new ShaderPainter(); fallback.editor = true;
      try {
        fallback.sync('a', el, shader);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const first = fills;
        await new Promise(resolve => setTimeout(resolve, 80));
        const staticFills = fills;
        fallback.clear();
        const cleared = fallback.entries.size === 0 && fallback.frame === 0 && !el.querySelector('canvas');
        HTMLCanvasElement.prototype.getContext = originalContext;
        const painter = new ShaderPainter(); painter.editor = true;
        painter.sync('b', el, shader);
        const gl = painter.gl;
        const extension = gl?.getExtension('WEBGL_lose_context');
        let restored = false;
        if (extension) {
          const wait = (name: string, action: () => void) => new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => reject(Error(`${name} timeout`)), 2000);
            painter.contextCanvas.addEventListener(name, () => { clearTimeout(timer); resolve(); }, { once: true });
            action();
          });
          await wait('webglcontextlost', () => extension.loseContext());
          await new Promise(resolve => setTimeout(resolve, 100));
          await wait('webglcontextrestored', () => extension.restoreContext());
          restored = !!painter.gl && !painter.failed && painter.programs.size > 0;
        }
        painter.clear();
        return { first, staticFills, cleared, restored, supported: !!extension, stopped: painter.frame === 0 && painter.entries.size === 0 };
      } finally { fallback.clear(); el.remove(); HTMLCanvasElement.prototype.getContext = originalContext; CanvasRenderingContext2D.prototype.fillRect = originalFill; }
    });
    expect(result.staticFills).toBe(result.first);
    expect(result.first).toBeGreaterThan(0);
    expect(result.cleared && result.stopped).toBe(true);
    console.info(`WebGL restoration ${result.supported ? 'tested' : 'unsupported in this browser'}`);
    if (result.supported) expect(result.restored).toBe(true);
  }, 12000);

  it('clears renderer maps and shader observers when the document closes', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      renderer.mount({ schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '30px'], ['height', '30px']], shader: { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 } },
      } } as any, { editor: true });
      const hadShader = renderer.shaders.entries.size === 1;
      renderer.clear();
      const cleared = renderer.elements.size === 0 && renderer.hosts.size === 0 && renderer.shaders.entries.size === 0 && renderer.shaders.frame === 0 && container.childElementCount === 0;
      container.remove();
      return { hadShader, cleared };
    });
    expect(result).toEqual({ hadShader: true, cleared: true });
  });

  it('resolves image and CSS asset references through the file prefix', async () => {
    const result = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px'], ['background-image', 'url(assets/pattern.png)']] },
        i: { id: 'i', type: 'image', name: 'I', parent: 'a', order: 'a', styles: [['width', '20px'], ['height', '20px']], src: 'assets/photo.png' },
      } } as any;
      window.chortWorker.mount(doc, { assetPrefix: '/files/example/assets/' });
      const shadow = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!;
      return { image: (shadow.querySelector('[data-node-id="i"]') as HTMLImageElement).getAttribute('src'), css: (shadow.querySelector('[data-node-id="a"]') as HTMLElement).style.backgroundImage };
    });
    expect(result.image).toBe('/files/example/assets/photo.png');
    expect(result.css).toContain('/files/example/assets/pattern.png');
  });

  it('normalizes embedded data:image URIs, rejects unsafe data URIs, and renders SVG/ICO assets in <img>', async () => {
    const pngB64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==';
    const pngBytes = Buffer.from(pngB64, 'base64');
    const icoHeader = Buffer.from([0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    icoHeader.writeUInt32LE(pngBytes.length, 14);
    const icoBytes = Buffer.concat([icoHeader, pngBytes]);
    const icoB64 = icoBytes.toString('base64');
    const svgMarkup = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 12 12"><rect width="12" height="12" fill="red"/></svg>';

    const norm = await page.evaluate(({ pngB64, icoB64, svgMarkup }) => {
      const ok = window.chortWorker.normalize(
        `<div style="background-image:url('data:image/png;base64,${pngB64}')"><img src="data:image/png;base64,${pngB64}"><img src='data:image/svg+xml;utf8,${svgMarkup}'><img src="data:image/x-icon;base64,${icoB64}"></div>`,
        { parent: 'p', mode: 'insert-children' },
      );
      const bad = window.chortWorker.normalize(
        '<div style="background-image:url(data:text/html,hi)"><img src="data:text/html;base64,PHNjcmlwdD4="></div>',
        { parent: 'p', mode: 'insert-children' },
      );
      return { ok, bad };
    }, { pngB64, icoB64, svgMarkup });

    expect(norm.ok.nodes[0].styles).toEqual([['background-image', `url('data:image/png;base64,${pngB64}')`]]);
    expect(norm.ok.nodes[0].children).toHaveLength(3);
    expect(norm.ok.warnings).toEqual([]);
    expect(norm.bad.nodes[0].styles).toEqual([]);
    expect(norm.bad.nodes[0].children).toEqual([]);
    expect(norm.bad.warnings.some((w: string) => w.startsWith('image source removed:'))).toBe(true);

    // Direct apply.ts still drops raw url(data:...) from un-ingested doc styles, while rendering .svg/.ico assets via <img>.
    const testPage = await browser.newPage();
    try {
      await testPage.setRequestInterception(true);
      testPage.on('request', req => {
        const url = req.url();
        if (url.endsWith('/assets/test.svg')) {
          void req.respond({ status: 200, contentType: 'image/svg+xml', headers: { 'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }, body: svgMarkup });
        } else if (url.endsWith('/assets/test.ico')) {
          void req.respond({ status: 200, contentType: 'image/x-icon', body: icoBytes });
        } else {
          void req.continue();
        }
      });
      await testPage.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
      await testPage.waitForFunction(() => !!window.chortWorker);
      const rendered = await testPage.evaluate(async ({ pngB64 }) => {
        const doc = {
          schema: 2, nextId: 5, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
          dividers: {}, tokenMeta: {}, tokens: {}, comments: {},
          nodes: {
            a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px'], ['background-image', `url(data:image/png;base64,${pngB64})`]] },
            s: { id: 's', type: 'image', name: 'S', parent: 'a', order: 'a', styles: [['width', '12px'], ['height', '12px']], src: 'assets/test.svg' },
            i: { id: 'i', type: 'image', name: 'I', parent: 'a', order: 'b', styles: [['width', '4px'], ['height', '4px']], src: 'assets/test.ico' },
          },
        } as any;
        window.chortWorker.mount(doc, { assetPrefix: '/files/example/assets/' });
        const shadow = document.querySelector('[data-artboard-id="a"]')!.shadowRoot!;
        const imgs = [shadow.querySelector('[data-node-id="s"]') as HTMLImageElement, shadow.querySelector('[data-node-id="i"]') as HTMLImageElement];
        await Promise.all(imgs.map(img => img.decode()));
        return {
          bg: getComputedStyle(shadow.querySelector('[data-node-id="a"]')!).backgroundImage,
          svg: { w: imgs[0].naturalWidth, h: imgs[0].naturalHeight },
          ico: { w: imgs[1].naturalWidth, h: imgs[1].naturalHeight },
        };
      }, { pngB64 });
      expect(rendered).toEqual({ bg: 'none', svg: { w: 12, h: 12 }, ico: { w: 1, h: 1 } });
    } finally { await testPage.close(); }
  });

  it('turns a selected flex child absolute without moving its box', async () => {
    const boxes = await page.evaluate(() => {
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['position', 'relative'], ['display', 'flex'], ['width', '200px'], ['height', '100px'], ['padding', '0px']] },
        f: { id: 'f', type: 'frame', name: 'F', parent: 'a', order: 'a', styles: [['margin-left', '20px'], ['width', '30px'], ['height', '20px']] },
      } } as any;
      window.chortWorker.mount(doc);
      return { parent: window.chortWorker.rect('a')!, child: window.chortWorker.rect('f')! };
    });
    const args = write('position', 'absolute', [{ id: 'f', type: 'frame', name: 'F', parent: 'a', order: 'a', styles: [['margin-left', '20px']] }], { parentBox: boxes.parent, boxes: { f: boxes.child } });
    const after = await page.evaluate(args => { window.chortWorker.apply([{ op: 'replace', path: ['nodes', 'f', 'styles'], value: [['margin-left', '20px'], ['width', '30px'], ['height', '20px'], ...args.updates![0].set!] }]); return window.chortWorker.rect('f')!; }, args);
    expect(Math.abs(after.x - boxes.child.x)).toBeLessThan(1);
    expect(Math.abs(after.y - boxes.child.y)).toBeLessThan(1);
  });

  it('cycles dialog focus past disabled and roving controls', async () => {
    const ui = await browser.newPage();
    try {
      await ui.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/index.html`);
      await ui.waitForSelector('.app');
      await ui.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, ctrlKey: true, bubbles: true })));
      await ui.waitForSelector('[role="dialog"]');
      await ui.evaluate(() => {
        const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
        for (const [id, disabled, tabIndex] of [['first', false, 0], ['disabled', true, 0], ['roving', false, -1], ['last', false, 0]] as const) {
          const button = document.createElement('button');
          button.id = `focus-${id}`; button.textContent = id; button.disabled = disabled; button.tabIndex = tabIndex;
          dialog.append(button);
        }
        document.getElementById('focus-first')!.focus();
      });
      await ui.keyboard.press('Tab');
      expect(await ui.evaluate(() => document.activeElement?.id)).toBe('focus-last');
      await ui.evaluate(() => document.querySelector<HTMLElement>('[role="dialog"]')!.focus());
      await ui.keyboard.down('Shift'); await ui.keyboard.press('Tab'); await ui.keyboard.up('Shift');
      expect(await ui.evaluate(() => document.activeElement?.id)).toBe('focus-last');
    } finally { await ui.close(); }
  }, 15000);

  it('sizes each state contact sheet tile from its post-state box without stretching into rest dimensions', async () => {
    const baseUrl = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
    const workers = createWorkerManager({ baseUrl, launch: (async () => browser) as never });
    const doc = {
      schema: 2, nextId: 5,
      pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } },
      dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      nodes: {
        board: { id: 'board', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [['width', '400px'], ['height', '300px']] },
        btn: {
          id: 'btn', type: 'frame', name: 'Card', parent: 'board', order: 'a', component: true,
          styles: [['position', 'relative'], ['width', '100px'], ['height', '40px'], ['background-color', '#ff0000']],
          states: { expanded: [['width', '240px'], ['height', '120px'], ['background-color', '#00ff00']] },
        },
        badge: {
          id: 'badge', type: 'frame', name: 'Badge', parent: 'btn', order: 'a',
          styles: [['width', '20px'], ['height', '20px'], ['background-color', '#0000ff']],
        },
      },
    } as any;
    const stage = workers.open('sheet-sizing.chort', doc);
    try {
      const sheet = await stage.captureSheet('btn', 'png', 1, [
        { label: 'default', state: 'default' },
        { label: 'expanded', state: 'expanded' },
      ]);
      // 32px padding * 2 + 100px rest tile + 24px grid gap + 240px expanded tile = 428px;
      // 32px padding * 2 + 16px label + 12px gap + 120px expanded tile = 212px (stretching into rest 100x40 would yield 288x132).
      expect({ width: sheet.width, height: sheet.height }).toEqual({ width: 428, height: 212 });
      const b64 = Buffer.from(sheet.bytes).toString('base64');
      const sampled = await page.evaluate(async data => {
        const img = new Image();
        img.src = `data:image/png;base64,${data}`;
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0);
        const rgb = (x: number, y: number) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
        const x0 = 32, y0 = 60, x1 = 32 + 100 + 24, y1 = 60;
        return {
          size: { width: img.naturalWidth, height: img.naturalHeight },
          restFill: rgb(x0 + 50, y0 + 20),
          belowRest: rgb(x0 + 50, y0 + 80),
          expandedBadgeIn: rgb(x1 + 18, y1 + 18),
          expandedBadgeRight: rgb(x1 + 22, y1 + 18),
          expandedBadgeBelow: rgb(x1 + 18, y1 + 22),
          expandedFarCorner: rgb(x1 + 220, y1 + 100),
        };
      }, b64);
      expect(sampled).toEqual({
        size: { width: 428, height: 212 },
        restFill: [255, 0, 0],
        belowRest: [10, 10, 10],
        expandedBadgeIn: [0, 0, 255],
        expandedBadgeRight: [0, 255, 0],
        expandedBadgeBelow: [0, 255, 0],
        expandedFarCorner: [0, 255, 0],
      });
    } finally { await stage.close(); }
  }, 30000);
});
