import { afterAll, beforeAll, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { replayBoard } from '../src/core/worker/board-state.ts';
import { reviewBoard, withReviewBrowser } from '../src/core/worker/code-board.ts';

// Trimmed from the North Pier hydrogen dist (.bench/qa2/hydrogen): a bordered, overflow:hidden native <details>
// whose closed body was reported as container-overflow, plus the 150ms chevron turn caught mid-rotation after one click.
const card = `
  .trip { width: 320px; border: 1px solid #d5cfc2; border-radius: 10px; overflow: hidden; background: #efece5; box-sizing: border-box; font: 15px/1.3 sans-serif }
  .trip > summary { display: flex; justify-content: space-between; padding: 8px 16px; list-style: none; cursor: pointer }
  .trip > summary::-webkit-details-marker { display: none }
  .chev { display: inline-flex; transition: transform 150ms ease }
  .trip[open] .chev { transform: rotate(180deg) }
  .body { padding: 8px 16px 16px; border-top: 1px solid #d5cfc2 }`;
const details = `<details class="trip"><summary>Trip details <span class="chev" aria-hidden="true">⌄</span></summary><p class="body">Board 10 minutes early</p></details>`;
const pages: Record<string, string> = {
  '/details': `<style>${card}</style>${details}`,
  '/cv': `<style>${card} .cv { width: 320px; height: 40px; border: 1px solid #ccc; overflow: hidden; background: #fff }
    .cv > div { content-visibility: hidden; background: #def }</style><div class="cv"><div><p style="height:120px">Hidden</p></div></div>`,
  '/fade': `<style>.box { width: 80px; height: 80px; background: rgb(255, 0, 0); transition: background-color 400ms linear 100ms }
    .box.on { background: rgb(0, 0, 255) } .spin { width: 20px; height: 20px; animation: spin 1s linear infinite }
    @keyframes spin { to { transform: rotate(1turn) } } .pop { animation: pop 300ms ease-out both }
    @keyframes pop { from { opacity: 0 } to { opacity: 1 } }</style>
    <button id="go" onclick="document.querySelector('.box').classList.add('on'); document.body.insertAdjacentHTML('beforeend', '<p class=pop>Saved</p>')">Go</button>
    <div class="box"></div><div class="spin"></div>`,
};

let server: Server;
let origin = '';
beforeAll(async () => {
  server = createServer((req, res) => {
    const body = pages[new URL(req.url ?? '/', 'http://x').pathname];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
    res.end(body ? `<!doctype html><html data-chort-ready="true"><body style="margin:0;padding:16px">${body}</body></html>` : '');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>(r => server.close(() => r())));

it('does not report collapsed details or content-visibility:hidden content, but still checks the open body', async () => {
  await withReviewBrowser(async browser => {
    const view = { width: 390, height: 480 };
    const rules = async (path: string, steps: Parameters<typeof reviewBoard>[2] = []) =>
      (await reviewBoard(new URL(origin + path), view, steps, undefined, browser)).findings.filter(f => f.rule === 'container-overflow' || f.rule === 'clipped-content');
    expect(await rules('/details')).toEqual([]);
    expect(await rules('/cv')).toEqual([]);
    // The open body is still audited: force it to escape the bordered card.
    pages['/details-wide'] = pages['/details'].replace('.body {', '.body { width: 420px; position: relative;');
    expect((await rules('/details-wide', [{ click: 'summary' }])).map(f => f.rule)).toContain('container-overflow');
    expect(await rules('/details-wide')).toEqual([]);
    pages['/summary-wide'] = pages['/details'].replace('list-style: none;', 'list-style: none; width: 420px;');
    expect((await rules('/summary-wide')).map(f => f.rule)).toContain('container-overflow');
  });
}, 60000);

it('settles finite transitions and animations after interaction, but not infinite ones or explicit time', async () => {
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const state = () => page.evaluate(() => ({
      bg: getComputedStyle(document.querySelector('.box')!).backgroundColor,
      pop: getComputedStyle(document.querySelector('.pop')!).opacity,
      chev: getComputedStyle(document.querySelector('.chev') ?? document.body).transform,
      spin: document.querySelector('.spin')!.getAnimations()[0]?.playState,
    }));
    await page.goto(origin + '/fade');
    let start = Date.now();
    await replayBoard(page, [{ click: '#go' }]);
    expect(Date.now() - start).toBeLessThan(1500);
    expect(await state()).toMatchObject({ bg: 'rgb(0, 0, 255)', pop: '1', spin: 'running' });

    // A trailing `at` step is an explicit moment in time: leave the transition where it is.
    await page.goto(origin + '/fade');
    await replayBoard(page, [{ click: '#go' }, { at: 0 }]);
    expect((await state()).bg).not.toBe('rgb(0, 0, 255)');

    await page.goto(origin + '/details');
    start = Date.now();
    await replayBoard(page, [{ click: 'summary' }]);
    expect(await page.evaluate(() => getComputedStyle(document.querySelector('.chev')!).transform)).toMatch(/^matrix\(-1, 1\.\d+e-16, -1\.\d+e-16, -1, 0, 0\)$|^matrix\(-1, 0, 0, -1, 0, 0\)$/);
    expect(Date.now() - start).toBeLessThan(1000);
  } finally { await browser.close(); }
}, 60000);
