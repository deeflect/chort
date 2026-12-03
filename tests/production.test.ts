import { expect, test } from 'vitest';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';

test.skipIf((process.env.CHORT_PRODUCTION_SMOKE ?? process.env.AIUI_PRODUCTION_SMOKE) !== '1')('built production pages and MCP screenshot work together', async () => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const workspace = await mkdtemp(join(tmpdir(), 'chort-production-'));
  const app = await createApplication({ workspace, port, dev: false });
  try {
    for (const path of ['/dev.html', '/worker.html']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('/assets/');
    }
    const file = (await app.files.create('Production')).file;
    const entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const board = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Production board', styles: [['width', '120px'], ['height', '80px']] }] } })).created[0];
    const response = await fetch(`http://127.0.0.1:${port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_screenshot', arguments: { fileId: file, nodeId: board, format: 'png' } } }) });
    expect(response.status).toBe(200);
    const raw = await response.text();
    const json = raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw;
    const result = JSON.parse(json) as { result: { content: { type: string; data?: string }[] } };
    expect(result.result.content.map(block => block.type)).toEqual(['text', 'image']);
    expect(Buffer.from(result.result.content[1].data!, 'base64').subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  } finally { await app.close(); await rm(workspace, { recursive: true, force: true }); }
}, 30000);
