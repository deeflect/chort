import { expect, it } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

it('shows a board only once it is drawn, at its full height from the start, and holds titles steady through a zoom', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-settle-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = (await app.api('code/create', { name: 'Settle' })).body as { file: string };
    // Slow to arrive, as a real app's first load is.
    await writeFile(join(root, file, 'boards/welcome.board.tsx'), 'await new Promise(done => setTimeout(done, 700));\nexport function Welcome() { return <main style={{ height: 1600, background: "#c04020" }}><h1>Drawn</h1></main>; }\n');
    await app.api('code/trust', { file });
    const page = await browser.newPage();
    page.setDefaultTimeout(30_000);
    await page.setViewport({ width: 1200, height: 800 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true }));
      const seen = { empty: 0, heights: [] as number[] };
      Object.assign(window, { seen });
      if (top === window) addEventListener('message', event => { if (event.data?.type === 'metrics') seen.heights.push(event.data.scrollHeight); });
    }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector('.code-board iframe');
    const frame = await page.waitForFrame(f => f.url().includes('/__board/welcome'));
    // The live page may not show while it has nothing on it.
    for (let done = false; !done;) {
      const drawn = await frame.$('h1').catch(() => null);
      done = await page.$eval('.code-board iframe', el => el.classList.contains('is-ready'));
      if (done) expect(drawn ?? await frame.$('h1')).not.toBeNull();
      if (!drawn) expect(done).toBe(false);
    }
    expect(await page.evaluate(() => (window as unknown as { seen: { heights: number[] } }).seen.heights.filter(height => height < 1600))).toEqual([]);

    const title = () => page.$eval('.code-board-name', el => Math.round(el.getBoundingClientRect().height));
    const before = await title(), box = (await (await page.$('.code-artboard'))!.boundingBox())!;
    const size = () => page.$eval('.code-artboard', el => el.getBoundingClientRect().width);
    await page.mouse.move(box.x + 100, box.y + 100);
    await page.keyboard.down('Control');
    await page.mouse.wheel({ deltaY: -30 });
    await page.keyboard.up('Control');
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    expect(await size()).toBeGreaterThan(box.width * 1.1); // still mid-gesture: the world is scaled, not laid out again
    expect(Math.abs(await title() - before)).toBeLessThanOrEqual(1);
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 90_000);
