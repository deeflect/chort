import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { SNAPSHOT_LIMIT, digestPage, snapshotPage, withVettedPage } from '../src/core/worker/snapshot.ts';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAwS2OUAAAAABJRU5ErkJggg==', 'base64');
// The fixture pages are served by the test itself; nothing leaves the machine.
const PAGE = `<!doctype html><html><head><title>Fixture shop</title><style>
  body { margin: 0; background: rgb(250, 240, 230); font-family: Georgia; color: rgb(20, 30, 40); }
  .hero { display: flex; gap: 12px; padding: 24px; background-color: rgb(0, 0, 255); }
  h1 { font-size: 40px; } .gone { display: none; } .ghost { visibility: hidden; } .empty { width: 0; height: 0; }
  .bar { position: fixed; top: 0; left: 0; width: 100px; height: 20px; } .tall { height: 1500px; }
</style><script>window.ran = true</script></head><body>
  <header class="hero"><h1>Hello <b>shop</b></h1><img src="/pic.png" width="10" height="10" alt=""><img src="data:image/png;base64,${PNG.toString('base64')}" width="10" height="10" alt="embedded"><svg width="10" height="10"><rect width="10" height="10"/></svg></header>
  <p class="gone">hidden by display</p><p class="ghost">hidden by visibility</p><div class="empty">zero</div>
  <iframe src="about:blank"></iframe><canvas width="10" height="10"></canvas><video width="10" height="10"></video>
  <custom-thing>custom</custom-thing><input value="typed"><div class="bar">bar</div><div class="tall"></div>
</body></html>`;

let server: Server, browser: Awaited<ReturnType<typeof launchBrowser>>, base: string;
beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url === '/pic.png') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PNG); return; }
    if (req.url === '/message') { res.end('Fetched content'); return; }
    if (req.url === '/dynamic') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<title>Dynamic</title><main>Loading</main><script>fetch("/message").then(r => r.text()).then(text => document.querySelector("main").textContent = text)</script>'); return; }
    if (req.url === '/many') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>Many</title>${'<div>x</div>'.repeat(SNAPSHOT_LIMIT + 50)}`); return; }
    if (req.url === '/huge-text') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<p>${'x'.repeat(5_000_100)}</p>`); return; }
    if (req.url === '/huge-svg') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<svg width="10" height="10">${'<rect width="1" height="1"/>'.repeat(SNAPSHOT_LIMIT + 1)}</svg>`); return; }
    if (req.url?.startsWith('/cross-private?port=')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<img src="http://127.0.0.1:${new URL(req.url, base).searchParams.get('port')}/private.png" width="10" height="10">`); return; }
    if (req.url?.startsWith('/cross-ws?port=')) { res.writeHead(200, { 'content-type': 'text/html' }); res.end(`<title>WS</title><main>Safe</main><script>new WebSocket('ws://127.0.0.1:${new URL(req.url, base).searchParams.get('port')}/private')</script>`); return; }
    if (req.url === '/digest') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<!doctype html><html><head><title>Taste Demo</title><style>
        :root { --accent: #2f5bff; --radius: 8px; }
        @keyframes pulse { from { opacity: 0.6; } to { opacity: 1; } }
        @keyframes unusedSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
        body { margin: 0; background: #ffffff; color: #16171a; font-family: Georgia, serif; }
        .cta { display: inline-block; padding: 12px 20px; border-radius: var(--radius); background: var(--accent); color: #ffffff; transition: background-color 120ms ease-out; animation: pulse 1s linear infinite; }
        .cta:hover { background: #1d44d8; }
        .banner { position: fixed; bottom: 0; left: 0; right: 0; height: 80px; background: #eee; }
        .spacer { height: 1400px; }
      </style></head><body>
        <div class="banner" id="cookie-banner">We use cookies for privacy.<button onclick="this.parentElement.remove()">Accept all</button></div>
        <main><h1 style="font-size:48px;line-height:1.1">Plan the work</h1><button class="cta">Get started</button><button id="ok">OK</button></main>
        <div class="spacer"></div><p id="lazy"></p>
        <script>window.addEventListener('scroll', () => { if (scrollY > 200) document.getElementById('lazy').textContent = 'Revealed on scroll'; });</script>
      </body></html>`);
      return;
    }
    if (req.url === '/canvas-heavy') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><body style="margin:0"><canvas width="800" height="600" style="display:block;width:800px;height:600px"></canvas></body></html>');
      return;
    }
    if (req.url === '/slow') return; // never answers
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(PAGE);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  browser = await launchBrowser();
}, 30000);
afterAll(async () => { await browser?.close(); server?.closeAllConnections(); server?.close(); });

describe('page snapshot', () => {
  it('serialises the visible DOM with inline computed styles', async () => {
    const shot = await snapshotPage(browser, `${base}/`, 834);
    expect(shot).toMatchObject({ title: 'Fixture shop', width: 834, warnings: [] });
    expect(shot.height).toBeGreaterThanOrEqual(1500);
    const html = shot.html;
    expect(html).toMatch(/^<div layer-name="Fixture shop" style="width:834px;height:\d+px;overflow:hidden;position:relative;background-color:rgb\(250, 240, 230\)/);
    expect(html).toContain('font-family:Georgia');
    expect(html).toContain('<header style="display:flex;');
    expect(html).toContain('background-color:rgb(0, 0, 255)');
    expect(html).toMatch(/<h1 style="[^"]*font-size:40px/);
    expect(html).toContain('<b');
    expect(html).toContain(`src="${base}/pic.png"`);
    expect(html).toContain(`src="data:image/png;base64,${PNG.toString('base64')}"`);
    expect(html).toMatch(/<svg[^>]*><rect/);
    expect(html).toMatch(/<span[^>]*>custom<\/span>/); // an unknown inline element is an inline run
    expect(html).not.toMatch(/border-\w+-color:rgb\(20, 30, 40\)|min-width:auto/);
    expect(html).toContain('>typed</div>');
    expect(html).toMatch(/position:absolute[^"]*">bar</);
    // Inherited values equal to the parent's are dropped: the body's font is not repeated on every child.
    expect(html.match(/font-family:Georgia/g)).toHaveLength(1);
    for (const gone of ['hidden by', 'zero', '<script', 'window.ran', '<style', '<iframe', '<canvas', '<video', 'position:fixed']) expect(html).not.toContain(gone);
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('allows an explicitly targeted Portless localhost origin', async () => {
    const shot = await snapshotPage(browser, `${base.replace('localhost', 'chort-release2.localhost')}/`, 834);
    expect(shot.html).toContain('src="http://chort-release2.localhost:');
    expect(shot.warnings).toEqual([]);
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('keeps JavaScript-rendered fetch content', async () => {
    const shot = await snapshotPage(browser, `${base}/dynamic`);
    expect(shot.html).toContain('Fetched content');
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('blocks WebSocket connections to another private origin', async () => {
    let reached = 0;
    const privateServer = createServer();
    privateServer.on('upgrade', (_req, socket) => { reached++; socket.destroy(); });
    privateServer.on('connection', () => { reached++; });
    await new Promise<void>(resolve => privateServer.listen(0, '127.0.0.1', resolve));
    try {
      const shot = await snapshotPage(browser, `${base}/cross-ws?port=${(privateServer.address() as { port: number }).port}`);
      expect(shot.html).toContain('Safe');
      expect(shot.warnings).toContain('Snapshot blocked network content');
      expect(reached).toBe(0);
      expect(browser.browserContexts()).toHaveLength(1);
    } finally { privateServer.closeAllConnections(); privateServer.close(); }
  }, 30000);

  it('stops at the element cap with a warning', async () => {
    const shot = await snapshotPage(browser, `${base}/many`);
    expect(shot.html.match(/<div style/g)!.length).toBeLessThanOrEqual(SNAPSHOT_LIMIT);
    expect(shot.warnings[0]).toMatch(/3000 elements/);
  }, 30000);

  it('rejects huge text and SVG trees and closes their browser contexts', async () => {
    await expect(snapshotPage(browser, `${base}/huge-text`)).rejects.toThrow('5 MB');
    await expect(snapshotPage(browser, `${base}/huge-svg`)).rejects.toThrow('SVG');
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('blocks subresources from a different private origin', async () => {
    let reached = false;
    const privateServer = createServer((_req, res) => { reached = true; res.end(PNG); });
    await new Promise<void>(resolve => privateServer.listen(0, '127.0.0.1', resolve));
    try {
      await snapshotPage(browser, `${base}/cross-private?port=${(privateServer.address() as { port: number }).port}`);
      expect(reached).toBe(false);
      expect(browser.browserContexts()).toHaveLength(1);
    } finally { privateServer.closeAllConnections(); privateServer.close(); }
  }, 30000);

  it('refuses other schemes and widths, and closes the context when a load fails', async () => {
    await expect(snapshotPage(browser, 'file:///etc/hosts')).rejects.toThrow(/http or https/);
    await expect(snapshotPage(browser, `${base}/`, 10)).rejects.toThrow(/320 to 3840/);
    await expect(snapshotPage(browser, 'http://127.0.0.1:1/')).rejects.toThrow(/failed to load/);
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('dismisses consent banners, settles lazy scroll content, warns on drawn surfaces, and extracts a measured digest with hover diffs', async () => {
    const shot = await snapshotPage(browser, `${base}/digest`, 1280);
    expect(shot.html).not.toContain('We use cookies');
    expect(shot.html).toContain('Revealed on scroll');
    expect(shot.html).toContain('OK');

    const heavy = await snapshotPage(browser, `${base}/canvas-heavy`, 1280);
    expect(heavy.warnings.some(w => /canvas, video or iframe/.test(w))).toBe(true);

    const digest = await digestPage(browser, `${base}/digest`, 1280);
    expect(digest.title).toBe('Taste Demo');
    expect(digest.consentDismissed).toBe('Accept all');
    expect(digest.rootVars).toEqual(expect.arrayContaining(['--accent: #2f5bff', '--radius: 8px']));
    expect(digest.ink.map(i => i.value)).toContain('#16171a');
    expect(digest.fill.map(f => f.value)).toContain('#2f5bff');
    expect(digest.keyframes.join('\n')).toContain('pulse');
    expect(digest.unusedKeyframes).toContain('unusedSpin');
    const ctaHover = digest.hovers.find(h => h.label === 'Get started');
    expect(ctaHover).toBeDefined();
    expect(ctaHover?.changes.backgroundColor).toEqual(['rgb(47, 91, 255)', 'rgb(29, 68, 216)']);
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);

  it('aborts malformed intercepted http(s) URLs in withVettedPage instead of throwing or leaving requests hanging', async () => {
    let handler: ((req: { url: () => string; continue: () => Promise<void>; abort: () => Promise<void> }) => void) | undefined;
    let aborted = 0;
    const stubBrowser = {
      createBrowserContext: async () => ({
        newPage: async () => ({
          setRequestInterception: async () => undefined,
          on: (event: string, fn: typeof handler) => { if (event === 'request') handler = fn; },
          setViewport: async () => undefined,
          emulateMediaFeatures: async () => undefined,
          goto: async () => {
            handler?.({
              url: () => 'http://[::malformed',
              continue: async () => { throw Error('must not continue'); },
              abort: async () => { aborted++; },
            });
          },
          waitForNetworkIdle: async () => undefined,
        }),
        close: async () => undefined,
      }),
    } as unknown as Parameters<typeof withVettedPage>[0];

    const out = await withVettedPage(stubBrowser, `${base}/`, 1280, 900, async () => 'ok');
    expect(out).toBe('ok');
    expect(aborted).toBe(1);
  });
});
