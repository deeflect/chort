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

async function open(tabs: string[], active: string, mode: 'edit' | 'review' = 'edit') {
  page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((tabs, active, mode) => {
    if (!sessionStorage.getItem('audit.seeded')) {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs, active, ...(mode === 'edit' && { manualEditing: true }) }));
      sessionStorage.setItem('audit.seeded', '1');
    }
  }, tabs, active, mode);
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

it('#5 #15 leaves Cut in a board field to the field, and cut-paste keeps input type and placeholder', async () => {
  const file = await addFile('Form');
  const { created: [input] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Email', tag: 'input', inputType: 'search', placeholder: 'you@example.com', styles: [['width', '200px']] },
  ] } });
  await open([file.file], file.file);
  await page.click('.artboard-label[title="Form"]');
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

const switchEditing = (manualEditing: boolean) => page.evaluate(`import('/app/store.ts').then(store => store.setUi({ manualEditing: ${manualEditing} }))`);

it('defaults to Review, selects boards by label and blocks manual canvas writes', async () => {
  const file = await addFile('Review');
  await open([file.file], file.file, 'review');
  expect(await page.$$eval('.dock button', buttons => buttons.map(button => button.ariaLabel ?? button.textContent).sort())).toEqual(['Comment', 'Edit', 'Hand', 'Review', 'Select']);
  const writes: string[] = [];
  const cdp = await page.createCDPSession();
  cdp.on('Network.webSocketFrameSent', ({ response }) => {
    const message = JSON.parse(response.payloadData);
    if (['op', 'undo', 'redo'].includes(message.type)) writes.push(message.name ?? message.type);
  });
  await cdp.send('Network.enable');
  const label = (await (await page.waitForSelector('.artboard-label'))!.boundingBox())!;
  const drag = async () => {
    const label = (await (await page.waitForSelector('.artboard-label'))!.boundingBox())!;
    await page.mouse.move(label.x + 5, label.y + 8);
    await page.mouse.down();
    await page.mouse.move(label.x + 55, label.y + 38, { steps: 3 });
  };
  await drag();
  await page.mouse.up();
  await expect.poll(() => app.focus.getSelection(file.file)).toEqual([file.board]);
  expect(await page.$('.handle, .ruler, .box-handles')).toBeNull();
  await page.focus('.viewport');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('5');
  await page.keyboard.press('Backspace');
  await page.keyboard.down(MOD);
  await page.keyboard.press('d');
  await page.keyboard.press('z');
  await page.keyboard.up(MOD);
  await page.keyboard.press('r');
  await page.mouse.click(label.x + 50, label.y + 60, { button: 'right' });
  // Right-click opens a menu that only takes the layer out: nothing in it edits.
  expect(await (await page.waitForSelector('[role="menu"][aria-label="Layer"]'))!.$$eval(':scope > .menu-row .menu-label', rows => rows.map(row => row.textContent))).toEqual(['Copy as', 'Export', 'Code']);
  await page.keyboard.press('Escape');
  expect(await page.$('.menu, .tool-rect')).toBeNull();
  const copied = await page.evaluate(() => {
    const view = document.querySelector('.viewport')!, data = new DataTransfer();
    const send = (type: string) => view.dispatchEvent(new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data }));
    send('copy');
    const html = data.getData('text/html');
    send('cut');
    send('paste');
    data.items.add(new File(['<svg/>'], 'art.svg', { type: 'image/svg+xml' }));
    view.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: data }));
    return html;
  });
  expect(copied).toContain(file.board);
  await page.click('.dock [aria-label="Hand"]');
  const camera = () => page.$eval('.editor-canvas', el => (el as HTMLElement).style.transform);
  const before = await camera();
  await page.mouse.move(label.x + 60, label.y + 60);
  await page.mouse.down();
  await page.mouse.move(label.x + 120, label.y + 90, { steps: 3 });
  await page.mouse.up();
  await expect.poll(camera).not.toBe(before);
  await page.keyboard.down('Shift');
  await page.keyboard.press('Digit1');
  await page.keyboard.up('Shift');
  await switchEditing(true);
  await page.waitForSelector('.handle');
  await drag();
  await switchEditing(false);
  await page.waitForSelector('.tool-select');
  await page.mouse.up();
  await file.commit({ name: 'setStyles', args: { ids: [file.board], set: [['width', '400px']] } }, agent);
  await page.waitForFunction(() => document.querySelector('.artboard-size')?.textContent?.includes('400'));
  expect(writes).toEqual([]);
  expect(styleOf(file, file.board, 'left')).toBe('30px');
}, 20_000);

it('selects a nested Draft layer in Review without moving it or starting a comment or edit', async () => {
  const file = await addFile('Pointer');
  const { created: [frame] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [{ type: 'frame', name: 'Row', styles: [] }] } });
  const { created: [text] } = await file.commit({ name: 'insertNodes', args: { parent: frame, nodes: [{ type: 'text', name: 'Title', text: 'Select me', styles: [] }] } });
  const before = file.store.snapshot();
  await open([file.file], file.file, 'review');
  const layer = `[data-artboard-id="${file.board}"] >>> [data-node-id="${text}"]`;
  expect(await page.$('.dock [aria-label="Select"]')).not.toBeNull();
  await page.click('.dock [aria-label="Select"]');
  await page.click(layer, {count: 2});
  await expect.poll(() => app.focus.getSelection(file.file)).toEqual([text]);
  expect(await page.$eval(layer, el => (el as HTMLElement).isContentEditable)).toBe(false);
  const box = (await (await page.waitForSelector(layer))!.boundingBox())!;
  await page.mouse.move(box.x + 4, box.y + 5);
  await page.mouse.down();
  await page.mouse.move(box.x + 50, box.y + 80, {steps:4});
  await page.mouse.up();
  await page.mouse.click(box.x + 4, box.y + 5, {button:'right'});
  // Right-click opens a menu that only takes the layer out: nothing in it edits.
  expect(await (await page.waitForSelector('[role="menu"][aria-label="Layer"]'))!.$$eval(':scope > .menu-row .menu-label', rows => rows.map(row => row.textContent))).toEqual(['Copy as', 'Export', 'Code']);
  // Its Code choices open their dialog in Review too.
  await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.menu-row')].find(row => row.textContent?.trim().startsWith('Code'))!.click());
  await page.waitForFunction(() => [...document.querySelectorAll('.menu-row')].some(row => row.textContent?.includes('Create from draft')));
  await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.menu-row')].find(row => row.textContent?.includes('Create from draft'))!.click());
  await page.waitForSelector('[role="dialog"][aria-label="Create from draft"]');
  await page.click('[role="dialog"][aria-label="Create from draft"] [aria-label="Close"]');
  await page.waitForFunction(() => !document.querySelector('[role="dialog"]'));
  await page.keyboard.press('Backspace');
  expect(await page.$('.menu, .pin-shell textarea, .handle, .box-handles')).toBeNull();
  await page.keyboard.press('h');
  await page.waitForSelector('.tool-hand');
  await page.keyboard.press('v');
  await page.waitForSelector('.tool-select');
  await page.mouse.click(120, 160);
  await expect.poll(() => app.focus.getSelection(file.file)).toEqual([]);
  expect(file.store.snapshot()).toEqual(before);
  await page.keyboard.press('c');
  await page.click(layer);
  await page.waitForSelector('.pin-shell textarea[aria-label="Comment"]');
}, 20_000);

it('keeps Review comments active across posting, replying, resolving, cancellation and mode switches', async () => {
  const file = await addFile('Feedback');
  const { created: [text] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Heading', text: 'Heading', styles: [['font-size', '24px']] },
  ] } });
  await open([file.file], file.file, 'review');
  await page.keyboard.press('c');
  await page.waitForSelector('.tool-comment');
  const field = '.pin-shell textarea[aria-label="Comment"]';
  const layer = `[data-artboard-id="${file.board}"] >>> [data-node-id="${text}"]`;
  await page.click(layer, { count: 2 });
  await page.waitForSelector(field);
  expect(await page.$eval(layer, el => (el as HTMLElement).isContentEditable)).toBe(false);
  await page.type(field, 'Move heading!');
  await page.keyboard.press('Backspace');
  await switchEditing(true);
  await page.waitForSelector('.dock [aria-label="Move"]');
  await switchEditing(false);
  await page.waitForSelector('.tool-comment');
  expect(await page.$eval(field, el => (el as HTMLTextAreaElement).value)).toBe('Move heading');
  await page.focus(field);
  await page.keyboard.press('Enter');
  const threads = () => Object.values(file.store.snapshot().comments);
  await expect.poll(() => threads()[0]).toMatchObject({ nodeId: text, messages: [{ text: 'Move heading' }] });
  // Posting collapses to the new pin: the comment tool stays, no thread pops open and the drawer stays shut.
  const pin = `.pin[data-thread="${threads()[0].id}"]`;
  await page.waitForSelector(field, { hidden: true });
  await page.waitForSelector(pin);
  expect(await page.$('.pin-thread, aside[aria-label="Comments"]')).toBeNull();
  expect(await page.$('.tool-comment')).toBeTruthy();
  await page.click(pin);
  const reply = '.pin-thread textarea[aria-label="Reply"]';
  await page.waitForSelector(reply);
  await page.focus(reply);
  await page.keyboard.down(MOD);
  await page.keyboard.press('z');
  await page.keyboard.up(MOD);
  await page.type(reply, 'Confirmed');
  await page.keyboard.press('Enter');
  await expect.poll(() => threads()[0]?.messages[1]?.text).toBe('Confirmed');
  await page.click('.pin-thread [aria-label="Resolve"]');
  await expect.poll(() => threads()[0]?.status).toBe('resolved');
  const view = (await (await page.waitForSelector('.viewport'))!.boundingBox())!;
  const blank = () => page.mouse.click(view.x + 35, view.y + view.height - 70);
  await blank();
  await page.waitForSelector(field);
  await page.keyboard.press('Escape');
  await page.waitForSelector(field, { hidden: true });
  await blank();
  await page.waitForSelector(field);
  await page.type(field, 'Page comment');
  await page.keyboard.press('Enter');
  await expect.poll(() => threads().find(thread => thread.nodeId === file.first)?.messages[0].text).toBe('Page comment');
  expect(await page.$('.tool-comment')).toBeTruthy();
}, 40_000);

it('hides a board label that would sit on the artwork of the board above it', async () => {
  const file = await addFile('Upper');
  const { created: [lowerId] } = await file.commit({ name: 'insertNodes', args: { parent: file.first, nodes: [
    { type: 'frame', name: 'Lower', styles: [['left', '30px'], ['top', '330px'], ['width', '300px'], ['height', '300px']] },
  ] } });
  await open([file.file], file.file, 'review');
  await page.waitForSelector('.artboard-label[title="Lower"]');
  const hit = await page.evaluate(id => {
    const [upper, lower] = ['Upper', 'Lower'].map(name => document.querySelector(`.artboard-label[title="${name}"]`)!);
    const top = document.querySelector(`[data-artboard-id="${id}"]`)!.getBoundingClientRect().top;
    const at = document.elementFromPoint(lower.getBoundingClientRect().left + 10, top - 8);
    return { upper: upper.className, lower: lower.className, label: !!at?.closest('.artboard-label') };
  }, lowerId);
  expect(hit).toEqual({ upper: 'artboard-label', lower: 'artboard-label is-covered', label: false });
}, 20_000);

it('anchors a point and a framed comment to the intended Draft at 2× device scale', async () => {
  const file = await addFile('Retina');
  const { created: [gate] } = await file.commit({ name: 'insertNodes', args: { parent: file.board, nodes: [
    { type: 'text', name: 'Gate', text: 'Gate 6', styles: [['font-size', '24px']] },
  ] } });
  await open([file.file], file.file, 'review');
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
  await page.keyboard.press('c');
  await page.waitForSelector('.tool-comment');
  expect(await page.evaluate(() => window.devicePixelRatio)).toBe(2);
  const board = `[data-artboard-id="${file.board}"]`;
  const field = '.pin-shell textarea[aria-label="Comment"]';
  const post = async (text: string, count: number) => {
    await page.waitForSelector(field);
    await page.type(field, text);
    await page.keyboard.press('Enter');
    await expect.poll(() => Object.keys(file.store.snapshot().comments).length).toBe(count);
    await page.waitForSelector(field, { hidden: true });
  };
  await page.click(board + ` >>> [data-node-id="${gate}"]`);
  await post('Change the gate', 1);
  const box = (await (await page.waitForSelector(board))!.boundingBox())!;
  const zoom = box.width / 300;
  await page.mouse.move(box.x + 40 * zoom, box.y + 100 * zoom);
  await page.mouse.down();
  await page.mouse.move(box.x + 160 * zoom, box.y + 180 * zoom, { steps: 4 });
  await page.mouse.up();
  await post('Loosen the spacing', 2);
  const comments = Object.values(file.store.snapshot().comments);
  expect(comments.map(c => c.nodeId)).toEqual([gate, file.board]);
  expect(comments[1].region).toEqual({ x: 40, y: 100, width: 120, height: 80 });
});
