import { expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Frame, Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Thread } from '../src/shared/code.ts';

const board = '.code-board[aria-label="Welcome"]';

async function boardFrame(page: Page) {
  const frame = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
  await frame.waitForSelector('.cell');
  return frame;
}
// Page coordinates of a point given in board pixels, read from the scaled iframe the editor shows.
async function toPage(frame: Frame, x: number, y: number) {
  // The editor scales its own iframe; the isolated board frame inside it is unscaled.
  const box = (await (await frame.page().$(`${board} iframe`))!.boundingBox())!;
  const width = await frame.evaluate(() => innerWidth);
  const scale = box.width / width;
  return { x: box.x + x * scale, y: box.y + y * scale, scale };
}
async function cells(frame: Frame) {
  return frame.$$eval('.cell, .row', els => els.map(el => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, right: r.right, bottom: r.bottom }; }));
}
async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 4 });
  await page.mouse.move(to.x, to.y, { steps: 4 });
  await page.mouse.up();
}
// The pin's anchor point (its tip) in the artboard, compared with where the framed area's top-right corner renders now.
async function pinOffset(page: Page, frame: Frame, thread: Thread) {
  const [row] = await cells(frame);
  const corner = await toPage(frame, row.x + thread.offset.x, row.y + thread.offset.y);
  const tip = await page.$eval(`${board} .code-pin:not(.code-draft-pin)`, el => {
    const art = el.closest('.code-artboard')!.getBoundingClientRect(), s = getComputedStyle(el);
    return { x: art.x + parseFloat(s.left), y: art.y + parseFloat(s.top) };
  });
  return Math.hypot(tip.x - corner.x, tip.y - corner.y);
}

it('frames a Code comment area, adjusts it before posting, keeps the pin aligned through zoom and reload, and resolves with undo', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-area-ui-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Review' })).body as { file: string };
    await writeFile(join(root, file, 'boards/welcome.board.tsx'), `
      export function Welcome() {
        return <main style={{ padding: 40, height: '100vh', boxSizing: 'border-box', background: '#fff' }}>
          <div className="row" style={{ display: 'flex', gap: 40, padding: 20, width: 600 }}>
            <div className="cell" style={{ width: 120, height: 120, background: '#c33' }} />
            <div className="cell" style={{ width: 120, height: 120, background: '#3c3' }} />
            <div className="cell" style={{ width: 120, height: 120, background: '#33c' }} />
          </div>
        </main>;
      }
    `);
    await app.api('code/trust', { file });
    const comments = async () => (await app.api('code/comments', { file })).body as Thread[];
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.setViewport({ width: 1600, height: 1000 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: false }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector(`${board} iframe`);
    let frame = await boardFrame(page);
    await new Promise(r => setTimeout(r, 300));
    await page.click('.code-dock [aria-label="Comment"]');

    // A pin on the board's top edge is not cut by the board's clip.
    const top = await toPage(frame, 400, 4);
    await page.mouse.click(top.x, top.y);
    await page.waitForSelector(`${board} .code-draft-pin`);
    // The pin stands clear of the frame's handles, so every one can be grabbed.
    expect(await page.evaluate(board => {
      const pin = document.querySelector(`${board} .code-draft-pin`)!.getBoundingClientRect();
      return [...document.querySelectorAll(`${board} .code-area-handle`)].filter(el => {
        const r = el.getBoundingClientRect();
        return r.right > pin.left && r.left < pin.right && r.bottom > pin.top && r.top < pin.bottom;
      }).map(el => el.className);
    }, board)).toEqual([]);
    expect(await page.$(`${board} .code-artboard-clip .code-pin`)).toBeNull();
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${board} .code-compose`, { hidden: true });

    // A plain click is still a precise source comment.
    let [row, first, second, third] = await cells(frame);
    const click = await toPage(frame, second.x + 10, second.y + 10);
    await page.mouse.click(click.x, click.y);
    await page.waitForSelector(`${board} .code-compose.is-comment`);
    expect(await page.$eval(`${board} .code-compose-src`, el => el.textContent)).toMatch(/welcome\.board\.tsx/);
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${board} .code-compose`, { hidden: true });

    // A drag frames the three cells; the composer takes focus with the area size, nothing is posted, and Escape discards it.
    const from = await toPage(frame, first.x - 10, first.y - 10), to = await toPage(frame, third.right + 10, third.bottom + 10);
    await drag(page, from, to);
    await page.waitForSelector(`${board} .code-area.is-editable`);
    const label = () => page.$eval(`${board} .code-compose-src`, el => el.textContent);
    // Screen pixels land on fractional board pixels at this zoom, so sizes match within a pixel.
    const size = async () => (await label())!.match(/^Area · (\d+) × (\d+)$/)!.slice(1).map(Number);
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
    expect(near(await size(), [third.right - first.x + 20, 140])).toBe(true);
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Comment');
    expect(await comments()).toEqual([]);
    await page.keyboard.press('Escape');
    await page.waitForSelector(`${board} .code-area`, { hidden: true });
    expect(await comments()).toEqual([]);

    // Frame again, then pull the right edge in from its handle: the frame re-anchors while the typed text stays.
    await drag(page, from, to);
    await page.waitForSelector(`${board} .code-area.is-editable`);
    await page.keyboard.type('Give these three symbols more room.');
    const handle = (await (await page.$(`${board} .code-area-handle.is-e`))!.boundingBox())!;
    const pull = (third.right - third.x + 40) * from.scale;
    await drag(page, { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 }, { x: handle.x + handle.width / 2 - pull, y: handle.y + handle.height / 2 });
    await page.waitForFunction((sel, before) => document.querySelector(sel)?.textContent !== before, {}, `${board} .code-compose-src`, await label());
    expect(near(await size(), [second.right - first.x + 20, 140])).toBe(true);
    expect(await page.$eval(`${board} textarea[aria-label="Comment"]`, el => (el as HTMLTextAreaElement).value)).toBe('Give these three symbols more room.');
    await page.focus(`${board} textarea[aria-label="Comment"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${board} .code-compose`, { hidden: true });
    await page.waitForSelector(`${board} .code-pin[aria-label^="Comment on Area"]`);
    const [thread] = await comments();
    expect(thread).toMatchObject({
      status: 'open', messages: [{ text: 'Give these three symbols more room.' }],
      area: { viewport: { width: 960, height: 640 }, inside: [{ instanceHint: 0 }, { instanceHint: 0 }] },
    });
    expect(near([thread.area!.width, thread.area!.height], [second.right - first.x + 20, 140])).toBe(true);
    // Each cell is its own JSX call site; the frame names the two it covers, not the row it is anchored to.
    expect(new Set(thread.area!.inside.map(item => item.source)).size).toBe(2);
    expect(thread.area!.inside.map(item => item.source)).not.toContain(thread.source);
    // The tool stays on Comment for the next one.
    expect(await page.$eval('[aria-label="Code tools"] [aria-pressed="true"]', el => el.getAttribute('aria-label'))).toMatch(/Comment/);

    expect(await pinOffset(page, frame, thread)).toBeLessThan(2);
    await page.click('[aria-label="Zoom in"]');
    await page.click('[aria-label="Zoom in"]');
    await new Promise(r => setTimeout(r, 400));
    expect(await pinOffset(page, frame, thread)).toBeLessThan(2);
    await page.reload();
    await page.waitForSelector(`${board} iframe`);
    frame = await boardFrame(page);
    await page.waitForSelector(`${board} .code-pin[aria-label^="Comment on Area"]`);
    [row, first, second, third] = await cells(frame);
    expect(row).toBeTruthy();
    expect(await pinOffset(page, frame, thread)).toBeLessThan(2);

    // Opening the pin shows the frame; quick resolve collapses it and Undo brings it back.
    await page.click(`${board} .code-pin[aria-label^="Comment on Area"]`);
    await page.waitForSelector(`${board} .code-thread-pop`);
    await page.waitForSelector(`${board} .code-area:not(.is-editable)`);
    expect(await page.$('.comments-task')).toBeNull();
    await page.click(`${board} .code-thread-pop [aria-label="Resolve"]`);
    await page.waitForSelector('.code-undo');
    await page.waitForSelector(`${board} .code-pin`, { hidden: true });
    expect((await comments())[0].status).toBe('resolved');
    expect(await page.$eval('.code-undo .button', button => {
      const r = button.getBoundingClientRect();
      return button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'Undo must stay clickable above the dock').toBe(true);
    await page.click('.code-undo .button');
    await page.waitForSelector(`${board} .code-pin[aria-label^="Comment on Area"]`);
    expect((await comments())[0].status).toBe('open');

    // An agent reads the frame and gets a crop of it, never an inline image in the listing.
    const shot = (await app.api('code/capture', { file, boardId: 'welcome', threadId: thread.id })).body as { path: string; viewport: { width: number }; clip: { width: number; height: number } };
    expect(shot.viewport.width).toBe(960);
    expect(near([shot.clip.width, shot.clip.height], [thread.area!.width + 48, thread.area!.height + 48])).toBe(true);
    const png = await readFile(shot.path);
    expect(near([png.readUInt32BE(16), png.readUInt32BE(20)], [shot.clip.width, shot.clip.height])).toBe(true);
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
