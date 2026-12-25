import { expect, it } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

const board = (text: string, extra = '') => `import { useEffect, useState } from 'react';
import { Kid } from './kid.tsx';
export function Welcome() {
  const [ready, setReady] = useState(false);${extra}
  useEffect(() => { const t = setTimeout(() => setReady(true), 150); return () => clearTimeout(t); }, []);
  return <main style={{ padding: 40 }}><h1>${text}</h1><Kid />{ready && <section id="late" style={{ height: 200 }} />}</main>;
}`;

it('patches a saved board in place, so nothing on it disappears while an agent works', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-calm-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Calm' })).body as { file: string };
    const path = join(root, file, 'boards/welcome.board.tsx'), kid = join(root, file, 'boards/kid.tsx');
    await writeFile(kid, 'export const Kid = () => <b>kid 0</b>;');
    await writeFile(path, board('zero'));
    await app.api('code/trust', { file });
    const page = await browser.newPage();
    page.setDefaultTimeout(20_000);
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: false }));
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector('.code-board iframe.is-ready');
    const frame = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
    await frame.waitForSelector('#late');
    // Every painted frame from here has to show the same board with its late content.
    await frame.evaluate(() => {
      const main = document.querySelector('main'), bad: string[] = [];
      Object.assign(window, { bad });
      const tick = () => {
        if (document.querySelector('main') !== main) bad.push('board rebuilt');
        if (!document.querySelector('#late')) bad.push('late content gone');
        requestAnimationFrame(tick);
      };
      tick();
    });
    const shows = (text: string) => frame.waitForFunction(text => document.querySelector('main')?.textContent === text, {}, text);
    await writeFile(path, board('one'));
    await shows('onekid 0');
    await writeFile(kid, 'export const Kid = () => <b>kid 1</b>;');
    await shows('onekid 1');
    await writeFile(path, 'export function Welcome( {');
    await new Promise(resolve => setTimeout(resolve, 400));
    await writeFile(path, board('two'));
    await shows('twokid 1');
    expect(await frame.evaluate(() => (window as unknown as { bad: string[] }).bad)).toEqual([]);
    // Different hooks cannot keep their state. The board still updates.
    await writeFile(path, board('three', ' useState(1);'));
    await shows('threekid 1');
    // Opened on code that does not compile, the project says why, not that a module failed to load.
    await writeFile(path, 'export function Welcome( {');
    await page.reload();
    await page.waitForSelector('.code-error');
    await new Promise(resolve => setTimeout(resolve, 3000)); // time for the page's own failure to arrive
    expect(await page.$eval('.code-error', el => el.textContent)).toMatch(/welcome\.board\.tsx/);
    expect(await page.$eval('.code-error', el => el.textContent)).not.toContain('Failed to fetch');
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 60_000);
