import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Actor } from '../src/shared/types.ts';

// An agent at work as the person sees it, on the built app (dist): the pill, the outlines, the jump, and what fades on the way out.
const human = { kind: 'human' as const, id: 'local', name: 'You' };
const codex: Actor = { kind: 'agent', id: 'codex', name: 'Codex' }, grok: Actor = { kind: 'agent', id: 'grok', name: 'Grok Build' };
const board = 'boards/welcome.board.tsx';
let root: string, app: Awaited<ReturnType<typeof createApplication>>, browser: Awaited<ReturnType<typeof launchBrowser>>;
let draft: string, code: string, alpha: string, beta: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-live-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace: root, port, dev: false });
  ({ file: draft } = await app.files.create('Live'));
  const { store } = await app.open.get(draft);
  const first = Object.keys(store.snapshot().pages)[0];
  const add = async (parent: string, name: string) => (await store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent, nodes: [{ type: 'frame', name, styles: [['width', '320px'], ['height', '240px']] }] } })).created[0];
  alpha = await add(first, 'Alpha');
  await store.commit(human, crypto.randomUUID(), { name: 'addPage', args: { name: 'Pricing' } });
  const page = Object.keys(store.snapshot().pages).find(id => id !== first)!;
  beta = await add(page, 'Beta');
  ({ file: code } = (await app.api('code/create', { name: 'Live code' })).body as { file: string });
  await writeFile(join(root, code, board), 'export function Welcome() { return <main style={{ height: 400, background: "#fff" }}>Welcome</main>; }\n');
  await app.api('code/trust', { file: code });
  await app.agents.seen(codex); // as the first MCP call does
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

async function open(file: string, manualEditing = false, reduce = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8_000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]);
  await page.evaluateOnNewDocument((file, manualEditing) => {
    localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing }));
  }, file, manualEditing);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  return page;
}
const pill = (page: Page) => page.$eval('.control-rail:not([inert]):has(> .live-target)', el => el.textContent).catch(() => null);
const says = (page: Page, text: string) => page.waitForFunction(text => document.querySelector('.control-rail:not([inert]):has(> .live-target)')?.textContent?.includes(text), {}, text);
// The distinct places `selector` is painted at over the next 450 ms, from before `act`.
async function path(page: Page, selector: string, act: () => Promise<unknown>) {
  await page.evaluate(selector => {
    const seen: string[] = (window as any).path_ = [], start = performance.now();
    const tick = () => {
      const r = document.querySelector(selector)?.getBoundingClientRect(), at = r ? `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}` : '';
      if (at && seen.at(-1) !== at) seen.push(at);
      if (performance.now() - start < 450) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, selector);
  await act();
  await new Promise(resolve => setTimeout(resolve, 550));
  return page.evaluate(() => (window as any).path_ as string[]);
}

it('shows an agent in Draft: comet while it draws, a still line while it thinks, more agents, then what it did for 5 s', async () => {
  const page = await open(draft, false, true); // reduced motion: the end is held just as long
  try {
    await page.waitForSelector('.artboard-label[title="Alpha"], .artboard-label');
    const call = app.turns.begin({ actor: codex, file: draft, kind: 'write', targets: [alpha] });
    await says(page, 'Drawing · Alpha');
    await page.waitForSelector('.working-outline .working-comet');
    const second = app.turns.begin({ actor: grok, file: draft, kind: 'read', targets: [alpha] });
    await says(page, '+1');
    expect(await pill(page)).toContain('Drawing · Alpha'); // the first agent keeps the pill, and its Stop
    expect(await page.$('[aria-label="Stop Codex"]')).not.toBeNull();
    app.turns.end(grok, draft, second.callId, undefined, { settle: true });
    app.turns.end(codex, draft, call.callId);
    await says(page, 'Thinking');
    expect(await page.$('.working-outline')).not.toBeNull();
    expect(await page.$('.working-comet')).toBeNull();
    app.turns.finish(draft, codex.id);
    await says(page, 'Done');
    await new Promise(resolve => setTimeout(resolve, 1500));
    expect(await pill(page)).toContain('Done');
    await page.waitForFunction(() => !document.querySelector('.live-target'), { timeout: 6000 });
    const stopped = app.turns.begin({ actor: codex, file: draft, kind: 'write', targets: [alpha] });
    await says(page, 'Drawing');
    app.turns.stop(draft, codex.id);
    await says(page, 'Stopped');
    app.turns.end(codex, draft, stopped.callId);
  } finally { await page.close(); }
}, 60_000);

it('names the page of work elsewhere, and its jump glides there without selecting', async () => {
  const page = await open(draft);
  try {
    await page.waitForSelector('.artboard-label');
    const call = app.turns.begin({ actor: grok, file: draft, kind: 'write', targets: [beta] });
    await says(page, 'Drawing · Pricing / Beta');
    await page.click('.live-target');
    await says(page, 'Drawing · Beta');
    await page.waitForFunction(() => document.querySelector('.artboard-name')?.textContent === 'Beta');
    expect(await page.$('.selection')).toBeNull();
    // In the built app a 300 ms token reads .3s: the camera must still take its time.
    await new Promise(resolve => setTimeout(resolve, 500));
    await page.mouse.move(700, 450);
    await page.mouse.wheel({ deltaX: 300, deltaY: 200 });
    await new Promise(resolve => setTimeout(resolve, 200));
    expect((await path(page, '.artboard-label', () => page.click('.live-target'))).length).toBeGreaterThan(4);
    app.turns.end(grok, draft, call.callId);
    app.turns.finish(draft, grok.id);
  } finally { await page.close(); }
}, 60_000);

it('keeps a call in Code on show after it ends, glides to its board, and reports a source changed on disk', async () => {
  const page = await open(code, true);
  try {
    await page.waitForSelector('.code-board iframe', { timeout: 30_000 }); // a cold preview process on a busy Mac
    const id = JSON.parse(await readFile(join(root, code, 'chort.json'), 'utf8')).boards[0].id as string;
    await new Promise(resolve => setTimeout(resolve, 2000)); // past the first status poll
    const check = () => app.turns.end(codex, code, app.turns.begin({ actor: codex, file: code, kind: 'check', targets: [id] }).callId, undefined, { settle: true });
    check(); // over in well under a frame
    await says(page, 'Checking · ');
    expect(await page.$('.code-artboard > .working-outline:not(.is-done)')).not.toBeNull();
    expect(await page.$('.code-left .row .glyph, .code-left .code-layer .glyph')).not.toBeNull();
    await page.mouse.move(700, 450);
    await page.mouse.wheel({ deltaX: 200, deltaY: 150 });
    await new Promise(resolve => setTimeout(resolve, 300));
    check();
    expect((await path(page, '.code-board', () => page.click('.live-target'))).length).toBeGreaterThan(4);
    await page.waitForFunction(() => !document.querySelector('.live-target, .working-outline'), { timeout: 5000 });
    await writeFile(join(root, code, board), 'export function Welcome() { return <main style={{ height: 400, background: "#eee" }}>Changed</main>; }\n');
    await says(page, 'Source changed · ');
    expect(await page.$eval('.code-board-size', el => el.textContent)).toBe('Source changed');
    await page.waitForFunction(() => !document.querySelector('.live-target'), { timeout: 6000 });
  } finally { await page.close(); }
}, 60_000);

it('fades a closed dialog out as an inert copy', async () => {
  const page = await open(draft);
  try {
    await page.waitForSelector('.artboard-label');
    const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
    await page.keyboard.down(mod); await page.keyboard.press('Comma'); await page.keyboard.up(mod);
    await page.waitForSelector('.dialog-scrim [role="dialog"]');
    await new Promise(resolve => setTimeout(resolve, 300));
    const copy = page.evaluate(() => new Promise<{ inert: boolean; hidden: string | null; seen: number[] }>(resolve => {
      const seen: number[] = []; let inert = false, hidden: string | null = null;
      const tick = () => {
        const el = document.querySelector<HTMLElement>('.dialog-scrim[inert]');
        if (el) { inert = el.inert; hidden = el.getAttribute('aria-hidden'); seen.push(+getComputedStyle(el).opacity); }
        if (seen.length && !document.querySelector('.dialog-scrim')) return resolve({ inert, hidden, seen });
        requestAnimationFrame(tick);
      };
      tick();
    }));
    await page.keyboard.press('Escape');
    const { inert, hidden, seen } = await copy;
    expect({ inert, hidden }).toEqual({ inert: true, hidden: 'true' });
    expect(seen.filter(opacity => opacity > 0.02 && opacity < 0.98).length, seen.join(' ')).toBeGreaterThanOrEqual(2);
  } finally { await page.close(); }
}, 30_000);
