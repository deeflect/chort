import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { createDocumentFile } from '../src/core/doc/file.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';
import type { DesktopMenuCommand, DesktopMenuState } from '../src/web/desktop.d.ts';

const human = { kind: 'human' as const, id: 'local', name: 'You' };
const guides = [{ axis: 'x' as const, at: 40 }];
const grids = [{ kind: 'grid' as const, size: 8 }, { kind: 'grid' as const, size: 64 }];
let workspace: string;
let app: Awaited<ReturnType<typeof createApplication>>;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
let guideWrites: string[];

async function addFile(name: string) {
  const { file } = await app.files.create(name);
  const { store } = await app.open.get(file);
  const first = Object.keys(store.snapshot().pages)[0];
  const commit = (operation: Operation) => store.commit(human, crypto.randomUUID(), operation);
  const { created: [board] } = await commit({ name: 'insertNodes', args: { parent: first, nodes: [{
    type: 'frame', name, styles: [['width', '250px'], ['height', 'fit-content']],
    guides, grids, children: [{ type: 'frame', name: 'Content', styles: [['height', '310px']] }],
  }] } });
  return { file, store, board, first, commit };
}

let alpha: Awaited<ReturnType<typeof addFile>>, bravo: typeof alpha;
let baseline: Set<string>[];
// Nodes a test added under a board; afterEach removes them so a failed or timed-out test never leaks into the next.
const strays = (file: typeof alpha, known: Set<string>) =>
  Object.values(file.store.snapshot().nodes).filter(node => node.parent === file.board && !known.has(node.id)).map(node => node.id);

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-editor-'));
  const legacy = join(workspace, 'Old tab.aiui');
  await mkdir(legacy);
  const doc = emptyDoc();
  doc.pages.p1 = { id: 'p1', name: 'Saved page', order: 'a', background: '#fff' };
  doc.nextId = 2;
  await createDocumentFile(join(legacy, 'doc.json')).save(doc);
  const portProbe = createServer();
  await new Promise<void>(resolve => portProbe.listen(0, '127.0.0.1', resolve));
  const address = portProbe.address();
  if (!address || typeof address === 'string') throw Error('Test port unavailable');
  await new Promise<void>(resolve => portProbe.close(() => resolve()));
  app = await createApplication({ workspace, port: address.port });
  alpha = await addFile('Alpha');
  await alpha.commit({ name: 'addPage', args: { name: 'Second' } });
  bravo = await addFile('Bravo');
  baseline = [alpha, bravo].map(file => new Set(Object.keys(file.store.snapshot().nodes)));
  browser = await launchBrowser();
}, 30_000);

beforeEach(async () => {
  page = await browser.newPage();
  guideWrites = [];
  const cdp = await page.createCDPSession();
  cdp.on('Network.webSocketFrameSent', ({ response }) => {
    if (response.payloadData.includes('"name":"setGuides"')) guideWrites.push(response.payloadData);
  });
  await cdp.send('Network.enable');
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument((first, second) => {
    localStorage.setItem('chort.ui', JSON.stringify({ tabs: [second, first], active: first }));
    localStorage.setItem('chort.view', JSON.stringify({ rulers: true }));
  }, alpha.file, bravo.file);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForSelector('.guide-hit');
}, 30_000);

afterEach(async () => {
  await page?.close();
  for (const [index, file] of [alpha, bravo].entries()) {
    const ids = strays(file, baseline[index]);
    if (ids.length) await file.commit({ name: 'removeNodes', args: { ids } });
  }
});

afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function startGuideDrag() {
  await page.waitForSelector('.guide-hit', { visible: true });
  const point = await page.evaluate(() => {
    const guide = document.querySelector('.guide-hit')!;
    const box = guide.getBoundingClientRect();
    const at = { bubbles: true, pointerId: 1, clientX: box.x, clientY: box.y + 30 };
    guide.dispatchEvent(new PointerEvent('pointerdown', at));
    const to = { ...at, clientX: at.clientX + 20 };
    window.dispatchEvent(new PointerEvent('pointermove', to));
    return to;
  });
  await page.waitForSelector('.mark-pill');
  return point;
}

async function releaseGuide(at: PointerEventInit) {
  await page.evaluate(point => window.dispatchEvent(new PointerEvent('pointerup', point)), at);
}

it('restores the active legacy tab and view preferences after a workspace upgrade', async () => {
  const upgrade = await browser.newPage();
  try {
    await upgrade.evaluateOnNewDocument(() => {
      localStorage.removeItem('chort.ui');
      localStorage.removeItem('chort.view');
      localStorage.setItem('aiui.ui', JSON.stringify({ tabs: ['Old tab.aiui', 'Bravo.chort'], active: 'Old tab.aiui', layout: 'list' }));
      localStorage.setItem('aiui.view', JSON.stringify({ rulers: true }));
    });
    await gotoWorker(upgrade, `http://127.0.0.1:${app.port}/`);
    await upgrade.waitForSelector('[role="tab"][title="Old tab"][aria-selected="true"]');
    await upgrade.waitForSelector('[role="tab"][title="Bravo"]');
    expect(await upgrade.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!))).toMatchObject({
      tabs: ['Old tab.chort', 'Bravo.chort'], active: 'Old tab.chort', layout: 'list',
    });
    await upgrade.waitForSelector('.ruler');
  } finally { await upgrade.close(); }
});

it('switches from Comments to Notes and copies the current notes after an edit', async () => {
  const board = bravo.store.snapshot().nodes[bravo.board];
  const layer = Object.values(bravo.store.snapshot().nodes).find(node => node.parent === board.id)!;
  await bravo.commit({ name: 'setNote', args: { id: board.id, note: 'Board note.' } });
  await page.click('[role="tab"][title="Bravo"]');
  await page.waitForSelector('.artboard-label[title="Bravo"]');
  const comments = '[role="tab"][data-value="comments"]', notes = '[role="tab"][data-value="notes"]';
  await page.click(comments);
  await page.waitForSelector('[aria-label="Search comments"]');
  await page.click(notes);
  await page.waitForSelector('.note-entry.is-board');
  expect(await page.$eval('.note-entry.is-board .note-text', entry => entry.textContent)).toBe('Board note.');
  await bravo.commit({ name: 'setNote', args: { id: layer.id, note: 'New layer note.' } });
  await page.waitForSelector('.note-entry.is-layer');
  expect(await page.$eval('.note-entry.is-layer .note-text', entry => entry.textContent)).toBe('New layer note.');
  await page.evaluate(() => {
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value: async (text: string) => { document.documentElement.dataset.notesClipboard = text; },
    });
  });
  await page.click('.notes-head button');
  const markdown = await page.evaluate(() => document.documentElement.dataset.notesClipboard);
  expect(markdown).toContain('## Bravo\nBoard note.\n- **Content:** New layer note.\n');
  await page.click(comments);
  await page.waitForSelector('[aria-label="Search comments"]');
  await page.click(notes);
  await page.waitForSelector('.note-entry.is-layer');
});

it('renders both square grids and remeasures the fit-content board on page return', async () => {
  const geometry = () => [...document.querySelectorAll<HTMLElement>('.layout-cells')].map(cell => [cell.style.backgroundSize, cell.parentElement!.style.height]);
  const before = await page.evaluate(geometry);
  expect(before).toHaveLength(2);
  expect(before[0][0]).not.toBe(before[1][0]);
  expect(parseFloat(before[0][1])).toBeCloseTo(parseFloat(before[0][0]) / 8 * 310);
  await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.page-button')].find(button => button.textContent?.trim() === 'Second')!.click());
  await page.waitForSelector('.guide-hit', { hidden: true });
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('.page-button')!.click());
  await page.waitForSelector('.guide-hit');
  // The editor's post-mount measurement redraw is scheduled on the next frame.
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  expect(await page.evaluate(geometry)).toEqual(before);
});

it('cancels a dragged guide when the guide disappears or the active file closes', async () => {
  const errors: unknown[] = [];
  page.on('pageerror', error => { errors.push(error); });
  expect(alpha.board).toBe(bravo.board);
  const removed = await startGuideDrag();
  await alpha.commit({ name: 'batch', args: { operations: [
    { name: 'setGuides', args: { id: alpha.board, guides: [] } },
    { name: 'renameNodes', args: { ids: [alpha.board], name: 'Guide removed' } },
  ] } });
  await page.waitForSelector('.artboard-label[title="Guide removed"]');
  await releaseGuide(removed);
  await page.waitForSelector('.mark-pill', { hidden: true });
  expect(alpha.store.snapshot().nodes[alpha.board].guides).toBeUndefined();
  await alpha.commit({ name: 'setGuides', args: { id: alpha.board, guides } });
  await page.waitForSelector('.guide-hit');
  const transform = await page.$eval('.guide-hit', guide => (guide as HTMLElement).style.transform);
  await alpha.commit({ name: 'setGuides', args: { id: alpha.board, guides: [{ axis: 'x', at: 80 }] } });
  await page.waitForFunction(previous => {
    const guide = document.querySelector<HTMLElement>('.guide-hit');
    return guide && guide.style.transform !== previous;
  }, {}, transform);
  const undone = await startGuideDrag();
  await page.evaluate(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'z', code: 'KeyZ', metaKey: mac, ctrlKey: !mac }));
  });
  await page.waitForSelector('.mark-pill', { hidden: true });
  await releaseGuide(undone);
  await expect.poll(() => alpha.store.snapshot().nodes[alpha.board].guides).toEqual(guides);
  await page.waitForFunction(previous => document.querySelector<HTMLElement>('.guide-hit')?.style.transform === previous, {}, transform);
  const closed = await startGuideDrag();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('[aria-label="Close Alpha"]')!.click());
  await page.waitForSelector('.artboard-label[title="Bravo"]');
  await releaseGuide(closed);
  await page.waitForSelector('.mark-pill', { hidden: true });
  expect(bravo.store.snapshot().nodes[bravo.board].guides).toEqual(guides);
  const moved = await startGuideDrag();
  await releaseGuide(moved);
  await expect.poll(() => bravo.store.snapshot().nodes[bravo.board].guides).not.toEqual(guides);
  await expect.poll(() => guideWrites.map(write => JSON.parse(write).file)).toEqual([bravo.file]);
  expect(errors).toEqual([]);
});

it('preserves guides and grids through the cut and paste events', async () => {
  const original = bravo.store.snapshot().nodes[bravo.board];
  await page.click('[role="tab"][title="Bravo"]');
  await page.waitForSelector('.artboard-label[title="Bravo"]');
  await page.click('.artboard-label[title="Bravo"]');
  await page.evaluate(() => {
    const data = new DataTransfer();
    const target = document.querySelector<HTMLElement>('.viewport')!;
    target.focus();
    target.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: data }));
    (window as Window & { cutData?: DataTransfer }).cutData = data;
  });
  await expect.poll(() => !!bravo.store.snapshot().nodes[bravo.board]).toBe(false);
  await page.waitForSelector(`[data-artboard-id="${bravo.board}"]`, { hidden: true });
  await page.evaluate(() => {
    const data = (window as Window & { cutData?: DataTransfer }).cutData!;
    document.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  });
  await expect.poll(() => Object.values(bravo.store.snapshot().nodes).find(node => node.parent === bravo.first)).toMatchObject({
    guides: original.guides, grids: original.grids,
  });
});

it.each(['keyboard', 'context menu', 'cut'])('keeps the canvas stable while a %s deletion waits to commit', async method => {
  const { created: [layer, child] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{
    type: 'frame', name: 'Delete target', styles: [['position', 'absolute'], ['left', '100px'], ['top', '70px'], ['width', '100px'], ['height', '80px'], ['background-color', 'red']],
    children: [{ type: 'frame', name: 'Nested', styles: [] }],
  }] } });
  const selector = `[data-artboard-id="${alpha.board}"] >>> [data-node-id="${layer}"]`;
  const target = (await page.waitForSelector(selector))!;
  const bounds = (await target.boundingBox())!;
  const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.waitForSelector('.hover-outline');
  await page.mouse.click(x, y);
  await page.waitForSelector('.selection');
  await page.waitForSelector('.hover-outline', { hidden: true });

  const switched = method === 'context menu';
  const otherBoard = Object.values(bravo.store.snapshot().nodes).find(node => node.parent === bravo.first)!.id;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const queued = alpha.store.exclusive(() => gate);
  try {
    if (method === 'keyboard') await page.keyboard.press('Backspace');
    else if (method === 'context menu') {
      await page.mouse.click(x, y, { button: 'right' });
      await page.waitForSelector('[role="menu"][aria-label="Layer"]');
      await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.menu-row')].find(row => row.querySelector('.menu-label')?.textContent === 'Delete')!.click());
    } else await page.evaluate(() => document.querySelector('.viewport')!.dispatchEvent(new ClipboardEvent('cut', { bubbles: true, cancelable: true, clipboardData: new DataTransfer() })));
    await expect.poll(() => app.turns.get(alpha.file).some(turn => turn.state === 'running' && turn.targets.includes(layer))).toBe(true);
    // Both frames can paint before the queued write is released.
    expect(await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve({
      selected: !!document.querySelector('.selection'), hovered: !!document.querySelector('.hover-outline'),
    })))))).toEqual({ selected: true, hovered: false });
    if (switched) {
      await page.click('[role="tab"][title="Bravo"]');
      await page.waitForSelector('.artboard-label[title="Bravo"]');
      await page.click('.artboard-label[title="Bravo"]');
      await expect.poll(() => app.focus.getSelection(bravo.file)).toEqual([otherBoard]);
    }
  } finally { release(); await queued; }

  if (switched) {
    await expect.poll(() => alpha.store.snapshot().nodes[layer]).toBeUndefined();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(app.focus.getSelection(bravo.file)).toEqual([otherBoard]);
    await page.click('[role="tab"][title="Alpha"]');
  }
  await page.waitForSelector(selector, { hidden: true });
  await page.waitForSelector('.selection', { hidden: true });
  expect(await page.$('.hover-outline')).toBeNull();
  expect(alpha.store.snapshot().nodes[child]).toBeUndefined();
  await alpha.store.undo();
  await page.waitForSelector(selector);
  expect(await page.$('.selection, .hover-outline')).toBeNull();
});

it('keeps the selected layer and shows the error when its deletion is rejected', async () => {
  const { created: [main] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{
    type: 'frame', name: 'Source', styles: [['position', 'absolute'], ['left', '20px'], ['top', '220px']],
    children: [{ type: 'frame', name: 'Instance child', styles: [['width', '60px'], ['height', '40px']] }],
  }] } });
  await alpha.commit({ name: 'createComponent', args: { id: main } });
  const { created: [instance, child] } = await alpha.commit({ name: 'insertInstance', args: {
    component: main, parent: alpha.board, styles: { set: [['left', '100px']] },
  } });
  const node = (await page.waitForSelector(`[data-artboard-id="${alpha.board}"] >>> [data-node-id="${child}"]`))!;
  const bounds = (await node.boundingBox())!;
  await page.mouse.click(bounds.x + 15, bounds.y + 15);
  await page.keyboard.press('Enter');
  await expect.poll(() => app.focus.getSelection(alpha.file)).toEqual([child]);
  await page.keyboard.press('Backspace');
  await page.waitForFunction(() => document.querySelector('.status-word.is-error')?.getAttribute('title')?.includes('belongs to an instance'));
  expect(app.focus.getSelection(alpha.file)).toEqual([child]);
  expect(await page.$('.selection')).not.toBeNull();
  expect(alpha.store.snapshot().nodes[child]).toBeDefined();
});

it('removes an active reorder preview when the dragged layer is deleted', async () => {
  const { created: [group, layer] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{
    type: 'frame', name: 'Flow', styles: [['display', 'flex'], ['position', 'absolute'], ['left', '100px'], ['top', '70px'], ['width', '120px'], ['height', '100px']],
    children: [{ type: 'frame', name: 'Dragged', styles: [['width', '60px'], ['height', '40px'], ['background-color', 'red']] }],
  }] } });
  const selector = `[data-artboard-id="${alpha.board}"] >>> [data-node-id="${layer}"]`;
  const node = (await page.waitForSelector(selector))!;
  const bounds = (await node.boundingBox())!;
  const x = bounds.x + 15, y = bounds.y + 15;
  await page.mouse.click(x, y);
  await page.keyboard.press('Enter');
  await expect.poll(() => app.focus.getSelection(alpha.file)).toEqual([layer]);
  await page.mouse.down();
  try {
    await page.mouse.move(x + 35, y + 20);
    await page.waitForSelector('.ghost-slot .ghost');
    await page.keyboard.press('Backspace');
    await page.waitForSelector(selector, { hidden: true });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    expect(await page.$('.ghost-slot .ghost, .drop-box, .drop-line')).toBeNull();
  } finally { await page.mouse.up(); }
  expect(alpha.store.snapshot().nodes[layer]).toBeUndefined();
});

it('waits for a pasted screenshot before sending by button or Enter', async () => {
  await page.keyboard.press('c');
  await page.evaluate(() => {
    const view = document.querySelector('.viewport')!;
    const rect = view.getBoundingClientRect();
    view.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: rect.x + 60, clientY: rect.y + 80 }));
  });
  const field = 'textarea[aria-label="Comment"]';
  const send = 'button[aria-label="Send"]';
  await page.waitForSelector(field);
  await page.type(field, 'See screenshot');
  const filename = 'screenshot.png', url = `assets/${'a'.repeat(64)}.png`;
  await page.evaluate(name => {
    const original = window.fetch;
    window.fetch = (input, init) => {
      if (typeof input !== 'string' || !input.endsWith('/assets')) return original(input, init);
      return new Promise(resolve => {
        (window as Window & { finishUpload?: (url: string) => void }).finishUpload = url => resolve(Response.json({ url }));
      });
    };
    const data = new DataTransfer();
    data.items.add(new File(['test'], name, { type: 'image/png' }));
    document.activeElement!.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, filename);
  expect(await page.$eval(send, button => (button as HTMLButtonElement).disabled)).toBe(true);
  await page.$eval(send, button => (button as HTMLButtonElement).click());
  await page.keyboard.press('Enter');
  expect(await page.$eval(field, textarea => (textarea as HTMLTextAreaElement).value)).toBe('See screenshot');
  expect(Object.values(alpha.store.snapshot().comments)).toHaveLength(0);
  await page.evaluate(url => (window as Window & { finishUpload?: (url: string) => void }).finishUpload!(url), url);
  await page.waitForSelector(`${send}:enabled`);
  await page.keyboard.press('Enter');
  await expect.poll(() => Object.values(alpha.store.snapshot().comments)[0]?.messages[0]).toMatchObject({
    text: 'See screenshot', attachments: [{ name: filename, url }],
  });
});

it('shares editor state and commits shadow-text edits before closing a desktop tab', async () => {
  const [id] = (await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [
    { type: 'text', name: 'Menu text', text: 'Old text', styles: [['font-size', '20px']] },
  ] } })).created;
  await page.evaluateOnNewDocument(() => {
    window.chortDesktop = {
      menuState: state => { document.documentElement.dataset[`${state.mode}Menu`] = JSON.stringify(state); },
      onMenuCommand: handler => {
        const receive = (event: Event) => { const [command, file] = (event as CustomEvent<[DesktopMenuCommand, string?]>).detail; handler(command, file); };
        window.addEventListener('test:menu-command', receive);
        return () => window.removeEventListener('test:menu-command', receive);
      },
    } as Window['chortDesktop'];
  });
  const send = (command: DesktopMenuCommand, file?: string) => page.evaluate(
    (command, file) => window.dispatchEvent(new CustomEvent('test:menu-command', { detail: [command, file] })), command, file,
  );
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForFunction(() => document.documentElement.dataset.canvasMenu?.includes('rulers'));
  await send('rulers');
  await page.waitForFunction(() => !(JSON.parse(document.documentElement.dataset.canvasMenu!) as Extract<DesktopMenuState, { mode: 'canvas' }>).checked.includes('rulers'));
  await page.click('.layer.is-artboard .layer-chevron');
  await page.click('.layer-name[title="Menu text"]');
  await page.waitForFunction(() => (JSON.parse(document.documentElement.dataset.canvasMenu!) as Extract<DesktopMenuState, { mode: 'canvas' }>).available.includes('fitSelection'));
  await page.focus('.viewport');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement?.shadowRoot?.activeElement?.matches('[contenteditable="true"]'));
  await page.keyboard.type('New text');
  await page.evaluate(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    document.activeElement!.shadowRoot!.activeElement!.dispatchEvent(new KeyboardEvent('keydown',
      { key: 'w', code: 'KeyW', bubbles: true, cancelable: true, composed: true, metaKey: mac, ctrlKey: !mac }));
  });
  await page.waitForFunction(file => (JSON.parse(document.documentElement.dataset.workspaceMenu!) as Extract<DesktopMenuState, { mode: 'workspace' }>).active === file, {}, bravo.file);
  await expect.poll(() => alpha.store.snapshot().nodes[id].text).toBe('New text');

  await send('openFile');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search files');
  await send('recent', bravo.file);
  await page.waitForSelector('.editor');
  await send('workspace');
  await page.waitForSelector('.home');
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).not.toBe('Search files');
}, 15_000);
