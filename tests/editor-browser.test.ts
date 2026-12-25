import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import { createDocumentFile } from '../src/core/doc/file.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import { SHADER_DEFAULT } from '../src/shared/shader.ts';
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
    localStorage.setItem('chort.ui', JSON.stringify({ manualEditing: true, tabs: [second, first], active: first }));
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
      localStorage.setItem('aiui.ui', JSON.stringify({ manualEditing: true, tabs: ['Old tab.aiui', 'Bravo.chort'], active: 'Old tab.aiui', layout: 'list' }));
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

it('folds Brief & notes into Inspect, saves notes across page switches and moves between three tabs by arrow key', async () => {
  const content = Object.values(alpha.store.snapshot().nodes).find(node => node.parent === alpha.board)!;
  await alpha.commit({ name: 'setNote', args: { id: alpha.board, note: 'Board note.' } });
  await alpha.commit({ name: 'setNote', args: { id: content.id, note: 'Layer note.' } });
  try {
    expect(await page.$$eval('.right-header [role="tab"]', tabs => tabs.map(tab => [tab.getAttribute('data-value'), tab.getAttribute('aria-label')])))
      .toEqual([['styles', 'Inspect'], ['comments', 'Comments'], ['history', 'History']]);
    await page.focus('[role="tab"][data-value="styles"]');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('[role="tab"][data-value="comments"][aria-selected="true"]:focus');
    await page.waitForFunction(() => document.querySelector('.tooltip')?.textContent === 'Comments');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('[role="tab"][data-value="history"][aria-selected="true"]:focus');
    await page.keyboard.press('ArrowRight');
    await page.waitForSelector('[role="tab"][data-value="styles"][aria-selected="true"]:focus');

    const notes = '.ins-section[aria-label="Brief & notes"]';
    await page.waitForSelector(`${notes} .ins-toggle[aria-expanded="false"]`);
    expect(await page.$eval(`${notes} .disclosure-count`, count => count.textContent)).toBe('2');
    await page.click(`${notes} .ins-toggle`);
    await page.type('textarea[aria-label="File brief"]', 'Brief text.');
    // A pointer pick must commit the field and return shortcuts to the canvas.
    await page.click('.dock [aria-label="Hand"]');
    await page.keyboard.press('v');
    expect(await page.$eval('textarea[aria-label="File brief"]', field => (field as HTMLTextAreaElement).value)).toBe('Brief text.');
    await expect.poll(() => alpha.store.snapshot().brief).toBe('Brief text.');
    expect(await page.$eval('.dock [aria-pressed="true"]', button => button.ariaLabel)).toBe('Move');
    await page.type('textarea[aria-label="Page note"]', 'First page note.');
    // Switching pages without a blur unmounts the field, which saves to the page it was written on.
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.page-button')].find(button => button.textContent?.trim() === 'Second')!.click());
    await page.waitForSelector('.guide-hit', { hidden: true });
    await expect.poll(() => [alpha.store.snapshot().brief, alpha.store.snapshot().pages[alpha.first].note]).toEqual(['Brief text.', 'First page note.']);
    expect(await page.$eval('textarea[aria-label="Page note"]', field => (field as HTMLTextAreaElement).value)).toBe('');
    expect(await page.$eval('textarea[aria-label="File brief"]', field => (field as HTMLTextAreaElement).value)).toBe('Brief text.');
    await page.evaluate(() => document.querySelector<HTMLButtonElement>('.page-button')!.click());
    await page.waitForSelector('.guide-hit');
    await page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Page note"]')?.value === 'First page note.');
    expect(await page.$eval(`${notes} .disclosure-count`, count => count.textContent)).toBe('3');
    // Switching files without a blur saves the brief to the file it was written in, never to the next one.
    await page.type('textarea[aria-label="File brief"]', ' More.');
    await page.click('[role="tab"][title="Bravo"]');
    await page.waitForSelector('.artboard-label[title="Bravo"]');
    await expect.poll(() => alpha.store.snapshot().brief).toBe('Brief text. More.');
    expect(bravo.store.snapshot().brief).toBeUndefined();
    expect(await page.$eval('textarea[aria-label="File brief"]', field => (field as HTMLTextAreaElement).value)).toBe('');
    await page.click('[role="tab"][title="Alpha"]');
    await page.waitForSelector('.artboard-label[title="Alpha"]');

    // A noted layer row jumps to the layer, whose note then sits at the top of Inspect.
    await page.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.ins-note-row')].find(row => row.textContent?.includes('Layer note.'))!.click());
    const layer = 'textarea[aria-label="Layer note"]';
    await page.waitForSelector(layer);
    expect(await page.$eval('.panel-right .right-body > .ins-slot:first-child .ins-title', title => title.textContent)).toBe('Content');
    await page.click(layer);
    await page.keyboard.type(' Draft.');
    await page.keyboard.press('Escape');
    await page.waitForFunction(selector => document.querySelector<HTMLTextAreaElement>(selector)?.value === 'Layer note.', {}, layer);
    expect(alpha.store.snapshot().nodes[content.id].note).toBe('Layer note.');
    // Cleared, the note folds to one row that adds it again.
    await page.$eval(layer, field => { const el = field as HTMLTextAreaElement; el.focus(); el.select(); });
    await page.keyboard.press('Backspace');
    await page.evaluate(() => document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Layer note"]')!.blur());
    await page.waitForSelector('[aria-label="Add layer note"]');
    expect(alpha.store.snapshot().nodes[content.id].note).toBeUndefined();
    await page.click('[aria-label="Add layer note"]');
    await page.waitForSelector(`${layer}:focus`);
    await page.keyboard.type('Again.');
    await page.keyboard.down('Meta'); await page.keyboard.press('Enter'); await page.keyboard.up('Meta');
    await expect.poll(() => alpha.store.snapshot().nodes[content.id].note).toBe('Again.');
  } finally {
    for (const id of [alpha.board, content.id, alpha.first]) await alpha.commit({ name: 'setNote', args: { id, note: '' } });
    await alpha.commit({ name: 'setBrief', args: { brief: '' } });
  }
});

it('moves between the collapsed inspector pill buttons by arrow key', async () => {
  await page.setViewport({ width: 900, height: 900 });
  await page.waitForSelector('.right-pill');
  expect(await page.$$eval('.right-pill button', buttons => buttons.map(button => button.getAttribute('aria-label')))).toEqual(['Inspect', 'Comments', 'History']);
  await page.focus('.right-pill button');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.right-pill button[aria-label="Comments"]:focus');
  await page.waitForFunction(() => document.querySelector('.tooltip')?.textContent === 'Comments');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('.right-pill button[aria-label="History"]:focus');
});

it('keeps the workspace mode switch and the canvas pills reachable and apart at every width', async () => {
  expect(await page.$('.tabbar [aria-label="Workspace mode"]')).toBeNull();
  expect(await page.$('.board-mode, .canvas-top, .interact-widths')).toBeNull(); // Canvas / Interact is Code only
  const layout = () => page.evaluate(() => {
    const area = document.querySelector('.canvas-area')!.getBoundingClientRect();
    const pills = ['.history-pill', '.dock', '.zoom-pill', '.right-pill', '.file-chip', '.review-nav', '.review-comments', '.live-pill']
      .flatMap(selector => { const el = document.querySelector(selector); return el ? [{ selector, box: el.getBoundingClientRect() }] : []; });
    const overlaps = pills.flatMap((a, i) => pills.slice(i + 1).filter(b => a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom).map(b => `${a.selector} ${b.selector}`));
    const outside = pills.filter(({ box }) => box.left < area.left || box.right > area.right + 0.5 || box.top < area.top || box.bottom > area.bottom + 0.5).map(pill => pill.selector);
    const dock = document.querySelector('.dock')!, mode = dock.querySelector('[aria-label="Workspace mode"]')!;
    if (dock.scrollWidth > dock.clientWidth) outside.push('dock scroll');
    const buttons = [...mode.querySelectorAll('button')];
    const hit = buttons.every(button => { const r = button.getBoundingClientRect(); return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); });
    return { overlaps, outside, last: dock.lastElementChild === mode, hit, names: [...mode.querySelectorAll('button')].map(b => `${b.textContent}:${b.ariaChecked}`),
      size: [dock.getBoundingClientRect().height, mode.getBoundingClientRect().height, mode.querySelector('button')!.getBoundingClientRect().width] };
  });
  // innerWidth changes before the resize event reaches React, so wait until the panels have followed the breakpoints (1200 left, 1024 right)
  // and an Review / Edit glide has landed.
  const resize = async (width: number, height: number) => {
    await page.setViewport({ width, height });
    await page.waitForFunction(w => innerWidth === w && !document.querySelector('.panel.is-over') && !document.getAnimations().some(a => a.id === 'mode-motion')
      && (w >= 1200 || !document.querySelector('.editor > .panel-left')) && (w >= 1024 || !document.querySelector('.editor > .panel-right')), {}, width);
  };
  const sizes: [number, number][] = [[1440, 900], [1200, 800], [1100, 800], [900, 700], [600, 700], [420, 700]];
  for (const [width, height] of sizes) {
    await resize(width, height);
    if (width === 1200) expect(await page.$$('.editor > .panel')).toHaveLength(2);
    const result = await layout();
    expect({ width, ...result }).toEqual({ width, overlaps: [], outside: [], last: true, hit: true, names: ['Review:false', 'Edit:true'], size: [36, 28, 64] });
  }
  expect(await page.$$eval('.dock button', buttons => buttons.map(button => button.ariaLabel))).not.toContain('Undo');
  expect(await page.$('.history-pill [aria-label="Undo"]')).not.toBeNull();
  expect(await page.$('.play-pill, [aria-label="Preview"]')).toBeNull();
  await page.focus('.dock [data-value="edit"]');
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('.tool-select');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!).manualEditing)).toBe(false);
  expect(await page.$('.history-pill:not([inert])')).toBeNull();
  expect(await page.$('.board-mode, .canvas-top, .interact-widths')).toBeNull();
  // Review with an agent running: pages, comments, the live pill and its Stop stay inside and apart down to 420.
  const agent = { kind: 'agent' as const, id: 'dock-check', name: 'Claude' };
  app.turns.begin({ actor: agent, file: alpha.file, kind: 'write' });
  try {
    await page.waitForSelector('.live-pill .stop-button');
    for (const [width, height] of [[1200, 800], [900, 700], [600, 700], [420, 700]]) {
      await resize(width, height);
      expect({ width, ...await layout() }).toMatchObject({ width, overlaps: [], outside: [], last: true, hit: true, names: ['Review:true', 'Edit:false'], size: [36, 28, 64] });
      expect(await page.$$eval('.review-nav, .review-comments, .live-pill', pills => pills.length)).toBe(3);
      expect(await page.$eval('.live-pill .stop-button', stop => { const r = stop.getBoundingClientRect(); return stop.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })).toBe(true);
    }
    await page.click('.live-pill .stop-button');
    await expect.poll(() => app.turns.get(alpha.file).some(turn => turn.actor.id === agent.id && turn.state === 'running')).toBe(false);
  } finally { app.turns.stop(alpha.file, agent.id); }
  // Draft Review mode exposes the same project panel toggle as Code Review mode and keeps it open across tab switches.
  await resize(1200, 800);
  await page.click('.review-nav [aria-label="Open project panel"]');
  await page.waitForSelector('.editor > .panel-left:not([inert])');
  expect(await page.$('.panel-left [aria-label="Add page"]')).toBeNull();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!).reviewLeft)).toBe(true);
  await page.click('.tabbar ::-p-text(Bravo)');
  await page.waitForSelector('.editor > .panel-left:not([inert])');
  expect(await page.$('.panel-left [aria-label="Close project panel"]')).not.toBeNull();
  await page.click('.tabbar ::-p-text(Alpha)');
  await page.waitForSelector('.editor > .panel-left:not([inert])');
  await page.click('.panel-left [aria-label="Close project panel"]');
  await page.waitForSelector('.review-nav:not([inert])');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!).reviewLeft)).toBe(false);
  await page.click('.dock [data-value="edit"]');
  await page.waitForSelector('.history-pill');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!).manualEditing)).toBe(true);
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

it('measures a text layer selected by a jump back from another page', async () => {
  const pages = Object.keys(alpha.store.snapshot().pages);
  const second = pages.find(id => id !== alpha.first)!;
  const { created: [text] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{ type: 'text', name: 'Sized', text: 'Sized', styles: [['font-size', 'calc(10px + 4px)']] }] } });
  const { created: [far] } = await alpha.commit({ name: 'insertNodes', args: { parent: second, nodes: [{ type: 'frame', name: 'Far', styles: [['width', '100px'], ['height', '100px']] }] } });
  const jump = (id: string) => page.evaluate(`import('/app/editor/state.ts').then(s => s.jumpToNode(${JSON.stringify(id)}))`);
  const size = () => page.$eval('input[aria-label="Font size"]', el => (el as HTMLInputElement).value);
  try {
    await jump(text);
    await page.waitForSelector('input[aria-label="Font size"]');
    expect(await size()).toBe('14');
    await jump(far);
    await page.waitForSelector('.layer-name[title="Far"]');
    await jump(text);
    await page.waitForSelector('input[aria-label="Font size"]');
    expect(await size()).toBe('14');
  } finally {
    await alpha.commit({ name: 'removeNodes', args: { ids: [far] } });
  }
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

it('clears canvas hover without an error when the pointer leaves the window', async () => {
  const errors: string[] = [];
  page.on('pageerror', error => { errors.push(String((error as Error).message ?? error)); });
  // Leaving the window has no relatedTarget; React hands onPointerLeave the Window instead of a Node.
  await page.evaluate(() => document.querySelector('.viewport')!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: null })));
  await new Promise(resolve => setTimeout(resolve, 50));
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

it('keeps hover wireframe aligned with a child layer measured mid-pan', async () => {
  const { created: [child] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{
    type: 'frame', name: 'Pan Hover Target', styles: [['position', 'absolute'], ['left', '60px'], ['top', '50px'], ['width', '140px'], ['height', '110px'], ['background-color', '#3366cc']],
  }] } });
  const selector = `[data-artboard-id="${alpha.board}"] >>> [data-node-id="${child}"]`;
  const target = (await page.waitForSelector(selector))!;
  await page.mouse.move(10, 10);
  const vp = (await (await page.waitForSelector('.viewport'))!.boundingBox())!;
  // Pan with Space+drag so PanFollow shifts via GPU transform (unsettled for 150ms), then immediately hover the uncached child.
  await page.keyboard.down('Space');
  await page.mouse.move(vp.x + vp.width / 2, vp.y + vp.height / 2);
  await page.mouse.down();
  await page.mouse.move(vp.x + vp.width / 2 - 120, vp.y + vp.height / 2 - 45, { steps: 3 });
  await page.mouse.up();
  await page.keyboard.up('Space');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const moved = (await target.boundingBox())!;
  await page.mouse.move(moved.x + moved.width / 2, moved.y + moved.height / 2);
  await page.waitForSelector('.hover-outline');
  const midPan = await page.evaluate(sel => {
    const o = document.querySelector('.hover-outline')!.getBoundingClientRect();
    const host = document.querySelector(`[data-artboard-id="${sel.board}"]`)!;
    const el = host.shadowRoot!.querySelector(`[data-node-id="${sel.child}"]`)!.getBoundingClientRect();
    return { dx: Math.abs(o.left - el.left), dy: Math.abs(o.top - el.top), dw: Math.abs(o.width - el.width), dh: Math.abs(o.height - el.height) };
  }, { board: alpha.board, child });
  expect(midPan.dx).toBeLessThanOrEqual(2);
  expect(midPan.dy).toBeLessThanOrEqual(2);
  expect(midPan.dw).toBeLessThanOrEqual(3);
  expect(midPan.dh).toBeLessThanOrEqual(3);

  // After pan settles (150ms), the cached world box must stay aligned on re-hover.
  await new Promise(resolve => setTimeout(resolve, 220));
  await page.mouse.move(moved.x + moved.width / 2 + 2, moved.y + moved.height / 2 + 2);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const settled = await page.evaluate(sel => {
    const o = document.querySelector('.hover-outline')!.getBoundingClientRect();
    const host = document.querySelector(`[data-artboard-id="${sel.board}"]`)!;
    const el = host.shadowRoot!.querySelector(`[data-node-id="${sel.child}"]`)!.getBoundingClientRect();
    return { dx: Math.abs(o.left - el.left), dy: Math.abs(o.top - el.top), dw: Math.abs(o.width - el.width), dh: Math.abs(o.height - el.height) };
  }, { board: alpha.board, child });
  expect(settled.dx).toBeLessThanOrEqual(2);
  expect(settled.dy).toBeLessThanOrEqual(2);
  expect(settled.dw).toBeLessThanOrEqual(3);
  expect(settled.dh).toBeLessThanOrEqual(3);
  await alpha.commit({ name: 'removeNodes', args: { ids: [child] } });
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
  const { created: [, child] } = await alpha.commit({ name: 'insertInstance', args: {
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
  const { created: [, layer] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{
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
    const at = { bubbles: true, clientX: rect.x + 60, clientY: rect.y + 80 };
    view.dispatchEvent(new PointerEvent('pointerdown', at));
    view.dispatchEvent(new PointerEvent('pointerup', at)); // a click: the composer opens on release, a drag draws an area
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

const settlePanels = () => page.waitForFunction(() => !document.getAnimations().some(a => a.id === 'mode-motion'));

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
  await page.click('.artboard-label');
  await page.evaluate("import('/app/store.ts').then(store => store.setUi({ manualEditing: false }))");
  await page.waitForSelector('.tool-select');
  await page.waitForFunction(() => !document.documentElement.dataset.canvasMenu?.includes('rulers'));
  const review = await page.evaluate(() => JSON.parse(document.documentElement.dataset.canvasMenu!) as Extract<DesktopMenuState, { mode: 'canvas' }>);
  expect(review.available.sort()).toEqual(['actualSize', 'comments', 'exportSelection', 'fit', 'fitSelection', 'hideUi', 'zoomIn', 'zoomOut']);
  expect(await page.$('.guide-hit, .ruler, .handle')).toBeNull();
  await send('duplicate');
  await send('importUrl');
  await send('undo');
  await page.click('.zoom-value');
  const zoom = await page.$eval('.menu', el => el.textContent);
  expect(zoom).toContain('Zoom to fit');
  expect(zoom).not.toMatch(/Tidy|Rulers|Snap|Nudge|Guides|Deep select|grid/i);
  await page.keyboard.press('Escape');
  expect(await page.$('.import-url')).toBeNull();
  await page.click('.artboard-label', { button: 'right' });
  await page.waitForSelector('[role="menu"][aria-label="Layer"]');
  expect(await page.$$eval('[role="menu"][aria-label="Layer"] > .menu-row .menu-label', rows => rows.map(row => row.textContent))).toEqual(['Copy as', 'Export', 'Code']);
  await page.keyboard.press('Escape');
  // The board body opens the same menu as its label.
  await (await page.waitForSelector(`[data-artboard-id="${alpha.board}"] >>> [data-node-id="${id}"]`))!.click({ button: 'right' });
  await page.waitForSelector('[role="menu"][aria-label="Layer"]');
  expect(await page.$$eval('[role="menu"][aria-label="Layer"] > .menu-row .menu-label', rows => rows.map(row => row.textContent))).toEqual(['Copy as', 'Export', 'Code']);
  await page.keyboard.press('Escape');
  await page.click('.artboard-label'); // the selection the rest of the test starts from
  expect(Object.values(alpha.store.snapshot().nodes).filter(node => node.parent === alpha.first)).toHaveLength(1);
  await page.evaluate("import('/app/store.ts').then(store => store.setUi({ manualEditing: true }))");
  await page.waitForSelector('.guide-hit');
  await send('rulers');
  await page.waitForFunction(() => !(JSON.parse(document.documentElement.dataset.canvasMenu!) as Extract<DesktopMenuState, { mode: 'canvas' }>).checked.includes('rulers'));
  await settlePanels();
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

it.each([
  { name: 'Solid', review: true, background: '#d8f0ff', tolerance: 0 },
  // At a different canvas origin Chromium's gradient dithering can shift a channel by one 8-bit level.
  { name: 'Gradient', review: false, background: 'linear-gradient(135deg, #d8f0ff, #ffa380)', tolerance: 1 },
])('downloads standalone HTML with selectable text and matches the $name board PNG offline', async ({ name, review, background, tolerance }) => {
  const image = new PNG({ width: 12, height: 8 });
  for (let i = 0; i < image.data.length; i += 4) image.data.set([i % 256, 170, 90, 255], i);
  const { url } = await app.assets.ingestBytes(PNG.sync.write(image), app.files.path(alpha.file));
  const vector = await app.assets.ingestBytes(Buffer.from('<svg width="12" height="8"><title>private-vector</title><rect width="12" height="8" fill="#bfee62"/></svg>'), app.files.path(alpha.file));
  const { created: [board] } = await alpha.commit({ name: 'insertNodes', args: { parent: alpha.first, nodes: [{
    type: 'frame', name, note: 'private-note', styles: [
      ['left', '300px'], ['top', '40px'], ['width', '400px'], ['height', '240px'], ['box-sizing', 'border-box'],
      ['display', 'flex'], ['align-items', 'center'], ['gap', '16px'], ['padding', '22px'], ['border', '3px solid #653780'],
      ['--ink', '#263247'], ['--unused', 'private-token'], ['background', background],
    ], children: [
      { type: 'image', name: 'Cover', src: url, alt: '" onerror="alert(1)', styles: [['width', '112px'], ['height', '120px'], ['border-radius', '20px']] },
      { type: 'svg', name: 'private-icon', styles: [['width', '32px'], ['height', '32px'], ['color', 'var(--ink)']], svg: `
        <svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg" onload="alert(1)" data-secret="private-data">
          <title>private-title</title><desc>/private-path</desc>
          <defs><linearGradient id="private-ink"><stop stop-color="#abc"/><stop offset="1" stop-color="#fed"/></linearGradient></defs>
          <circle cx="12" cy="12" r="12" fill="url(#private-ink)"/>
          <path d="M5 12l4 4 10-10" stroke="currentColor" stroke-width="2" fill="none"/>
        </svg>` },
      { type: 'frame', name: 'Label', styles: [['color', 'var(--ink)'], ['font', '22px/1.3 Arial, sans-serif']], children: [
        { type: 'text', name: 'Heading', text: '<b>Tea &amp; toast</b><br>&lt;/div&gt;&lt;script&gt;🍵', styles: [] },
        { type: 'frame', name: 'Swatch', styles: [['width', '64px'], ['height', '26px'], ['background', `url("${vector.url}") center / cover`]] },
      ] },
    ],
  }] } });
  await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [{ type: 'text', name: 'Other', text: 'private-other-board', styles: [] }] } });
  const cdp = await page.createCDPSession();
  let offline: typeof page | undefined;
  page.setDefaultTimeout(4000);
  try {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: workspace });
    const label = `.artboard-label[title="${name}"]`;
    await page.waitForSelector(label);
    const before = structuredClone(alpha.store.snapshot());
    const button = 'section[aria-label="Export"] .ins-export-button';
    if (review) {
      await page.click('[aria-label="Workspace mode"] [data-value="agent"]');
      await page.waitForSelector('button[aria-label="Pages"]');
      await page.click('[aria-label="Review tools"] [aria-label="Board tools"]');
      await page.waitForSelector('button[aria-label="Board"]');
      expect(await page.$(button)).toBeNull();
      await page.click('button[aria-label="Board"]');
      await page.click(`[role="menu"] ::-p-text(${name})`);
    } else await page.click(label);
    await page.waitForSelector(button);
    await page.click(button);
    await page.waitForSelector('[aria-label="Export"] :is([role="status"], [role="alert"])', { timeout: 5000 });
    expect(await page.$eval('[aria-label="Export"]', el => el.textContent)).toContain('Arial');
    const path = join(workspace, `${name}.html`);
    await expect.poll(() => readFile(path, 'utf8').catch(() => '')).toContain('</html>');
    const html = await readFile(path, 'utf8');
    expect(html).not.toMatch(/<script|@font-face|https?:|file:|\/files\/|\.chort|private-|data-node-id|assets\//i);
    expect(alpha.store.snapshot()).toEqual(before);
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('<path');
    expect(html).toContain('url(#v0)');
    expect(html.match(/data:image\/png;base64,/g)).toHaveLength(2);
    const requests: string[] = [];
    const fileUrl = pathToFileURL(path).href;
    offline = await browser.newPage();
    offline.on('request', req => { if (req.url() !== fileUrl && !req.url().startsWith('data:')) requests.push(req.url()); });
    await offline.setOfflineMode(true);
    await offline.setViewport({ width: 400, height: 240 });
    await offline.goto(fileUrl);
    const selected = await offline.evaluate(async () => {
      await document.images[0].decode();
      getSelection()!.selectAllChildren(document.body);
      const text = getSelection()!.toString();
      getSelection()!.removeAllRanges();
      return { text, active: !!document.querySelector('script, [onerror], [onload], [href], iframe, canvas') };
    });
    expect(selected.active).toBe(false);
    expect(selected.text).toContain('Tea & toast');
    expect(selected.text).toContain('</div><script>🍵');
    const source = PNG.sync.read(Buffer.from((await app.exporter.render(alpha.file, board, 'png')).bytes));
    const actual = PNG.sync.read(Buffer.from(await offline.screenshot()));
    expect([source.width, source.height]).toEqual([actual.width, actual.height]);
    // Chromium can antialias the image's four rounded corners differently in the two surfaces.
    // Keep the exact solid/dither bound everywhere else, including the SVG and text.
    let edgePixels = 0;
    for (let i = 0; i < source.data.length; i += 4) {
      const delta = Math.max(...[0, 1, 2, 3].map(k => Math.abs(source.data[i + k] - actual.data[i + k])));
      if (delta <= tolerance) continue;
      if (process.platform === 'darwin') {
        const x = i / 4 % 400, y = Math.floor(i / 4 / 400);
        const inCorner = x >= 25 && x < 137 && (x < 45 || x >= 117) && y >= 60 && y < 180 && (y < 80 || y >= 160);
        expect(inCorner).toBe(true);
        expect(delta).toBeLessThanOrEqual(12);
      }
      edgePixels++;
    }
    expect(edgePixels).toBeLessThanOrEqual(process.platform === 'darwin' ? 48 : 480);
    expect(requests).toEqual([]);
  } finally {
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'default' });
    await offline?.close();
    await alpha.commit({ name: 'removeNodes', args: { ids: [board] } });
  }
}, 20_000);

it('reports unsupported standalone HTML layers by name', async () => {
  await alpha.commit({ name: 'insertNodes', args: { parent: alpha.board, nodes: [
    { type: 'video', name: 'Demo clip', styles: [] },
    { type: 'frame', name: 'Mesh', shader: SHADER_DEFAULT, styles: [] },
    { type: 'image', name: 'Missing photo', src: `assets/${'0'.repeat(64)}.png`, styles: [] },
    { type: 'image', name: 'Bad key', src: 'assets/%2e%2e/other.png', styles: [] },
    { type: 'image', name: 'External photo', src: 'https://invalid.example/photo.png', styles: [] },
    { type: 'frame', name: 'Remote fill', styles: [['background', 'url(https://invalid.example/tile.png)']] },
    { type: 'svg', name: 'Mark', svg: '<svg><text x="0" y="10">unsupported</text></svg>', styles: [] },
    { type: 'frame', name: 'Path', styles: [['content', '"/private/workspace/file"']] },
  ] } });
  await page.waitForSelector(`[data-artboard-id="${alpha.board}"] >>> video`);
  await page.click('.artboard-label');
  const button = '[aria-label="Export"] .ins-export-button';
  await page.waitForSelector(button);
  await page.click(button);
  await page.waitForSelector('.ins-export-error', { timeout: 5000 });
  const error = await page.$eval('.ins-export-error', el => el.textContent);
  expect(error).toContain('Demo clip (video)');
  expect(error).not.toContain('Mesh (mesh shader)');
  expect(error).toContain('Missing photo (unreadable image)');
  expect(error).toContain('Bad key (unsupported image)');
  expect(error).toContain('External photo');
  expect(error).toContain('Remote fill');
  expect(error).toContain('Mark (text)');
  expect(error).toContain('Path (content)');
});

it('rejects standalone HTML for a nested frame or stale board', async () => {
  const errors = await page.evaluate(`(async () => {
    const { standaloneHtml } = await import('/client/standalone.ts');
    const { client: { mirror } } = await import('/app/store.ts');
    const [board] = mirror.renderer.hosts.keys();
    const [child] = mirror.renderer.childNodes(board);
    return Promise.all([child.id, 'missing'].map(id =>
      standaloneHtml(mirror.renderer, mirror.file, id).catch(error => error.message)));
  })()`);
  expect(errors).toEqual([expect.stringContaining('Select one Draft board'), expect.stringContaining('Select one Draft board')]);
});

// Chrome over the canvas never overlaps, keeps 12px beyond the 20px ruler rails (top and left) and 12px from the other edges, and every point of a rail
// hit-tests to the ruler (a docked panel's resize seam may overhang its own edge). Pins and open threads keep to the same bounds.
const CHROME = ['.history-pill', '.dock', '.zoom-pill', '.right-pill', '.file-chip', '.review-nav', '.review-comments', '.live-pill', '.pin-float'];
const chromeBounds = () => page.evaluate((selectors: string[]) => {
  const area = document.querySelector('.canvas-area')!.getBoundingClientRect();
  const top = document.querySelector('.ruler.is-top'), left = document.querySelector('.ruler.is-left');
  const railTop = top ? top.getBoundingClientRect().bottom - area.top : 0, railLeft = left ? left.getBoundingClientRect().right - area.left : 0;
  const boxes = selectors.flatMap(selector => [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length).map(el => ({ selector, el, box: el.getBoundingClientRect() })));
  const near = boxes.flatMap(({ selector, box }) => [
    box.left - area.left < railLeft + 12 - 0.5 && `${selector} left ${Math.round(box.left - area.left)}`,
    box.top - area.top < railTop + 12 - 0.5 && `${selector} top ${Math.round(box.top - area.top)}`,
    area.right - box.right < 12 - 0.5 && `${selector} right ${Math.round(area.right - box.right)}`,
    area.bottom - box.bottom < 12 - 0.5 && `${selector} bottom ${Math.round(area.bottom - box.bottom)}`,
  ].filter(Boolean));
  const covered: string[] = [];
  for (let x = area.left + railLeft + 1; x < area.right; x += 6) { const hit = document.elementFromPoint(x, area.top + railTop / 2); if (top && hit !== top && !hit?.closest('.panel')) covered.push(`top ${Math.round(x - area.left)} ${hit?.className}`); }
  for (let y = area.top + railTop + 1; y < area.bottom; y += 6) { const hit = document.elementFromPoint(area.left + railLeft / 2, y); if (left && hit !== left && !hit?.closest('.panel')) covered.push(`left ${Math.round(y - area.top)} ${hit?.className}`); }
  const over = boxes.flatMap((a, i) => boxes.slice(i + 1).filter(b => !a.el.contains(b.el) && !b.el.contains(a.el)
    && a.box.left < b.box.right && b.box.left < a.box.right && a.box.top < b.box.bottom && b.box.top < a.box.bottom).map(b => `${a.selector} over ${b.selector}`));
  return { rails: [Math.round(railTop), Math.round(railLeft)], near: [...near, ...over], covered: covered.slice(0, 4) };
}, CHROME);

it('keeps every canvas control, pin and open thread 12px clear of the ruler rails and the canvas edges', async () => {
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const check = async (label: string, rails: number[]) => {
    for (const [width, height] of [[1440, 900], [1100, 800], [900, 700], [600, 700], [420, 700]] as const) {
      await page.setViewport({ width, height });
      await page.waitForFunction(w => innerWidth === w, {}, width);
      await settle();
      await settlePanels();
      expect({ label, width, ...await chromeBounds() }).toEqual({ label, width, rails, near: [], covered: [] });
    }
  };
  // A comment drafted at the board's corner, then panned under the rulers' corner: its composer stays inside the usable canvas.
  await page.keyboard.press('KeyC');
  const corner = await page.$eval(`[data-artboard-id="${alpha.board}"]`, host => { const r = host.getBoundingClientRect(); return { x: r.x + 4, y: r.y + 4 }; });
  await page.mouse.click(corner.x, corner.y);
  await page.waitForSelector('.pin-float textarea');
  await page.keyboard.type('Corner note');
  const area = await page.$eval('.overlay', el => el.getBoundingClientRect().toJSON());
  await page.mouse.move(area.x + 300, area.y + 300);
  await page.mouse.wheel({ deltaX: corner.x - area.x - 10, deltaY: corner.y - area.y - 10 });
  await settle();
  expect(await page.$eval('.pin-float', float => (float as HTMLElement).style.visibility)).toBe('');
  await check('manual', [20, 20]);
  // The composer clamps 12 under the ruler rail or any top pill, with no band kept for a centre switch.
  for (const [width, height] of [[1440, 900], [420, 700]] as const) {
    await page.setViewport({ width, height });
    await page.waitForFunction(w => innerWidth === w, {}, width);
    await settle();
    await settlePanels();
    expect({ width, gap: await page.evaluate(() => {
      const bottoms = [...document.querySelectorAll('.ruler.is-top, .file-chip, .right-pill')].map(el => el.getBoundingClientRect()).filter(box => box.height).map(box => box.bottom);
      return Math.round(document.querySelector('.pin-float')!.getBoundingClientRect().top - Math.max(...bottoms));
    }) }).toEqual({ width, gap: 12 });
  }
  expect(await page.$eval('.pin-float textarea', field => (field as HTMLTextAreaElement).value)).toBe('Corner note');
  await page.click('.dock [data-value="agent"]');
  await page.waitForSelector('.review-nav');
  const agent = { kind: 'agent' as const, id: 'long-activity', name: 'Claude working through a very long activity label on a narrow canvas' };
  app.turns.begin({ actor: agent, file: alpha.file, kind: 'write' });
  try {
    await page.waitForSelector('.live-pill .stop-button');
    await check('agent', [0, 0]);
  } finally { app.turns.stop(alpha.file, agent.id); }
  await page.click('.dock [data-value="edit"]');
  await page.waitForSelector('.history-pill');
});

it('has no Canvas / Interact switch in Draft, and ⇧P enters no hidden mode in Edit or Review', async () => {
  const host = `[data-artboard-id="${alpha.board}"]`;
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const view = () => page.evaluate(selector => ({
    hidden: [...document.querySelectorAll('.board-mode, .canvas-top, .interact-widths, .is-preview')].map(el => el.className),
    bottom: [...document.querySelectorAll('.canvas-tools-row > :not([inert])')].map(el => [...el.classList].at(-1)),
    zoom: document.querySelector('.zoom-value')!.textContent, tool: document.querySelector('.dock [aria-pressed="true"]')?.ariaLabel,
    selected: !!document.querySelector('.overlay .selection'), select: (document.querySelector(selector) as HTMLElement).style.userSelect,
  }), host);
  const shiftP = async () => { await page.focus('.viewport'); await page.keyboard.down('Shift'); await page.keyboard.press('KeyP'); await page.keyboard.up('Shift'); await settle(); };
  const before = alpha.store.snapshot().nodes[alpha.board].styles;
  await page.click('.artboard-label');
  await page.keyboard.press('KeyA');
  const manual = await view();
  expect(manual).toMatchObject({ hidden: [], bottom: ['history-pill', 'dock', 'zoom-pill'], tool: 'Frame', selected: true });
  await shiftP();
  expect(await view()).toEqual(manual);
  await page.click('.dock [data-value="agent"]');
  await page.waitForSelector('.review-nav');
  await settlePanels();
  const agent = await view();
  expect(agent).toMatchObject({ hidden: [], bottom: ['dock', 'zoom-pill'] });
  await shiftP();
  expect(await view()).toEqual(agent);
  await page.click('.dock [data-value="edit"]');
  await page.waitForSelector('.history-pill');
  expect(alpha.store.snapshot().nodes[alpha.board].styles).toEqual(before);
});

// Token groups start folded; the ones you open stay open for the session.
const openTokens = async () => {
  await page.waitForSelector('.token-fold');
  await page.evaluate(() => document.querySelectorAll<HTMLButtonElement>('.token-fold[aria-expanded="false"]').forEach(fold => fold.click()));
};

it('keeps one aligned token list, edits a value on click and saves theme overrides separately', async () => {
  await alpha.commit({ name: 'setTokens', args: {
    set: { '--color-ink': '#123456', '--font-sans': 'Inter', '--spacing-chip': '10px', '--radius-sm': '4px', '--shadow-panel': '0 4px 12px #00000066' },
    themes: { night: { '--color-ink': '#abcdef' } },
  } });
  const edit = (name: string) => `.token-row[aria-label="Edit ${name}"]`;
  await openTokens();
  await page.waitForSelector(edit('chip'));
  expect(await page.$('.panel-left [aria-label="Theme"]')).toBeNull();
  expect(await page.$$('.panel-right [aria-label="Search tokens"]')).toHaveLength(1);
  const geometry = () => page.$$eval('.token-row', rows => rows.map(row => [
    row.getBoundingClientRect().height, ...Array.from(row.children, child => child.getBoundingClientRect().x),
  ]));
  const positions = await geometry();
  expect(positions.length).toBeGreaterThanOrEqual(5);
  expect(positions.every(p => p[0] === 28 && p.join() === positions[0].join())).toBe(true);
  const field = '.token-editor [aria-label="Token value"]';
  const type = async (value: string) => {
    await page.$eval(field, input => (input as HTMLInputElement).select());
    await page.keyboard.type(value);
  };
  await page.click(edit('chip'));
  await page.waitForSelector('[aria-label="Edit spacing"]');
  expect(await geometry()).toEqual(positions);
  await type('18');
  await page.keyboard.press('Escape');
  expect(alpha.store.snapshot().tokens['--spacing-chip']).toBe('10px');
  await page.click(edit('chip'));
  await type('14');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[aria-label="Edit chip"] .token-value')?.textContent === '14px');
  expect(alpha.store.snapshot().tokens['--spacing-chip']).toBe('14px');
  await page.click(edit('chip'));
  await page.click('.token-unit');
  await page.waitForSelector('.menu');
  await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.menu [role^="menuitem"]')).find(row => row.textContent === 'rem')!.click());
  await type('1.5');
  await page.click('.token-actions .button-primary');
  await page.waitForFunction(() => document.querySelector('[aria-label="Edit chip"] .token-value')?.textContent === '1.5rem');
  await page.click('.theme-select');
  await page.waitForSelector('.menu');
  await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.menu [role^="menuitem"]')).find(row => row.textContent === 'night')!.click());
  await page.waitForFunction(() => document.querySelector('[aria-label="Edit ink"] .token-value')?.textContent === '#abcdef');
  await page.type('.theme-search input', 'abc');
  expect(await page.$$('.token-row')).toHaveLength(1);
  await page.click(edit('ink'));
  await page.click('[aria-label="Choose color"]');
  await page.waitForSelector('.colour');
  await page.click(field);
  await type('#fedcba');
  await page.click('.token-actions .button-primary');
  await page.waitForSelector('.token-empty');
  expect(alpha.store.snapshot().themes?.night?.['--color-ink']).toBe('#fedcba');
  expect(alpha.store.snapshot().tokens['--color-ink']).toBe('#123456');
  await alpha.commit({ name: 'setTheme', args: { ids: [alpha.board], theme: null } });
  await alpha.commit({ name: 'setTokens', args: { remove: ['--spacing-chip', '--font-sans', '--color-ink', '--radius-sm', '--shadow-panel'], themes: { night: null } } });
}, 30_000);

it('keeps a fitted desktop board visible when Edit docks and leaves deliberate zoom alone', async () => {
  const { file } = await app.files.create('Wide draft');
  const { store } = await app.open.get(file);
  await store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: {
    parent: Object.keys(store.snapshot().pages)[0],
    nodes: [{ type: 'frame', name: 'Landing', styles: [['width', '1440px'], ['height', '900px']] }],
  } });
  await page.setViewport({ width: 1280, height: 800 });
  await page.evaluate(`import('/app/store.ts').then(s => { s.setUi({ manualEditing: false }); s.openTab(${JSON.stringify(file)}); })`);
  await page.waitForSelector('.artboard-label[title="Landing"]');
  await settlePanels();
  const bounds = () => page.evaluate(() => {
    const board = document.querySelector('[data-artboard-id]')!.getBoundingClientRect();
    const viewport = document.querySelector('.viewport')!.getBoundingClientRect();
    return { left: board.left - viewport.left, right: viewport.right - board.right, width: board.width, x: board.x };
  });
  const switchMode = async (value: string) => {
    await page.click(`.dock [data-value="${value}"]`);
    await settlePanels();
  };
  await page.keyboard.down('Shift');
  await page.keyboard.press('Digit1');
  await page.keyboard.up('Shift');
  await page.waitForFunction(() => document.querySelector('[data-artboard-id]')!.getBoundingClientRect().width > 900);
  const before = await bounds();
  await switchMode('edit');
  const after = await bounds();
  expect(after.left).toBeGreaterThanOrEqual(47);
  expect(after.right).toBeGreaterThanOrEqual(47);
  expect(after.width).toBeLessThan(before.width);
  await switchMode('agent');
  await page.click('[aria-label="Zoom in"]');
  await page.waitForFunction(w => document.querySelector('[data-artboard-id]')!.getBoundingClientRect().width > w, {}, after.width);
  const zoomed = await bounds();
  await switchMode('edit');
  expect(await bounds()).toMatchObject({ x: zoomed.x, width: zoomed.width });
});

it('starts a phone draft from Review at narrow width and opens setup without making a board', async () => {
  const { file } = await app.files.create('First draft');
  await page.setViewport({ width: 360, height: 700 });
  // A previously seen agent may be offline. Only a recent connection gets the quiet review canvas.
  await page.evaluate(`import('/app/store.ts').then(s => {
    s.client.agents = [{ id: 'codex', name: 'Codex', lastSeen: '2020-01-01T00:00:00Z', turn: null }];
    s.setUi({ manualEditing: false }); s.openTab(${JSON.stringify(file)});
  })`);
  await page.waitForSelector('.new-artboard-slot');
  await settlePanels();
  const start = '.new-artboard-slot';
  const action = (label: string) => page.click(start + ' ::-p-text(' + label + ')');
  expect(await page.$eval(start, el => el.textContent)).toContain('New board');
  expect(await page.$$eval('.start-size-dims', els => els.map(el => el.getBoundingClientRect().width > 0 && el.scrollWidth <= el.parentElement!.clientWidth))).toEqual([true, true, true]);
  await action('Connect an agent');
  await page.waitForSelector('[role="dialog"][aria-label="Settings"] [aria-label="Agents"]');
  await page.keyboard.press('Escape');
  await action('Phone');
  await action('New board');
  await page.waitForSelector('.dock [data-value="edit"][aria-checked="true"]');
  await page.waitForSelector('.artboard-label');
  const doc = (await app.open.get(file)).store.snapshot();
  expect(Object.values(doc.nodes)).toHaveLength(1);
  expect(Object.values(doc.nodes)[0].styles).toEqual(expect.arrayContaining([['width', '393px'], ['height', '852px']]));
  expect(await page.$(start)).toBeNull();
});

it('finds a layer through collapsed parents without changing the tree on Escape', async () => {
  const field = '.layers-section input';
  const visibleNames = () => page.$$eval('.layers .layer-name', rows => rows.map(row => row.textContent));
  const before = await visibleNames();
  expect(before).toEqual([alpha.store.snapshot().nodes[alpha.board].name]);
  await page.type(field, 'cOnTeNt');
  expect(await visibleNames()).toEqual([...before, 'Content']);
  await page.keyboard.press('Escape');
  expect(await visibleNames()).toEqual(before);
  await page.type(field, 'unmatched');
  expect(await visibleNames()).toEqual([]);
  await page.click('.layers-section [aria-label="Clear filter"]');
  expect(await visibleNames()).toEqual(before);
  await page.type(field, 'content');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.layer.is-selected .layer-name[title="Content"]');
});

it('steps through findings and returns to the same 390px results until an edit makes them stale', async () => {
  const { file, store, board, commit } = await addFile('Responsive');
  await page.evaluate(`import('/app/ui/PanelResize.tsx').then(s => s.setPanelLayout({ rightWidth: 240 }))`);
  await commit({ name: 'insertNodes', args: { parent: board, nodes: ['First', 'Second'].map(name => ({
    type: 'frame', name, styles: [['width', '500px'], ['height', '12px'], ['flex-shrink', '0']],
  })) } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Responsive"]');
  await page.click('.layer-name[title="Responsive"]');
  const check = 'section[aria-label="Check"]';
  const rows = check + ' [data-rule="overflow"]';
  const checkbox = check + ' [role="checkbox"]';
  const run = check + ' .check-controls button:not([role="checkbox"])';
  await page.click(checkbox);
  await page.click(run);
  await page.waitForSelector(rows);
  const visibleRows = () => page.$$eval(rows, els => els.map(el => (el as HTMLElement).innerText));
  const before = await visibleRows();
  expect(before).toHaveLength(4);
  const widths = () => page.$$eval(rows + ' .check-width', els => els.map(el => el.textContent));
  expect(await widths()).toEqual(['250', '250', '390', '390']);
  expect(before.join(' ')).not.toMatch(/leaves Responsive|resize or wrap/);
  expect(await page.$$eval(rows, els => els.every(el => el.getBoundingClientRect().height <= 36))).toBe(true);
  expect(before.filter(text => text.includes('First'))).toHaveLength(2);
  expect(before.filter(text => text.includes('Second'))).toHaveLength(2);
  const snapshot = structuredClone(store.snapshot());
  await page.click(rows);
  await page.waitForSelector('.layer.is-selected .layer-name[title="First"]');
  await page.click('button[aria-label="Next finding"]');
  await page.waitForSelector('.layer.is-selected .layer-name[title="Second"]');
  expect(await page.$eval('section[aria-label="Board checks"]', el => (el as HTMLElement).innerText)).not.toMatch(/leaves Responsive|resize or wrap/);
  expect(await page.$eval('.board-nav', nav => [...nav.children].every(el => el.scrollWidth <= el.clientWidth))).toBe(true);
  expect(await page.$eval('.board-nav-kind .check-rule', el => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The default rail with the widest content: a 1440 board and a two-digit place.
  const rail = (width: number) => page.evaluate(`import('/app/ui/PanelResize.tsx').then(s => s.setPanelLayout({ rightWidth: ${width} }))`);
  await rail(280);
  await page.waitForFunction(() => document.querySelector('.board-nav')!.getBoundingClientRect().width === 280);
  expect(await page.$eval('.board-nav', nav => {
    const texts = [nav.querySelector('.check-width')!.firstChild!, nav.querySelector('.board-nav-count')!.firstChild!, nav.querySelector('.board-nav-count')!.lastChild!];
    const was = texts.map(text => text.nodeValue);
    ['1440', '10', '11'].forEach((value, index) => { texts[index].nodeValue = value; });
    const rule = nav.querySelector('.check-rule')!, fits = rule.scrollWidth <= rule.clientWidth;
    texts.forEach((text, index) => { text.nodeValue = was[index]; });
    return fits;
  })).toBe(true);
  await rail(240);
  await page.click('.board-nav-kind');
  expect(await page.$eval('.board-nav-message', el => el.textContent)).toContain('Second leaves Responsive');
  await page.click('button[aria-label="Back to results"]');
  await page.waitForSelector(rows + '[aria-current="true"]');
  expect(await page.$eval(rows + '[aria-current="true"]', el => (el as HTMLElement).innerText)).toBe(before[1]);
  await page.click(rows);
  await page.waitForSelector('.layer.is-selected .layer-name[title="First"]');
  await page.keyboard.press('Escape');
  await page.waitForSelector(rows);
  expect(await visibleRows()).toEqual(before);
  expect(await page.$eval(checkbox, el => el.ariaChecked)).toBe('true');
  expect(store.snapshot()).toEqual(snapshot);
  await commit({ name: 'setStyles', args: { updates: [{ id: board, set: [['width', '600px']] }] } });
  // A changed board marks its results and still leads to each layer; only a deleted layer's row is off.
  await page.waitForSelector(check + ' .is-stale');
  expect(await widths()).toEqual(['250', '250', '390', '390']);
  expect(await page.$(rows + ':disabled')).toBeNull();
  await page.click(run);
  await page.waitForFunction((stale, rows) => !document.querySelector(stale) && !!document.querySelector(rows), {}, check + ' .is-stale', rows);
  expect(await visibleRows()).toEqual(before.slice(2));
});

it('inserts the chosen component from the dock search and can jump to a main without inserting', async () => {
  const { file, store, board, commit } = await addFile('Library');
  const { created } = await commit({ name: 'insertNodes', args: { parent: board, nodes: ['Accent button', 'Quiet button', 'Tag'].map(name => ({
    type: 'frame', name, styles: [['width', '96px'], ['height', '32px']],
  })) } });
  for (const id of created) await commit({ name: 'createComponent', args: { id } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Library"]');
  await page.click('.layer-name[title="Library"]');
  const open = '.dock [aria-label="Components"]', field = '.comp-pop input';
  await page.click(open);
  await page.waitForSelector(field);
  await page.keyboard.type('button');
  expect(await page.$$eval('.comp-pop .item-row-label', els => els.map(el => el.textContent))).toEqual(['Accent button', 'Quiet button']);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  const instances = () => Object.values(store.snapshot().nodes).filter(n => n.source);
  await expect.poll(() => instances().map(n => [n.source, n.parent])).toEqual([[created[1], board]]);
  expect(await page.$(field)).toBeNull();
  await page.click(open);
  await page.waitForSelector(field);
  await page.keyboard.type('unknown');
  expect(await page.$$('.comp-pop .item-row')).toHaveLength(0);
  await page.keyboard.press('Enter');
  expect(instances()).toHaveLength(1);
  await page.keyboard.press('Escape');
  expect(await page.$$('.comp-pop .item-row')).toHaveLength(3);
  await page.keyboard.press('Escape');
  expect(await page.$(field)).toBeNull();
  await page.click(open);
  await page.waitForSelector(field);
  await page.keyboard.type('tag');
  await page.hover('.comp-pop .item-row');
  await page.click('.comp-pop button[aria-label*="Go to main"]');
  await expect.poll(() => app.focus.getSelection(file)).toEqual([created[2]]);
  expect(instances()).toHaveLength(1);
  expect(await page.$(field)).toBeNull();
});

it('keeps the theme colour of a component inside the dock thumbnail', async () => {
  const { file, board, commit } = await addFile('Swatches');
  await commit({ name: 'setTokens', args: { set: { '--color-action': '#de6789' }, themes: { night: { '--color-action': '#3377aa' } } } });
  await commit({ name: 'setTheme', args: { ids: [board], theme: 'night' } });
  const { created: [id] } = await commit({ name: 'insertNodes', args: { parent: board, nodes: [{
    type: 'frame', name: 'Themed badge', styles: [['width', '96px'], ['height', '32px'], ['background-color', 'var(--color-action)']],
  }] } });
  await commit({ name: 'createComponent', args: { id } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Swatches"]');
  const source = `[data-artboard-id="${board}"] >>> [data-node-id="${id}"]`;
  await page.waitForSelector(source);
  const colour = (selector: string) => page.$eval(selector, el => getComputedStyle(el).backgroundColor);
  expect(await colour(source)).toBe('rgb(51, 119, 170)');
  await page.click('.dock [aria-label="Components"]');
  await page.waitForSelector('.comp-thumb > *');
  expect(await colour('.comp-thumb > *')).toBe(await colour(source));
}, 60_000);

it('finds a token in a closed group and restores the fold when search clears', async () => {
  const { file, commit } = await addFile('Colours');
  await commit({ name: 'setTokens', args: { set: { '--color-action': '#3377aa', '--spacing-small': '6px' } } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  const group = '[role="group"][aria-label="Color"] .token-fold', row = '.token-row[aria-label="Edit action"]';
  await openTokens();
  await page.waitForSelector(row);
  await page.click(group);
  expect(await page.$(row)).toBeNull();
  await page.type('.theme-search input', 'action');
  expect(await page.$(row)).not.toBeNull();
  await page.keyboard.press('Escape');
  expect(await page.$eval(group, el => el.getAttribute('aria-expanded'))).toBe('false');
  expect(await page.$(row)).toBeNull();
  expect(await page.$('.token-row[aria-label="Edit small"]')).not.toBeNull();
});

it('keeps the active component in view after filtering and tabs to its main action', async () => {
  const { file, board, commit } = await addFile('Long list');
  const { created } = await commit({ name: 'insertNodes', args: { parent: board, nodes: Array.from({ length: 26 }, (_, i) => ({
    type: 'frame', name: 'Badge ' + String.fromCharCode(65 + i), styles: [['height', '10px']],
  })) } });
  for (const id of created) await commit({ name: 'createComponent', args: { id } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Long list"]');
  await page.click('.dock [aria-label="Components"]');
  await page.waitForSelector('.comp-pop input');
  const visibleChoice = () => page.$eval('.comp-pop input', input => {
    const row = document.getElementById(input.getAttribute('aria-activedescendant')!)!;
    const r = row.getBoundingClientRect(), list = row.closest('.comp-list')!.getBoundingClientRect();
    return r.top >= list.top - 1 && r.bottom <= list.bottom + 1 ? row.querySelector('.item-row-label')?.textContent : null;
  });
  await page.keyboard.press('ArrowUp');
  expect(await visibleChoice()).toBe('Badge Z');
  await page.keyboard.type('badge');
  expect(await visibleChoice()).toBe('Badge A');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.ariaLabel)).toContain('Badge B');
  await page.keyboard.press('Enter');
  await expect.poll(() => app.focus.getSelection(file)).toEqual([created[1]]);
});

it('moves the colour sliders by key, and still drags after a key press', async () => {
  const { file, board, store, commit } = await addFile('Colour keys');
  await commit({ name: 'setStyles', args: { ids: [board], set: [['background-color', '#ff0000']] } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Colour keys"]');
  await page.click('.layer-name[title="Colour keys"]');
  await page.click('section[aria-label="Fill"] [aria-label="Fill color"]');
  await page.waitForSelector('.colour-square');
  const fill = () => store.snapshot().nodes[board].styles.find(([name]) => name === 'background-color')?.[1].toLowerCase();
  const press = async (label: string, key: 'Home' | 'End' | 'ArrowLeft' | 'ArrowDown' | 'ArrowRight', shift = false) => {
    await page.focus(`.colour [aria-label="${label}"]`);
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.press(key);
    if (shift) await page.keyboard.up('Shift');
    return page.$eval(`.colour [aria-label="${label}"]`, el => [el.getAttribute('aria-valuenow'), el.getAttribute('aria-valuetext')]);
  };
  const square = 'Saturation and brightness';
  expect(await press(square, 'ArrowLeft', true)).toEqual(['90', 'Saturation 90%, brightness 100%']);
  expect(await press(square, 'ArrowDown')).toEqual(['90', 'Saturation 90%, brightness 99%']);
  expect((await press('Hue', 'ArrowRight', true))[1]).toBe('10°');
  expect((await press('Opacity', 'Home'))[1]).toBe('0%');
  await expect.poll(fill).toMatch(/^#[0-9a-f]{6}00$/);
  expect((await press('Opacity', 'End'))[1]).toBe('100%');
  await expect.poll(fill).toMatch(/^#[0-9a-f]{6}$/);
  // Two sliders in a row, faster than the first change can come back from the server: both count.
  const before = fill()!, save = store.commit;
  store.commit = async (...args) => { await new Promise(resolve => setTimeout(resolve, 150)); return save(...args); };
  await page.evaluate(async () => {
    for (const [label, key] of [['Hue', 'End'], ['Hue', 'ArrowLeft'], ['Saturation and brightness', 'ArrowDown'], ['Opacity', 'Home']]) {
      const el = document.querySelector<HTMLElement>(`.colour [aria-label="${label}"]`)!;
      el.focus();
      el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await new Promise(resolve => setTimeout(resolve, 60));
    }
  });
  await expect.poll(fill).toMatch(/^#[0-9a-f]{6}00$/);
  await new Promise(resolve => setTimeout(resolve, 400));
  store.commit = save;
  expect(fill()).toMatch(/00$/);
  expect(fill()!.slice(0, 7)).not.toBe(before.slice(0, 7));
  expect(await page.$eval('.colour [aria-label="Hue"]', el => el.getAttribute('aria-valuenow'))).toBe('359');
  expect(await page.$eval('.colour [aria-label="Opacity"]', el => el.getAttribute('aria-valuenow'))).toBe('0');
  expect((await press('Opacity', 'End'))[1]).toBe('100%');
  await expect.poll(fill).toMatch(/^#[0-9a-f]{6}$/);
  const box = (await (await page.$('.colour [aria-label="Opacity"]'))!.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.up();
  await expect.poll(fill).toMatch(/^#[0-9a-f]{6}(?:7f|80|82)$/);
});

it('opens Import from URL as a shared dialog that keeps Tab inside and closes on Escape', async () => {
  const box = (await (await page.$('.viewport'))!.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 120, { button: 'right' });
  await page.waitForSelector('.menu');
  const item = await page.evaluateHandle(() => [...document.querySelectorAll<HTMLElement>('.menu [role^="menuitem"]')].find(el => el.textContent?.startsWith('Import from URL'))!);
  await item.click();
  await page.waitForSelector('.dialog.import-url');
  expect(await page.evaluate(() => document.activeElement?.ariaLabel)).toBe('URL');
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.dialog.import-url'))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await page.waitForSelector('.dialog.import-url', { hidden: true });
});

async function openFillTokenEditor() {
  await page.click('section[aria-label="Fill"] [aria-label="Fill color"]');
  await page.click('.colour [data-value="tokens"]');
  await page.click('.colour [aria-label="Create token"]');
  await page.waitForSelector('.token-editor [aria-label="Token name"]');
}

it('creates and binds a colour from Fill as one undoable edit, without changing matching layers', async () => {
  const { file, board, store, commit } = await addFile('Colour library');
  const colour = '#3377aa80';
  await commit({ name: 'setStyles', args: { ids: [board], set: [['background-color', colour]] } });
  const { created: [other] } = await commit({ name: 'insertNodes', args: { parent: board, nodes: [
    { name: 'Same colour', type: 'frame', styles: [['height', '12px'], ['background-color', colour]] },
  ] } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Colour library"]');
  await page.click('.layer-name[title="Colour library"]');
  const before = structuredClone(store.snapshot());
  await openFillTokenEditor();
  expect(await page.$eval('.token-editor [aria-label="Token value"]', el => (el as HTMLInputElement).value.toLowerCase())).toBe(colour);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.token-editor', { hidden: true });
  expect(store.snapshot()).toEqual(before);
  await openFillTokenEditor();
  await page.$eval('.token-editor [aria-label="Token name"]', el => (el as HTMLInputElement).select());
  await page.keyboard.type('brand');
  await page.click('.token-editor button[type="submit"]');
  await page.waitForSelector('.token-editor', { hidden: true });
  const after = store.snapshot();
  expect(after.tokens['--color-brand'].toLowerCase()).toBe(colour);
  expect(after.tokenMeta['--color-brand'].type).toBe('color');
  expect(after.nodes[board].styles).toContainEqual(['background-color', 'var(--color-brand)']);
  expect(after.nodes[other]).toEqual(before.nodes[other]);
  await store.undo();
  expect(store.snapshot()).toEqual(before);
  await store.redo();
  expect(store.snapshot()).toEqual(after);
});

it('binds a component state colour without overwriting its default fill', async () => {
  const { file, board, store, commit } = await addFile('Button states');
  await commit({ name: 'setStyles', args: { ids: [board], set: [['background-color', '#224466']] } });
  await commit({ name: 'createComponent', args: { id: board } });
  await commit({ name: 'setStyles', args: { ids: [board], state: 'hover', set: [['background-color', '#336699']] } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Button states"]');
  await page.click('.layer-name[title="Button states"]');
  await page.click('.comp-states ::-p-text(Hover)');
  await openFillTokenEditor();
  expect(await page.$eval('[aria-label="Token value"]', el => (el as HTMLInputElement).value)).toBe('#336699');
  await page.$eval('[aria-label="Token name"]', el => (el as HTMLInputElement).select());
  await page.keyboard.type('hover');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.token-editor', { hidden: true });
  const node = store.snapshot().nodes[board];
  expect(node.states?.hover).toContainEqual(['background-color', 'var(--color-hover)']);
  expect(node.styles).toContainEqual(['background-color', '#224466']);
});

it('discards a pending token when a fill changes and stays closed after undo', async () => {
  const { file, board, store, commit } = await addFile('Concurrent fill');
  await commit({ name: 'setStyles', args: { ids: [board], set: [['background-color', '#113355']] } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Concurrent fill"]');
  await page.click('.layer-name[title="Concurrent fill"]');
  await openFillTokenEditor();
  await commit({ name: 'setStyles', args: { ids: [board], set: [['background-color', '#774411']] } });
  await page.waitForSelector('.token-editor', { hidden: true });
  await store.undo();
  await page.waitForFunction(() => document.querySelector<HTMLInputElement>('section[aria-label="Fill"] input[aria-label="Fill"]')?.value.toLowerCase().includes('113355'));
  expect(await page.$('.token-editor')).toBeNull();
  expect(store.snapshot().tokens).toEqual({});
});

it('edits exposed text and icons on a linked instance and resets each property in place', async () => {
  const { file, board, commit, store } = await addFile('Property test');
  const { created: [main, text, svg] } = await commit({ name: 'insertNodes', args: { parent: board, nodes: [{
    type: 'frame', name: 'Button', styles: [['display', 'flex']], children: [
      { type: 'text', name: 'Label', styles: [], text: 'New job' },
      { type: 'svg', name: 'Plus', styles: [['width', '16px'], ['height', '16px']], svg: '<svg viewBox="0 0 24 24"><path d="M0 0h10"/></svg>' },
    ],
  }] } });
  await commit({ name: 'createComponent', args: { id: main } });
  const { created: [root, copy, glyph] } = await commit({ name: 'insertInstance', args: { component: main, parent: board } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  await page.waitForSelector('.layer-name[title="Property test"]');
  const select = (id: string) => page.evaluate(`import('/app/editor/state.ts').then(s => s.select(['${id}']))`);
  await select(text);
  await page.waitForSelector('button[aria-label="Expose property"]');
  await page.click('button[aria-label="Expose property"]');
  await expect.poll(() => store.snapshot().nodes[text].propertyName).toBe('Label');
  await select(main);
  const section = 'section[aria-label="Properties"]';
  await page.waitForSelector(section + ' button[aria-label="Expose property"]');
  await page.click(section + ' button[aria-label="Expose property"]');
  await page.waitForSelector('.picker-row');
  await page.click('.picker-row');
  await expect.poll(() => store.snapshot().nodes[svg].propertyName).toBe('Icon');
  await select(root);
  await page.waitForSelector(section + ' button[aria-label="Go to main"]');
  const label = section + ' input[aria-label="Label"]';
  await page.$eval(label, el => (el as HTMLInputElement).select());
  await page.keyboard.type('Make <one>');
  await page.keyboard.press('Enter');
  await expect.poll(() => store.snapshot().nodes[copy].text).toBe('Make &lt;one&gt;');
  expect(store.snapshot().nodes[text].text).toBe('New job');
  await page.click(section + ' button[aria-label="Icon"]');
  await page.waitForSelector('.picker input');
  await page.keyboard.type('printer');
  await page.waitForSelector('.picker .picker-artwork');
  await page.keyboard.press('Enter');
  await expect.poll(() => store.snapshot().nodes[glyph].svg).toContain('data-icon="printer"');
  await page.waitForSelector('button[aria-label="Reset Icon"]', { timeout: 3000 });
  await page.click('button[aria-label="Reset Icon"]');
  await expect.poll(() => store.snapshot().nodes[glyph].svg).toBe(store.snapshot().nodes[svg].svg);
  await page.click('button[aria-label="Reset Label"]');
  await expect.poll(() => store.snapshot().nodes[copy].text).toBe('New job');
  expect(await page.$$eval(section + ' .ins-extra', rows => rows.map(row => row.getBoundingClientRect().height))).toEqual([28, 28]);
  expect(await page.$$eval('.comp-actions button', buttons => buttons.map(button => button.textContent))).toEqual(['Reset all', 'Detach']);
  // A copied main with exposed properties pastes as an instance: the names stay on the main, off the wire.
  const before = Object.keys(store.snapshot().nodes).length;
  await page.evaluate(`import('/app/editor/NodeMenu.tsx').then(m => { m.copy(['${main}']); m.pasteOnTop(['${root}']); })`);
  await expect.poll(() => Object.keys(store.snapshot().nodes).length).toBe(before + 3);
}, 30_000);

it('shows the active agent menu at the footer and filters the page by the edited token', async () => {
  const { file, board, commit, store } = await addFile('Token uses');
  await commit({ name: 'setTokens', args: { set: { '--color-action': '#3377aa' }, themes: { night: { '--color-action': '#5968ff' } } } });
  await commit({ name: 'setStyles', args: { ids: [board], set: [['color', 'var(--color-action)']] } });
  await page.evaluate(`import('/app/store.ts').then(s => s.openTab(${JSON.stringify(file)}))`);
  const row = '.token-row[aria-label="Edit action"]';
  await openTokens();
  await page.waitForSelector(row);
  await page.click('.panel-footer button[aria-haspopup="menu"]');
  await page.waitForSelector('[role="menu"][aria-label="Agent"]');
  expect(await page.$eval('[role="menu"]', el => el.textContent)).toContain('Agent settings');
  await page.keyboard.press('Escape');
  await page.click('[aria-label="Add token"]');
  await page.waitForSelector('[role="menu"][aria-label="Add token"]');
  expect(await page.$$eval('.menu-label', els => els.map(el => el.textContent))).toEqual(['New token', 'Import CSS', 'Copy components and tokens']);
  await page.keyboard.press('Escape');
  await page.click(row);
  await page.waitForSelector('.token-uses');
  expect(await page.$$eval('.token-scope-label', els => els.map(el => el.textContent))).toEqual(['Default', 'night']);
  const night = '.token-editor input[aria-label="night value"]';
  await page.$eval(night, el => (el as HTMLInputElement).select());
  await page.keyboard.type('#123abc');
  await page.click('.token-editor button[type="submit"]');
  await expect.poll(() => store.snapshot().themes?.night?.['--color-action']?.toLowerCase()).toBe('#123abc');
  expect(store.snapshot().tokens['--color-action']).toBe('#3377aa');
  await page.waitForSelector('.token-editor', { hidden: true });
  await page.click('.panel-left button[aria-label="Collapse panel"]');
  await page.waitForSelector('.panel-left', { hidden: true });
  await page.click(row);
  await page.waitForSelector('.token-uses');
  expect(await page.$eval('.token-uses', el => el.getAttribute('aria-label'))).toBe('Show 1 layer on this page');
  await page.click('.token-uses');
  await page.waitForSelector('.layer-filter-token');
  await settlePanels();
  expect(await page.$$eval('.layer-name', els => els.map(el => el.textContent))).toEqual(['Token uses']);
  await page.click('[aria-label="Clear token filter"]');
  await page.waitForSelector('.layer-filter-token', { hidden: true });
  expect(await page.$('.layer-filter input')).not.toBeNull();
}, 20_000);
