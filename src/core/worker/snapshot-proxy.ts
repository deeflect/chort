import { createServer, request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { assertPublicUrl, pinnedLookup } from '../network.ts';

export async function startSnapshotProxy(allowedLocalOrigin?: string, onBlockedRequest?: () => void) {
  const sockets = new Set<Socket>();
  let closed = false;
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '');
      if (url.protocol !== 'http:') throw Error('Unsupported proxy request');
      const addresses = await assertPublicUrl(url, allowedLocalOrigin);
      if (closed) return;
      const headers: typeof req.headers = { ...req.headers, host: url.host };
      delete headers['proxy-connection'];
      const upstream = httpRequest(url, { agent: false, ...{ autoSelectFamily: true }, lookup: pinnedLookup(addresses),
        method: req.method, headers }, response => {
        res.writeHead(response.statusCode ?? 502, response.headers);
        response.pipe(res);
      });
      upstream.on('socket', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
      upstream.on('error', () => { if (!res.headersSent) res.writeHead(502); res.end(); });
      req.pipe(upstream);
    } catch { onBlockedRequest?.(); res.writeHead(403); res.end(); }
  });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  server.on('connect', async (req, client, head) => {
    try {
      if (!req.url || !/^\[[^\]]+\]:\d+$|^[^:/?#]+:\d+$/.test(req.url)) throw Error('Invalid CONNECT target');
      const url = new URL(`https://${req.url}`);
      const addresses = await assertPublicUrl(url, allowedLocalOrigin);
      if (closed) return;
      const upstream = connect({ host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 443),
        autoSelectFamily: true, lookup: pinnedLookup(addresses) });
      sockets.add(upstream);
      upstream.once('close', () => sockets.delete(upstream));
      upstream.once('connect', () => {
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream).pipe(client);
      });
      upstream.once('error', () => client.destroy());
      client.once('error', () => upstream.destroy());
      client.once('close', () => upstream.destroy());
    } catch { onBlockedRequest?.(); client.end('HTTP/1.1 403 Forbidden\r\n\r\n'); }
  });
  // Chromium typically tunnels WebSockets with CONNECT; also refuse direct HTTP Upgrade requests.
  server.on('upgrade', (_req, socket) => { onBlockedRequest?.(); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); });
  await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return {
    url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
    close: async () => { closed = true; for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())); },
  };
}
