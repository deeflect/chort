import { test, expect } from 'vitest';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

function treeRss(root: number): number {
  const output = spawnSync('ps', ['-axo', 'pid=,ppid=,rss='], { encoding: 'utf8' });
  expect(output.status).toBe(0);
  const rows = output.stdout.trim().split('\n').map(line => line.trim().split(/\s+/).map(Number));
  const all = new Set([root]);
  for (let changed = true; changed;) {
    changed = false;
    for (const [pid, ppid] of rows) if (all.has(ppid) && !all.has(pid)) { all.add(pid); changed = true; }
  }
  return rows.filter(([pid]) => all.has(pid)).reduce((sum, row) => sum + row[2], 0);
}

test.skipIf((process.env.CHORT_MEASURE ?? process.env.AIUI_MEASURE) !== '1')('500 Chrome captures set a measured recycle threshold', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-captures-'));
  const coldStart = performance.now();
  const app = await createApplication({ workspace, port: await freePort() });
  const coldStartMs = performance.now() - coldStart;
  try {
    const file = (await app.files.create('Measure')).file;
    const entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    const commit = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '800px'], ['height', '600px'], ['background-color', '#c0ffee']] }] } });
    const nodeId = commit.created[0];
    const request = async (method: string, params: Record<string, unknown>) => {
      const start = performance.now();
      const response = await fetch(`http://127.0.0.1:${app.port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
      expect(response.status).toBe(200);
      const raw = await response.text();
      const line = raw.startsWith('event:') ? raw.split('\n').find(part => part.startsWith('data:'))!.slice(5) : raw;
      return { value: JSON.parse(line) as { result: { tools?: unknown[]; content?: { type: string; text?: string }[] } }, ms: performance.now() - start };
    };
    const list = await request('tools/list', {});
    expect(list.value.result.tools).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'create_artboard' }),
      expect.objectContaining({ name: 'get_screenshot' }),
    ]));
    const toolSchemaBytes = Buffer.byteLength(JSON.stringify(list.value.result.tools));
    const write = await request('tools/call', { name: 'create_artboard', arguments: { fileId: file, name: 'Warm write', styles: { width: '100px', height: '100px' } } });
    expect(write.value.result.content?.[0].text).toContain('Warm write');
    const shotTimes: number[] = [];
    for (let i = 0; i < 20; i++) {
      const shot = await request('tools/call', { name: 'get_screenshot', arguments: { fileId: file, nodeId } });
      expect(shot.value.result.content?.[1].type).toBe('image');
      shotTimes.push(shot.ms);
    }
    shotTimes.sort((a, b) => a - b);
    const pid = await app.workers.browserPid();
    expect(pid).toBeTypeOf('number');
    const beforeKb = treeRss(pid!);
    const durations: number[] = [];
    for (let i = 0; i < 500; i++) {
      const start = performance.now();
      const result = await app.workers.capture(file, nodeId, 'png', 1);
      expect(result.bytes.length).toBeGreaterThan(100);
      durations.push(performance.now() - start);
    }
    const afterKb = treeRss(pid!);
    durations.sort((a, b) => a - b);
    const metrics = { captures: 500, coldStartMs: +coldStartMs.toFixed(1), toolSchemaBytes, toolListMs: +list.ms.toFixed(1), warmWriteRoundTripMs: +write.ms.toFixed(1), screenshotToolMedianMs: +shotTimes[9].toFixed(1), screenshotToolP95Ms: +shotTimes[18].toFixed(1), chromeTreeRssBeforeMb: +(beforeKb / 1024).toFixed(1), chromeTreeRssAfterMb: +(afterKb / 1024).toFixed(1), deltaMb: +((afterKb - beforeKb) / 1024).toFixed(1), directCaptureMedianMs: +durations[249].toFixed(1), directCaptureP95Ms: +durations[474].toFixed(1) };
    await writeFile('/private/tmp/chort-capture-metrics.json', JSON.stringify(metrics, null, 2) + '\n');
    console.log(JSON.stringify(metrics));
  } finally { await app.close(); await rm(workspace, { recursive: true, force: true }); }
}, 180000);
