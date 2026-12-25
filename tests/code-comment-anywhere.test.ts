import { expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Frame, Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Thread } from '../src/shared/code.ts';

const composer = '.code-compose.is-comment';
// The page point at the middle of an element inside a scaled frame.
async function at(page: Page, holder: string, frame: Frame, selector: string) {
  const box = (await (await page.$(`${holder} iframe`))!.boundingBox())!;
  const el = await frame.$eval(selector, node => { const r = node.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, width: innerWidth }; });
  return { x: box.x + el.x * box.width / el.width, y: box.y + el.y * box.width / el.width };
}

it('comments on System items, on what a hover opened, and on a declared state that comes back with its comment', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-anywhere-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Anywhere' })).body as { file: string };
    const dir = join(root, file);
    await writeFile(join(dir, 'boards/pill.tsx'), `export const Pill = () => <button className="pill" style={{ padding: 20 }}>Buy</button>;`);
    await writeFile(join(dir, 'boards/tip.css'), '.css-tip{visibility:hidden} .host:hover .css-tip{visibility:visible}');
    await writeFile(join(dir, 'boards/welcome.board.tsx'), `import { useState } from 'react';
import { Pill } from './pill.tsx';
import './tip.css';
export function Welcome() {
  const [tip, setTip] = useState(false), [open, setOpen] = useState(false);
  return <main style={{ padding: 40, height: 500 }}>
    <div className="host" style={{ width: 200 }} onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}>
      <button className="info" onBlur={() => setTip(false)} style={{ padding: 20 }}>Info</button>
      <i className="css-tip">css tip</i>
      {tip && <p className="tip" style={{ padding: 20 }}>Hover tip</p>}
    </div>
    <button className="menu" onClick={() => setOpen(true)}>Menu</button>
    {open && <section className="popup" style={{ padding: 20 }}>Popup</section>}
    <Pill />
  </main>;
}`);
    const manifest = JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8'));
    manifest.boards[0].states = { popup: [{ click: '.menu' }] };
    manifest.system = { elements: [{ id: 'pill', name: 'Pill', module: 'boards/pill.tsx', export: 'Pill', source: 'boards/pill.tsx' }] };
    await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest));
    await app.api('code/trust', { file });
    const threads = async () => (await app.api('code/comments', { file })).body as Thread[];
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.setViewport({ width: 1600, height: 1000 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: false }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    const board = '.code-board[aria-label="Welcome"]';
    await page.waitForSelector(`${board} iframe.is-ready`);
    const frame = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
    await frame.waitForSelector('.pill');
    const post = async (text: string) => {
      await page.waitForSelector(composer);
      await page.keyboard.type(text);
      await page.keyboard.press('Enter');
      await page.waitForSelector(composer, { hidden: true });
      return (await threads()).find(t => t.messages[0].text === text)!;
    };

    // Hover in Interact, press C: what the hover opened stays while the pointer goes to it and the composer takes focus.
    await page.click('.code-dock [aria-label^="Interact"]');
    const info = await at(page, board, frame, '.info');
    await page.mouse.click(info.x, info.y); // the first click hands the board the pointer
    await frame.waitForSelector('html[data-chort-mode="interact"]');
    await page.mouse.move(info.x + 500, info.y + 300);
    await page.mouse.move(info.x + 2, info.y + 2, { steps: 3 });
    await page.mouse.click(info.x + 2, info.y + 2);
    await frame.waitForSelector('.tip');
    await page.keyboard.press('c');
    await page.waitForSelector('.code-dock [aria-label="Comment"][aria-pressed="true"]');
    await frame.waitForSelector('html[data-chort-mode="design"]');
    await page.mouse.move(info.x + 500, info.y + 300, { steps: 4 });
    expect(await frame.$eval('.css-tip', el => getComputedStyle(el).visibility)).toBe('visible');
    const tip = await at(page, board, frame, '.tip');
    await page.mouse.click(tip.x, tip.y);
    const hovered = await post('Shorter tip');
    expect(hovered.boardId).toBe('welcome');
    expect(await frame.$('.tip')).not.toBeNull();
    // Leaving the tool lets the hover go.
    await page.click('.code-dock [aria-label="Select"]');
    await frame.waitForFunction(() => !document.querySelector('[data-chort-state]'));

    // A declared state, picked from the board's menu, is kept with its comment.
    await page.click(`${board} .code-board-more`);
    await page.waitForSelector('.menu');
    await page.locator('.menu ::-p-text(popup)').click();
    await frame.waitForSelector('.popup');
    await page.click('.code-dock [aria-label="Comment"]');
    const popup = await at(page, board, frame, '.popup');
    await page.mouse.click(popup.x, popup.y);
    const kept = await post('Popup copy');
    expect(kept).toMatchObject({ boardId: 'welcome', state: 'popup' });
    // An agent's capture of the comment shows that state; a comment without one shows the board at rest.
    const shot = async (detail: object) => {
      const res = await app.api('code/capture', { file, boardId: 'welcome', ...detail });
      return readFile((res.body as { path: string }).path, 'base64');
    };
    const [asked, declared, rest] = [await shot({ threadId: kept.id }), await shot({ state: 'popup' }), await shot({ threadId: hovered.id })];
    expect(asked === declared).toBe(true);
    expect(asked === rest).toBe(false);
    await page.click(`${board} .code-board-more`);
    await page.waitForSelector('.menu');
    await page.locator('.menu ::-p-text(Default)').click();
    await frame.waitForSelector('.popup', { hidden: true });

    // System takes the same tool.
    if (!await page.$('.code-left')) await page.click('[aria-label="Open project panel"]');
    await page.locator('.code-left :is(.project-system, .code-system-nav button)').click();
    const card = '#sys-el-pill';
    await page.waitForSelector(`${card} iframe.is-ready`);
    const pill = await page.waitForFrame(f => f.url().includes('/__element/pill'));
    await pill.waitForSelector('.pill');
    await page.locator(`${card} ::-p-text(Hover)`).click();
    await pill.waitForSelector('.pill[data-chort-state="hover"]');
    // The tool carries over from the board. Its button sits on the dock, at the bottom of the shell.
    const tool = '.code-system-shell .code-dock [aria-label="Comment"]';
    await page.waitForSelector(tool + '[aria-pressed="true"]');
    expect(await page.$eval('.code-system-shell .code-dock', el => innerHeight - el.getBoundingClientRect().bottom)).toBeLessThan(40);
    await page.click(tool);
    await page.waitForSelector(tool + '[aria-pressed="false"]');
    await pill.waitForSelector('html[data-chort-mode="interact"]');
    await page.keyboard.press('c');
    await pill.waitForSelector('html[data-chort-cursor="crosshair"]');
    const button = await at(page, card, pill, '.pill');
    await page.mouse.click(button.x, button.y);
    await page.waitForSelector(composer);
    expect(await pill.$('.pill[data-chort-state="hover"]')).not.toBeNull();
    if (process.env.CHORT_SHOT) await page.screenshot({ path: process.env.CHORT_SHOT as `${string}.png` });
    const system = await post('Rounder');
    expect(system).toMatchObject({ boardId: 'pill', state: 'hover' });
    expect(system.source).toMatch(/^boards\/pill\.tsx:/);
    await page.waitForSelector('.code-system-comments .code-pin:not(.code-draft-pin)');
    await page.click('.code-system-comments .code-pin');
    await page.waitForSelector('.code-system-comments .code-thread-pop');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await pill.waitForSelector('html[data-chort-mode="interact"]');

    // Opening the comment on the closed pop-up brings the pop-up back.
    if (!await page.$('.code-right')) await page.click('.code-open-right button');
    await page.locator('.code-right [role="tablist"] [aria-label^="Comments"]').click();
    await page.evaluate(() => {
      const row = [...document.querySelectorAll('.code-right .code-thread')].find(el => el.textContent!.includes('Popup copy'))!;
      row.querySelector<HTMLElement>('.code-thread-target')!.click();
    });
    await page.waitForSelector(`${board} .code-thread-pop`);
    const again = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
    await again.waitForSelector('.popup');
    await page.waitForFunction(sel => [...document.querySelectorAll(`${sel} .code-pin`)].some(el => (el as HTMLElement).title === 'Popup copy'), {}, board);
  } finally {
    await browser.close();
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
