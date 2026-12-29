import { plainError } from '../shared/plain-error.ts';
import { mountFrame, frameTarget } from './code/frame.ts';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ViteDevServer } from 'vite';
import { createReadStream } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { appRoot } from './root.ts';
import { MAX_MESSAGE_BYTES } from '../shared/config.ts';
import { TELEMETRY_MAX_BODY } from '../shared/telemetry.ts';
import { assetLimit, isSupportedMediaMime, matchesMediaHeader } from './assets.ts';
import { MCP_PATHS } from './agents.ts';
import { errorText } from './tools/contract.ts';

type Api = (method: string, args: unknown, signal?: AbortSignal) => Promise<{ body: unknown; mime?: string }>;
type Bytes = { bytes: Uint8Array; mime: string };
type AssetResult = Bytes | { path: string; mime: string; size?: number };
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
const UPLOAD_CAPACITY = 4;
const MAX_QUEUED_UPLOADS = 32;
const MAX_HEADER_PROBE_BYTES = 65_536;
const PREALLOC_THRESHOLD_BYTES = 1024 * 1024;

function endJsonError(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse, status: number, message: string): void {
  const drop = () => { if (!req.destroyed) req.destroy(); };
  const scheduleDrop = () => { setImmediate(drop); };
  if (res.headersSent || res.writableEnded || res.destroyed) {
    if (!res.destroyed) res.destroy();
    drop();
    return;
  }
  res.once('finish', scheduleDrop);
  res.once('close', drop);
  res.once('error', drop);
  res.writeHead(status, { 'content-type': 'application/json', connection: 'close' });
  res.end(JSON.stringify({ error: message }));
}
function parseByteRange(range: string, size: number): { start: number; end: number } | null {
  const parts = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let start = NaN, end = size - 1;
  if (parts?.[1]) { start = Number(parts[1]); if (parts[2]) end = Math.min(Number(parts[2]), size - 1); }
  else if (parts?.[2] && Number(parts[2]) > 0) start = Math.max(0, size - Number(parts[2]));
  return Number.isSafeInteger(start) && start < size && start <= end ? { start, end } : null;
}
async function serveAsset(res: import('node:http').ServerResponse, asset: AssetResult, range: string | undefined, cacheControl = IMMUTABLE_CACHE) {
  if (asset.mime === 'image/svg+xml') res.setHeader('content-security-policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:");
  const size = 'path' in asset ? asset.size ?? (await stat(asset.path)).size : asset.bytes.byteLength;
  const parsed = range === undefined ? undefined : parseByteRange(range, size);
  if (parsed === null) { res.writeHead(416, { 'content-range': `bytes */${size}`, 'accept-ranges': 'bytes' }); res.end(); return; }
  const headers: Record<string, string> = parsed
    ? { 'content-type': asset.mime, 'accept-ranges': 'bytes', 'cache-control': cacheControl, 'content-range': `bytes ${parsed.start}-${parsed.end}/${size}`, 'content-length': String(parsed.end - parsed.start + 1) }
    : { 'content-type': asset.mime, 'accept-ranges': 'bytes', 'cache-control': cacheControl, 'content-length': String(size) };
  res.writeHead(parsed ? 206 : 200, headers);
  if ('path' in asset) {
    const stream = createReadStream(asset.path, parsed ? { start: parsed.start, end: parsed.end } : undefined);
    res.on('close', () => stream.destroy());
    stream.on('error', () => { if (!res.headersSent) res.writeHead(500); res.destroy(); });
    stream.pipe(res);
    return;
  }
  const bytes = Buffer.from(asset.bytes);
  res.end(parsed ? bytes.subarray(parsed.start, parsed.end + 1) : bytes);
}
export function guard(req: { headers: Record<string, string | string[] | undefined> }, port: number, browserOrigin?: string): boolean {
  const host = req.headers.host;
  if (typeof host !== 'string' || ![ `127.0.0.1:${port}`, `localhost:${port}`, browserOrigin && new URL(browserOrigin).host ].includes(host)) return false;
  const origin = req.headers.origin;
  return origin === undefined || (typeof origin === 'string' && [`http://127.0.0.1:${port}`, `http://localhost:${port}`, browserOrigin].includes(origin));
}

export function createHttp(deps: { port: number; frameOrigins?: () => string[]; root?: string; vite?: ViteDevServer; api?: Api; browserOrigin?: string; thumb?: (file: string, board?: string) => Promise<Bytes>; portRef?: (file: string, id: string) => Promise<Bytes>; asset?: (file: string, hash: string, ext?: string) => Promise<AssetResult>; upload?: (file: string, bytes: Uint8Array, mime: string) => Promise<unknown>; font?: (name: string) => Promise<Bytes>; depthModel?: (name: string) => Promise<AssetResult>; mcp?: (req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => Promise<void> }): Promise<Server> {
  let uploadWeight = 0;
  const uploadQueue: { weight: number; wake: () => void; cancelled: boolean }[] = [];
  const pumpUploads = () => {
    while (uploadQueue.length) {
      if (uploadQueue[0].cancelled) { uploadQueue.shift(); continue; }
      if (uploadWeight + uploadQueue[0].weight > UPLOAD_CAPACITY) break;
      const next = uploadQueue.shift()!;
      uploadWeight += next.weight;
      next.wake();
    }
  };
  const acquireUpload = (video: boolean, res: import('node:http').ServerResponse): Promise<() => void> | null => {
    if (res.destroyed || res.closed) return Promise.reject(Error('Client disconnected'));
    const weight = video ? UPLOAD_CAPACITY : 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      uploadWeight -= weight;
      pumpUploads();
    };
    if (!uploadQueue.length && uploadWeight + weight <= UPLOAD_CAPACITY) {
      uploadWeight += weight;
      return Promise.resolve(release);
    }
    let waiting = 0;
    for (const item of uploadQueue) if (!item.cancelled) waiting++;
    if (waiting >= MAX_QUEUED_UPLOADS) return null;
    return new Promise<() => void>((resolve, reject) => {
      if (res.destroyed || res.closed) {
        reject(Error('Client disconnected'));
        return;
      }
      const entry = {
        weight,
        cancelled: false,
        wake: () => {
          res.off('close', onAbort);
          resolve(release);
        },
      };
      const onAbort = () => {
        if (entry.cancelled || res.writableEnded) return;
        entry.cancelled = true;
        res.off('close', onAbort);
        pumpUploads();
        reject(Error('Client disconnected'));
      };
      res.once('close', onAbort);
      uploadQueue.push(entry);
    });
  };
  const server = createServer((req, res) => {
    if (!guard(req, (server.address() as AddressInfo)?.port ?? deps.port, deps.browserOrigin)) { res.writeHead(403); res.end('Forbidden'); return; }
    res.setHeader('x-content-type-options', 'nosniff');
    const sockets = ['ws://127.0.0.1:'+deps.port,'ws://localhost:'+deps.port];
    if (deps.browserOrigin) sockets.push(deps.browserOrigin.replace(/^http/,'ws'));
    res.setHeader('content-security-policy', "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' " + sockets.join(' ') + "; object-src 'none'; base-uri 'none'; frame-ancestors 'self'; frame-src 'self' " + (deps.frameOrigins?.() ?? []).join(' '));
    if (req.method === 'GET' && req.url?.startsWith('/code-frame?')) {
      const target = frameTarget(new URL(req.url,'http://local'),deps.frameOrigins?.() ?? []);
      if (!target) { res.writeHead(404); res.end(); return; }
      res.setHeader('content-security-policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; frame-src "+target.origin);
      res.writeHead(200, { 'content-type':'text/html', 'cache-control':'no-store' });
      res.end('<!doctype html><html><head><style>html,body{margin:0;background:transparent;color-scheme:dark}</style></head><body><script src="/code-frame.js"></script></body></html>'); return;
    }
    if (req.method === 'GET' && req.url === '/code-frame.js') {
      res.writeHead(200, { 'content-type':'text/javascript' }); res.end('('+mountFrame.toString()+')()'); return;
    }
    if (req.url === '/health') { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('chort'); return; }
    if (MCP_PATHS.has((req.url ?? '').split('?')[0]) && deps.mcp) { void deps.mcp(req, res).catch(error => { if (!res.headersSent) res.writeHead(500); res.end((error as Error).message); }); return; }
    if (req.method === 'POST' && /^\/files\/[^/]+\/assets$/.test(req.url ?? '')) {
      void (async () => {
        const mime = req.headers['content-type'];
        const type = typeof mime === 'string' ? mime.split(';')[0].trim().toLowerCase() : '';
        if (typeof mime !== 'string' || !isSupportedMediaMime(type)) {
          endJsonError(req, res, 400, 'Unsupported image or video content type');
          return;
        }
        const isVideo = type.startsWith('video/');
        const limit = assetLimit(isVideo);
        const rawLen = req.headers['content-length'];
        const declared = typeof rawLen === 'string' && /^\d+$/.test(rawLen.trim()) ? Number(rawLen.trim()) : NaN;
        if (Number.isFinite(declared) && declared > limit.max) {
          endJsonError(req, res, 400, limit.error);
          return;
        }
        const slot = acquireUpload(isVideo, res);
        if (!slot) {
          endJsonError(req, res, 429, 'Too many concurrent uploads');
          return;
        }
        let release: (() => void) | undefined;
        try {
          release = await slot;
          if (res.destroyed || res.closed) throw Error('Client disconnected');
          let chunks: Buffer[] = [];
          let target: Buffer | null = null;
          let headBuf: Buffer | null = null;
          let headLen = 0;
          let headerOk = false;
          let size = 0;
          for await (const raw of req) {
            const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            const prevSize = size;
            size += chunk.length;
            if (size > limit.max) throw Error(limit.error);
            if (!headerOk) {
              let probe: Uint8Array;
              if (headLen === 0) {
                probe = chunk.length > MAX_HEADER_PROBE_BYTES ? chunk.subarray(0, MAX_HEADER_PROBE_BYTES) : chunk;
              } else {
                if (headLen < MAX_HEADER_PROBE_BYTES) {
                  const take = Math.min(chunk.length, MAX_HEADER_PROBE_BYTES - headLen);
                  if (!headBuf || headLen + take > headBuf.length) {
                    let cap = headBuf ? headBuf.length : 256;
                    while (cap < headLen + take) cap *= 2;
                    const next = Buffer.allocUnsafe(Math.min(MAX_HEADER_PROBE_BYTES, cap));
                    if (headBuf) headBuf.copy(next, 0, 0, headLen);
                    headBuf = next;
                  }
                  chunk.copy(headBuf, headLen, 0, take);
                  headLen += take;
                }
                probe = headBuf!.subarray(0, headLen);
              }
              const check = matchesMediaHeader(probe, type);
              if (check === false || (check === null && size > MAX_HEADER_PROBE_BYTES)) throw Error('Unsupported image or video');
              if (check === true) {
                headerOk = true;
                headBuf = null;
                headLen = 0;
              } else if (headLen === 0 && probe.length > 0) {
                let cap = 256;
                while (cap < probe.length) cap *= 2;
                headBuf = Buffer.allocUnsafe(Math.min(MAX_HEADER_PROBE_BYTES, cap));
                Buffer.from(probe.buffer, probe.byteOffset, probe.byteLength).copy(headBuf, 0, 0, probe.length);
                headLen = probe.length;
              }
            }
            if (type === 'image/svg+xml' && chunk.includes(0)) throw Error('Unsupported image or video');
            if (target) {
              if (size <= target.length) {
                target.set(chunk, prevSize);
              } else {
                chunks = [target.subarray(0, prevSize), chunk];
                target = null;
              }
            } else {
              chunks.push(chunk);
              if (headerOk && Number.isSafeInteger(declared) && declared > 0 && declared <= limit.max && size >= Math.min(declared, PREALLOC_THRESHOLD_BYTES) && size < declared) {
                target = Buffer.allocUnsafe(declared);
                let offset = 0;
                for (const part of chunks) { target.set(part, offset); offset += part.length; }
                chunks = [];
              }
            }
          }
          if (!headerOk) {
            const probe = headBuf ? headBuf.subarray(0, headLen) : Buffer.alloc(0);
            if (matchesMediaHeader(probe, type) !== true) throw Error('Unsupported image or video');
          }
          headBuf = null;
          const bytes = target
            ? (size === target.length ? target : target.subarray(0, size))
            : (chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, size));
          target = null;
          chunks = [];
          const file = decodeURIComponent(req.url!.split('/')[2]);
          const result = await deps.upload?.(file, bytes, mime);
          if (!result) throw Error('Upload unavailable');
          const payload = JSON.stringify(result);
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(payload);
        } catch (error) {
          endJsonError(req, res, 400, plainError(error));
        } finally {
          release?.();
        }
      })(); return;
    }
    if (req.method === 'GET' && (req.url?.startsWith('/api/thumb?') || req.url?.startsWith('/api/port-ref?') || req.url?.startsWith('/files/') || req.url?.startsWith('/fonts/') || req.url?.startsWith('/models/depth-anything-v2-small/'))) {
      // Cross-site pages cannot probe which files, boards or fonts exist through <img>/<link> loads.
      res.setHeader('cross-origin-resource-policy', 'same-site');
      void (async () => {
        try {
          const url = new URL(req.url!, `http://127.0.0.1:${deps.port}`);
          if (url.pathname.startsWith('/files/')) {
            const match = /^\/files\/([^/]+)\/assets\/([a-f0-9]{64})\.(png|jpg|webp|gif|svg|ico|mp4|webm|mov)$/.exec(url.pathname);
            const asset = match ? await deps.asset?.(decodeURIComponent(match[1]), match[2], match[3]) : undefined;
            if (!asset) throw Error('Not found');
            await serveAsset(res, asset, req.headers.range);
            return;
          }
          if (url.pathname.startsWith('/models/depth-anything-v2-small/')) {
            const name = decodeURIComponent(url.pathname.slice('/models/depth-anything-v2-small/'.length));
            const modelFile = await deps.depthModel?.(name);
            if (!modelFile) throw Error('Not found');
            await serveAsset(res, modelFile, req.headers.range, 'no-cache');
            return;
          }
          let result: Bytes | undefined;
          if (url.pathname === '/api/thumb') result = await deps.thumb?.(url.searchParams.get('file') ?? '', url.searchParams.get('board') ?? undefined);
          else if (url.pathname === '/api/port-ref') result = await deps.portRef?.(url.searchParams.get('file') ?? '', url.searchParams.get('id') ?? '');
          else if (url.pathname.startsWith('/fonts/')) result = await deps.font?.(decodeURIComponent(url.pathname.slice(7)));
          if (!result) throw Error('Not found');
          const bytes = Buffer.from(result.bytes);
          res.writeHead(200, url.pathname.startsWith('/fonts/') ? { 'content-type': result.mime, 'cache-control': IMMUTABLE_CACHE } : { 'content-type': result.mime });
          res.end(bytes);
        } catch { res.writeHead(404); res.end('Not found'); }
      })(); return;
    }
    if (req.url?.startsWith('/api/')) {
      if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') { res.writeHead(403); res.end('JSON POST required'); return; }
      void (async () => {
        try {
          const method = decodeURIComponent(req.url!.slice(5));
          // Starts another program or modifies/submits telemetry: only the app's own page may ask, so a missing Origin (curl, other local tools) is refused too.
          if ((method === 'agents.connect' || method === 'telemetry.set' || method === 'telemetry.decide' || method === 'telemetry.track') && req.headers.origin === undefined) { res.writeHead(403); res.end('Forbidden'); return; }
          const maxBytes = method.startsWith('telemetry.') ? TELEMETRY_MAX_BODY : MAX_MESSAGE_BYTES;
          const chunks: Buffer[] = []; let size = 0;
          for await (const chunk of req) { size += chunk.length; if (size > maxBytes) throw Error('Request too large'); chunks.push(chunk); }
          const args = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          // Running a project's config, Astro preview, or setup-open is granted from the app's own page only, never by a local tool or agent.
          if (req.headers.origin === undefined && (
            method === 'code/setup-open' || method === 'code/setup-packages' ||
            (method === 'code/trust' && (args?.project === true || args?.astro === true)) ||
            (method === 'code/project-mode' && args?.project === true)
          )) {
            res.writeHead(403, { 'content-type': 'application/json' });
            res.end(JSON.stringify({ error: 'Grant project execution in the Chort window' }));
            return;
          }
          const ac = new AbortController();
          const onClose = () => { if (!res.writableEnded) ac.abort(Error('Client disconnected')); };
          res.on('close', onClose);
          try {
            const result = await deps.api?.(method, args, ac.signal);
            if (!result) throw Error('API unavailable');
            if (res.writableEnded || ac.signal.aborted) return;
            const payload = result.mime ? Buffer.from(result.body as Uint8Array) : JSON.stringify(result.body);
            res.writeHead(200, { 'content-type': result.mime ?? 'application/json' });
            res.end(payload);
          } finally { res.off('close', onClose); }
        } catch (error) {
          if (!res.writableEnded && !res.headersSent) {
            if (!req.complete) {
              endJsonError(req, res, 400, errorText(error));
            } else {
              res.writeHead(400, { 'content-type': 'application/json' });
              res.end(JSON.stringify({ error: errorText(error) }));
            }
          }
        }
      })();
      return;
    }
    if (deps.vite) { deps.vite.middlewares(req, res, () => { res.writeHead(404); res.end('Not found'); }); return; }
    void (async () => {
      const file = req.url === '/' ? 'index.html' : req.url?.replace(/^\//, '');
      if (!file || !/^(?:index|dev|worker)\.html$|^assets\/[A-Za-z0-9._-]+$/.test(file)) { res.writeHead(404); res.end('Not found'); return; }
      try {
        const bytes = await readFile(join(appRoot(deps.root), 'dist', file));
        const mime = file.endsWith('.html') ? 'text/html' : file.endsWith('.js') ? 'text/javascript' : file.endsWith('.svg') ? 'image/svg+xml' : file.endsWith('.png') ? 'image/png' : file.endsWith('.woff2') ? 'font/woff2' : file.endsWith('.woff') ? 'font/woff' : 'text/css';
        const headers: Record<string, string> = { 'content-type': mime };
        if (/^assets\/.+-[A-Za-z0-9_-]{8,}\.[A-Za-z0-9]+$/.test(file)) headers['cache-control'] = IMMUTABLE_CACHE;
        res.writeHead(200, headers);
        res.end(bytes);
      }
      catch { res.writeHead(404); res.end('Not found'); }
    })();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(deps.port, '127.0.0.1', () => { server.off('error', reject); resolve(server); });
  });
}
