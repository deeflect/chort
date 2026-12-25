// Switching pages must not carry comment pins, the open thread, hover cards, the draft composer or the counts over from the
// previous page. Runs against the built production pages (npm run build), like production.test.ts.
import { expect, test } from 'vitest';
import { createServer, type AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createApplication } from '../src/core/main.ts';

const you = { kind: 'human' as const, id: 'local', name: 'You' };
const settle = () => new Promise(resolve => setTimeout(resolve, 300));
type Seen = { seen: string[][] };

test.skipIf((process.env.CHORT_PRODUCTION_SMOKE ?? process.env.AIUI_PRODUCTION_SMOKE) !== '1')('comments stay on their page across page switches', async () => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const workspace = await mkdtemp(join(tmpdir(), 'chort-comment-pages-'));
  const app = await createApplication({ workspace, port, dev: false });
  try {
    const file = (await app.files.create('Pages')).file;
    const entry = await app.open.get(file);
    const commit = (operation: unknown) => entry.store.commit(you, crypto.randomUUID(), operation as never);
    const pageA = Object.keys(entry.store.snapshot().pages)[0];
    await commit({ name: 'updatePage', args: { id: pageA, name: 'Alpha' } });
    await commit({ name: 'addPage', args: { name: 'Beta' } });
    const pageB = Object.values(entry.store.snapshot().pages).find(page => page.name === 'Beta')!.id;
    // Both boards sit at the same canvas spot, so a leaked pin would land on the other page's board.
    const board = (page: string, name: string) => commit({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name, styles: [['left', '0px'], ['top', '0px'], ['width', '400px'], ['height', '300px'], ['background-color', '#fff']] }] } }).then(result => result.created[0]);
    const boardA = await board(pageA, 'Board A'), boardB = await board(pageB, 'Board B');
    const comment = (nodeId: string, text: string, offset: { x: number; y: number }) => commit({ name: 'addComment', args: { nodeId, offset, author: you, text, at: new Date().toISOString() } });
    await comment(boardA, 'Alpha node', { x: 40, y: 40 });
    await comment(pageA, 'Alpha canvas', { x: 200, y: 360 });
    await comment(boardA, 'Alpha second', { x: 120, y: 40 });
    await comment(boardB, 'Beta node', { x: 60, y: 60 });
    const ids = Object.fromEntries(Object.values(entry.store.snapshot().comments).map(c => [c.messages[0].text, c.id]));
    const alpha = [ids['Alpha node'], ids['Alpha canvas'], ids['Alpha second']];
    const stored = structuredClone(entry.store.snapshot().comments);

    const browser = await launchBrowser();
    try {
      const tab = await browser.newPage();
      await tab.setViewport({ width: 1440, height: 900 });
      tab.setDefaultTimeout(8000);
      // A user from before 0.2.0: the old implicit allPages: true default was saved with their view settings.
      await tab.evaluateOnNewDocument(id => {
        if (!localStorage.getItem('chort.ui')) {
          localStorage.setItem('chort.ui', JSON.stringify({ tabs: [id], active: id, onboarded: true }));
          localStorage.setItem('chort.view', JSON.stringify({ comments: true, threads: { sort: 'newest', hidden: [], allPages: true, resolved: false } }));
        }
      }, file);
      await tab.goto(`http://127.0.0.1:${port}/`);
      const tools = '[aria-label="Review tools"]', composer = '[role="dialog"][aria-label="New comment"] textarea';
      await tab.waitForSelector('.pin[data-thread]');
      const pins = () => tab.$$eval('.pin[data-thread]', els => els.map(el => (el as HTMLElement).dataset.thread!).sort());
      const badge = () => tab.$eval(tools + ' .pill-count', el => el.getAttribute('aria-label'));
      const drawer = () => tab.$$eval('.threads .thread-text', els => els.map(el => el.textContent).sort());
      // Every pin, thread popover and hover card shown while a page was current, mutation by mutation (the page picker or
      // page list names the current page; with neither on screen, the last one named still is).
      await tab.evaluate(() => {
        const seen: string[][] = (window as unknown as Seen).seen = [];
        let page = '';
        new MutationObserver(() => {
          page = document.querySelector('.page-button[aria-current="page"]')?.textContent ??
            document.querySelector('button[aria-label="Pages"]')?.getAttribute('aria-description') ?? page;
          seen.push([...document.querySelectorAll<HTMLElement>('.pin[data-thread], .pin-thread, .pin-card')].map(el => `${page}|${el.dataset.thread ?? el.getAttribute('aria-label') ?? el.textContent ?? ''}`));
        }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
      });
      const seen = (page: string) => tab.evaluate(name => {
        const all = (window as unknown as Seen).seen.flat().filter(item => item.startsWith(name + '|')).map(item => item.slice(name.length + 1));
        (window as unknown as Seen).seen.length = 0;
        return [...new Set(all)].sort();
      }, page);
      const toPage = async (name: string) => {
        const close = 'button[aria-label="Close panel"]:not([inert] *)'; // a closed panel fades out as an inert copy
        if (await tab.$(close)) await tab.click(close);
        await tab.click('button[aria-label="Pages"]');
        await tab.click(`[role="menu"] ::-p-text(${name})`);
        await tab.waitForFunction(text => document.querySelector('button[aria-label="Pages"]')?.getAttribute('aria-description') === text, {}, name);
        await settle();
      };

      // Review, Alpha: only Alpha's node and canvas pins; badge and drawer count this page despite the old allPages: true.
      expect(await pins()).toEqual([...alpha].sort());
      expect(await badge()).toBe('Comments, 3');
      await tab.click(tools + ' .pill-count');
      expect(await drawer()).toEqual(['Alpha canvas', 'Alpha node', 'Alpha second']);
      await tab.click('button[aria-label="Close panel"]');

      // An open Alpha thread and a hover card do not follow the switch to Beta.
      await tab.click(`.pin[data-thread="${ids['Alpha node']}"]`);
      await tab.waitForSelector('.pin-thread[aria-label="Comment on Board A"]');
      await tab.hover(`.pin[data-thread="${ids['Alpha canvas']}"]`);
      await tab.waitForSelector('.pin-card');
      await toPage('Beta');
      expect(await seen('Beta')).toEqual([ids['Beta node']]);
      expect(await pins()).toEqual([ids['Beta node']]);
      expect(await tab.$('.pin-thread, .pin-card')).toBeNull();
      expect(await badge()).toBe('Comments, 1');
      await tab.click(tools + ' .pill-count');
      expect(await drawer()).toEqual(['Beta node']);
      await tab.click('button[aria-label="Close panel"]');
      await toPage('Alpha');
      expect(await tab.$('.pin-thread')).toBeNull(); // the old selection was dropped, not parked

      // A canvas draft with unsent text hides on Beta and comes back with its text on Alpha.
      const viewport = await tab.$eval('.viewport', el => { const r = el.getBoundingClientRect(); return { x: r.right - 160, y: r.bottom - 160 }; });
      await tab.keyboard.press('c'); // the Comment tool
      await tab.mouse.click(viewport.x, viewport.y);
      await tab.waitForSelector(composer);
      await tab.type(composer, 'Half written');
      await toPage('Beta');
      expect(await tab.$('[role="dialog"][aria-label="New comment"], .pin:not([data-thread])')).toBeNull();
      expect(await pins()).toEqual([ids['Beta node']]);
      await toPage('Alpha');
      expect(await tab.$eval(composer, el => (el as HTMLTextAreaElement).value)).toBe('Half written');

      // Each page keeps its own unsent draft, text and images: a new draft on Beta starts empty and neither leaks into the other.
      const dialog = '[role="dialog"][aria-label="New comment"]';
      const typed = () => tab.$eval(composer, el => (el as HTMLTextAreaElement).value);
      const images = () => tab.$$eval(dialog + ' .attachment-name', els => els.map(el => el.textContent));
      await tab.evaluate(() => {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([png], 'alpha.png', { type: 'image/png' }));
        document.querySelector('[role="dialog"][aria-label="New comment"] .reply-box')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      });
      await tab.waitForSelector(dialog + ' .attachment-name');
      const alphaImages = await images();
      expect(alphaImages).toHaveLength(1);
      await toPage('Beta');
      await tab.mouse.click(viewport.x, viewport.y);
      await tab.waitForSelector(composer);
      expect(await typed()).toBe('');
      expect(await images()).toEqual([]);
      await tab.type(composer, 'Beta only');
      await toPage('Alpha');
      expect(await typed()).toBe('Half written');
      expect(await images()).toEqual(alphaImages);
      await toPage('Beta');
      expect(await typed()).toBe('Beta only');
      expect(await images()).toEqual([]);
      await tab.focus(composer);
      await tab.keyboard.press('Escape'); // ends Beta's draft only
      await tab.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label="New comment"]'));
      await toPage('Alpha');
      expect(await typed()).toBe('Half written');
      expect(await images()).toEqual(alphaImages);
      // A post the server refuses (over the text limit) keeps the draft and what was in it.
      await tab.$eval(composer, el => {
        const area = el as HTMLTextAreaElement;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'x'.repeat(100_001));
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      });
      await new Promise(resolve => setTimeout(resolve, 1000));
      expect((await typed()).length).toBe(100_001);
      expect(await images()).toEqual(alphaImages);
      expect(Object.keys(entry.store.snapshot().comments)).toHaveLength(4);
      await tab.click('[role="dialog"][aria-label="New comment"] button[aria-label="Close"]');
      await tab.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label="New comment"]'));

      // Edit mode, page list: a node draft on Board A, then a post whose reply lands after the switch to Beta.
      await tab.click('[aria-label="Workspace mode"] [data-value="edit"]');
      await tab.waitForSelector('.page-button');
      const pageButton = (name: string) => tab.evaluate(text => [...document.querySelectorAll<HTMLButtonElement>('.page-button')].find(b => b.textContent?.includes(text))!.click(), name);
      const current = () => tab.$eval('.page-button[aria-current="page"]', el => el.textContent);
      const tabLabel = () => tab.$eval('[aria-label^="Comments,"]', el => el.getAttribute('aria-label'));
      await pageButton('Alpha');
      await settle();
      expect(await pins()).toEqual([...alpha].sort());
      expect(await tabLabel()).toBe('Comments, 3');
      await tab.keyboard.press('c');
      const boardBox = await tab.$eval(`[data-artboard-id="${boardA}"]`, el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      await tab.mouse.click(boardBox.x, boardBox.y);
      await tab.waitForSelector(composer);
      await tab.type(composer, 'Late reply');
      await tab.evaluate(() => {
        document.querySelector<HTMLTextAreaElement>('[role="dialog"][aria-label="New comment"] textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        [...document.querySelectorAll<HTMLButtonElement>('.page-button')].find(b => b.textContent?.includes('Beta'))!.click();
      });
      await tab.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label="New comment"]'));
      await new Promise(resolve => setTimeout(resolve, 1200));
      const late = Object.values(entry.store.snapshot().comments).find(c => c.messages[0].text === 'Late reply')!;
      expect(late.nodeId).toBe(boardA);
      expect(await current()).toContain('Beta');
      expect(await pins()).toEqual([ids['Beta node']]);
      expect(await tab.$('.pin-thread')).toBeNull();
      expect(await seen('Beta')).toEqual([ids['Beta node']]);
      expect(await tabLabel()).toBe('Comments, 1');
      await pageButton('Alpha');
      await settle();
      expect(await pins()).toEqual([...alpha, late.id].sort());

      // All pages, chosen on purpose: labelled scope, other pages named, and a list click jumps to Beta's thread.
      await tab.click('[aria-label^="Comments,"]');
      await tab.waitForSelector('.threads');
      await tab.click('button[aria-label="Filter"]');
      await tab.click('[role="menu"] ::-p-text(All pages)');
      await tab.keyboard.press('Escape');
      await tab.waitForFunction(() => document.querySelectorAll('.threads > li').length === 5);
      expect(await tabLabel()).toBe('Comments, 5 on all pages');
      expect(await tab.$$eval('.threads .thread-node', els => els.map(el => el.textContent).sort())).toEqual(['Alpha', 'Beta / Board B', 'Board A', 'Board A', 'Board A']);
      await tab.click('.thread-hit[aria-label="You on Beta / Board B"]');
      await tab.waitForFunction(() => document.querySelector('.page-button[aria-current="page"]')?.textContent?.includes('Beta'));
      await settle();
      expect(await pins()).toEqual([ids['Beta node']]);
      expect(await tab.$eval('.pin.is-selected', el => (el as HTMLElement).dataset.thread)).toBe(ids['Beta node']);
      expect(await tab.$eval('.thread.is-open .thread-text', el => el.textContent)).toBe('Beta node');

      // An unsent reply, text and images, stays with its own thread across page switches and failed or late sends.
      const reply = '.thread.is-open textarea';
      const replyText = () => tab.$eval(reply, el => (el as HTMLTextAreaElement).value);
      const replyImages = () => tab.$$eval('.thread.is-open .attachment-name', els => els.map(el => el.textContent));
      const openThread = async (text: string) => {
        await tab.evaluate(t => [...document.querySelectorAll('.threads li')].find(li => li.querySelector('.thread-text')?.textContent === t)!.querySelector<HTMLButtonElement>('button.thread-hit')!.click(), text);
        await tab.waitForFunction(t => document.querySelector('.thread.is-open .thread-text')?.textContent === t, {}, text);
        await tab.waitForFunction(t => document.querySelector('.page-button[aria-current="page"]')?.textContent?.includes(t), {}, text.split(' ')[0]);
        await tab.waitForSelector(reply);
        await settle();
      };
      await tab.type(reply, 'Beta unsent');
      expect(await tab.$eval('.pin-thread textarea', el => (el as HTMLTextAreaElement).value)).toBe('Beta unsent');
      await tab.evaluate(() => {
        const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
        const data = new DataTransfer();
        data.items.add(new File([png], 'beta.png', { type: 'image/png' }));
        document.querySelector('.thread.is-open .reply-box')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true }));
      });
      await tab.waitForSelector('.thread.is-open .attachment-name');
      const betaImages = await replyImages();
      await openThread('Alpha node');
      expect(await tab.$$eval('textarea', els => els.some(el => (el as HTMLTextAreaElement).value.includes('Beta unsent')))).toBe(false);
      expect(await replyText()).toBe('');
      expect(await replyImages()).toEqual([]);
      await tab.type(reply, 'Alpha unsent');
      await openThread('Alpha second'); // another thread on the same page starts empty
      expect(await replyText()).toBe('');
      await openThread('Beta node');
      expect(await replyText()).toBe('Beta unsent');
      expect(await replyImages()).toEqual(betaImages);
      await openThread('Alpha node');
      expect(await replyText()).toBe('Alpha unsent');
      // A refused reply (over the text limit) whose answer lands after the switch to Beta comes back with its thread.
      await tab.evaluate(() => {
        const area = document.querySelector<HTMLTextAreaElement>('.thread.is-open textarea')!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'y'.repeat(100_001));
        area.dispatchEvent(new Event('input', { bubbles: true }));
        area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        [...document.querySelectorAll('.threads li')].find(li => li.querySelector('.thread-text')?.textContent === 'Beta node')!.querySelector<HTMLButtonElement>('button.thread-hit')!.click();
      });
      await new Promise(resolve => setTimeout(resolve, 1200));
      expect(await replyText()).toBe('Beta unsent');
      await openThread('Alpha node');
      expect((await replyText()).length).toBe(100_001);
      // The pin popover shares the thread's unsent reply; Escape closes it and keeps the text.
      await pageButton('Beta');
      await settle();
      const popover = () => tab.$eval('.pin-thread textarea', el => (el as HTMLTextAreaElement).value);
      await tab.click(`.pin[data-thread="${ids['Beta node']}"]`);
      await tab.waitForSelector('.pin-thread textarea');
      expect(await popover()).toBe('Beta unsent');
      await tab.keyboard.press('Escape');
      await tab.waitForFunction(() => !document.querySelector('.pin-thread'));
      await tab.click(`.pin[data-thread="${ids['Beta node']}"]`);
      await tab.waitForSelector('.pin-thread textarea');
      expect(await popover()).toBe('Beta unsent');
      expect(await tab.$$eval('.pin-thread .attachment-name', els => els.map(el => el.textContent))).toEqual(betaImages);
      await tab.keyboard.press('Escape');

      // Reopen: the deliberate All pages choice survives a reload; This page also does.
      await tab.reload();
      await tab.waitForSelector('[aria-label^="Comments,"]');
      expect(await tabLabel()).toBe('Comments, 5 on all pages');
      await tab.click('[aria-label^="Comments,"]');
      await tab.click('button[aria-label="Filter"]');
      await tab.click('[role="menu"] ::-p-text(This page)');
      await tab.keyboard.press('Escape');
      await tab.reload();
      await tab.waitForSelector('[aria-label^="Comments,"]');
      await settle();
      expect(await tabLabel()).toBe(`Comments, ${await current().then(name => name?.includes('Beta') ? 1 : 4)}`);

      // Real comments were never touched by any of this, apart from the one posted.
      const { [late.id]: _, ...rest } = entry.store.snapshot().comments;
      expect(rest).toEqual(stored);
    } finally { await browser.close(); }
  } finally { await app.close(); await rm(workspace, { recursive: true, force: true }); }
}, 60000);
