import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createWorkerManager, fontsMayChange } from '../src/core/worker/bridge.ts';
import type { Doc } from '../src/shared/types.ts';

let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>;
beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  browser = await launchBrowser();
}, 30000);
afterAll(async () => { await browser?.close(); await vite?.close(); });

const text = (id: string, parent: string, order: string, styles: [string, string][]) => ({ id, type: 'text', name: id, parent, order, styles, text: 'Hello there' });
const doc = { schema: 2, nextId: 9, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
  a: { id: 'a', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [['width', '200px'], ['height', '100px'], ['background', '#ffffff']] },
  f: { id: 'f', type: 'frame', name: 'Row', parent: 'a', order: 'b', styles: [['width', '50px']] },
  t1: text('t1', 'a', 'a', [['font-family', 'Arial'], ['font-size', '10px'], ['color', '#eeeeee']]),
  t2: text('t2', 'f', 'a', [['font-family', 'chort Missing Family'], ['font-size', '20px']]),
  t3: text('t3', 'f', 'b', [['font-family', 'Georgia'], ['font-size', '14px'], ['white-space', 'nowrap']]),
  b: { id: 'b', type: 'frame', name: 'Other', parent: 'p', order: 'b', styles: [['width', '100px'], ['height', '100px']] },
  t4: text('t4', 'b', 'a', [['font-family', 'chort Other Missing']]),
} } as unknown as Doc;

describe('design check', () => {
  it('batches font lookups and returns the issues of the per-node lookup', async () => {
    const workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`, launch: (async () => browser) as never });
    const stage = workers.open('check.chort', doc);
    try {
      const batched = await stage.check('a');
      const page = (await browser.pages()).find(item => item.url().endsWith('/worker.html'))!;
      // The lookup check() used before batching: three protocol calls per text node.
      const session = await page.createCDPSession();
      const fonts: Record<string, string[]> = {};
      await session.send('DOM.enable'); await session.send('CSS.enable'); await session.send('DOM.getDocument', { depth: 0, pierce: true });
      for (const id of ['t1', 't2', 't3', 't4']) {
        const object = await session.send('Runtime.evaluate', { expression: `Array.from(document.querySelectorAll('[data-artboard-id]')).map(host => host.shadowRoot?.querySelector('[data-node-id="${id}"]')).find(Boolean)` });
        const { nodeId } = await session.send('DOM.requestNode', { objectId: object.result.objectId! });
        fonts[id] = (await session.send('CSS.getPlatformFontsForNode', { nodeId })).fonts.map(font => font.familyName);
      }
      await session.detach();
      const expected = await page.evaluate(fonts => window.chortWorker.check('a', fonts), fonts);
      expect(expected.issues.some(issue => issue.rule === 'missing-font' && issue.nodeId === 't2' && issue.message.includes('fell back'))).toBe(true);
      expect(batched).toEqual(expected);
      expect(await stage.check('a', ['t2', 'f'])).toEqual({ issues: expected.issues.filter(issue => ['t2', 'f'].includes(issue.nodeId)) });
      // Board and Row set no family; the browser default they inherit is not a font the file uses.
      expect((await stage.fontFamilies(['a'])).sort()).toEqual(['Arial', 'Georgia', 'chort Missing Family']);
    } finally { await stage.close(); }
  }, 30000);
});

describe('font sync gate', () => {
  const change = (id: string, edit: (node: Record<string, unknown>) => void) => {
    const next = structuredClone(doc) as unknown as { nodes: Record<string, Record<string, unknown>> };
    edit(next.nodes[id]);
    return next as unknown as Doc;
  };
  it('syncs fonts only for changes that can alter which fonts are used', () => {
    const at = (id: string, key: string) => [{ op: 'replace' as const, path: ['nodes', id, key], value: null }];
    expect(fontsMayChange(doc, change('t1', node => { node.styles = [['font-family', 'Arial'], ['font-size', '10px'], ['color', '#000']]; }), at('t1', 'styles'))).toBe(false);
    expect(fontsMayChange(doc, change('t1', node => { node.order = 'z'; }), at('t1', 'order'))).toBe(false);
    // A new parent can pass down a different font; an instance state or a custom property can switch one.
    expect(fontsMayChange(doc, change('t1', node => { node.parent = 'f'; }), at('t1', 'parent'))).toBe(true);
    expect(fontsMayChange(doc, change('t1', node => { node.state = 'hover'; }), at('t1', 'state'))).toBe(true);
    expect(fontsMayChange(doc, change('a', node => { node.styles = [['--face', 'Georgia']]; }), at('a', 'styles'))).toBe(true);
    expect(fontsMayChange(doc, change('t1', node => { node.styles = [['font-family', 'Georgia']]; }), at('t1', 'styles'))).toBe(true);
    expect(fontsMayChange(doc, change('t1', node => { node.text = '<span style="font-family: Georgia">Hi</span>'; }), at('t1', 'text'))).toBe(true);
    expect(fontsMayChange(doc, doc, [{ op: 'add', path: ['nodes', 'n9'], value: {} }])).toBe(true);
    expect(fontsMayChange(doc, doc, [{ op: 'remove', path: ['nodes', 't1'] }])).toBe(false);
    expect(fontsMayChange(doc, doc, [{ op: 'add', path: ['tokens', '--font'], value: 'Georgia' }])).toBe(true);
  });
});
