import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';

const agent = { kind: 'agent' as const, id: 'claude', name: 'Claude' };

it('keeps an open draft comment and reply focused when an agent replaces or hides the screen', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-draft-live-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace, port });
  const browser = await launchBrowser();
  try {
    const { file } = await app.files.create('Pulse');
    const { store } = await app.open.get(file);
    const pageId = Object.keys(store.snapshot().pages)[0];
    const commit = (operation: Operation) => store.commit(agent, crypto.randomUUID(), operation);
    const { created: [board, card] } = await commit({
      name: 'insertNodes',
      args: {
        parent: pageId,
        nodes: [{
          type: 'frame', name: 'Pulse dark',
          styles: [['left', '0px'], ['top', '0px'], ['width', '420px'], ['height', '360px'], ['display', 'flex'], ['flex-direction', 'column'], ['padding', '32px'], ['background-color', '#14151c']],
          children: [{
            type: 'frame', name: 'P-cores card',
            styles: [['width', '100%'], ['height', '160px'], ['background-color', '#242736'], ['border-radius', '12px']],
            children: [{ type: 'text', name: 'Label', text: 'P-cores 36%', styles: [['color', '#fff'], ['font-size', '16px']] }],
          }],
        }],
      },
    });

    const tab = await browser.newPage();
    tab.setDefaultTimeout(15_000);
    await tab.setViewport({ width: 1440, height: 900 });
    await tab.evaluateOnNewDocument(id => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [id], active: id, onboarded: true, manualEditing: false }));
    }, file);
    await gotoWorker(tab, `http://127.0.0.1:${port}/`);
    await tab.waitForSelector(`[data-artboard-id="${board}"]`);
    await new Promise(resolve => setTimeout(resolve, 250));

    // Switch to Comment tool and click inside the nested card (not the board itself).
    await tab.keyboard.press('c');
    const point = await tab.evaluate((boardId, cardId) => {
      const host = document.querySelector(`[data-artboard-id="${boardId}"]`)!;
      const el = host.shadowRoot!.querySelector(`[data-node-id="${cardId}"]`)!;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, board, card);
    await tab.mouse.click(point.x, point.y);
    const composer = '[role="dialog"][aria-label="New comment"] textarea';
    await tab.waitForSelector(`${composer}:focus`);
    await tab.keyboard.type('this is very heavy ');

    // Watch across mutations so even a 1-frame unmount or close is caught.
    const pinBefore = await tab.evaluate(async () => {
      const pin = document.querySelector<HTMLElement>('.pin.is-selected')!;
      const drops: string[] = [];
      Object.assign(window, { __commentDrops: drops });
      new MutationObserver(() => {
        if (!document.querySelector('[role="dialog"][aria-label="New comment"] textarea')) drops.push('closed');
      }).observe(document.body, { childList: true, subtree: true });
      await Promise.allSettled(pin.getAnimations().map(a => a.finished));
      const r = pin.getBoundingClientRect();
      return { x: r.left, y: r.top };
    });
    expect(pinBefore).not.toBeNull();

    // Agent replaces all children of the artboard (what write_html mode: "replace" does), deleting the clicked card.
    await commit({
      name: 'replaceNodes',
      args: {
        target: board,
        nodes: [{
          type: 'frame', name: 'Refreshed layout',
          styles: [['width', '100%'], ['height', '220px'], ['background-color', '#1b1d27']],
          children: [{ type: 'text', name: 'New copy', text: 'Updated screen', styles: [['color', '#fff']] }],
        }],
      },
    });
    await new Promise(resolve => setTimeout(resolve, 250));

    // Keep typing without clicking again: focus, text and pin position all survive.
    await tab.keyboard.type('and not macOS native');
    const afterReplace = await tab.evaluate(() => {
      const area = document.querySelector<HTMLTextAreaElement>('[role="dialog"][aria-label="New comment"] textarea');
      const pin = document.querySelector<HTMLElement>('.pin.is-selected');
      const r = pin?.getBoundingClientRect();
      return {
        value: area?.value ?? null,
        focused: document.activeElement === area,
        drops: (window as unknown as { __commentDrops: string[] }).__commentDrops,
        pin: r ? { x: r.left, y: r.top } : null,
      };
    });
    expect(afterReplace.drops).toEqual([]);
    expect(afterReplace.focused).toBe(true);
    expect(afterReplace.value).toBe('this is very heavy and not macOS native');
    expect(Math.abs(afterReplace.pin!.x - pinBefore!.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(afterReplace.pin!.y - pinBefore!.y)).toBeLessThanOrEqual(2);

    // Agent also hides the board via display: none -> draft reanchors to the page and stays open and focused.
    await commit({ name: 'setStyles', args: { updates: [{ id: board, set: [['display', 'none']] }] } });
    await new Promise(resolve => setTimeout(resolve, 250));
    await tab.keyboard.type('!');
    expect(await tab.$eval(composer, el => (el as HTMLTextAreaElement).value)).toBe('this is very heavy and not macOS native!');
    expect(await tab.evaluate(sel => document.activeElement === document.querySelector(sel), composer)).toBe(true);

    // Restore board visibility and submit the comment -> succeeds cleanly on the server.
    await commit({ name: 'setStyles', args: { updates: [{ id: board, remove: ['display'] }] } });
    await new Promise(resolve => setTimeout(resolve, 150));
    await tab.keyboard.press('Enter');
    await tab.waitForFunction(() => !document.querySelector('[role="dialog"][aria-label="New comment"]'));
    await new Promise(resolve => setTimeout(resolve, 250));
    const posted = Object.values(store.snapshot().comments);
    expect(posted).toHaveLength(1);
    expect(posted[0].nodeId).toBe(pageId);
    expect(posted[0].messages[0].text).toBe('this is very heavy and not macOS native!');

    // Open a posted thread on a child node, start replying, and have the agent replace the board -> reply stays open and focused.
    const childId = Object.values(store.snapshot().nodes).find(n => n.parent === board)!.id;
    await commit({
      name: 'addComment',
      args: { nodeId: childId, offset: { x: 40, y: 40 }, author: agent, text: 'Looks good?', at: new Date().toISOString() },
    });
    const threadId = Object.values(store.snapshot().comments).find(c => c.messages[0].text === 'Looks good?')!.id;
    await tab.waitForSelector(`.pin[data-thread="${threadId}"]`);
    await tab.click(`.pin[data-thread="${threadId}"]`);
    const replyField = '.pin-thread textarea[aria-label="Reply"]';
    await tab.waitForSelector(`${replyField}:focus`);
    await tab.keyboard.type('Needs ');
    await commit({
      name: 'replaceNodes',
      args: {
        target: board,
        nodes: [{ type: 'frame', name: 'Third pass', styles: [['width', '100%'], ['height', '260px'], ['background-color', '#101218']] }],
      },
    });
    await new Promise(resolve => setTimeout(resolve, 250));
    await tab.keyboard.type('more air');
    expect(await tab.$eval(replyField, el => (el as HTMLTextAreaElement).value)).toBe('Needs more air');
    expect(await tab.evaluate(sel => document.activeElement === document.querySelector(sel), replyField)).toBe(true);
    await tab.keyboard.press('Enter');
    await tab.waitForFunction(sel => (document.querySelector<HTMLTextAreaElement>(sel)?.value ?? '') === '', {}, replyField);
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(store.snapshot().comments[threadId].messages.at(-1)?.text).toBe('Needs more air');
  } finally {
    await browser.close();
    await app.close();
    await rm(workspace, { recursive: true, force: true });
  }
}, 45_000);
