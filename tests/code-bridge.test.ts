import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { boardBridge } from '../src/core/code/bridge.ts';
import { mountFrame } from '../src/core/code/frame.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';

it('relays DOM outlines, literal vs dynamic double-clicks and repeated-instance selection across the live frame', async () => {
  const hash = 'a'.repeat(64);
  const server = createServer((req, res) => {
    const base = 'http://' + req.headers.host;
    res.setHeader('content-type', 'text/html');
    if (req.url?.startsWith('/code-frame?')) res.end('<body><script>(' + mountFrame.toString() + ')()</script>');
    else if (req.url?.startsWith('/__board/test'))
      res.end(
        '<style>:root{--ink:#123456}body{color:var(--ink)}p:last-child{color:#123456}</style><body><main data-chort-src="Test.tsx:1:1"><p data-chort-literal="' +
          hash +
          '" data-chort-src="Test.tsx:2:1">Static</p><p data-chort-src="Test.tsx:3:1">Dynamic</p></main><script>(' +
          boardBridge.toString() +
          ')(' +
          JSON.stringify(base) +
          ',"board");window.enters=0;document.querySelector("p").addEventListener("pointerenter",()=>window.enters++);</script>',
      );
    else
      res.end(
        '<body><script>window.messages=[];addEventListener("message",e=>messages.push(e.data))</script><iframe src="/code-frame?file=Test.chort-code&mountId=board&url=' +
          encodeURIComponent(base + '/__board/test') +
          '"></iframe>',
      );
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser();
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const page = await browser.newPage();
    await page.goto(base);
    const messages = () =>
      page.evaluate(() => Reflect.get(window, 'messages') as { type: string; editable?: boolean; text?: string; nodes?: unknown[] }[]);
    await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string }) => m.type === 'outline'));
    expect((await messages()).find((m) => m.type === 'outline')?.nodes).toMatchObject([
      { tag: 'main', depth: 0 },
      { label: 'Static', depth: 1 },
      { label: 'Dynamic', depth: 1 },
    ]);
    const frame = await page.waitForFrame((f) => f.url().startsWith(base + '/__board/test'));
    await frame.click('p', { count: 2 });
    await frame.click('p:nth-child(2)', { count: 2 });
    await page.waitForFunction(() => Reflect.get(window, 'messages').filter((m: { type: string }) => m.type === 'dblclick').length === 2);
    expect((await messages()).filter((m) => m.type === 'dblclick')).toMatchObject([
      { text: 'Static', editable: true, hash, tokens:{color:'--ink'} },
      { text: 'Dynamic', editable: false },
    ]);
    await frame.evaluate(() => document.querySelector('main')!.append(document.querySelector('p')!.cloneNode(true)));
    await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { nodes?: unknown[] }) => m.nodes?.length === 4));
    await page.evaluate(() =>
      document
        .querySelector('iframe')!
        .contentWindow!.postMessage({ mountId: 'board', type: 'select', source: 'Test.tsx:2:1', instanceHint: 1 }, location.origin),
    );
    await page.waitForFunction(() =>
      Reflect.get(window, 'messages').some((m: { type: string; instanceHint: number }) => m.type === 'selection' && m.instanceHint === 1),
    );
    // Selection exposes literal editability & hash; Design mode suppresses hover/pointerenter while Interact enables it.
    expect((await messages()).find((m) => m.type === 'selection')).toMatchObject({ editable: true, hash });
    expect(await frame.evaluate(() => document.documentElement.dataset.chortMode)).toBe('design');
    await frame.evaluate(() => {
      document.querySelector('p')!.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    });
    expect(await frame.evaluate(() => Reflect.get(window, 'enters'))).toBe(0);
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'mode', mode: 'interact' }, location.origin),
    );
    await frame.waitForFunction(() => document.documentElement.dataset.chortMode === 'interact');
    await frame.evaluate(() => {
      document.querySelector('p')!.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    });
    expect(await frame.evaluate(() => Reflect.get(window, 'enters'))).toBe(1);
    // Virtual motion clock pauses performance.now and holds rAF callbacks until resumed.
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'playback', paused: true, speed: 0.25 }, location.origin),
    );
    const pausedCheck = await frame.evaluate(async () => {
      let ran = 0;
      requestAnimationFrame(() => { ran++; });
      const t0 = performance.now();
      await new Promise((r) => setTimeout(r, 40));
      return { delta: performance.now() - t0, ran };
    });
    expect(pausedCheck).toEqual({ delta: 0, ran: 0 });
    // Bridge reports document scroll metrics and supports stage-level disabled state forcing.
    expect((await messages()).some((m) => m.type === 'metrics')).toBe(true);
    await frame.evaluate(() => {
      const btn = document.createElement('button');
      btn.textContent = 'Save';
      document.querySelector('main')!.append(btn);
    });
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'state', state: 'disabled', scope: 'stage' }, location.origin),
    );
    await frame.waitForFunction(() => document.querySelector('button')?.getAttribute('data-chort-state') === 'disabled');
    expect(await frame.evaluate(() => document.querySelector('button')?.hasAttribute('disabled'))).toBe(true);
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'state', state: 'rest', scope: 'stage' }, location.origin),
    );
    await frame.waitForFunction(() => !document.querySelector('button')?.hasAttribute('data-chort-state'));
    expect(await frame.evaluate(() => document.querySelector('button')?.hasAttribute('disabled'))).toBe(false);
    // Scrollable interactive boards keep non-zoom wheel inside (even at scrollTop=0), forward pinch-zoom, and forward wheel when wheel='forward' (System cards).
    await frame.evaluate(() => {
      const spacer = document.createElement('div');
      spacer.style.height = '2400px';
      document.body.append(spacer);
    });
    const wheelCount = () => messages().then((ms) => ms.filter((m) => m.type === 'wheel').length);
    const beforeWheel = await wheelCount();
    await frame.evaluate(() => {
      document.body.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }));
    });
    await new Promise((r) => setTimeout(r, 40));
    expect(await wheelCount()).toBe(beforeWheel);
    await frame.evaluate(() => {
      document.body.dispatchEvent(new WheelEvent('wheel', { deltaY: -60, ctrlKey: true, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction((n: number) => Reflect.get(window, 'messages').filter((m: { type: string }) => m.type === 'wheel').length > n, {}, beforeWheel);
    expect((await messages()).filter((m) => m.type === 'wheel').at(-1)).toMatchObject({ type: 'wheel', zoom: true });
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'mode', mode: 'interact', wheel: 'forward' }, location.origin),
    );
    const beforeForward = await wheelCount();
    await frame.evaluate(() => {
      document.body.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, bubbles: true, cancelable: true }));
    });
    await page.waitForFunction((n: number) => Reflect.get(window, 'messages').filter((m: { type: string }) => m.type === 'wheel').length > n, {}, beforeForward);
    expect((await messages()).filter((m) => m.type === 'wheel').at(-1)).toMatchObject({ type: 'wheel', dy: 80, zoom: false });
    // Unconsumed Escape in interact mode relays to parent to unfocus board.
    await frame.evaluate(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string }) => m.type === 'escape'));
  } finally {
    await browser.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
}, 30000);
