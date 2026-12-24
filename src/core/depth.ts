import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { assertPublicUrl } from './network.ts';

export const DEPTH_MODEL_ID = 'onnx-community/depth-anything-v2-small';
const DEPTH_MODEL_REV = '4472b7362082ad9968fee890ca0f1e5aca36b93d';
const ORT_VERSION = '1.21.0';
const DOWNLOAD_TIMEOUT_MS = 180_000;

export type DepthModelArtifact = {
  file: string;
  url: string;
  mime: string;
  maxBytes: number;
  sha256: string;
  wasm?: boolean;
};

export const DEPTH_MODEL_ARTIFACTS: readonly DepthModelArtifact[] = [
  {
    file: 'ort.webgpu.min.mjs',
    url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort.webgpu.min.mjs`,
    mime: 'text/javascript; charset=utf-8',
    maxBytes: 2 * 1024 * 1024,
    sha256: '48446f72efff6d7ca3841aa34fea4812b577ca4769cdb488d614465ab33e2d49',
  },
  {
    file: 'ort-wasm-simd-threaded.jsep.mjs',
    url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.mjs`,
    mime: 'text/javascript; charset=utf-8',
    maxBytes: 1 * 1024 * 1024,
    sha256: 'b69c8812bf2d8356dd248fef0abb35e22d1f05f9c593ca34d4b942f35ea93592',
  },
  {
    file: 'ort-wasm-simd-threaded.jsep.wasm',
    url: `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/ort-wasm-simd-threaded.jsep.wasm`,
    mime: 'application/wasm',
    maxBytes: 35 * 1024 * 1024,
    sha256: '0663b902fb3937883a34375926bdfe3e1c86cd4c99cbc04c06a7cdf46c78bdde',
    wasm: true,
  },
  {
    file: 'model_fp16.onnx',
    url: `https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/${DEPTH_MODEL_REV}/onnx/model_fp16.onnx`,
    mime: 'application/octet-stream',
    maxBytes: 70 * 1024 * 1024,
    sha256: '2df6223f206b5164e21f664ace61dabeb9bb6a49b8b5a3e00510b4807d0f5b04',
  },
] as const;

const ARTIFACT_BY_NAME = new Map(DEPTH_MODEL_ARTIFACTS.map(a => [a.file, a]));

export function defaultModelCacheDir(): string {
  return process.env.CHORT_MODEL_CACHE || join(homedir(), '.cache', 'chort', 'models');
}

const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function limitedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const headerLen = Number(response.headers.get('content-length'));
  if (Number.isFinite(headerLen) && headerLen > maxBytes) throw new Error('Model artifact exceeds size limit');
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Model response has no body');
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new Error('Model artifact exceeds size limit');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks);
}

async function safeFetchPublic(rawUrl: string, request: typeof fetch, signal: AbortSignal, verifyPublic: boolean): Promise<Response> {
  let url = new URL(rawUrl);
  for (let redirects = 0; redirects <= 5; redirects++) {
    if (url.protocol !== 'https:') throw new Error('Model artifact URL must use HTTPS');
    if (verifyPublic) await assertPublicUrl(url);
    const response = await request(url, { signal, redirect: 'manual' });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location) throw new Error('Model redirect has no location');
      url = new URL(location, url);
      continue;
    }
    return response;
  }
  throw new Error('Too many model redirects');
}

function raceAbort<T>(work: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return work;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('Cancelled'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
    work.then(
      val => { signal.removeEventListener('abort', onAbort); resolve(val); },
      err => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

export function createDepthModels({
  cacheDir = defaultModelCacheDir(),
  fetch: request = globalThis.fetch,
  verifyHash = true,
  verifyPublicUrl = request === globalThis.fetch,
}: {
  cacheDir?: string;
  fetch?: typeof fetch;
  verifyHash?: boolean;
  verifyPublicUrl?: boolean;
} = {}) {
  const dir = join(cacheDir, 'depth-anything-v2-small');
  let inflight: Promise<{ ready: true; modelId: string; cachedBytes: number }> | null = null;

  async function safeDir() {
    await mkdir(cacheDir, { recursive: true });
    if ((await lstat(cacheDir)).isSymbolicLink()) throw new Error('Model cache parent is a symlink');
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw new Error('Model cache directory is a symlink');
    const resolvedParent = await realpath(cacheDir);
    const resolvedDir = await realpath(dir);
    if (resolvedDir !== join(resolvedParent, 'depth-anything-v2-small')) throw new Error('Model cache directory resolved through a symlink');
  }

  async function cachedSize(item: DepthModelArtifact, checkHash = false): Promise<number | null> {
    const path = join(dir, item.file);
    try {
      const s = await lstat(path);
      if (!s.isFile() || s.isSymbolicLink() || s.size === 0 || s.size > item.maxBytes) return null;
      if (checkHash && verifyHash) {
        const bytes = await readFile(path);
        if (sha256Hex(bytes) !== item.sha256) return null;
      }
      return s.size;
    } catch {
      return null;
    }
  }

  async function status() {
    try {
      if ((await lstat(cacheDir)).isSymbolicLink() || (await lstat(dir)).isSymbolicLink()) {
        return { ready: false, modelId: DEPTH_MODEL_ID, cachedBytes: 0, approxMb: 74 };
      }
    } catch { /* directory does not exist yet */ }
    let cachedBytes = 0;
    let ready = true;
    for (const item of DEPTH_MODEL_ARTIFACTS) {
      const size = await cachedSize(item, false);
      if (size === null) ready = false;
      else cachedBytes += size;
    }
    return { ready, modelId: DEPTH_MODEL_ID, cachedBytes, approxMb: 74 };
  }

  async function ensure(signal?: AbortSignal) {
    await safeDir();
    // Run the shared single-flight download without tying it to any single caller's AbortSignal.
    if (!inflight) {
      inflight = (async () => {
        await safeDir();
        let cachedBytes = 0;
        for (const item of DEPTH_MODEL_ARTIFACTS) {
          const dest = join(dir, item.file);
          const existing = await cachedSize(item, true);
          if (existing !== null) {
            cachedBytes += existing;
            continue;
          }
          const response = await safeFetchPublic(item.url, request, AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS), verifyPublicUrl);
          if (!response.ok) throw new Error(`Failed to download ${item.file} (${response.status})`);
          const bytes = await limitedBytes(response, item.maxBytes);
          if (!bytes.byteLength) throw new Error(`Empty download for ${item.file}`);
          if (item.wasm && !(bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d)) {
            throw new Error(`Invalid WebAssembly header for ${item.file}`);
          }
          if (verifyHash && sha256Hex(bytes) !== item.sha256) {
            throw new Error(`SHA-256 mismatch for ${item.file}`);
          }
          const temp = join(dir, `.${randomUUID()}.tmp`);
          try {
            await writeFile(temp, bytes, { flag: 'wx' });
            await rename(temp, dest);
          } finally {
            await rm(temp, { force: true });
          }
          cachedBytes += bytes.byteLength;
        }
        return { ready: true as const, modelId: DEPTH_MODEL_ID, cachedBytes };
      })().finally(() => { inflight = null; });
    }
    return raceAbort(inflight, signal);
  }

  async function resolveFile(name: string): Promise<{ path: string; mime: string; size: number }> {
    const item = ARTIFACT_BY_NAME.get(name);
    if (!item) throw new Error('Unknown depth model file');
    await safeDir();
    const path = join(dir, item.file);
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size === 0) throw new Error('Invalid depth model file');
      return { path, mime: item.mime, size: info.size };
    } finally {
      await handle.close();
    }
  }

  return { status, ensure, resolve: resolveFile, dir };
}
