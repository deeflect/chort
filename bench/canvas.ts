// Pan/zoom frame-time benchmark for the editor against the production build in real Chrome.
// npm run bench:canvas [-- --headless] [--rulers] [--file <path.chort>] [--label <text>] [--only pan-circle,stream-pan,…]
// Scenarios: pan-circle pan-selected zoom drag-node (frame times), stream-pan (setStyles commits while panning), write-html-500 (one write_html of 500 nodes), shaders-4 (4 animated shaders, first draw and remount).
import { createServer, type AddressInfo } from 'node:net';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import puppeteer, { type Browser, type CDPSession, type Page } from 'puppeteer-core';
import { start } from '../src/core/main.ts';
import { chromeCandidates, findChrome, CHROME_MISSING } from '../src/core/worker/browser.ts';
import { DOCUMENT_SUFFIX, stripDocumentSuffix } from '../src/shared/document-path.ts';

const argv = process.argv.slice(2);
const flag = (name: string) => { const at = argv.indexOf(name); return at < 0 ? undefined : argv[at + 1]; };
const headless = argv.includes('--headless'), rulers = argv.includes('--rulers');
const label = flag('--label');
const extraFile = flag('--file');
const only = flag('--only')?.split(',');
const want = (name: string) => !only || only.includes(name);
const heapMb = () => process.memoryUsage().heapUsed / 1048576; // the app runs in this process, so this is the core's heap; GC timing adds noise
const WINDOW = { width: 1440, height: 900, deviceScaleFactor: 2 };
const RATE = 120, SECONDS = 3, RUNS = 3;

// ---------- deterministic documents ----------
const page = (i: number, drag: boolean): string => {
  const card = (j: number) => `<div style="display:flex;flex-direction:column;gap:10px;padding:20px;background:#fff;border-radius:12px;box-shadow:0 2px 8px rgba(0,0,0,0.08)">
    <div style="width:32px;height:32px;border-radius:8px;background:hsl(${(i * 37 + j * 41) % 360},60%,85%)"></div>
    <span style="font-size:18px;font-weight:600;color:#111">Feature ${j + 1} of board ${i + 1}</span>
    <span style="font-size:14px;line-height:20px;color:#555">Plain words about what this card offers, long enough to wrap onto a second line.</span>
    <div style="display:flex;justify-content:space-between"><span style="font-size:12px;color:#888">Updated ${j + 2}d ago</span><span style="font-size:12px;color:#2563eb">Learn more</span></div></div>`;
  const col = (k: number) => `<div style="display:flex;flex-direction:column;gap:8px"><span style="font-size:13px;font-weight:600;color:#fff">Column ${k + 1}</span>${[0, 1, 2, 3].map(l => `<span style="font-size:13px;color:#9ca3af">Link ${k * 4 + l + 1}</span>`).join('')}</div>`;
  return `<div style="display:flex;align-items:center;justify-content:space-between;padding:16px 48px;background:#fff;box-shadow:0 1px 0 rgba(0,0,0,0.06)">
    <span style="font-size:20px;font-weight:700;color:#111">Brand ${i + 1}</span>
    <div style="display:flex;gap:24px">${['Product', 'Pricing', 'Docs', 'Blog', 'About', 'Careers'].map(t => `<span style="font-size:14px;color:#333">${t}</span>`).join('')}</div>
    <div style="padding:8px 16px;border-radius:8px;background:#111"><span style="font-size:14px;color:#fff">Sign up</span></div></div>
  <div style="display:flex;flex-direction:column;gap:12px;padding:40px 48px 24px">
    <span style="font-size:44px;font-weight:700;line-height:52px;color:#111">A heading for page ${i + 1} that sells the thing</span>
    <span style="font-size:17px;line-height:26px;color:#444;max-width:720px">A paragraph under the heading that explains the offer in two sentences. It wraps across the hero.</span>
    <div style="display:flex;gap:12px"><div style="padding:10px 18px;border-radius:8px;background:#2563eb"><span style="font-size:15px;color:#fff">Get started</span></div><div style="padding:10px 18px;border-radius:8px;background:#fff;box-shadow:0 0 0 1px #ddd"><span style="font-size:15px;color:#111">Talk to sales</span></div></div></div>
  <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:16px;padding:0 48px">${Array.from({ length: 9 }, (_, j) => card(j)).join('')}</div>
  <div style="display:flex;justify-content:space-between;padding:28px 48px;margin-top:auto;background:#111">${[0, 1, 2, 3].map(col).join('')}</div>
  ${drag ? DRAG : ''}`;
};
const DRAG = '<div style="position:absolute;left:1000px;top:140px;width:280px;height:180px;border-radius:16px;background:#f97316;box-shadow:0 8px 24px rgba(0,0,0,0.2)"><span style="font-size:16px;color:#fff">Drag me</span></div>';
type Board = { styles: Record<string, string>; html: string };
const PAGE = { width: '1440px', height: '900px', display: 'flex', flexDirection: 'column', backgroundColor: '#f6f7f9' };
// ~6 nodes per card, 500 cards: one board of about 3,000 nodes. The drag target lives in the first (normal) board.
const heavy = (): Board => ({ styles: { width: '1440px', height: '12000px', display: 'flex', flexWrap: 'wrap', alignContent: 'flex-start', gap: '16px', padding: '40px', backgroundColor: '#fafafa' }, html: Array.from({ length: 500 }, (_, k) =>
  `<div style="display:flex;gap:12px;align-items:center;width:206px;height:96px;padding:12px;background:#fff;border-radius:10px;box-shadow:0 1px 4px rgba(0,0,0,0.08)"><div style="width:36px;height:36px;border-radius:18px;background:hsl(${k * 23 % 360},55%,80%)"></div><div style="display:flex;flex-direction:column;gap:4px"><span style="font-size:14px;font-weight:600;color:#111">Row ${k + 1}</span><span style="font-size:12px;color:#666">Item detail ${k * 7 % 100}</span></div><span style="font-size:11px;color:#2563eb">#${k}</span></div>`).join('') });

// ---------- small helpers ----------
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
async function freePort() {
  const server = createServer();
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>(resolve => server.close(() => resolve()));
  return port;
}
const pct = (values: number[], p: number) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(p * s.length))] : NaN; };

async function mcp(base: string, name: string, args: Record<string, unknown>) {
  const response = await fetch(`${base}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
  const raw = await response.text();
  const line = response.headers.get('content-type')?.includes('text/event-stream') ? raw.split('\n').find(part => part.startsWith('data:'))?.slice(5).trim() : raw;
  const result = JSON.parse(line ?? '{}') as { result?: { isError?: boolean; content: { text?: string }[] } };
  if (response.status !== 200 || !result.result || result.result.isError) throw Error(`${name}: ${raw.slice(0, 500)}`);
  return JSON.parse((result.result.content[0].text ?? '').split('\n').slice(1).join('\n')) as Record<string, any>;
}

async function buildDoc(base: string, name: string, boards: Board[], cols: number, gap = 160) {
  const file = (await mcp(base, 'open_file', { name })).fileId ?? `${name}.chort`;
  for (const [i, { styles, html }] of boards.entries()) {
    const board = (await mcp(base, 'create_artboard', { fileId: file, name: `Board ${i + 1}`, styles, x: (i % cols) * (1440 + gap), y: Math.floor(i / cols) * (900 + gap) })).created[0].id;
    await mcp(base, 'write_html', { fileId: file, targetNodeId: board, mode: 'insert-children', html });
  }
  await mcp(base, 'finish_working_on_nodes', { fileId: file });
  return file as string;
}

// ---------- in-page probes (serialized into the page) ----------
type Probe = { frames: number[]; loaf: { d: number; f: number }[]; on: boolean; wheels: number; dx: number; dy: number; obs?: PerformanceObserver; listen?: (e: WheelEvent) => void };
const world = () => { const m = new DOMMatrix(getComputedStyle(document.querySelector('.editor-canvas')!).transform); return { x: m.m41, y: m.m42, zoom: m.m11 }; };
const record = () => {
  const b: Probe = { frames: [], loaf: [], on: true, wheels: 0, dx: 0, dy: 0 };
  (window as any).__bench = b;
  // What the page actually received: Chrome divides CDP wheel deltas by the device scale factor.
  b.listen = (e: WheelEvent) => { b.wheels++; b.dx += e.deltaX; b.dy += e.deltaY; };
  window.addEventListener('wheel', b.listen, { capture: true, passive: true });
  const tick = (t: number) => { if (!b.on) return; b.frames.push(t); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  const take = (list: PerformanceEntryList) => { for (const e of list as any[]) b.loaf.push({ d: e.duration, f: (e.scripts ?? []).reduce((s: number, x: any) => s + (x.forcedStyleAndLayoutDuration ?? 0), 0) }); };
  b.obs = new PerformanceObserver(list => take(list.getEntries()));
  b.obs.observe({ type: 'long-animation-frame' as any });
  (window as any).__take = take;
};
const stop = async () => {
  const b = (window as any).__bench as Probe;
  await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  b.on = false; (window as any).__take(b.obs!.takeRecords()); b.obs!.disconnect(); window.removeEventListener('wheel', b.listen!, { capture: true });
  return { frames: b.frames, loaf: b.loaf, wheels: b.wheels, dx: b.dx, dy: b.dy };
};
// Every board element across the shadow roots, and the first absolutely positioned child of the first board (the drag target).
const inspect = () => {
  const hosts = [...document.querySelectorAll<HTMLElement>('.editor-canvas [data-artboard-id]')];
  const nodes = hosts.reduce((n, h) => n + (h.shadowRoot?.querySelectorAll('[data-node-id]').length ?? 0), 0);
  const board = hosts[0]?.shadowRoot?.querySelector<HTMLElement>('[data-node-id]');
  const kids = board ? [...board.children] as HTMLElement[] : [];
  const target = kids.find(el => getComputedStyle(el).position === 'absolute') ?? null;
  const pick = target ?? kids[0];
  const r = pick?.getBoundingClientRect();
  const v = document.querySelector('.viewport')!.getBoundingClientRect();
  return { boards: hosts.length, nodes, drag: !!target, target: r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null, center: { x: v.x + v.width / 2, y: v.y + v.height / 2 }, empty: { x: v.x + 32, y: v.bottom - 12 } };
};
const wheels = () => ((window as any).__bench as Probe).wheels;
const selected = () => !!document.querySelector('.overlay .selection');

// ---------- scenarios ----------
type Input = (cdp: CDPSession, i: number, t: number) => Promise<unknown>;
const N = RATE * SECONDS;
const METRICS = ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'LayoutCount', 'RecalcStyleCount'] as const;

// k: CDP wheel delta per page delta; headless divides by the emulated scale factor, a visible window does not, so it is measured.
async function scenario(page: Page, cdp: CDPSession, at: ReturnType<typeof inspect>, kind: string, k: number, n = N) {
  const { x: cx, y: cy } = at.center;
  const R = 400 * k, TURN = 1.2; // pan: 2.5 turns in 3 s, about 17 px per event on the page, net displacement 2R so a stall cannot cancel out
  const angle = (i: number) => 2 * Math.PI * (i / RATE) / TURN;
  const sent = { dx: 0, dy: 0 };
  let input: Input;
  if (kind === 'pan-circle' || kind === 'pan-selected') input = (c, i) => {
    const deltaX = R * (Math.cos(angle(i + 1)) - Math.cos(angle(i))), deltaY = R * (Math.sin(angle(i + 1)) - Math.sin(angle(i)));
    sent.dx += deltaX; sent.dy += deltaY;
    return c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX, deltaY });
  };
  else if (kind === 'zoom') input = (c, i) => {
    const deltaY = 2 * k * Math.cos(2 * Math.PI * (i / RATE) / 1.5); // in and out, about 1.8x either way
    return c.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: cx, y: cy, deltaX: 0, deltaY, modifiers: 2 });
  };
  else input = (c, i) => { // drag-node: 3 closed circles of 120 px, ends where it started
    const a = 2 * Math.PI * i / RATE;
    return c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.target!.x + 120 * Math.cos(a) - 120, y: at.target!.y + 120 * Math.sin(a), button: 'left', buttons: 1 });
  };
  if (kind === 'drag-node') { await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.target!.x, y: at.target!.y, button: 'left', buttons: 1, clickCount: 1 }); }

  const heap0 = heapMb();
  const before = await page.evaluate(world);
  const m0 = await page.metrics();
  await page.evaluate(record);
  const pending: Promise<unknown>[] = [];
  const t0 = performance.now();
  // Paced by the clock, not by acks: a slow page builds a backlog instead of slowing the input.
  for (let i = 0; i < n; i++) {
    const wait = t0 + i * 1000 / RATE - performance.now();
    if (wait > 1) await sleep(wait);
    pending.push(input(cdp, i, performance.now() - t0));
  }
  const sentMs = performance.now() - t0;
  await Promise.all(pending);
  // CDP acks before the renderer is done; wait until no more wheel events arrive (max 10 s) so late input is counted.
  if (kind !== 'drag-node') for (let last = -1, seen = await page.evaluate(wheels), i = 0; seen !== last && i < 40; i++) { last = seen; await sleep(250); seen = await page.evaluate(wheels); }
  const drainMs = performance.now() - t0 - sentMs;
  if (kind === 'drag-node') await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.target!.x, y: at.target!.y, button: 'left', buttons: 0, clickCount: 1 });
  const probe = await page.evaluate(stop);
  const m1 = await page.metrics();
  const after = await page.evaluate(world);

  const deltas = probe.frames.slice(1).map((t, i) => t - probe.frames[i]);
  const metric = Object.fromEntries(METRICS.map(k => [k, (m1[k]! - m0[k]!) * (k.endsWith('Duration') ? 1000 : 1)]));
  // Against the deltas the page received (Canvas.tsx: camera.x -= deltaX; zoom *= exp(-deltaY * 0.01)), so this is input the app dropped.
  const pan = kind.startsWith('pan') ? Math.hypot(after.x - before.x + probe.dx, after.y - before.y + probe.dy) : undefined;
  const zoomErrPct = kind === 'zoom' ? (after.zoom / (before.zoom * Math.exp(-probe.dy * 0.01)) - 1) * 100 : undefined;
  return {
    frames: deltas.length, p50: pct(deltas, 0.5), p95: pct(deltas, 0.95), max: Math.max(...deltas),
    over16: deltas.filter(d => d > 16.7).length / deltas.length * 100, over33: deltas.filter(d => d > 33.4).length / deltas.length * 100,
    longFrames: probe.loaf.length, longMs: probe.loaf.reduce((s, e) => s + e.d, 0), forcedMs: probe.loaf.reduce((s, e) => s + e.f, 0),
    scriptMs: metric.ScriptDuration, layoutMs: metric.LayoutDuration, styleMs: metric.RecalcStyleDuration, layoutCount: metric.LayoutCount, styleCount: metric.RecalcStyleCount,
    panErrPx: pan, zoomErrPct, sentPan: kind.startsWith('pan') ? { dx: sent.dx, dy: sent.dy } : undefined, receivedPan: { dx: probe.dx, dy: probe.dy }, moved: { x: after.x - before.x, y: after.y - before.y, zoom: after.zoom / before.zoom },
    wheelsReceived: kind === 'drag-node' ? undefined : probe.wheels, eventsSent: n, sendMs: sentMs, drainMs, heapBefore: heap0, heapAfter: heapMb(),
  };
}

async function settle(page: Page, ms = 600) {
  await sleep(ms);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
}

// Back to the opening camera through the app's own wheel path: ctrl+wheel undoes the zoom (all zooms share one
// centre), plain wheel undoes the pan. Shift+1 sent through puppeteer did not refit, so this replaces it.
async function restore(page: Page, cdp: CDPSession, start: { x: number; y: number; zoom: number }, at: { x: number; y: number }, k: number) {
  let cur = await page.evaluate(world);
  for (let i = 0; i < 4; i++) {
    if (Math.abs(cur.zoom / start.zoom - 1) > 1e-6) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: k * Math.log(cur.zoom / start.zoom) / 0.01, modifiers: 2 }); await settle(page, 150); cur = await page.evaluate(world); }
    if (Math.hypot(cur.x - start.x, cur.y - start.y) > 0.01) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: k * (cur.x - start.x), deltaY: k * (cur.y - start.y) }); await settle(page, 150); cur = await page.evaluate(world); }
  }
  if (Math.hypot(cur.x - start.x, cur.y - start.y) > 0.5 || Math.abs(cur.zoom / start.zoom - 1) > 1e-4) throw Error(`camera did not return to the start view: ${JSON.stringify(cur)} vs ${JSON.stringify(start)}`);
  await settle(page);
}

// The app restores its tabs from localStorage (store.ts), so this opens the document the way a returning session does.
const seedTab = (tab: Page, file: string) => tab.evaluateOnNewDocument((f: string, on: boolean) => { localStorage.setItem('chort.ui', JSON.stringify({ tabs: [f], active: f, view: 'recents', layout: 'grid' })); if (on) localStorage.setItem('chort.view', JSON.stringify({ rulers: true })); }, file, rulers);

async function openDoc(browser: Browser, base: string, file: string, docName: string) {
  const tab = await browser.newPage();
  await seedTab(tab, file);
  await tab.goto(base, { waitUntil: 'networkidle0' });
  await tab.bringToFront();
  let last = -1, stable = 0;
  for (let i = 0; i < 240 && stable < 3; i++) { await sleep(500); const n = (await tab.evaluate(inspect)).nodes; stable = n > 0 && n === last ? stable + 1 : 0; last = n; }
  if (stable < 3) throw Error(`${docName}: boards never finished mounting (${last} nodes)`);
  await tab.evaluate(() => document.fonts.ready.then(() => undefined));
  await settle(tab, 1000);
  // The opening camera is the editor's own fit on first open; every run starts from it.
  const at = await tab.evaluate(inspect);
  const cdp = await tab.createCDPSession();
  const camera = await tab.evaluate(world);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.center.x, y: at.center.y, deltaX: 100, deltaY: 0 });
  await settle(tab, 300);
  const k = 100 / ((await tab.evaluate(world)).x - camera.x) * -1;
  if (!(k > 0.1 && k < 10)) throw Error(`${docName}: wheel calibration failed (k=${k})`);
  return { tab, at, cdp, camera, k };
}

async function runDoc(browser: Browser, base: string, file: string, docName: string) {
  const { tab, at, cdp, camera, k } = await openDoc(browser, base, file, docName);
  const rows: Record<string, unknown>[] = [];
  for (const kind of ['pan-circle', 'pan-selected', 'zoom', 'drag-node']) {
    if (!want(kind)) continue;
    if (kind === 'drag-node' && !at.drag) { console.log(`${docName}: no absolutely positioned node in the first board, drag-node skipped`); continue; }
    const runs = [];
    for (let r = 0; r < RUNS; r++) {
      await restore(tab, cdp, camera, at.center, k);
      const fresh = await tab.evaluate(inspect);
      if (kind === 'pan-selected') {
        await tab.mouse.click(fresh.target!.x, fresh.target!.y); await settle(tab, 300);
        if (!await tab.evaluate(selected)) {
          const why = await tab.evaluate((x: number, y: number) => document.elementsFromPoint(x, y).slice(0, 4).map(el => `${el.tagName}.${el.className}`).join(' > ') + ` | ${JSON.stringify(localStorage)}`.slice(0, 300) + ` | ${document.querySelector('.overlay')?.innerHTML.slice(0, 300)}`, fresh.target!.x, fresh.target!.y);
          throw Error(`${docName}: click at ${JSON.stringify(fresh.target)} did not select a node: ${why}`);
        }
      }
      runs.push(await scenario(tab, cdp, fresh, kind, k));
      if (kind === 'pan-selected' || kind === 'drag-node') {
        await tab.keyboard.press('Escape'); await settle(tab, 300);
        if (await tab.evaluate(selected)) { await tab.mouse.click(fresh.empty.x, fresh.empty.y); await settle(tab, 300); }
        if (await tab.evaluate(selected)) throw Error(`${docName}: could not clear the selection`);
      }
      await settle(tab, 800);
    }
    const median = [...runs].sort((a, b) => a.p95 - b.p95)[1];
    rows.push({ doc: docName, scenario: kind, ...median, p95Runs: runs.map(run => run.p95), runs });
  }
  await tab.close();
  return { doc: docName, boards: at.boards, nodes: at.nodes, camera, wheelScale: k, rows };
}

// ---------- extra scenarios: each prints one summary line instead of a frame-time row ----------
type Extra = { scenario: string; doc: string; summary: string; heapBefore: number; heapAfter: number; runs: unknown[]; problem?: string };
const middle = <T>(runs: T[], by: (run: T) => number) => [...runs].sort((a, b) => by(a) - by(b))[Math.floor(runs.length / 2)];
const ms = (v: number | undefined) => v === undefined || Number.isNaN(v) ? '-' : v.toFixed(1);
const frameStats = (frames: number[]) => {
  const d = frames.slice(1).map((t, i) => t - frames[i]);
  return { frames: d.length, p50: pct(d, 0.5), p95: pct(d, 0.95), max: d.length ? Math.max(...d) : NaN, over16: d.length ? d.filter(x => x > 16.7).length / d.length * 100 : NaN };
};

// 50 setStyles commits at 10 Hz through MCP over HTTP; the core pushes each over the WS to the page, which is panning at the same time.
const COMMITS = 50, COMMIT_HZ = 10;
// Records when each commit's colour (rgb(i, 128, 64)) first shows on the node, so the WS push to DOM time is measured on the page's own clock.
const watchCommits = (id: string, count: number) => {
  const host = document.querySelector('.editor-canvas [data-artboard-id]')!, el = host.shadowRoot!.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
  const seen: Record<number, number> = {};
  (window as any).__seen = seen; (window as any).__mo?.disconnect();
  const mo = new MutationObserver(() => {
    const m = /^rgb\((\d+), 128, 64\)$/.exec(getComputedStyle(el).backgroundColor);
    if (m && +m[1] < count && !(+m[1] in seen)) seen[+m[1]] = Date.now();
  });
  mo.observe(host.shadowRoot!, { attributes: true, childList: true, characterData: true, subtree: true });
  (window as any).__mo = mo;
};
async function streamPan(browser: Browser, base: string): Promise<Extra> {
  const file = await buildDoc(base, 'stream-pan', [{ styles: PAGE, html: page(0, true) }], 1);
  const { tab, cdp, camera, k, at } = await openDoc(browser, base, file, 'stream-pan');
  const target = await tab.evaluate(() => (document.querySelector('.editor-canvas [data-artboard-id]')!.shadowRoot!.querySelector('[data-node-id]')!.children[0] as HTMLElement).dataset.nodeId!);
  const heapBefore = heapMb(), runs = [];
  for (let r = 0; r < RUNS; r++) {
    await restore(tab, cdp, camera, at.center, k);
    await tab.evaluate(watchCommits, target, COMMITS);
    const sentAt: number[] = [], rtt: number[] = [];
    const commits = (async () => {
      const t0 = performance.now(), pending: Promise<unknown>[] = [];
      for (let i = 0; i < COMMITS; i++) {
        const wait = t0 + i * 1000 / COMMIT_HZ - performance.now();
        if (wait > 1) await sleep(wait);
        sentAt[i] = Date.now(); const s = performance.now();
        pending.push(mcp(base, 'update_styles', { fileId: file, updates: [{ nodeIds: [target], styles: { backgroundColor: `rgb(${i}, 128, 64)` } }] }).then(() => { rtt[i] = performance.now() - s; }));
      }
      await Promise.all(pending);
    })();
    const pan = await Promise.all([scenario(tab, cdp, await tab.evaluate(inspect), 'pan-circle', k, Math.round(COMMITS / COMMIT_HZ * RATE)), commits]).then(([run]) => run);
    await settle(tab, 400);
    const seen = await tab.evaluate(() => (window as any).__seen as Record<number, number>);
    const apply = sentAt.flatMap((t, i) => i in seen ? [seen[i] - t] : []);
    runs.push({ rtt, apply, applied: apply.length, pan, rttP50: pct(rtt, 0.5), rttP95: pct(rtt, 0.95), rttMax: Math.max(...rtt) });
    await settle(tab, 800);
  }
  await tab.close();
  const m = middle(runs, run => run.rttP95), fps = m.pan;
  return { scenario: 'stream-pan', doc: 'stream-pan', heapBefore, heapAfter: heapMb(), runs,
    summary: `${COMMITS} commits at ${COMMIT_HZ} Hz · commit rtt p50 ${ms(m.rttP50)} / p95 ${ms(m.rttP95)} / max ${ms(m.rttMax)} ms · ws→dom p50 ${ms(pct(m.apply, 0.5))} / p95 ${ms(pct(m.apply, 0.95))} ms (${m.applied}/${COMMITS} seen) · pan frames p50 ${ms(fps.p50)} / p95 ${ms(fps.p95)} ms, >16.7ms ${ms(fps.over16)}% · input err ${ms(fps.panErrPx)}px`,
    ...m.applied < COMMITS ? { problem: `only ${m.applied}/${COMMITS} commits were seen on the page` } : {} };
}

// One write_html of 500 nodes (125 rows of 4) onto an empty board: the whole call, from request to the response with measured boxes.
async function writeHtml500(base: string): Promise<Extra> {
  const file = (await mcp(base, 'open_file', { name: 'write-html-500' })).fileId ?? 'write-html-500.chort';
  const html = Array.from({ length: 125 }, (_, j) => `<div style="display:flex;gap:8px;align-items:center;width:300px;height:32px"><div style="width:16px;height:16px;border-radius:8px;background:hsl(${j * 29 % 360},55%,70%)"></div><span style="font-size:13px;color:#111">Row ${j + 1}</span><span style="font-size:12px;color:#666">Detail ${j * 7 % 100}</span></div>`).join('');
  const heapBefore = heapMb(), runs = [];
  for (let r = 0; r < RUNS; r++) {
    const board = (await mcp(base, 'create_artboard', { fileId: file, name: `Board ${r + 1}`, styles: PAGE, x: r * 1600, y: 0 })).created[0].id;
    const s = performance.now();
    const res = await mcp(base, 'write_html', { fileId: file, targetNodeId: board, mode: 'insert-children', html });
    runs.push({ ms: performance.now() - s, created: res.createdTotal as number, warnings: (res.warnings as unknown[]).length });
  }
  const m = middle(runs, run => run.ms);
  return { scenario: 'write-html-500', doc: 'write-html-500', heapBefore, heapAfter: heapMb(), runs,
    summary: `write_html roundtrip median ${ms(m.ms)} ms (runs ${runs.map(run => ms(run.ms)).join(' / ')}) · ${m.created} nodes created · ${m.warnings} warnings`,
    ...m.created < 500 ? { problem: `write_html created ${m.created} nodes, expected at least 500` } : {} };
}

// 4 animated shader frames: how long until their canvases exist on first open, and on a reopen of the saved document in a fresh tab, then the frame budget while they animate.
const SHADERS = ['mesh', 'grain', 'waves', 'dots'].map(kind => `<div data-shader='${JSON.stringify({ kind, colors: ['#5B8CFF', '#FF7A59'], speed: 0.5, scale: 1 })}' style="width:320px;height:240px;border-radius:12px"></div>`).join('');
async function mountShaders(browser: Browser, base: string, file: string) {
  const tab = await browser.newPage();
  await seedTab(tab, file);
  const t0 = performance.now();
  await tab.goto(base, { waitUntil: 'domcontentloaded' });
  const ready = await tab.waitForFunction(() => [...document.querySelectorAll('.editor-canvas [data-artboard-id]')].flatMap(h => [...h.shadowRoot?.querySelectorAll('canvas') ?? []]).filter(c => c.width > 0 && c.height > 0).length >= 4, { polling: 'raf', timeout: 20000 }).then(() => true, () => false);
  const readyMs = performance.now() - t0;
  await tab.evaluate(record); await sleep(3000);
  const stats = frameStats((await tab.evaluate(stop)).frames);
  await tab.close();
  return { ready, readyMs, ...stats };
}
async function shaders4(browser: Browser, base: string): Promise<Extra> {
  const file = await buildDoc(base, 'shaders-4', [{ styles: { ...PAGE, flexDirection: 'row', flexWrap: 'wrap', alignContent: 'flex-start', gap: '24px', padding: '40px' }, html: SHADERS }], 1);
  const heapBefore = heapMb(), first = await mountShaders(browser, base, file), remounts = [];
  for (let r = 0; r < RUNS; r++) remounts.push(await mountShaders(browser, base, file));
  const m = middle(remounts, run => run.readyMs);
  return { scenario: 'shaders-4', doc: 'shaders-4', heapBefore, heapAfter: heapMb(), runs: [first, ...remounts],
    summary: `first draw ${ms(first.readyMs)} ms · remount median ${ms(m.readyMs)} ms (max ${ms(Math.max(...remounts.map(run => run.readyMs)))}) · frame budget p50 ${ms(m.p50)} / p95 ${ms(m.p95)} / max ${ms(m.max)} ms, >16.7ms ${ms(m.over16)}%`,
    ...first.ready && remounts.every(run => run.ready) ? {} : { problem: 'shader canvases never appeared within 20 s (WebGL unavailable?)' } };
}

// ---------- main ----------
const workspace = await mkdtemp(join(tmpdir(), 'chort-bench-'));
const profile = await mkdtemp(join(tmpdir(), 'chort-bench-chrome-'));
let app: Awaited<ReturnType<typeof start>> | undefined;
let browser: Browser | undefined;
let cleaned = false;
const cleanup = async () => {
  if (cleaned) return; cleaned = true;
  await browser?.close().catch(() => {});
  await app?.close().catch(() => {});
  await rm(workspace, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
};
process.once('SIGINT', () => { void cleanup().finally(() => process.exit(130)); });

let failed = false;
try {
  const executablePath = findChrome(chromeCandidates(), existsSync);
  if (!executablePath) throw Error(CHROME_MISSING);
  if (!existsSync(join(import.meta.dirname, '../dist/index.html'))) throw Error('No production build in dist/; run npm run build');
  app = await start({ workspace, port: await freePort(), production: true });
  const base = app.url;
  console.log(`Building documents in ${workspace} …`);
  const BASE = ['pan-circle', 'pan-selected', 'zoom', 'drag-node'];
  const docs: [string, string][] = !BASE.some(want) ? [] : [
    ['many-boards', await buildDoc(base, 'many-boards', Array.from({ length: 40 }, (_, i) => ({ styles: PAGE, html: page(i, i === 0) })), 8)],
    ['one-heavy', await buildDoc(base, 'one-heavy', [...[1, 2, 3].map(i => ({ styles: PAGE, html: page(i, i === 1) })), heavy()], 4)],
  ];
  if (extraFile) {
    const label = stripDocumentSuffix(basename(extraFile));
    const name = label + DOCUMENT_SUFFIX;
    await cp(extraFile, join(workspace, name), { recursive: true, filter: src => !/[/\\]\.(history|cache)([/\\]|$)/.test(src) });
    docs.push([label, name]);
  }

  browser = await puppeteer.launch({
    executablePath, headless, userDataDir: profile, defaultViewport: WINDOW,
    // Occluded or background windows get throttled rAF on macOS; a benchmark window must not.
    args: ['--no-first-run', '--no-default-browser-check', `--window-size=${WINDOW.width},${WINDOW.height + 120}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
  });
  const chromeVersion = await browser.version();
  const results = [];
  for (const [name, file] of docs) { console.log(`Running ${name} …`); results.push(await runDoc(browser, base, file, name)); }
  const extra: Extra[] = [];
  for (const [name, run] of [['stream-pan', () => streamPan(browser!, base)], ['write-html-500', () => writeHtml500(base)], ['shaders-4', () => shaders4(browser!, base)]] as const) {
    if (want(name)) { console.log(`Running ${name} …`); extra.push(await run()); }
  }

  const heap = (row: { heapBefore: number; heapAfter: number }) => `${row.heapBefore.toFixed(0)}→${row.heapAfter.toFixed(0)} (${row.heapAfter >= row.heapBefore ? '+' : ''}${(row.heapAfter - row.heapBefore).toFixed(0)})`;
  const fmt = (v: number | undefined, d = 1) => v === undefined || Number.isNaN(v) ? '-' : v.toFixed(d);
  const head = ['doc', 'scenario', 'fps@p50', 'p50 ms', 'p95 ms', 'max ms', '>16.7%', '>33.4%', 'long', 'forced ms', 'script ms', 'layout ms', 'layouts', 'input err', 'lag ms', 'heap MB'];
  const table = results.flatMap(doc => doc.rows.map((row: any) => [row.doc, row.scenario, fmt(1000 / row.p50, 0), fmt(row.p50), fmt(row.p95), fmt(row.max), fmt(row.over16, 0), fmt(row.over33, 0), String(row.longFrames), fmt(row.forcedMs, 0), fmt(row.scriptMs, 0), fmt(row.layoutMs, 0), String(row.layoutCount), row.panErrPx !== undefined ? `${fmt(row.panErrPx)}px` : row.zoomErrPct !== undefined ? `${fmt(row.zoomErrPct, 2)}%` : '-', fmt(row.drainMs, 0), heap(row)]));
  const widths = head.map((h, i) => Math.max(h.length, ...table.map(r => r[i].length)));
  const line = (r: string[]) => r.map((c, i) => i < 2 ? c.padEnd(widths[i]) : c.padStart(widths[i])).join('  ');
  console.log(`\n${headless ? 'headless' : 'visible window'} · ${chromeVersion} · ${WINDOW.width}x${WINDOW.height}@${WINDOW.deviceScaleFactor}x · ${RUNS} runs of ${SECONDS}s at ${RATE} ev/s, median run by p95; input err = received deltas the camera did not apply; lag = input still being handled after the last send`);
  console.log(results.map(d => `${d.doc}: ${d.boards} boards, ${d.nodes} nodes, fit zoom ${d.camera.zoom.toFixed(3)}`).join(' · '));
  console.log(line(head)); console.log(widths.map(w => '-'.repeat(w)).join('  ')); table.forEach(r => console.log(line(r)));
  for (const row of extra) console.log(`\n${row.scenario}: ${row.summary} · heap ${heap(row)} MB${row.problem ? `\nPROBLEM ${row.scenario}: ${row.problem}` : ''}`);
  if (extra.some(row => row.problem)) failed = true;
  for (const row of results.flatMap(d => d.rows) as any[]) {
    const spread = (Math.max(...row.p95Runs) - Math.min(...row.p95Runs)) / row.p95;
    if (spread > 0.25) console.log(`variance: ${row.doc} ${row.scenario} p95 runs ${row.p95Runs.map((v: number) => v.toFixed(1)).join(' / ')} ms (${(spread * 100).toFixed(0)}% spread)`);
  }

  const sha = (() => { try { return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return 'nogit'; } })();
  const dirty = (() => { try { return execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim().length > 0; } catch { return undefined; } })();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const out = join(import.meta.dirname, '..', '.bench', `${stamp}-${sha}${label ? `-${label.replace(/[^\w.-]+/g, '_')}` : ''}.json`);
  await mkdir(join(import.meta.dirname, '..', '.bench'), { recursive: true });
  await writeFile(out, JSON.stringify({ date: new Date().toISOString(), sha, dirty, label, mode: headless ? 'headless' : 'visible', chrome: chromeVersion, window: WINDOW, rate: RATE, seconds: SECONDS, runs: RUNS, documents: results, extra }, null, 2));
  console.log(`\nwrote ${out}`);
  const short = (results.flatMap(d => d.rows) as any[]).flatMap(row => row.runs.filter((run: any) => run.frames < 30).map(() => `${row.doc} ${row.scenario}`));
  if (short.length) { console.error(`fewer than 30 frames: ${[...new Set(short)].join(', ')}`); failed = true; }
} catch (error) {
  console.error(error); failed = true;
} finally { await cleanup(); }
process.exit(failed ? 1 : 0);
