import { expect, it } from 'vitest';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

it('keeps Preview only through a rename without trusting the project, and closes a repeating error once', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-trust-prompt-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Fresh' })).body as { file: string };
    const manifest = join(root, file, 'chort.json');
    await writeFile(manifest, JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), linkedRoot: 'repo' })); // never linked here, so starting fails
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: true }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector('.code-trust');
    await page.click('.code-trust .dialog-foot button');
    await page.waitForFunction(() => !document.querySelector('.code-trust'));
    await page.click('.code-file-btn');
    await page.waitForSelector('.menu');
    expect(await page.$eval('.menu', el => el.textContent)).toMatch(/Rename.*Duplicate.*Show in Finder.*Move to archive/);
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.menu [role=menuitem]')].find(el => el.textContent === 'Rename')!.click());
    await page.waitForSelector('.code-file input');
    await page.keyboard.type('Renamed');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('.code-file-btn')?.textContent === 'Renamed' && document.querySelector('.code-board'));
    await new Promise(resolve => setTimeout(resolve, 500));
    expect(await page.$('.code-trust')).toBeNull();
    expect((await app.api('code/open', { file: 'Renamed.chort-code' })).body).toMatchObject({ trusted: false });

    // Trust is still one click away, and only the prompt grants it.
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.code-footer button')].find(el => el.textContent === 'Trust…')!.click());
    await page.waitForSelector('.code-trust');
    await page.click('.code-trust .dialog-foot button:last-child');
    await page.waitForSelector('.code-error');
    await new Promise(resolve => setTimeout(resolve, 2000)); // the poll has met the same error
    // Tab meets the error before the canvas tools, and focusing something off canvas cannot scroll the canvas from under them.
    expect(await page.evaluate(() => {
      const canvas = document.querySelector<HTMLElement>('.code-canvas')!, error = document.querySelector('.code-error')!;
      canvas.append(Object.assign(document.createElement('i'), { style: 'position:absolute;left:3000px;width:9px;height:9px' }));
      canvas.scrollLeft = 20;
      return [canvas.scrollLeft, !!(error.compareDocumentPosition(canvas) & Node.DOCUMENT_POSITION_FOLLOWING)];
    })).toEqual([0, true]);
    await page.click('[aria-label="Dismiss error"]');
    await new Promise(resolve => setTimeout(resolve, 3500)); // two more polls
    expect(await page.$('.code-error')).toBeNull();

    const choose = async (label: string) => {
      await page.click('.code-file-btn');
      await page.waitForSelector('.menu');
      await page.evaluate(label => [...document.querySelectorAll<HTMLElement>('.menu [role=menuitem]')].find(el => el.textContent === label)!.click(), label);
    };
    const files = async () => ((await app.api('files.list', {})).body as { name: string; archived: boolean }[]).map(item => [item.name, item.archived]).sort();
    // Review has the same file menu.
    await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[aria-label="Workspace mode"] [role="radio"]')].find(el => el.textContent === 'Review')!.click());
    await new Promise(resolve => setTimeout(resolve, 600)); // the old panel fades out as an inert copy
    const openPanel = await page.$('[aria-label="Open project panel"]:not([inert] *)');
    if (openPanel) await openPanel.click();
    await page.waitForSelector('.code-left:not([inert]) .code-file-btn');
    await new Promise(resolve => setTimeout(resolve, 400));
    await choose('Duplicate');
    await expect.poll(files, { timeout: 5000 }).toEqual([['Renamed copy', false], ['Renamed', false]]);
    await choose('Move to archive');
    await expect.poll(files, { timeout: 5000 }).toEqual([['Renamed copy', false], ['Renamed', true]]);
    await page.waitForSelector('.home-main');
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 60_000);
