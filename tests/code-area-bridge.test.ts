import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, it } from 'vitest';
import { boardBridge } from '../src/core/code/bridge.ts';
import { mountFrame } from '../src/core/code/frame.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';

type Message = { type: string; phase?: string; source?: string; instanceHint?: number; rect?: Record<string, number>; area?: Record<string, unknown> };

it('frames an area only after a deliberate comment drag, keeps plain clicks precise and re-anchors adjusted frames through the isolated relay', async () => {
  const board =
    '<style>body{margin:0}main{width:600px;height:400px;padding:20px;box-sizing:border-box}.row{display:flex;gap:20px;padding:10px}.cell{width:80px;height:80px;background:#ccc}</style>' +
    '<body><main data-chort-src="Test.tsx:1:1"><div class="row" data-chort-src="Test.tsx:2:1">' +
    '<div class="cell" data-chort-src="Test.tsx:3:1"></div><div class="cell" data-chort-src="Test.tsx:3:1"></div><div class="cell" data-chort-src="Test.tsx:3:1"></div>' +
    '</div></main>';
  const server = createServer((req, res) => {
    const base = 'http://' + req.headers.host;
    res.setHeader('content-type', 'text/html');
    if (req.url?.startsWith('/code-frame?')) res.end('<body style="margin:0"><script>(' + mountFrame.toString() + ')()</script>');
    else if (req.url?.startsWith('/__board/test')) res.end(board + '<script>(' + boardBridge.toString() + ')(' + JSON.stringify(base) + ',"board")</script>');
    else res.end('<body style="margin:0"><script>window.messages=[];addEventListener("message",e=>messages.push(e.data))</script><iframe style="border:0;width:640px;height:480px" src="/code-frame?file=Test.chort-code&mountId=board&url=' +
      encodeURIComponent(base + '/__board/test') + '"></iframe>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser();
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    const page = await browser.newPage();
    await page.goto(base);
    await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string }) => m.type === 'outline'));
    const frame = await page.waitForFrame((f) => f.url().startsWith(base + '/__board/test'));
    const post = (m: object) => page.evaluate((m) => document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', ...m }, location.origin), m);
    const messages = () => page.evaluate(() => Reflect.get(window, 'messages') as Message[]);
    const clear = () => page.evaluate(() => { Reflect.set(window, 'messages', []); });
    const settle = () => new Promise((r) => setTimeout(r, 120));
    const drag = async (from: [number, number], to: [number, number], cancel = false) => {
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(from[0] + (to[0] - from[0]) / 2, from[1] + (to[1] - from[1]) / 2);
      await page.mouse.move(...to);
      if (cancel) await frame.evaluate(() => dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      await page.mouse.up();
      await settle();
    };

    // Select tool: a drag is not a comment frame, and the click still picks.
    await post({ type: 'mode', mode: 'design', cursor: 'default', drag: 8 });
    await clear();
    await drag([60, 60], [300, 140]);
    expect((await messages()).some((m) => m.type === 'area')).toBe(false);

    await post({ type: 'mode', mode: 'design', cursor: 'crosshair', drag: 8 });
    // A press that wobbles under the screen threshold is still a precise source click.
    await clear();
    await drag([135, 65], [139, 68]);
    expect((await messages()).filter((m) => m.type === 'area' || m.type === 'selection').map((m) => [m.type, m.source, m.instanceHint])).toEqual([['selection', 'Test.tsx:3:1', 1]]);

    // A deliberate drag frames the three cells: live rects, then one end anchored to the row holding the frame, and no click pick.
    await clear();
    await drag([25, 25], [335, 115]);
    const framed = (await messages()).filter((m) => m.type === 'area' || m.type === 'selection');
    expect(framed.slice(0, -1).every((m) => m.phase === 'move')).toBe(true);
    expect(framed.at(-1)).toMatchObject({
      type: 'area', phase: 'end', source: 'Test.tsx:2:1', instanceHint: 0, offset: { x: 315, y: 5 },
      area: { x: 5, y: 5, width: 310, height: 90, page: { x: 25, y: 25 },
        inside: [{ source: 'Test.tsx:3:1', instanceHint: 0 }, { source: 'Test.tsx:3:1', instanceHint: 1 }, { source: 'Test.tsx:3:1', instanceHint: 2 }] },
    });

    // A frame no smaller element holds anchors to the page root, and scroll is recorded in document coordinates.
    await frame.evaluate(() => { document.body.style.height = '2000px'; scrollTo(0, 50); });
    await clear();
    await drag([10, 10], [500, 300]);
    expect((await messages()).filter((m) => m.phase === 'end')).toMatchObject([{ source: 'Test.tsx:1:1', area: { page: { x: 10, y: 60 }, inside: [] } }]);
    await frame.evaluate(() => scrollTo(0, 0));

    // Escape mid-drag cancels without a pick.
    await clear();
    await drag([35, 35], [345, 125], true);
    expect((await messages()).filter((m) => m.type === 'area' && m.phase !== 'move').map((m) => m.phase)).toEqual(['cancel']);
    expect((await messages()).some((m) => m.type === 'selection')).toBe(false);

    // Adjusting the bounds from the editor re-resolves the anchor; malformed requests are dropped by the relay.
    await clear();
    await post({ type: 'area', rect: { x: 132, y: 32, width: 70, height: 70 } });
    await post({ type: 'area', rect: { x: 'nope' } });
    await settle();
    expect((await messages()).filter((m) => m.type === 'area')).toMatchObject([{ phase: 'end', source: 'Test.tsx:3:1', instanceHint: 1, area: { x: 2, y: 2, width: 70, height: 70, inside: [] } }]);

    // Interact mode leaves pointer gestures to the page.
    await post({ type: 'mode', mode: 'interact', cursor: 'crosshair' });
    await clear();
    await drag([35, 35], [345, 125]);
    expect((await messages()).some((m) => m.type === 'area' || m.type === 'selection')).toBe(false);
  } finally {
    await browser.close();
    server.close();
  }
}, 30_000);
