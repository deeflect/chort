import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer as createHttp, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createServer, type ViteDevServer } from 'vite';
import { reviewBoard, withReviewBrowser } from '../src/core/worker/code-board.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

const css = 'body{margin:0;font:14px/20px Arial,sans-serif}';
// Mirrors the North Pier Vessel/Class jam: label and value are separate flex items with no gap.
const pages: Record<string, string> = {
  jam: `<div id="root" style="width:360px">
    <div style="display:flex" data-chort-src="a.tsx:1:1"><div data-chort-src="a.tsx:2:1">Vessel</div><div data-chort-src="a.tsx:3:1">M/V Osprey</div></div>
    <div style="display:flex;gap:12px;margin-top:20px" data-chort-src="b.tsx:1:1"><div data-chort-src="b.tsx:2:1">Class</div><div data-chort-src="b.tsx:3:1">Walk-on</div></div>
    <div style="position:relative;height:60px;margin-top:20px">
      <div data-chort-src="c.tsx:1:1" style="position:absolute;left:0;top:0;font-size:30px;line-height:30px">Harbor Island</div>
      <div data-chort-src="c.tsx:2:1" style="position:absolute;left:40px;top:14px;font-size:20px;line-height:20px">Single passage</div>
    </div></div>`,
  clean: `<div id="root" style="width:360px">
    <p>Plain <b>bold</b>, <em>italic</em><sup>2</sup> and <a href="#">link</a>. Price <span>$</span><span>21</span></p>
    <div style="display:flex"><span>$</span><span style="display:block">21</span><span>·</span><span>Adult</span></div>
    <div style="display:flex;gap:12px"><div>Vessel</div><div>M/V Osprey</div></div>
    <div style="display:flex;justify-content:space-between"><div>Adult</div><div>$21</div></div>
    <div style="line-height:0.9;font-size:40px"><div>Title</div><div>Second line</div></div>
    <div style="position:relative;height:50px"><div style="position:absolute;left:0;top:0">Under</div><div style="position:absolute;left:0;top:0;width:200px;height:50px;background:#fff"><span style="display:block">Cover</span></div></div>
    <div style="position:relative;height:40px"><div style="position:absolute;left:0;top:0;opacity:0">Ghost</div><div style="position:absolute;left:0;top:0;visibility:hidden">Hidden</div><div style="position:absolute;left:0;top:0" aria-hidden="true">Echo</div><div style="position:absolute;left:0;top:0;display:none">None</div><div style="position:absolute;left:0;top:0">Shown</div></div>
    <div style="position:relative;height:40px"><div style="position:absolute;left:0;top:0;width:60px;overflow:hidden;white-space:nowrap">A very long clipped label</div><div style="position:absolute;left:70px;top:0">Next</div></div>
    <div style="position:relative;height:30px"><div style="position:absolute;left:0;top:0;font-size:20px">Glow</div><div style="position:absolute;left:1px;top:1px;font-size:20px">Glow</div></div>
    <dialog open style="position:absolute;left:0;top:14px;margin:0;border:0;padding:0"><span>Dialog over page</span></dialog>
    </div>`,
};

pages.noroot = '<div style="display:flex"><span>Vessel</span><span>M/V Osprey</span></div>';

pages.wrap = [0, 12].map(gap => `<div style="display:flex;width:130px;align-items:center;gap:${gap}px">
  <div style="font:12px/14px Arial;letter-spacing:1.2px;text-transform:uppercase">Vessel</div>
  <div style="font:17px/21px Arial;margin-top:8px">M/V Osprey</div></div>`).join('');

it('finds a flex label touching a wrapped value, even when the label sits between its lines', async () => {
  const { findings } = await reviewBoard(new URL(`${base}/wrap`), { width: 390, height: 480 }, []);
  expect(crowd(findings)).toEqual([{rule:'text-crowding',heuristic:true,detail:expect.stringContaining('"Vessel" div touches "M/V Osprey"')}]);
});

pages.fold = '<main><p style="margin:0;height:590px">Ticket</p><button style="height:40px">Trip details</button></main>';
pages.disclosure = `<button data-chort-src="silent.astro:2:1"></button>
  <details><summary style="list-style:none" data-chort-src="hidden.astro:1:1">Trip details</summary>Board here</details>
  <details><summary>More</summary>Visible marker</details>
  <details><summary style="list-style:none">▶ See more</summary>Custom arrow</details>
  <details><summary style="list-style:none"><svg width="12" height="12"><path d="M0 0L12 6L0 12Z"/></svg>See more</summary>Icon</details>`;

it('checks Astro pages without a React mount, including a disclosure with no visible affordance', async () => {
  const { findings } = await reviewBoard(new URL(`${base}/disclosure`), { width:390, height:600 }, []);
  expect(findings.some(f => f.rule === 'accessible-name' && f.detail.includes('silent.astro'))).toBe(true);
  const cues = findings.filter(f => f.rule === 'disclosure-marker');
  expect(cues).toHaveLength(1);
  expect(cues[0]).toMatchObject({heuristic:true,detail:expect.stringContaining('hidden.astro')});
  const fold = await reviewBoard(new URL(`${base}/fold`), { width:390, height:600 }, []);
  expect(fold.findings.filter(f=>f.rule==='hover-layout-shift')).toEqual([]);
},30000);

let http: Server, base: string, vite: ViteDevServer;
let drafts: Awaited<ReturnType<typeof launchBrowser>>, draftPage: Awaited<ReturnType<typeof drafts.newPage>>;
beforeAll(async () => {
  http = createHttp((req, res) => {
    res.setHeader('content-type', 'text/html');
    res.end(`<!doctype html><html data-chort-ready="true"><head><meta charset="utf-8"><style>${css}</style></head><body>${pages[req.url!.slice(1)] ?? ''}</body></html>`);
  });
  await new Promise<void>(r => http.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  await vite.listen();
  drafts = await launchBrowser();
  draftPage = await drafts.newPage();
  await gotoWorker(draftPage, `http://127.0.0.1:${(vite.httpServer!.address() as AddressInfo).port}/worker.html`);
  await draftPage.waitForFunction(() => !!window.chortWorker);
}, 60000);
afterAll(async () => { await draftPage?.close(); await drafts?.close(); await vite?.close(); http?.close(); });

const crowd = (findings: { rule: string; detail: string; heuristic?: boolean }[]) => findings.filter(f => /^text-(overlap|crowding)$/.test(f.rule));

it('reports jammed and overlapping text in Code checks with measurements', async () => {
  await withReviewBrowser(async browser => {
    const { findings } = await reviewBoard(new URL(`${base}/jam`), { width: 400, height: 600 }, [], undefined, browser);
    const hits = crowd(findings);
    expect(hits).toContainEqual({ rule: 'text-crowding', detail: '"Vessel" a.tsx:2:1 touches "M/V Osprey" a.tsx:3:1 (0px gap on one line)', heuristic: true });
    expect(hits.some(h => h.detail.includes('b.tsx'))).toBe(false);
    const overlap = hits.find(h => h.rule === 'text-overlap')!;
    expect(overlap.detail).toMatch(/^"Harbor Island" c\.tsx:1:1 overlaps "Single passage" c\.tsx:2:1 by \d+x\d+px$/);
    expect(overlap.heuristic).toBe(false);
    // Astro pages have no #root; the jam must still be found.
    const astro = await reviewBoard(new URL(`${base}/noroot`), { width: 400, height: 300 }, [], undefined, browser);
    expect(crowd(astro.findings).map(f => f.detail)).toEqual(['"Vessel" span touches "M/V Osprey" span (0px gap on one line)']);
  });
}, 60000);

it('ignores inline rich text, punctuation, spacing, tight leading, duplicated effects, covered, hidden, clipped and dialog text', async () => {
  await withReviewBrowser(async browser => {
    const { findings } = await reviewBoard(new URL(`${base}/clean`), { width: 400, height: 700 }, [], undefined, browser);
    expect(crowd(findings)).toEqual([]);
  });
}, 60000);

it('stays bounded on a dense board', async () => {
  const rows = Array.from({ length: 900 }, (_, i) => `<div style="display:flex"><span>Row ${i}</span><span>Value ${i}</span></div>`).join('');
  pages.dense = `<div id="root" style="width:360px">${rows}</div>`;
  await withReviewBrowser(async browser => {
    const started = Date.now();
    const { findings } = await reviewBoard(new URL(`${base}/dense`), { width: 400, height: 600 }, [], undefined, browser);
    expect(Date.now() - started).toBeLessThan(15000);
    expect(crowd(findings).length).toBeLessThanOrEqual(13);
  });
}, 60000);

it('reports Draft text overlap and jams by node id', async () => {
  const issues = await draftPage.evaluate(() => {
    const make = (id: string, type: string, parent: string, styles: [string, string][], text?: string) => ({ id, type, parent, styles, text, name: id, order: id });
    const doc = { schema: 2, nextId: 20, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokenMeta: {}, tokens: {}, comments: {}, nodes: {
      a: make('a', 'frame', 'p', [['width', '300px'], ['height', '200px'], ['position', 'relative'], ['font-family', 'Arial'], ['font-size', '16px']]),
      title: make('title', 'text', 'a', [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['font-size', '32px'], ['line-height', '32px']], 'North Pier Ferry'),
      sub: make('sub', 'text', 'a', [['position', 'absolute'], ['left', '30px'], ['top', '12px'], ['font-size', '16px'], ['line-height', '16px']], 'Departures'),
      row: make('row', 'frame', 'a', [['position', 'absolute'], ['left', '0px'], ['top', '80px'], ['display', 'flex']]),
      k: make('k', 'text', 'row', [], 'Vessel'), v: make('v', 'text', 'row', [], 'M/V Osprey'),
      ok: make('ok', 'frame', 'a', [['position', 'absolute'], ['left', '0px'], ['top', '120px'], ['display', 'flex'], ['gap', '12px']]),
      k2: make('k2', 'text', 'ok', [], 'Class'), v2: make('v2', 'text', 'ok', [], 'Walk-on'),
    } } as any;
    window.chortWorker.mount(doc);
    return window.chortWorker.check('a').issues.filter(i => i.rule === 'crowding');
  });
  expect(issues.map(i => i.nodeId).sort()).toEqual(['k', 'title']);
  expect(issues.find(i => i.nodeId === 'title')!.message).toMatch(/^"North Pier Ferry" title overlaps "Departures" sub by \d+x\d+px$/);
  expect(issues.find(i => i.nodeId === 'k')!.message).toBe('"Vessel" k touches "M/V Osprey" v (0px gap on one line)');
}, 60000);
