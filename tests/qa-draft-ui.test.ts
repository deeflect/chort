import { afterAll, beforeAll, beforeEach, afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';

const human = { kind: 'human' as const, id: 'local', name: 'You' };
let workspace: string, app: Awaited<ReturnType<typeof createApplication>>, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Page;
let file: string, code: string, boards: string[], commit: (operation: Operation) => Promise<{ created: string[] }>;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-qa-draft-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace, port });
  ({ file } = await app.files.create('Draft'));
  ({ file: code } = (await app.api('code/create', { name: 'Code' })).body as { file: string });
  const { store } = await app.open.get(file);
  commit = operation => store.commit(human, crypto.randomUUID(), operation) as Promise<{ created: string[] }>;
  await commit({ name: 'setTokens', args: { set: { '--font-sans': 'Inter', '--color-primary-foreground-strong': '#ffffff' } } });
  const parent = Object.keys(store.snapshot().pages)[0];
  boards = [];
  for (let i = 0; i < 4; i++) {
    const { created } = await commit({ name: 'insertNodes', args: { parent, nodes: [{ type: 'frame', name: 'Landing', styles: [
      ['left', `${i % 2 * 900}px`], ['top', `${Math.floor(i / 2) * 700}px`], ['width', '800px'], ['height', '600px'], ['background-color', '#ffffff']] }] } });
    boards.push(created[0]);
  }
  browser = await launchBrowser();
}, 60_000);
beforeEach(async () => {
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
}, 30_000);
afterEach(async () => { await page?.close(); });
afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function open(manualEditing = true, active = file) {
  await page.evaluateOnNewDocument((tabs, active, manualEditing) => {
    localStorage.setItem('chort.ui', JSON.stringify({ tabs, active, manualEditing, onboarded: true }));
  }, [file, code], active, manualEditing);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  if (active === file) await page.waitForSelector('.artboard-label');
}
const textIn = async (styles: [string, string][], text = 'Hello') => (await commit({ name: 'insertNodes', args: { parent: boards[0], nodes: [{ type: 'text', name: 'Copy', text, styles }] } })).created[0];
const pick = (id: string) => page.evaluate(`import('/app/editor/state.ts').then(s => s.select([${JSON.stringify(id)}]))`);
const picked = () => page.$$eval('.layer.is-selected .layer-name', rows => rows.map(row => row.textContent));

it('keeps the selection box on the text while typing, without the browser ring', async () => {
  const id = await textIn([['position', 'absolute'], ['left', '40px'], ['top', '40px'], ['font-size', '40px'], ['color', '#000000']]);
  await open();
  await pick(id);
  await page.focus('.viewport');
  await page.keyboard.press('Enter');
  const read = () => page.evaluate(id => {
    const el = [...document.querySelectorAll('[data-artboard-id]')].map(host => host.shadowRoot!.querySelector(`[data-node-id="${id}"]`)).find(Boolean)!;
    const text = el.getBoundingClientRect(), box = document.querySelector('.selection')!.getBoundingClientRect();
    return { off: Math.abs(text.width - box.width) + Math.abs(text.x - box.x), width: text.width, ring: getComputedStyle(el).outlineStyle, pill: document.querySelector('.selection .size-pill')!.textContent };
  }, id);
  const before = await read();
  await page.keyboard.type('A much longer line');
  await page.waitForFunction(old => document.querySelector('.selection .size-pill')!.textContent !== old, {}, before.pill);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const after = await read();
  expect(after.width).toBeGreaterThan(before.width * 2);
  expect(after.off).toBeLessThan(4); // the box is drawn just outside the text
  expect(after.ring).toBe('none');
  await page.keyboard.press('Escape');
}, 30_000);

it('returns to the original selection when undo removes a duplicate or a group', async () => {
  const id = await textIn([['position', 'absolute'], ['left', '40px'], ['top', '200px']], 'Undo me');
  await commit({ name: 'renameNodes', args: { ids: [id], name: 'Original' } });
  await open();
  await pick(id);
  await page.focus('.viewport');
  const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const press = async (key: 'd' | 'g' | 'z') => { await page.keyboard.down(mod); await page.keyboard.press(key); await page.keyboard.up(mod); };
  const current = () => page.evaluate(`import('/app/store.ts').then(({ client }) => Object.keys(client.documents.get(client.current).doc.nodes).length)`) as Promise<number>;
  const selected = () => page.waitForFunction(() => document.querySelector('.layer.is-selected .layer-name')?.textContent === 'Original' && document.querySelectorAll('.layer.is-selected').length === 1);
  for (const key of ['d', 'g'] as const) {
    const count = await current();
    await press(key);
    await page.waitForFunction(`import('/app/store.ts').then(({ client }) => Object.keys(client.documents.get(client.current).doc.nodes).length > ${count})`);
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400))); // the new layer is selected once the result arrives
    await press('z');
    await page.waitForFunction(`import('/app/store.ts').then(({ client }) => Object.keys(client.documents.get(client.current).doc.nodes).length === ${count})`);
    await selected();
  }
  expect(await picked()).toEqual(['Original']);
}, 30_000);

it('keeps boards in view and the zoom as it was while the window shrinks, and puts them back when it grows', async () => {
  await page.setViewport({ width: 1920, height: 1080 });
  await open();
  const settled = () => page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  const read = () => page.evaluate(() => {
    const view = document.querySelector('.viewport')!.getBoundingClientRect(), rects = [...document.querySelectorAll('[data-artboard-id]')].map(host => host.getBoundingClientRect());
    return { x: Math.round(Math.min(...rects.map(rect => rect.x)) - view.x), y: Math.round(Math.min(...rects.map(rect => rect.y)) - view.y), width: Math.round(rects[0].width) };
  });
  await settled();
  const first = await read();
  for (const [width, height] of [[1280, 800], [1024, 700], [900, 600]]) {
    await page.setViewport({ width, height });
    await settled();
    const now = await read();
    expect(now.width).toBe(first.width);
    expect(now.x, `${width} wide`).toBeGreaterThanOrEqual(0);
    expect(now.y, `${height} tall`).toBeGreaterThanOrEqual(90);
  }
  await page.setViewport({ width: 1920, height: 1080 });
  await settled();
  await page.setViewport({ width: 1600, height: 900 });
  await settled();
  const small = await read();
  await page.setViewport({ width: 1500, height: 800 });
  await settled();
  await page.setViewport({ width: 1600, height: 900 });
  await settled();
  expect(await read()).toEqual(small);
}, 40_000);

it('tabs through the top controls before the canvas and its bottom toolbar', async () => {
  await open(false);
  const order = await page.evaluate(() => {
    const at = (selector: string) => document.querySelector(selector)!;
    return ['.review-nav', '.review-comments', '.viewport', '.dock'].map(at).every((el, i, all) => !i || !!(all[i - 1].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));
  });
  expect(order).toBe(true);
}, 30_000);

it('numbers layer rows of boards that share a name, and offers the file menu in Review', async () => {
  await open(false);
  await page.click('[aria-label="Open project panel"]');
  await page.waitForSelector('.panel-left .layer.is-artboard');
  expect(await page.$$eval('.layer.is-artboard .layer-name', rows => rows.map(row => row.textContent).sort())).toEqual(['Landing', 'Landing (2)', 'Landing (3)', 'Landing (4)']);
  await page.click('.panel-left .file-name');
  expect(await page.$$eval('.menu [role="menuitem"]', items => items.map(item => item.textContent))).toContain('Rename');
}, 30_000);

it('measures the inspector again when the draft mounts after a Code tab', async () => {
  const id = await textIn([['position', 'absolute'], ['left', '40px'], ['top', '300px'], ['font-family', 'var(--font-sans)']], 'Token font');
  await open();
  await pick(id);
  await page.waitForSelector('[aria-label="Font size"]');
  const read = () => page.$eval('.panel-right', panel => ({ size: panel.querySelector<HTMLInputElement>('[aria-label="Font size"]')?.value, raw: panel.textContent!.includes('var(--font-sans)') }));
  const before = await read();
  expect(before).toEqual({ size: '16', raw: false });
  const show = (target: string) => page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(target)}))`);
  await show(code);
  await page.waitForFunction(() => !document.querySelector('.viewport'));
  await show(file);
  await page.waitForSelector('[aria-label="Font size"]');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect(await read()).toEqual(before);
}, 30_000);

it('leaves a shown error behind when the view changes, and keeps one the change itself raised', async () => {
  await open();
  const run = (body: string) => page.evaluate(`import('/app/store.ts').then(s => { ${body} })`);
  await run(`s.setUi({ active: null })`);
  await page.waitForFunction(() => !document.querySelector('.viewport'));
  await run(`s.client.setError(Error('Invalid file name'))`);
  await page.waitForSelector('.app-error');
  await run(`s.openTab(${JSON.stringify(file)})`);
  await page.waitForSelector('.viewport');
  await page.waitForFunction(() => !document.querySelector('.app-error'));
  await run(`s.setUi({ active: null }); s.client.setError(Error('No longer here'))`);
  await page.waitForFunction(() => document.querySelector('.app-error')?.textContent?.includes('No longer here'));
}, 30_000);

it('keeps an open thread clear of the Comments drawer when the window narrows', async () => {
  await commit({ name: 'addComment', args: { nodeId: boards[1], offset: { x: 700, y: 200 }, author: human, at: new Date().toISOString(), text: 'Too tight' } });
  await open(false);
  await page.click('.review-comments [aria-label^="Comments"]');
  await page.waitForSelector('.panel-right.is-over');
  await page.evaluate(() => document.querySelector<HTMLElement>('.pin[data-thread]')!.click());
  await page.waitForSelector('.pin-thread');
  await page.setViewport({ width: 900, height: 600 });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 400)));
  const gap = await page.evaluate(() => {
    const thread = document.querySelector('.pin-thread') as HTMLElement;
    return document.querySelector('.panel-right.is-over')!.getBoundingClientRect().left - thread.getBoundingClientRect().right;
  });
  expect(gap).toBeGreaterThanOrEqual(12);
}, 30_000);
