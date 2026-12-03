import { createServer } from 'node:net';
import { connect } from 'node:net';
import { createServer as createHttpServer, request as httpRequest } from 'node:http';
import { describe, expect, it } from 'vitest';
import { startSnapshotProxy } from '../src/core/worker/snapshot-proxy.ts';

async function tunnel(proxyUrl: string, target: string) {
  const socket = connect(Number(new URL(proxyUrl).port), '127.0.0.1');
  return new Promise<string>((resolve, reject) => {
    socket.once('error', reject);
    socket.once('data', data => { resolve(data.toString()); socket.destroy(); });
    socket.once('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
  });
}

describe('snapshot proxy CONNECT', () => {
  it('reaches IPv6-only localhost listeners over HTTP and CONNECT', async () => {
    let connections = 0;
    let host = '';
    const destination = createHttpServer((req, res) => { host = req.headers.host ?? ''; res.end('ipv6'); });
    destination.on('connection', () => { connections++; });
    await new Promise<void>(resolve => destination.listen(0, '::1', resolve));
    const port = (destination.address() as { port: number }).port;
    const target = `http://asset.localhost:${port}`;
    const httpProxy = await startSnapshotProxy(target);
    const connectProxy = await startSnapshotProxy(`https://asset.localhost:${port}`);
    try {
      const body = await new Promise<string>((resolve, reject) => {
        const upstream = httpRequest({ host: '127.0.0.1', port: new URL(httpProxy.url).port, path: `${target}/image` }, response => {
          let data = '';
          response.on('data', chunk => { data += chunk; });
          response.on('end', () => resolve(data));
        });
        upstream.on('error', reject);
        upstream.end();
      });
      expect(body).toBe('ipv6');
      expect(host).toBe(`asset.localhost:${port}`);
      expect(await tunnel(connectProxy.url, `asset.localhost:${port}`)).toContain('200 Connection Established');
      expect(connections).toBe(2);
    } finally {
      await httpProxy.close();
      await connectProxy.close();
      destination.closeAllConnections();
      destination.close();
    }
  });

  it('connects to the explicitly allowed localhost origin and refuses other private ports', async () => {
    let reached = 0;
    const destination = createServer(socket => { reached++; socket.on('data', () => socket.end('echo')); });
    await new Promise<void>(resolve => destination.listen(0, '127.0.0.1', resolve));
    const port = (destination.address() as { port: number }).port;
    const proxy = await startSnapshotProxy(`https://localhost:${port}`);
    try {
      expect(await tunnel(proxy.url, `localhost:${port}`)).toContain('200 Connection Established');
      expect(reached).toBe(1);
      expect(await tunnel(proxy.url, `127.0.0.1:${port}`)).toContain('403 Forbidden');
      expect(reached).toBe(1);
    } finally { await proxy.close(); destination.close(); }
  });

  it('keeps concurrent proxies from sharing an upstream HTTP socket', async () => {
    let release = () => {};
    let started = () => {};
    const pending = new Promise<void>(resolve => { started = resolve; });
    const destination = createHttpServer((req, res) => {
      if (req.url === '/slow') { started(); release = () => res.end('second'); }
      else res.end('first');
    });
    await new Promise<void>(resolve => destination.listen(0, '127.0.0.1', resolve));
    const target = `http://localhost:${(destination.address() as { port: number }).port}`;
    const first = await startSnapshotProxy(target);
    const second = await startSnapshotProxy(target);
    let firstClosed = false;
    const get = (proxyUrl: string, path: string) => new Promise<string>((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port: new URL(proxyUrl).port, path: target + path }, res => {
        let body = '';
        res.on('data', chunk => { body += chunk; });
        res.on('end', () => resolve(body));
      });
      req.on('error', reject);
      req.end();
    });
    try {
      expect(await get(first.url, '/')).toBe('first');
      const inFlight = get(second.url, '/slow');
      await pending;
      await first.close();
      firstClosed = true;
      release();
      expect(await inFlight).toBe('second');
    } finally { if (!firstClosed) await first.close(); await second.close(); destination.closeAllConnections(); destination.close(); }
  });
});
