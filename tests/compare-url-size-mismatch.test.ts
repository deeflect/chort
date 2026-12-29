import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createApplication } from '../src/core/main.ts';

function capture(width: number, height: number) {
  const png = new PNG({ width, height });
  png.data.fill(0);
  png.data[3] = 255; // One visible pixel, identical after transparent padding.
  return { bytes: PNG.sync.write(png), mime: 'image/png' as const, width, height };
}

let app: Awaited<ReturnType<typeof createApplication>>;
let workspace: string, fileId: string, nodeId: string;
beforeAll(async () => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  workspace = await mkdtemp(join(tmpdir(), 'chort-compare-'));
  app = await createApplication({ workspace, port });
  fileId = (await app.files.create('Design')).file;
  const board = await app.registry.call('create_artboard', { fileId, name: 'Landing', styles: { width: '389.4px', height: '100px' } }, 'Codex');
  nodeId = JSON.parse(board.text.split('\n')[1]).created[0].id;
  vi.spyOn(app.workers.get(fileId)!, 'capture').mockResolvedValue(capture(390, 100));
  vi.spyOn(app.workers, 'captureUrl').mockImplementation(async (_url, width, height) => capture(width, height!));
});

afterAll(async () => {
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

async function compare(width: number, height: number) {
  const result = await app.registry.call('compare_url', { fileId, nodeId, url: 'https://example.com', width, height }, 'Codex');
  expect(result.images?.[0].data).toBeTruthy();
  const data = JSON.parse(result.text.split('\n')[1]);
  expect(data).toMatchObject({ diffPixels: 0, diffPct: 0, totalPixels: width * height });
  return data;
}

it.each([[400, 100], [390, 110]])('compare_url warns on a zero-pixel diff against %ix%i', async (width, height) => {
  const result = await compare(width, height);
  expect(result).toMatchObject({
    boardSize: { width: 390, height: 100 }, urlSize: { width, height }, sizeMismatch: true,
    warnings: [expect.stringContaining(`Size mismatch: reference 390x100 vs live ${width}x${height}`)],
  });
});

it('compare_url omits the warning for equal PNG sizes', async () => {
  const result = await compare(390, 100);
  expect(result.sizeMismatch).not.toBe(true);
  expect(result.warnings).toBeUndefined();
});
