import { expect, test } from 'vitest';
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { Frame } from 'puppeteer-core';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { startSnapshotProxy } from '../src/core/worker/snapshot-proxy.ts';

test('proxied browser blocks WebRTC UDP while page and iframe scripts and fetch work', async () => {
  const udp = createSocket('udp4');
  let stunPackets = 0;
  udp.on('message', bytes => { if (bytes.length >= 20 && bytes.readUInt32BE(4) === 0x2112a442) stunPackets++; });
  udp.bind(0, '127.0.0.1');
  await once(udp, 'listening');
  const http = createServer((req, res) => {
    res.setHeader('content-type', req.url === '/data' ? 'text/plain' : 'text/html');
    res.end(req.url === '/data' ? 'fetch-ok' : req.url === '/frame' ? '<title>frame</title>' : '<iframe src="/frame"></iframe>');
  });
  http.listen(0, '127.0.0.1');
  await once(http, 'listening');
  const origin = `http://127.0.0.1:${(http.address() as { port: number }).port}`;
  const proxy = await startSnapshotProxy(origin);
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  try {
    browser = await launchBrowser();
    const context = await browser.createBrowserContext({ proxyServer: proxy.url, proxyBypassList: ['<-loopback>'] });
    try {
      const page = await context.newPage();
      await page.goto(origin, { waitUntil: 'load' });
      const run = (frame: Frame) => frame.evaluate(async port => {
        const value = 2 + 3;
        const fetched = await fetch('/data').then(response => response.text());
        const peer = new RTCPeerConnection({ iceServers: [{ urls: `stun:127.0.0.1:${port}` }] });
        peer.createDataChannel('probe');
        await peer.setLocalDescription(await peer.createOffer());
        await new Promise(resolve => setTimeout(resolve, 1500));
        peer.close();
        return { value, fetched };
      }, (udp.address() as { port: number }).port);
      expect(await run(page.mainFrame())).toEqual({ value: 5, fetched: 'fetch-ok' });
      const iframe = page.frames().find(frame => frame !== page.mainFrame());
      expect(iframe).toBeDefined();
      expect(await run(iframe!)).toEqual({ value: 5, fetched: 'fetch-ok' });
      expect(stunPackets).toBe(0);
    } finally { await context.close(); }
  } finally {
    await browser?.close();
    await proxy.close();
    udp.close();
    await new Promise<void>(resolve => http.close(() => resolve()));
  }
}, 15000);
