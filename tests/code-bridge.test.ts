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
        '<style>:root{--ink:#123456}body{color:var(--ink)}p:last-child{color:#123456}</style><script>document.documentElement.dataset.chortReady="true"</script><body><main data-chort-src="Test.tsx:1:1"><p data-chort-literal="' +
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
    // Isolate from macOS CI runners that enable OS-level Reduce Motion by default.
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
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
    // Selection exposes literal editability & hash; Design mode suppresses hover/pointerenter and animations while Interact enables them.
    expect((await messages()).find((m) => m.type === 'selection')).toMatchObject({ editable: true, hash });
    expect(await frame.evaluate(() => document.documentElement.dataset.chortMode)).toBe('design');
    expect(await frame.evaluate(() => ({
      rm: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
      dur: getComputedStyle(document.querySelector('p')!).transitionDuration,
    }))).toEqual({ rm: true, dur: '0s' });
    await frame.evaluate(() => {
      document.querySelector('p')!.dispatchEvent(new PointerEvent('pointerenter', { bubbles: true }));
    });
    expect(await frame.evaluate(() => Reflect.get(window, 'enters'))).toBe(0);
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'mode', mode: 'interact' }, location.origin),
    );
    await frame.waitForFunction(() => document.documentElement.dataset.chortMode === 'interact');
    expect(await frame.evaluate(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(false);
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
    // Interact mode blocks external/cross-document links, forms, and window.open while keeping SPA click handlers and #hash jumps working.
    let popups = 0;
    browser.on('targetcreated', (t) => { if (t.type() === 'page') popups++; });
    const startUrl = frame.url();
    const linkResult = await frame.evaluate(() => {
      const box = document.createElement('div');
      box.innerHTML =
        '<a id="ext" href="https://example.com">Ext</a>' +
        '<a id="blank" href="https://example.com" target="_blank">Blank</a>' +
        '<a id="stop" href="https://example.com">Stop</a>' +
        '<a id="route" href="/other">Other</a>' +
        '<a id="spa" href="/pricing">SPA</a>' +
        '<a id="hash" href="#sec">Hash</a>' +
        '<form id="frm" action="https://example.com"><button id="sub" type="submit">Go</button></form>' +
        '<section id="sec">Sec</section>';
      document.body.append(box);
      let stopRan = false;
      let spaSawNotPrevented = false;
      document.getElementById('stop')!.addEventListener('click', (e) => { stopRan = true; e.stopPropagation(); });
      document.getElementById('spa')!.addEventListener('click', (e) => { spaSawNotPrevented = !e.defaultPrevented; e.preventDefault(); });
      const opened = window.open('https://example.com');
      return {
        extPrevented: !document.getElementById('ext')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
        blankPrevented: !document.getElementById('blank')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
        stopPrevented: !document.getElementById('stop')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
        routePrevented: !document.getElementById('route')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })),
        spaRan: (document.getElementById('spa')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), spaSawNotPrevented),
        formPrevented: !document.getElementById('frm')!.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })),
        stopRan,
        opened,
      };
    });
    expect(linkResult).toEqual({
      extPrevented: true,
      blankPrevented: true,
      stopPrevented: true,
      routePrevented: true,
      spaRan: true,
      formPrevented: true,
      stopRan: true,
      opened: null,
    });
    await frame.click('#ext');
    await frame.click('#blank');
    await frame.click('#route');
    await frame.click('#sub');
    await new Promise((r) => setTimeout(r, 80));
    expect(frame.url()).toBe(startUrl);
    await frame.click('#hash');
    expect(frame.url()).toBe(startUrl + '#sec');
    expect(popups).toBe(0);

    // <dialog><form method="dialog"> and submitter formmethod="dialog" are not prevented (and close dialogs natively when forms are allowed).
    const dialogDispatch = await frame.evaluate(() => {
      const wrap = document.createElement('div');
      wrap.innerHTML =
        '<dialog id="dlg1" open><form id="f1" method="dialog"><button id="b1" type="submit" value="saved">OK</button><button id="bPost" type="submit" formmethod="post">Post</button></form></dialog>' +
        '<dialog id="dlg2" open><form id="f2" action="https://example.com"><button id="b2" type="submit" formmethod="dialog" value="dismissed">Cancel</button></form></dialog>';
      document.body.append(wrap);
      const f1 = document.getElementById('f1') as HTMLFormElement;
      const f2 = document.getElementById('f2') as HTMLFormElement;
      const b1 = document.getElementById('b1') as HTMLButtonElement;
      const bPost = document.getElementById('bPost') as HTMLButtonElement;
      const b2 = document.getElementById('b2') as HTMLButtonElement;
      return {
        dialogAllowed: f1.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: b1 })),
        overrideDialogAllowed: f2.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: b2 })),
        overridePostPrevented: !f1.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true, submitter: bPost })),
      };
    });
    expect(dialogDispatch).toEqual({ dialogAllowed: true, overrideDialogAllowed: true, overridePostPrevented: true });

    await page.evaluate(async (u: string) => {
      const direct = document.createElement('iframe');
      direct.id = 'direct';
      direct.src = u;
      const loaded = new Promise<void>((r) => { direct.onload = () => r(); });
      document.body.append(direct);
      await loaded;
      direct.contentWindow!.postMessage({ mountId: 'board', type: 'mode', mode: 'interact' }, location.origin);
    }, base + '/__board/test?direct=1');
    const directFrame = page.frames().find((f) => f.url() === base + '/__board/test?direct=1')!;
    await directFrame.waitForFunction(() => document.documentElement.dataset.chortMode === 'interact', { polling: 10 });
    await directFrame.evaluate(() => {
      const wrap = document.createElement('div');
      wrap.innerHTML =
        '<dialog id="dlg1" open style="position:static"><form method="dialog"><button id="dlg1Close" type="submit" value="saved">OK</button></form></dialog>' +
        '<dialog id="dlg2" open style="position:static"><form action="https://example.com"><button id="dlg2Close" type="submit" formmethod="dialog" value="dismissed">Cancel</button></form></dialog>';
      document.body.append(wrap);
      (document.getElementById('dlg1Close') as HTMLButtonElement).click();
      (document.getElementById('dlg2Close') as HTMLButtonElement).click();
    });
    expect(await directFrame.evaluate(() => ({
      open1: (document.getElementById('dlg1') as HTMLDialogElement).open,
      val1: (document.getElementById('dlg1') as HTMLDialogElement).returnValue,
      open2: (document.getElementById('dlg2') as HTMLDialogElement).open,
      val2: (document.getElementById('dlg2') as HTMLDialogElement).returnValue,
    }))).toEqual({ open1: false, val1: 'saved', open2: false, val2: 'dismissed' });
    expect(directFrame.url()).toBe(base + '/__board/test?direct=1');

    // matchMedia proxies both prefers-reduced-motion: reduce and no-preference with accurate per-query events.
    const initialRm = await frame.evaluate(() => {
      const reduce = window.matchMedia('(prefers-reduced-motion: reduce)');
      const noPref = window.matchMedia('(prefers-reduced-motion: no-preference)');
      const log: { q: string; matches: boolean; media: string }[] = [];
      const onReduce = (e: MediaQueryListEvent) => log.push({ q: 'reduce', matches: e.matches, media: e.media });
      const onNoPref = (e: MediaQueryListEvent) => log.push({ q: 'no-preference', matches: e.matches, media: e.media });
      reduce.addEventListener('change', onReduce);
      noPref.addEventListener('change', onNoPref);
      Object.assign(window, { __rmTest: { reduce, noPref, log, detach: () => noPref.removeEventListener('change', onNoPref) } });
      return { reduce: reduce.matches, noPref: noPref.matches };
    });
    expect(initialRm).toEqual({ reduce: false, noPref: true });

    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'reducedMotion', value: true }, location.origin),
    );
    await frame.waitForFunction(() => (Reflect.get(window, '__rmTest') as { reduce: MediaQueryList }).reduce.matches === true, { polling: 10 });
    expect(await frame.evaluate(() => {
      const t = Reflect.get(window, '__rmTest') as { reduce: MediaQueryList; noPref: MediaQueryList; log: unknown[] };
      return { reduce: t.reduce.matches, noPref: t.noPref.matches, log: [...t.log] };
    })).toEqual({
      reduce: true,
      noPref: false,
      log: [
        { q: 'reduce', matches: true, media: '(prefers-reduced-motion: reduce)' },
        { q: 'no-preference', matches: false, media: '(prefers-reduced-motion: no-preference)' },
      ],
    });

    await frame.evaluate(() => (Reflect.get(window, '__rmTest') as { detach: () => void }).detach());
    await page.evaluate(() =>
      document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', type: 'reducedMotion', value: false }, location.origin),
    );
    await frame.waitForFunction(() => (Reflect.get(window, '__rmTest') as { reduce: MediaQueryList }).reduce.matches === false, { polling: 10 });
    expect(await frame.evaluate(() => {
      const t = Reflect.get(window, '__rmTest') as { reduce: MediaQueryList; noPref: MediaQueryList; log: unknown[] };
      return { reduce: t.reduce.matches, noPref: t.noPref.matches, log: [...t.log] };
    })).toEqual({
      reduce: false,
      noPref: true,
      log: [
        { q: 'reduce', matches: true, media: '(prefers-reduced-motion: reduce)' },
        { q: 'no-preference', matches: false, media: '(prefers-reduced-motion: no-preference)' },
        { q: 'reduce', matches: false, media: '(prefers-reduced-motion: reduce)' },
      ],
    });

    // Re-sending mode:'design' during replay preserves data-chort-playing, and steps click works in design mode without jumping selection.
    await page.evaluate(() => {
      const w = document.querySelector('iframe')!.contentWindow!;
      w.postMessage({ mountId: 'board', type: 'mode', mode: 'design' }, location.origin);
    });
    await frame.waitForFunction(() => document.documentElement.dataset.chortMode === 'design', { polling: 10 });
    await page.evaluate(() => {
      const w = document.querySelector('iframe')!.contentWindow!;
      w.postMessage({ mountId: 'board', type: 'replay' }, location.origin);
      w.postMessage({ mountId: 'board', type: 'mode', mode: 'design' }, location.origin);
    });
    await frame.waitForFunction(() => document.documentElement.dataset.chortPlaying === 'true', { polling: 10 });
    expect(await frame.evaluate(() => document.documentElement.dataset.chortPlaying)).toBe('true');

    await frame.evaluate(() => {
      const btn = document.createElement('button');
      btn.id = 'step-btn';
      btn.setAttribute('data-chort-src', 'components/Nav.tsx:4:2');
      btn.addEventListener('click', () => { btn.dataset.clicked = 'yes'; });
      document.body.append(btn);
    });
    await page.evaluate(() => {
      const w = document.querySelector('iframe')!.contentWindow!;
      w.postMessage({ mountId: 'board', type: 'steps', steps: [{ click: '#step-btn' }] }, location.origin);
    });
    await frame.waitForFunction(() => document.getElementById('step-btn')?.dataset.clicked === 'yes', { polling: 10 });
    expect(await frame.evaluate(() => document.getElementById('step-btn')?.dataset.clicked)).toBe('yes');
  } finally {
    await browser.close();
    await new Promise<void>((r) => server.close(() => r()));
  }
}, 30000);

it('stays quiet on an idle selection, reports a page that never rests, holds h-screen elements and lands a state sent before the first render', async () => {
  const pages: Record<string, string> = {
    '/__board/token': '<style>:root{--ink:#123456}body{color:var(--ink)}</style><body><p data-chort-src="T.tsx:1:1">Text</p>',
    '/__element/tall': '<style>html,body{margin:0}#root{min-height:100vh;display:grid;padding:20px;box-sizing:border-box}</style><body><div id="root"></div>',
  };
  const server = createServer((req, res) => {
    const base = 'http://' + req.headers.host, url = new URL(req.url!, base), path = url.pathname;
    res.setHeader('content-type', 'text/html');
    if (path === '/code-frame') res.end('<body style="margin:0"><script>(' + mountFrame.toString() + ')()</script>');
    else if (pages[path]) res.end(pages[path] + '<script>document.documentElement.dataset.chortReady="true";(' + boardBridge.toString() + ')(' + JSON.stringify(base) + ',' + JSON.stringify(url.searchParams.get('mountId') || 'board') + ')</script>');
    else res.end('<body><script>window.messages=[];addEventListener("message",e=>messages.push(e.data))</script><iframe style="border:0;width:400px;height:200px" src="/code-frame?file=T.chort-code&mountId=board&url=' +
      encodeURIComponent(base + '/' + path.slice(1).replace('-', '/')) + '"></iframe>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const browser = await launchBrowser();
  type Sent = { type: string; scrollHeight?: number; frame?: number };
  const open = async (kind: string) => {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port, page = await browser.newPage();
    await page.goto(base + '/__' + kind);
    await page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string }) => m.type === 'outline'));
    const frame = await page.waitForFrame((f) => f.url().startsWith(base + '/__' + kind.replace('-', '/')));
    return { page, frame, count: (type: string) => page.evaluate((t) => Reflect.get(window, 'messages').filter((m: { type: string }) => m.type === t).length, type),
      messages: () => page.evaluate(() => Reflect.get(window, 'messages') as Sent[]),
      post: (m: object) => page.evaluate((m) => document.querySelector('iframe')!.contentWindow!.postMessage({ mountId: 'board', ...m }, location.origin), m) };
  };
  const rest = (ms: number) => new Promise((r) => setTimeout(r, ms));
  try {
    const board = await open('board-token');
    await board.post({ type: 'anchors', nodes: [{ source: 'T.tsx:1:1', instanceHint: 0 }] });
    await board.post({ type: 'select', source: 'T.tsx:1:1', instanceHint: 0 });
    await rest(300);
    const before = [await board.count('inspect'), await board.count('positions')];
    await rest(600);
    expect([await board.count('inspect'), await board.count('positions')]).toEqual(before); // the token probe no longer triggers the next inspect
    // Class changes every 30 ms never leave 80 quiet ms; the outline still arrives.
    await board.frame.evaluate(() => {
      let n = 0;
      setInterval(() => { document.body.className = 'n' + n++; }, 30);
      document.body.insertAdjacentHTML('beforeend', '<b data-chort-src="T.tsx:2:1">New</b>');
    });
    await board.page.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string; nodes?: unknown[] }) => m.type === 'outline' && m.nodes?.length === 2), { timeout: 3000 });

    const element = await open('element-tall');
    await element.post({ type: 'state', state: 'hover', scope: 'stage' });
    await rest(50);
    await element.frame.evaluate(() => { document.getElementById('root')!.innerHTML = '<button data-chort-src="E.tsx:1:1" style="height:100vh">Go</button>'; });
    await element.frame.waitForFunction(() => document.querySelector('button')?.getAttribute('data-chort-state') === 'hover');
    // The host gives the frame every height it reports, as the card does.
    for (let i = 0; i < 6; i++) {
      await rest(150);
      const last = (await element.messages()).filter((m) => m.type === 'metrics').at(-1)!;
      await element.page.evaluate((h) => { document.querySelector('iframe')!.style.height = h + 'px'; }, last.scrollHeight!);
    }
    expect((await element.messages()).filter((m) => m.type === 'metrics').at(-1)).toMatchObject({ scrollHeight: 240, frame: 240 });

    // A specimen requested before a React board mounts into #root waits for the instance instead of showing "No rendered instance".
    const asyncPage = await browser.newPage();
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    await asyncPage.goto(base + '/__board-token');
    await asyncPage.evaluate((src: string) => {
      const f = document.createElement('iframe');
      f.id = 'spec';
      f.src = src;
      document.body.append(f);
    }, '/code-frame?file=T.chort-code&mountId=spec&url=' + encodeURIComponent(base + '/__element/tall') + '&specimen=' + encodeURIComponent('E.tsx:1:1') + '&instance=0');
    const asyncFrame = await asyncPage.waitForFrame((f) => f.url().startsWith(base + '/__element/tall'));
    await rest(100);
    await asyncFrame.evaluate(() => { document.getElementById('root')!.innerHTML = '<button data-chort-src="E.tsx:1:1">Async button</button>'; });
    await asyncFrame.waitForSelector('[data-chort-specimen]');
    await asyncPage.waitForFunction(() => Reflect.get(window, 'messages').some((m: { type: string; mountId?: string }) => m.mountId === 'spec' && m.type === 'inspect'));
    expect(await asyncFrame.$eval('[data-chort-specimen]', (el) => el.textContent)).toBe('Async button');
  } finally {
    await browser.close();
    await new Promise((r) => server.close(r));
  }
}, 30_000);
