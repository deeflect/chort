// Group UI of the 24 December QA round: locked layers, Replace, the empty page, empty folders, and comments that fail to post.
// SHOTS=<dir> also writes screenshots.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElementHandle, Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';

let app: Awaited<ReturnType<typeof createApplication>>;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let workspace: string, media: string;
const human = { kind: 'human' as const, id: 'local', name: 'You' };
const shot = async (page: Page, name: string) => { if (process.env.SHOTS) await page.screenshot({ path: join(process.env.SHOTS, `${name}.png`) }); };

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-qa-ui-'));
  media = await mkdtemp(join(tmpdir(), 'chort-qa-media-'));
  for (const [colour, size, name] of [['red', '80x60', 'a'], ['blue', '120x40', 'b']]) {
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=${colour}:s=${size}`, '-frames:v', '1', join(media, `${name}.png`)]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', `color=${colour}:s=${size}:d=0.4`, '-pix_fmt', 'yuv420p', join(media, `${name}.mp4`)]);
  }
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace, port, dev: false });
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await app?.close();
  for (const dir of [workspace, media]) if (dir) await rm(dir, { recursive: true, force: true });
});

async function open(file: string | null, ready: string, ui: object = {}) {
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(state => localStorage.setItem('chort.ui', JSON.stringify(state)),
    { onboarded: true, starDismissed: true, manualEditing: true, tabs: file ? [file] : [], active: file, ...ui });
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForSelector(ready, { timeout: 30_000 }); // a cold preview process on a busy Mac
  return page;
}
async function draft(name: string, nodes: object[]) {
  const { file } = await app.files.create(name);
  const { store } = await app.open.get(file);
  const commit = (operation: Operation) => store.commit(human, 'seed', operation);
  const [parent] = Object.keys(store.snapshot().pages);
  if (nodes.length) await commit({ name: 'insertNodes', args: { parent, nodes } } as Operation);
  const node = (title: string) => Object.values(store.snapshot().nodes).find(n => n.name === title)!;
  return { file, store, commit, node };
}
const box = (name: string, left: number) => ({ type: 'frame', name, styles: [['position', 'absolute'], ['left', `${left}px`], ['top', '20px'], ['width', '100px'], ['height', '80px'], ['background-color', '#36f']] });
const board = (children: object[]) => ({ type: 'frame', name: 'Board', styles: [['position', 'relative'], ['width', '600px'], ['height', '400px'], ['background-color', '#fff']], children });
const row = (name: string) => `.layer-name[title="${name}"]`;
const text = (page: Page, selector: string) => page.$eval(selector, el => (el as HTMLElement).innerText);

it('keeps a locked layer unchanged from the inspector and changes only the unlocked ones in a mixed selection', async () => {
  const { file, store, commit, node } = await draft('Locks', [board([box('Card', 40), box('Free', 300)])]);
  await commit({ name: 'lockNodes', args: { ids: [node('Card').id], locked: true } });
  const page = await open(file, row('Board'));
  await page.click('[role="treeitem"] .layer-chevron');
  await page.click(row('Card'));
  await page.waitForSelector('input[aria-label="Left"]:disabled');
  expect(await page.$$eval('.ins-section:not([aria-label="Export"]) .ins-body :is(input, button)', els => [els.length > 5, els.filter(el => !el.matches(':disabled')).map(el => el.getAttribute('aria-label') ?? el.textContent)])).toEqual([true, []]);
  // Export reads the layer, so it stays open.
  await shot(page, 'locked-panel');

  await page.keyboard.down('Meta'); await page.click(row('Free')); await page.keyboard.up('Meta');
  const opacity = 'input[aria-label="Opacity"]:not(:disabled)';
  await page.waitForSelector(opacity);
  const card = structuredClone(node('Card').styles);
  await page.click(opacity, { count: 3 });
  await page.keyboard.type('50'); await page.keyboard.press('Enter');
  await expect.poll(() => node('Free').styles.find(([property]) => property === 'opacity')?.[1]).toBe('0.5');
  expect(node('Card').styles).toEqual(card);

  // Unlocking gives the fields back; an agent was never held by them.
  await commit({ name: 'lockNodes', args: { ids: [node('Card').id], locked: false } });
  await page.click(row('Card'));
  await page.waitForSelector('input[aria-label="Left"]:not(:disabled)');
  expect(store.snapshot().nodes[node('Card').id].locked).toBeFalsy();
  await page.close();
}, 60_000);

it.each(['png', 'mp4'])('replaces the source of a selected %s and keeps its size, styles and comments, in one undo step', async ext => {
  const video = ext === 'mp4', type = video ? 'video' : 'image';
  const { file, commit, node, store } = await draft(`Replace ${type}`, [board([{ ...box('Media', 40), type, src: '/none', styles: [...box('Media', 40).styles, ['border-radius', '9px']] }])]);
  const { id } = node('Media');
  await commit({ name: 'addComment', args: { nodeId: id, offset: { x: 4, y: 4 }, author: human, text: 'Keep me', at: new Date().toISOString() } } as Operation);
  const page = await open(file, row('Board'));
  await page.click('[role="treeitem"] .layer-chevron');
  await page.click(row('Media'));
  const input = await page.waitForSelector('.ins-body input[type="file"]') as ElementHandle<HTMLInputElement>;
  const before = structuredClone(store.snapshot());
  await input.uploadFile(join(media, `b.${ext}`));
  await expect.poll(() => store.snapshot().nodes[id].src, { timeout: 15_000 }).not.toBe('/none');
  await shot(page, `replace-${type}`);
  const after = store.snapshot();
  expect({ ...after.nodes[id], src: '' }).toEqual({ ...before.nodes[id], src: '' });
  expect(Object.keys(after.nodes)).toEqual(Object.keys(before.nodes));
  expect(after.comments).toEqual(before.comments);

  // The other kind of media is refused and the layer keeps its source.
  await input.uploadFile(join(media, `a.${video ? 'png' : 'mp4'}`));
  await page.waitForSelector('.ins-body [role="alert"]');
  expect(await text(page, '.ins-body [role="alert"]')).toBe(`Choose ${video ? 'a video' : 'an image'}`);
  expect(store.snapshot().nodes[id].src).toBe(after.nodes[id].src);

  await page.click(row('Media'));
  await page.keyboard.down('Meta'); await page.keyboard.press('z'); await page.keyboard.up('Meta');
  await expect.poll(() => store.snapshot().nodes[id].src, { timeout: 10_000 }).toBe('/none');
  expect(store.snapshot().nodes[id]).toEqual(before.nodes[id]);
  await page.close();
}, 60_000);

it('offers a first board in Review while a connected agent is idle, and steps aside while one works', async () => {
  const { file } = await draft('Blank', []);
  const call = (name: string, args: object) => fetch(`http://127.0.0.1:${app.port}/mcp`, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  }).then(response => response.text());
  await call('get_basic_info', { fileId: file });
  await call('finish_working_on_nodes', { fileId: file });
  const page = await open(file, 'button::-p-text(New board)', { manualEditing: false });
  await shot(page, 'empty-review');
  await call('get_basic_info', { fileId: file });
  await page.waitForSelector('button::-p-text(New board)', { hidden: true });
  await call('finish_working_on_nodes', { fileId: file });
  await page.waitForSelector('button::-p-text(New board)');
  await page.close();
}, 60_000);

it('deletes an empty folder from Home and offers it for no other folder', async () => {
  await app.files.createFolder('Old ideas');
  await app.files.createFolder('Work');
  await app.files.create('Kept', undefined, 'Work');
  const page = await open(null, '.folders .row');
  await page.click('.folders ::-p-text(Work)');
  await page.waitForSelector('.home-main ::-p-text(Kept)');
  expect(await page.$('::-p-text(Delete folder)')).toBeNull();
  await page.click('.folders ::-p-text(Old ideas)');
  await (await page.waitForSelector('button::-p-text(Delete folder)'))!.click();
  await expect.poll(async () => (await app.files.listFolders()).map(folder => folder.id)).toEqual(['Work']);
  await page.waitForFunction(() => !document.querySelector('.folders')!.textContent!.includes('Old ideas'));
  await shot(page, 'folder-deleted');
  await page.close();
}, 60_000);

it('keeps a Draft reply and a new comment, and says why, when posting fails', async () => {
  const { file, commit, node, store } = await draft('Talk', [board([])]);
  await commit({ name: 'addComment', args: { nodeId: node('Board').id, offset: { x: 40, y: 40 }, author: human, text: 'First', at: new Date().toISOString() } } as Operation);
  const page = await open(file, '.pin', { manualEditing: false });
  // The connection drops as the comment goes out.
  await page.evaluate(() => {
    const send = WebSocket.prototype.send, state = window as unknown as { drop: boolean };
    state.drop = true;
    WebSocket.prototype.send = function (data) {
      if (state.drop && String(data).includes('omment"')) this.close(); else send.call(this, data);
    };
  });
  const value = (selector: string) => page.$eval(selector, el => (el as HTMLTextAreaElement).value);
  await page.click('.pin');
  await page.waitForSelector('.pin-thread textarea');
  await page.focus('.pin-thread textarea');
  await page.keyboard.type('My reply'); await page.keyboard.press('Enter');
  await page.waitForSelector('.pin-thread [role="alert"]');
  expect(await text(page, '.pin-thread [role="alert"]')).toBe('Not sent. Connection lost');
  expect(await value('.pin-thread textarea')).toBe('My reply');
  await shot(page, 'comment-reply-failed');
  expect(Object.values(store.snapshot().comments).map(comment => comment.messages.length)).toEqual([1]);
  await page.evaluate(() => { (window as unknown as { drop: boolean }).drop = false; });
  // The socket reconnects by itself; sending again posts once and clears the field.
  await expect.poll(async () => {
    await page.focus('.pin-thread textarea');
    if (await value('.pin-thread textarea')) await page.keyboard.press('Enter');
    return Object.values(store.snapshot().comments)[0].messages.map(message => message.text);
  }, { timeout: 10_000, interval: 500 }).toEqual(['First', 'My reply']);
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>('.pin-thread textarea')!.value);
  await page.close();
}, 60_000);

it('keeps a Code reply and a new comment, and shows the error, when posting fails', async () => {
  const { file } = (await app.api('code/create', { name: 'Review' })).body as { file: string };
  await app.api('code/trust', { file });
  const page = await open(file, '.code-board iframe', { manualEditing: false });
  const frame = await page.waitForFrame(frame => frame.url().includes('/__board/'));
  let refuse = true;
  await page.setRequestInterception(true);
  page.on('request', request => void (refuse && /code\/(comment|reply)$/.test(request.url()) ? request.abort('failed') : request.continue()));
  await page.click('.code-dock [aria-label="Comment"]');
  await frame.waitForSelector('h1');
  // The editor scales the iframe; the board inside it is unscaled.
  const art = (await (await page.$('.code-board iframe'))!.boundingBox())!;
  const at = await frame.evaluate(() => { const r = document.querySelector('h1')!.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: innerWidth }; });
  await page.mouse.click(art.x + at.x * art.width / at.width, art.y + at.y * art.width / at.width);
  const compose = '.code-compose textarea';
  await page.waitForSelector(compose);
  await page.focus(compose);
  await page.keyboard.type('Code comment'); await page.keyboard.press('Enter');
  await page.waitForSelector('.code-error');
  await shot(page, 'comment-code-new-failed');
  expect(await page.$eval(compose, el => (el as HTMLTextAreaElement).value)).toBe('Code comment');
  refuse = false;
  await page.focus(compose); await page.keyboard.press('Enter');
  await page.waitForSelector(compose, { hidden: true });
  await page.waitForSelector('.code-error', { hidden: true });

  refuse = true;
  await (await page.waitForSelector('.code-pin:not(.code-draft-pin)'))!.click();
  const reply = 'input[aria-label="Reply"]';
  await page.waitForSelector(reply);
  await page.focus(reply);
  await page.keyboard.type('Code reply'); await page.keyboard.press('Enter');
  await page.waitForFunction(selector => !document.querySelector<HTMLButtonElement>(selector)!.disabled, {}, '[aria-label="Send reply"]');
  await page.waitForSelector('.code-error');
  await shot(page, 'comment-code-reply-failed');
  expect(await page.$eval(reply, el => (el as HTMLInputElement).value)).toBe('Code reply');
  refuse = false;
  await page.focus(reply); await page.keyboard.press('Enter');
  await expect.poll(async () => ((await app.api('code/comments', { file })).body as { messages: { text: string }[] }[]).map(thread => thread.messages.map(message => message.text))).toEqual([['Code comment', 'Code reply']]);
  await page.close();
}, 90_000);
