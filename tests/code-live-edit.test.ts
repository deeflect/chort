import { expect, it } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

const board = '.code-board[aria-label="Welcome"]';
const source = (text: string) => `import { useEffect, useRef } from 'react';
export function Welcome() {
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => { field.current?.focus(); }, []);
  return <main style={{ padding: 40, height: '100vh', boxSizing: 'border-box' }}>
    <p>${text}</p><input ref={field} /><button autoFocus>Keep</button>
  </main>;
}`;

it('keeps a comment being typed while an agent edits its board, and recovers a board that loaded half-written source', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-comment-focus-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Review' })).body as { file: string };
    const path = join(root, file, 'boards/welcome.board.tsx');
    await writeFile(path, source('Before'));
    await app.api('code/trust', { file });
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.setViewport({ width: 1600, height: 1000 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: false }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector(`${board} iframe.is-ready`);
    const frame = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
    await frame.waitForSelector('p');
    await page.click('.code-dock [aria-label="Comment"]');
    const box = (await (await page.$(`${board} iframe`))!.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await page.waitForSelector(`${board} .code-compose`);
    await page.keyboard.type('Move ');

    await writeFile(path, source('After'));
    await frame.waitForFunction(() => document.querySelector('p')?.textContent === 'After');
    await new Promise(resolve => setTimeout(resolve, 300));
    // V and C are canvas shortcuts: typed into the board, either one closes the comment.
    await page.keyboard.type('vector icon');
    expect(await page.$eval(`${board} textarea[aria-label="Comment"]`, el => (el as HTMLTextAreaElement).value)).toBe('Move vector icon');

    // A board that loads while the agent's file is half-written comes back once the file is whole.
    await writeFile(path, 'export function Welcome( {');
    await new Promise(resolve => setTimeout(resolve, 500));
    await frame.evaluate(() => location.reload()).catch(() => {});
    await frame.waitForFunction(() => document.readyState === 'complete' && !document.querySelector('p'));
    await new Promise(resolve => setTimeout(resolve, 500));
    await writeFile(path, source('Whole'));
    await frame.waitForFunction(() => document.querySelector('p')?.textContent === 'Whole');
    expect(await page.$eval(`${board} textarea[aria-label="Comment"]`, el => (el as HTMLTextAreaElement).value)).toBe('Move vector icon');

    // Lines move under an open comment: the text stays, and it posts on the same element.
    const value = (label: string) => page.$eval(`${board} [aria-label="${label}"]`, el => (el as HTMLInputElement).value);
    await writeFile(path, '// one\n' + source('Whole'));
    await frame.waitForFunction(() => document.querySelector('p')?.getAttribute('data-chort-src')?.includes(':6:'));
    await new Promise(resolve => setTimeout(resolve, 2500));
    expect(await value('Comment')).toBe('Move vector icon');
    await page.focus(`${board} textarea[aria-label="Comment"]`);
    await page.keyboard.press('Enter');
    await page.waitForSelector(`${board} button.code-pin`);
    const anchor = async () => ((await app.api('code/comments', { file })).body as { source: string }[])[0].source;
    const before = await anchor();
    const line = Number(before.split(':')[1]);

    // A posted comment follows its element too, and a half-typed reply survives.
    await page.click(`${board} button.code-pin`);
    await page.waitForSelector(`${board} .code-thread-pop [aria-label="Reply"]`);
    await page.focus(`${board} [aria-label="Reply"]`);
    await page.keyboard.type('Half ');
    await page.evaluate(board => {
      const gone: string[] = [], at = document.querySelector<HTMLElement>(`${board} button.code-pin`)!.style.cssText;
      Object.assign(window, { gone });
      const tick = () => {
        const pin = document.querySelector<HTMLElement>(`${board} button.code-pin`);
        if (!pin) gone.push('pin'); else if (pin.style.cssText !== at) gone.push('moved');
        if (!document.querySelector(`${board} .code-thread-pop`)) gone.push('thread');
        requestAnimationFrame(tick);
      };
      tick();
    }, board);
    await writeFile(path, '// one\n// two\n// three\n' + source('Whole'));
    await new Promise(resolve => setTimeout(resolve, 5500)); // past the time a pin may wait for its new line
    await page.keyboard.type('typed');
    expect(await value('Reply')).toBe('Half typed');
    expect(await page.evaluate(() => (window as unknown as { gone: string[] }).gone)).toEqual([]);
    expect(await anchor()).toBe(before.replace(`:${line}:`, `:${line + 2}:`));
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 60_000);
