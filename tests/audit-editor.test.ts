import { afterAll, afterEach, beforeAll, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';

const human = { kind: 'human' as const, id: 'local', name: 'You' };
const agent = { kind: 'agent' as const, id: 'other', name: 'Agent' };
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
let workspace: string;
let app: Awaited<ReturnType<typeof createApplication>>;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;

async function addFile(name: string) {
  const { file } = await app.files.create(name);
  const { store } = await app.open.get(file);
  const first = Object.keys(store.snapshot().pages)[0];
  const commit = (operation: Operation, actor: typeof human | typeof agent = human) => store.commit(actor, crypto.randomUUID(), operation);
  const { created: [board] } = await commit({ name: 'insertNodes', args: { parent: first, nodes: [{
    type: 'frame', name, styles: [['left', '30px'], ['top', '20px'], ['width', '300px'], ['height', '300px']],
  }] } });
  return { file, store, board, first, commit };
}
type File = Awaited<ReturnType<typeof addFile>>;
const styleOf = (file: File, id: string, name: string) => file.store.snapshot().nodes[id]?.styles.find(([key]) => key === name)?.[1];

async function open(tabs: string[], active: string) {
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((tabs, active) => {
    if (!sessionStorage.getItem('audit.seeded')) {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs, active }));
      sessionStorage.setItem('audit.seeded', '1');
    }
  }, tabs, active);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForSelector('.artboard-label');
}

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-audit-editor-'));
  const portProbe = createServer();
  await new Promise<void>(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const address = portProbe.address();
  if (!address || typeof address === 'string') throw Error('Test port unavailable');
  await new Promise<void>(resolve => portProbe.close(() => resolve()));
  app = await createApplication({ workspace, port: address.port });
  browser = await launchBrowser();
}, 30_000);

afterEach(async () => { if (page && !page.isClosed()) await page.close().catch(() => {}); }); // #8 closes its own page

afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function editText(name: string) {
  await page.click('.layer.is-artboard .layer-chevron');
  await page.click(`.layer-name[title="${name}"]`);
  await page.focus('.viewport');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.shadowRoot?.activeElement?.matches('[contenteditable="true"]'));
}

it('#2 keeps a text draft and its caret through another client\'s style-only update', async () => {
  const file = await addFile('Draft');
  const { created: [id] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Draft text', text: 'Old value', styles: [['font-size', '20px']] },
  ] } });
  await open([file.file], file.file);
  await editText('Draft text');
  await page.keyboard.type('Typed draft');
  const caret = () => page.evaluate(() => {
    const root = document.activeElement!.shadowRoot! as ShadowRoot & { getSelection(): Selection };
    const el = root.activeElement as HTMLElement, sel = root.getSelection();
    return { text: el.textContent, editable: el.isContentEditable, offset: sel.anchorOffset, collapsed: sel.isCollapsed, node: sel.anchorNode === el.firstChild };
  });
  await page.evaluate(() => {
    const root = document.activeElement!.shadowRoot! as ShadowRoot & { getSelection(): Selection };
    const el = root.activeElement as HTMLElement, range = document.createRange();
    range.setStart(el.firstChild!, 5); range.collapse(true);
    root.getSelection().removeAllRanges(); root.getSelection().addRange(range);
  });
  await file.commit({ name: 'setStyles', args: { ids: [id], set: [['color', 'rgb(255, 0, 0)']] } }, agent);
  await page.waitForFunction(id => (document.activeElement!.shadowRoot!.querySelector(`[data-node-id="${id}"]`) as HTMLElement).style.color === 'rgb(255, 0, 0)', {}, id);
  expect(await caret()).toEqual({ text: 'Typed draft', editable: true, offset: 5, collapsed: true, node: true });
  expect(await page.evaluate(id => getComputedStyle(document.activeElement!.shadowRoot!.querySelector(`[data-node-id="${id}"]`) as HTMLElement).userSelect, id)).toBe('text');
  await page.keyboard.type('X');
  await page.keyboard.press('Enter');
  await expect.poll(() => file.store.snapshot().nodes[id].text).toBe('TypedX draft');
  expect(styleOf(file, id, 'color')).toBe('rgb(255, 0, 0)');
  await page.reload();
  const rendered = await page.waitForSelector(`[data-artboard-id="${file.board}"] >>> [data-node-id="${id}"]`);
  expect(await rendered!.evaluate(el => [el.textContent, (el as HTMLElement).style.color])).toEqual(['TypedX draft', 'rgb(255, 0, 0)']);
}, 20_000);

it('#3 cancels a board drag when its file closes and commits an uninterrupted one', async () => {
  const a = await addFile('Drag A'), b = await addFile('Drag B');
  expect(a.board).toBe(b.board);
  await open([a.file, b.file], a.file);
  const label = async (name: string) => { const box = (await (await page.waitForSelector(`.artboard-label[title="${name}"]`))!.boundingBox())!; return { x: box.x + 10, y: box.y + 8 }; };
  const from = await label('Drag A');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 50, from.y + 20, { steps: 4 });
  await page.keyboard.down(MOD); await page.keyboard.press('w'); await page.keyboard.up(MOD);
  await page.waitForSelector('.artboard-label[title="Drag B"]');
  await page.mouse.move(from.x + 100, from.y + 30, { steps: 4 });
  await page.mouse.up();
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect([styleOf(a, a.board, 'left'), styleOf(a, a.board, 'top')]).toEqual(['30px', '20px']);
  expect([styleOf(b, b.board, 'left'), styleOf(b, b.board, 'top')]).toEqual(['30px', '20px']);
  const start = await label('Drag B');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 100, start.y + 30, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => styleOf(b, b.board, 'left')).not.toBe('30px');
  expect(styleOf(a, a.board, 'left')).toBe('30px');
}, 20_000);

it('cancelling a pan on tab close does not overwrite the next file\'s camera', async () => {
  const a = await addFile('Pan A'), b = await addFile('Pan B');
  await open([a.file, b.file], b.file);
  // Seed File B's camera with a distinct offset so any overwrite from File A is obvious.
  const cam = () => page.evaluate(() => (document.querySelector('.editor-canvas') as HTMLElement).style.transform);
  await page.mouse.move(400, 400);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(650, 550, { steps: 3 });
  await page.mouse.up({ button: 'middle' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const bCam = await cam();
  await page.click('[role="tab"][title="Pan A"]');
  await page.waitForSelector('.artboard-label[title="Pan A"]');
  expect(await cam()).not.toBe(bCam);
  await page.mouse.move(400, 400);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(460, 440, { steps: 3 });
  await page.keyboard.down(MOD); await page.keyboard.press('w'); await page.keyboard.up(MOD);
  await page.waitForSelector('.artboard-label[title="Pan B"]');
  await page.mouse.up({ button: 'middle' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  expect(await cam()).toBe(bCam);
}, 20_000);

it('#5 #15 leaves Cut in Preview to the preview (input or non-input), and cut-paste keeps input type and placeholder', async () => {
  const file = await addFile('Form');
  const { created: [input] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Email', tag: 'input', inputType: 'search', placeholder: 'you@example.com', styles: [['width', '200px']] },
  ] } });
  await open([file.file], file.file);
  await page.click('.artboard-label[title="Form"]');
  await page.click('button[aria-label="Preview"]');
  // Pressing Cut in Interactive Preview even when focus is not inside an input must not delete the board.
  const nonInputCut = await page.evaluate(() => {
    const data = new DataTransfer(), event = new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: data });
    document.dispatchEvent(event);
    return { prevented: event.defaultPrevented, html: data.getData('text/html') };
  });
  expect(nonInputCut).toEqual({ prevented: false, html: '' });
  expect(file.store.snapshot().nodes[file.board]).toBeDefined();
  const field = `[data-artboard-id="${file.board}"] >>> [data-node-id="${input}"]`;
  await (await page.waitForSelector(field))!.evaluate(el => {
    const input = el as HTMLInputElement;
    input.focus(); input.value = 'hello world'; input.setSelectionRange(0, 5);
    const data = new DataTransfer(), event = new ClipboardEvent('cut', { bubbles: true, cancelable: true, composed: true, clipboardData: data });
    input.dispatchEvent(event);
    document.documentElement.dataset.cut = JSON.stringify({ prevented: event.defaultPrevented, html: data.getData('text/html') });
  });
  expect(await page.evaluate(() => JSON.parse(document.documentElement.dataset.cut!))).toEqual({ prevented: false, html: '' });
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect(file.store.snapshot().nodes[file.board]).toBeDefined();

  await page.keyboard.press('Escape');
  await page.click('.artboard-label[title="Form"]');
  await page.evaluate(() => {
    const data = new DataTransfer(), target = document.querySelector<HTMLElement>('.viewport')!;
    target.focus();
    target.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: data }));
    (window as Window & { cutData?: DataTransfer }).cutData = data;
  });
  await expect.poll(() => !!file.store.snapshot().nodes[file.board]).toBe(false);
  await page.waitForSelector(`[data-artboard-id="${file.board}"]`, { hidden: true });
  await page.evaluate(() => document.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: (window as Window & { cutData?: DataTransfer }).cutData! })));
  const pasted = () => Object.values(file.store.snapshot().nodes).find(node => node.tag === 'input');
  await expect.poll(pasted, { timeout: 5000 }).toMatchObject({ inputType: 'search', placeholder: 'you@example.com' });
  const rendered = await page.waitForSelector(`[data-artboard-id="${pasted()!.parent}"] >>> [data-node-id="${pasted()!.id}"]`);
  expect(await rendered!.evaluate(el => [(el as HTMLInputElement).type, (el as HTMLInputElement).placeholder])).toEqual(['search', 'you@example.com']);
}, 20_000);

it('#18 arrow nudges leave a locked board and move an unlocked one', async () => {
  const file = await addFile('Nudge');
  await file.commit({ name: 'lockNodes', args: { ids: [file.board], locked: true } });
  await open([file.file], file.file);
  await page.click('.layer-name[title="Nudge"]');
  await expect.poll(() => app.focus.getSelection(file.file)).toEqual([file.board]);
  await page.focus('.viewport');
  await page.keyboard.press('ArrowRight');
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
  expect(styleOf(file, file.board, 'left')).toBe('30px');
  await file.commit({ name: 'lockNodes', args: { ids: [file.board], locked: false } });
  await page.focus('.viewport');
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => styleOf(file, file.board, 'left')).toBe('31px');
}, 20_000);

it('#20 Enter and Space on a tab Close button close that tab; arrows still move between tabs', async () => {
  const files = [await addFile('Tab 1'), await addFile('Tab 2'), await addFile('Tab 3'), await addFile('Tab 4')];
  await open(files.map(file => file.file), files[0].file);
  const tabs = () => page.$$eval('[role="tab"].tab', tabs => tabs.map(tab => tab.getAttribute('title')));
  await page.focus('[aria-label="Close Tab 1"]');
  await page.keyboard.press('Enter');
  await expect.poll(tabs).toEqual(['Tab 2', 'Tab 3', 'Tab 4']);
  const active = () => page.$eval('[role="tab"].is-active', tab => tab.getAttribute('title'));
  await page.focus(`[aria-label="Close ${await active()}"]`);
  const closing = await active();
  await page.keyboard.press(' ');
  await expect.poll(tabs).toHaveLength(2);
  expect(await tabs()).not.toContain(closing);
  const [left, right] = await tabs();
  await page.click(`[role="tab"][title="${left}"]`);
  await page.focus('[role="tab"].is-active');
  await page.keyboard.press('ArrowRight');
  await expect.poll(active).toBe(right);
  await page.keyboard.press('ArrowLeft');
  await expect.poll(active).toBe(left);
}, 20_000);

it('#8 commits the active text edit when the page closes', async () => {
  const file = await addFile('Closing');
  const { created: [id] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Closing text', text: 'Old value', styles: [['font-size', '20px']] },
  ] } });
  await open([file.file], file.file);
  await editText('Closing text');
  await page.keyboard.type('Typed before close');
  await page.close({ runBeforeUnload: true });
  await expect.poll(() => file.store.snapshot().nodes[id].text).toBe('Typed before close');
}, 20_000);
