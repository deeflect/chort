import { createServer, type Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createVite, type ViteDevServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import type { Doc } from '../src/shared/types.ts';

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const pngSize = (bytes: Uint8Array) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
};

let vite: ViteDevServer;
let browser: Awaited<ReturnType<typeof launchBrowser>>;
let httpServer: Server;
let baseUrl: string;
let testOrigin: string;

beforeAll(async () => {
  vite = await createVite({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`;
  httpServer = createServer((req, res) => {
    if (req.url === '/tall') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html><body style="margin:0;background:#112233"><div style="height:1200px">Tall</div></body></html>');
      return;
    }
    if (req.url?.startsWith('/cross-private?port=')) {
      const port = new URL(req.url, 'http://localhost').searchParams.get('port');
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end(`<img src="http://127.0.0.1:${port}/secret.png" width="10" height="10">`);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<!doctype html><html><body style="margin:0;background:#224466"><main style="padding:24px;color:#fff;font-family:Arial">Live</main></body></html>');
  });
  await new Promise<void>(resolve => httpServer.listen(0, '127.0.0.1', resolve));
  testOrigin = `http://localhost:${(httpServer.address() as { port: number }).port}`;
  browser = await launchBrowser();
}, 30000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  httpServer?.closeAllConnections();
  httpServer?.close();
});

const baseDoc = (): Doc => ({
  schema: 2,
  nextId: 20,
  pages: { p: { id: 'p', name: 'Page', order: 'a', background: '#fff' } },
  dividers: {},
  tokens: {},
  tokenMeta: {},
  comments: {},
  nodes: {
    board: { id: 'board', type: 'frame', name: 'Hero', parent: 'p', order: 'a', styles: [['box-sizing', 'border-box'], ['width', '1440px'], ['height', '400px'], ['background', '#ffffff'], ['display', 'flex'], ['padding', '16px']] },
    card: { id: 'card', type: 'frame', name: 'Card', parent: 'board', order: 'a', styles: [['width', '600px'], ['height', '100px'], ['flex-shrink', '0'], ['background', '#111111']] },
    btnMain: {
      id: 'btnMain',
      type: 'frame',
      name: 'Button',
      parent: 'p',
      order: 'b',
      component: true,
      styles: [['left', '0px'], ['top', '500px'], ['width', '120px'], ['height', '40px'], ['background', '#224488']],
      states: { hover: [['background', '#ff3366'], ['width', '160px']] },
    },
    btnInst: {
      id: 'btnInst',
      type: 'frame',
      name: 'Button Instance',
      parent: 'p',
      order: 'c',
      source: 'btnMain',
      styles: [['left', '0px'], ['top', '600px'], ['width', '120px'], ['height', '40px'], ['background', '#224488']],
      states: { hover: [['background', '#ff3366'], ['width', '160px']] },
    },
  },
}) as unknown as Doc;

describe('wave 4B worker capabilities', () => {
  it('runs responsive multi-width check and restores original board width', async () => {
    const workers = createWorkerManager({ baseUrl, launch: (async () => browser) as never });
    const stage = workers.open('responsive.chort', baseDoc());
    try {
      const before = await stage.rect('board');
      expect(before?.width).toBe(1440);

      const report = await stage.check('board', undefined, [375, 1440]);
      const narrowOverflow = report.issues.filter(issue => issue.rule === 'overflow' && issue.width === 375);
      const wideOverflow = report.issues.filter(issue => issue.rule === 'overflow' && issue.width === 1440);
      expect(narrowOverflow.length).toBeGreaterThan(0);
      expect(narrowOverflow.every(issue => issue.message.startsWith('[375px] '))).toBe(true);
      expect(wideOverflow).toEqual([]);

      const after = await stage.rect('board');
      expect(after?.width).toBe(1440);
    } finally { await stage.close(); }
  }, 30000);

  it('captures component main and instance in previewed state and restores default state', async () => {
    const workers = createWorkerManager({ baseUrl, launch: (async () => browser) as never });
    const stage = workers.open('states.chort', baseDoc());
    try {
      for (const id of ['btnMain', 'btnInst']) {
        const defaultShot = await stage.capture(id, 'png', 1);
        const hoverShot = await stage.capture(id, 'png', 1, { state: 'hover' });
        const afterShot = await stage.capture(id, 'png', 1);

        expect(pngSize(defaultShot.bytes)).toEqual({ width: 120, height: 40 });
        expect(pngSize(hoverShot.bytes)).toEqual({ width: 160, height: 40 });
        expect(Buffer.compare(defaultShot.bytes, hoverShot.bytes)).not.toBe(0);
        expect(pngSize(afterShot.bytes)).toEqual({ width: 120, height: 40 });
        expect(Buffer.compare(defaultShot.bytes, afterShot.bytes)).toBe(0);
        expect((await stage.rect(id))?.width).toBe(120);
      }
    } finally { await stage.close(); }
  }, 30000);

  it('captures a historical Doc via captureDoc without disturbing the live worker page', async () => {
    const workers = createWorkerManager({ baseUrl, launch: (async () => browser) as never });
    const liveDoc = baseDoc();
    const stage = workers.open('history.chort', liveDoc);
    try {
      const liveBefore = await stage.capture('board', 'png', 1);
      const pagesBefore = (await browser.pages()).length;

      const historical = structuredClone(liveDoc);
      historical.nodes.board.styles = [['width', '500px'], ['height', '250px'], ['background', '#cc2244']];
      delete historical.nodes.card;

      const histShot = await workers.captureDoc('history.chort', historical, 'board', 1);
      expect(histShot.mime).toBe('image/png');
      expect([...histShot.bytes.slice(0, 8)]).toEqual(PNG_SIG);
      expect(histShot.width).toBe(500);
      expect(histShot.height).toBe(250);
      expect(pngSize(histShot.bytes)).toEqual({ width: 500, height: 250 });

      // Live worker page is untouched and scratch page was closed.
      expect((await browser.pages()).length).toBe(pagesBefore);
      expect((await stage.rect('board'))?.width).toBe(1440);
      const liveAfter = await stage.capture('board', 'png', 1);
      expect(Buffer.compare(liveBefore.bytes, liveAfter.bytes)).toBe(0);
    } finally { await stage.close(); }
  }, 30000);

  it('captures a vetted local URL and rejects private or forged URLs', async () => {
    const workers = createWorkerManager({ baseUrl, launch: (async () => browser) as never });

    const clipped = await workers.captureUrl(`${testOrigin}/tall`, 800, 300);
    expect(clipped.mime).toBe('image/png');
    expect([...clipped.bytes.slice(0, 8)]).toEqual(PNG_SIG);
    expect(clipped.width).toBe(800);
    expect(clipped.height).toBe(300);
    expect(pngSize(clipped.bytes)).toEqual({ width: 800, height: 300 });

    const full = await workers.captureUrl(`${testOrigin}/tall`, 800);
    expect(full.mime).toBe('image/png');
    expect(full.width).toBe(800);
    expect(full.height).toBeGreaterThanOrEqual(1200);

    await expect(workers.captureUrl('file:///etc/hosts', 800)).rejects.toThrow(/http or https/);
    await expect(workers.captureUrl('http://10.0.0.1/', 800)).rejects.toThrow(/Private network/);
    await expect(workers.captureUrl('http://192.168.1.1/', 800)).rejects.toThrow(/Private network/);
    await expect(workers.captureUrl('http://169.254.169.254/latest/meta-data/', 800)).rejects.toThrow(/Private network/);
    await expect(workers.captureUrl(`http://user:pass@${new URL(testOrigin).host}/`, 800)).rejects.toThrow(/credentials/i);
    await expect(workers.captureUrl(`${testOrigin}/`, 100)).rejects.toThrow(/320 to 3840/);

    let reached = false;
    const privateServer = createServer((_req, res) => { reached = true; res.end(); });
    await new Promise<void>(resolve => privateServer.listen(0, '127.0.0.1', resolve));
    try {
      await workers.captureUrl(`${testOrigin}/cross-private?port=${(privateServer.address() as { port: number }).port}`, 640, 200);
      expect(reached).toBe(false);
    } finally {
      privateServer.closeAllConnections();
      privateServer.close();
    }
    expect(browser.browserContexts()).toHaveLength(1);
  }, 30000);
});
