import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { spawnSync } from 'node:child_process';
import { PNG } from 'pngjs';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { assertPublicUrl, localOrigin } from '../src/core/network.ts';
import { imageSize } from '../tools/image-size.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

it('resolves localhost names without system DNS and still rejects forged local addresses', async () => {
  for (const hostname of ['localhost', 'chort-release2.localhost']) {
    const url = new URL(`http://${hostname}:24678/image`);
    await expect(assertPublicUrl(url, localOrigin(url))).resolves.toEqual(['127.0.0.1', '::1']);
    await expect(assertPublicUrl(url)).rejects.toThrow('Private network URL');
    await expect(assertPublicUrl(url, localOrigin(url), async () => ['10.1.2.3'])).rejects.toThrow('Private network URL');
  }
});

describe('running application', () => {
  it('renders a file headlessly, exports PNG/PDF, saves and restarts', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-app-'));
    let app: Awaited<ReturnType<typeof createApplication>> | undefined;
    try {
      app = await createApplication({ workspace, port: await freePort() });
      const mcp = async (method: string, params: Record<string, unknown>) => {
        const response = await fetch(`http://127.0.0.1:${app!.port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
        expect(response.status).toBe(200);
        const raw = await response.text();
        const payload = raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))?.slice(5).trim() ?? '{}' : raw;
        return JSON.parse(payload) as { result: { tools?: unknown[]; content?: { type: string; text?: string }[]; isError?: boolean } };
      };
      const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
      const init = await mcp('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
      expect(init.result).toMatchObject({ serverInfo: { name: 'chort', version } });
      expect((await mcp('tools/list', {})).result.tools).toHaveLength(51);
      const file = (await app.files.create('Recipe cards')).file;
      const basic = await mcp('tools/call', { name: 'get_basic_info', arguments: { fileId: file } });
      expect(basic.result.content?.[0].text).toContain(file);
      expect(app.agents.list().some(agent => agent.id === 'codex')).toBe(true);
      const entry = await app.open.get(file);
      const page = Object.keys(entry.store.snapshot().pages)[0];
      const commit = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '300px'], ['height', '200px'], ['background', '#ff0000']] }] } });
      const id = commit.created[0];
      const shot = await mcp('tools/call', { name: 'get_screenshot', arguments: { fileId: file, nodeId: id } });
      expect(shot.result.content?.map(block => block.type)).toEqual(['text', 'image']);
      const resized = await app.registry.call('get_screenshot',{fileId:file,nodeId:id,width:390,format:'png'},'Codex');
      expect(PNG.sync.read(Buffer.from(resized.images![0].data,'base64')).width).toBe(390);
      expect(entry.store.rev).toBe(commit.rev);
      const exported = await mcp('tools/call', { name: 'export', arguments: { fileId: file, nodes: { [id]: [{ format: 'png', scale: '1x' }] } }  });
      expect(exported.result.isError).not.toBe(true);
      const saved = JSON.parse(exported.result.content![0].text!.split('\n').slice(1).join('\n')) as { path: string }[];
      expect(saved[0].path).toContain(join(file, '.cache', 'exports'));
      const png = await app.exporter.render(file, id, 'png', 1);
      const image = PNG.sync.read(Buffer.from(png.bytes));
      expect(image.width).toBe(300); expect(image.height).toBe(200);
      for (const scale of ['2x', '600w', '400h', '400p']) {
        const result = await app.registry.call('export', { fileId: file, nodes: { [id]: [{ format: 'png', scale }] } }, 'Codex');
        const path = (JSON.parse(result.text.split('\n').slice(1).join('\n')) as { path: string }[])[0].path;
        const scaled = PNG.sync.read(await readFile(path));
        expect([scaled.width, scaled.height]).toEqual([600, 400]);
      }
      const uploaded = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from(png.bytes) });
      expect(uploaded.status).toBe(200);
      const asset = await uploaded.json() as { url: string };
      expect(asset.url).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
      const downloaded = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/${asset.url}`);
      expect(downloaded.status).toBe(200);
      expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(Buffer.from(png.bytes));
      expect(downloaded.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const ranged = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/${asset.url}`, { headers: { range: 'bytes=0-0' } });
      expect([ranged.status, ranged.headers.get('cache-control')]).toEqual([206, 'public, max-age=31536000, immutable']);
      const unsatisfiable = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/${asset.url}`, { headers: { range: `bytes=${png.bytes.length}-` } });
      expect([unsatisfiable.status, unsatisfiable.headers.get('cache-control')]).toEqual([416, null]);
      expect((await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(`../${file}`)}/${asset.url}`)).status).toBe(404);
      await symlink(join(workspace, file), join(workspace, 'Linked.chort'));
      expect((await fetch(`http://127.0.0.1:${app.port}/files/Linked.chort/${asset.url}`)).status).toBe(404);
      await rm(join(workspace, 'Linked.chort'));
      await app.registry.call('set_tokens', { fileId: file, tokens: [{ type: 'color', name: '--color-test', value: '#123456' }] }, 'Codex');
      await app.registry.call('set_tokens', { fileId: file, tokens: [{ type: 'fontFamily', name: '--font-display', value: 'Georgia' }] }, 'Codex');
      const css = (await app.registry.call('get_tokens', { fileId: file, format: 'css' }, 'Codex')).text;
      const cssBrowser = await launchBrowser();
      try {
        const page = await cssBrowser.newPage();
        await page.setContent(`<style>${css}</style>`);
        expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-test').trim())).toBe('#123456');
      } finally { await cssBrowser.close(); }
      await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: id, nodes: [{ type: 'text', name: 'Fonts', text: '<span style="font-family: Verdana">Inline</span>', styles: [['font-family', 'var(--font-display)']] }] } });
      const pageId = Object.keys(entry.store.snapshot().pages)[0];
      const pageInfo = await app.registry.call('get_basic_info', { fileId: file, pageId }, 'Codex');
      expect(pageInfo.text).toContain('Georgia');
      expect(pageInfo.text).toContain('Verdana');
      const imageNode = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: id, nodes: [{ type: 'image', name: 'Source', src: asset.url, styles: [['width', '100px'], ['height', '100px']] }] } })).created[0];
      const handoff = JSON.parse((await app.registry.call('export_handoff', { fileId: file, nodeId: id }, 'Codex')).text.split('\n').slice(1).join('\n')) as { path: string; files: string[]; assets: number };
      expect(handoff.files).toContain(asset.url); expect(handoff.assets).toBe(1);
      const handoffShot = PNG.sync.read(await readFile(join(handoff.path, 'screenshot.png')));
      expect([handoffShot.width, handoffShot.height]).toEqual([300, 200]);
      const fill = await app.registry.call('get_fill_image', { fileId: file, nodeId: imageNode }, 'Codex');
      expect(fill.text).toContain('300×200px original');
      const fillBytes = Buffer.from(fill.images![0].data, 'base64');
      expect(await imageSize(fillBytes, 'image/jpeg')).toEqual([300, 200]);
      expect(await app.workers.get(file)!.supportsAvif()).toBe(false);
      const pdf = await app.exporter.render(file, id, 'pdf', 1);
      expect(Buffer.from(pdf.bytes).subarray(0, 4).toString()).toBe('%PDF');
      const details = spawnSync('pdfinfo', ['-'], { input: Buffer.from(pdf.bytes), encoding: 'utf8' });
      expect(details.status).toBe(0);
      expect(details.stdout).toMatch(/Pages:\s+1\b/);
      const size = details.stdout.match(/Page size:\s+([\d.]+) x ([\d.]+) pts/);
      expect(size).not.toBeNull();
      expect(Number(size![1])).toBeCloseTo(225, 0);
      expect(Number(size![2])).toBeCloseTo(150, 0);
      const scaledPdf = await app.registry.call('export', { fileId: file, nodes: { [id]: [{ format: 'pdf', scale: '2x' }] } }, 'Codex');
      const scaledPdfPath = (JSON.parse(scaledPdf.text.split('\n').slice(1).join('\n')) as { path: string }[])[0].path;
      const scaledInfo = spawnSync('pdfinfo', ['-'], { input: await readFile(scaledPdfPath), encoding: 'utf8' });
      expect(scaledInfo.stdout).toMatch(/Page size:\s+450(?:\.\d+)? x 300(?:\.\d+)? pts/);
      const second = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [
        { type: 'frame', name: 'Third', styles: [['position', 'absolute'], ['top', '900px'], ['width', '720px'], ['height', '360px']] },
        { type: 'frame', name: 'Second', styles: [['position', 'absolute'], ['top', '450px'], ['width', '180px'], ['height', '320px']] },
      ] } });
      const combined = await app.registry.call('export', { fileId: file, combinedPdf: [second.created[0], id, second.created[1]] }, 'Codex');
      const combinedResult = JSON.parse(combined.text.split('\n').slice(1).join('\n')) as { path: string; nodeIds: string[] };
      expect(combinedResult.nodeIds).toEqual([id, second.created[1], second.created[0]]);
      const combinedInfo = spawnSync('pdfinfo', ['-f', '1', '-l', '3', '-'], { input: await readFile(combinedResult.path), encoding: 'utf8' });
      expect(combinedInfo.status).toBe(0);
      expect(combinedInfo.stdout).toMatch(/Pages:\s+3\b/);
      const sizes = [...combinedInfo.stdout.matchAll(/Page\s+\d+ size:\s+([\d.]+) x ([\d.]+) pts/g)];
      expect(sizes.map(([, w, h]) => [Math.round(Number(w)), Math.round(Number(h))])).toEqual([[225, 150], [135, 240], [540, 270]]);
      let staged = false;
      const textCommit = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: id, nodes: [{ type: 'text', name: 'Title', text: 'Dinner', styles: [['font-family', 'Instrument Serif'], ['font-weight', '400'], ['font-size', '20px']] }] } }, undefined, async (_next, result) => {
        staged = true;
        expect(entry.store.snapshot().nodes[result.created[0]]).toBeUndefined();
        expect((await app!.workers.get(file)!.measure(result.created))[result.created[0]]).not.toBeNull();
      });
      expect(staged).toBe(true);
      expect(textCommit.created).toHaveLength(1);
      const visible = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: id, nodes: [{ type: 'text', name: 'Visible', text: 'Red &amp; Blue <span style="color:red">Visible</span>', styles: [['color', '#ff0000']] }] } })).created[0];
      const found = await app.registry.call('find_nodes', { fileId: file, textValue: '*Red & Blue Visible*', filters: [{ styleName: 'color', styleValue: '#f00' }] }, 'Codex');
      expect(found.text).toContain(visible);
      const hidden = await app.registry.call('find_nodes', { fileId: file, textValue: '*color:red*' }, 'Codex');
      expect(hidden.text).not.toContain(visible);
      const font = await app.fonts.info('Instrument Serif');
      expect(font.files.length).toBeGreaterThan(0);
      let stagedMissingFont = false;
      const missing = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: id, nodes: [{ type: 'text', name: 'Missing', text: 'Fallback', styles: [['font-family', 'chort Missing Family'], ['font-size', '20px']] }] } }, undefined, async () => {
        stagedMissingFont = (await app!.workers.get(file)!.check(id)).issues.some(issue => issue.rule === 'missing-font' && issue.message.includes('fell back'));
      });
      expect(stagedMissingFont).toBe(true);
      expect((await app.workers.get(file)!.measure(missing.created))[missing.created[0]], JSON.stringify(entry.store.snapshot().nodes[missing.created[0]])).not.toBeNull();
      const report = await entry.store.run(() => app!.workers.get(file)!.check(id));
      expect(report.issues.some(issue => issue.rule === 'missing-font' && issue.message.includes('fell back')), JSON.stringify(report)).toBe(true);
      const large = await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Large', styles: [['width', '800px'], ['height', '600px']] }] } });
      const thumbPath = await app.thumbs.create(file, large.created[0]);
      expect(thumbPath).toBeDefined();
      expect(await imageSize(await readFile(thumbPath!), 'image/webp')).toEqual([480, 300]);
      await app.workers.recycle();
      const recovered = PNG.sync.read(Buffer.from((await app.exporter.render(file, id, 'png', 1)).bytes));
      expect(recovered.width).toBe(300); expect(recovered.height).toBe(200);
      await entry.disk.flush();
      expect(await readFile(join(workspace, file, 'doc.json'), 'utf8')).toContain(id);
      await app.close(); app = undefined;
      app = await createApplication({ workspace, port: await freePort() });
      expect((await app.open.get(file)).store.snapshot().nodes[id].name).toBe('Board');
      const coldReport = await app.workers.get(file)!.check(id);
      expect(coldReport.issues.some(issue => issue.rule === 'missing-font' && issue.nodeId === textCommit.created[0]), JSON.stringify(coldReport.issues.filter(issue => issue.nodeId === textCommit.created[0]))).toBe(false);
      const coldImage = PNG.sync.read(Buffer.from((await app.exporter.render(file, id, 'png', 1)).bytes));
      expect(coldImage.width).toBe(300);
    } finally { await app?.close(); await rm(workspace, { recursive: true, force: true }); }
  }, 90000);
  it('uploads a video, places it with write_html, and exports its first frame', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'chort-video-'));
    let app: Awaited<ReturnType<typeof createApplication>> | undefined;
    try {
      app = await createApplication({ workspace, port: await freePort() });
      const file = (await app.files.create('Video')).file, entry = await app.open.get(file);
      const page = Object.keys(entry.store.snapshot().pages)[0];
      const board = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '64px'], ['height', '48px'], ['background', '#ffffff']] }] } })).created[0];
      const uploaded = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/assets`, { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.from(TINY_MP4, 'base64') });
      const asset = await uploaded.json() as { url: string };
      expect(asset.url).toMatch(/^assets\/[a-f0-9]{64}\.mp4$/);
      await app.registry.call('write_html', { fileId: file, targetNodeId: board, html: `<video src="${asset.url}" loop muted poster="x.png" controls style="display:block;width:64px;height:48px"></video>` }, 'Codex');
      const video = Object.values(entry.store.snapshot().nodes).find(node => node.type === 'video')!;
      expect([video.src, video.video]).toEqual([asset.url, { loop: true, muted: true }]);
      const shot = PNG.sync.read(Buffer.from((await app.exporter.render(file, board, 'png', 1)).bytes));
      const colours = new Set<string>();
      for (let i = 0; i < shot.data.length; i += 4) colours.add(shot.data.subarray(i, i + 3).join(','));
      expect(colours.size).toBeGreaterThan(8); // testsrc bars, not a blank box
      const ranged = await fetch(`http://127.0.0.1:${app.port}/files/${encodeURIComponent(file)}/${asset.url}`, { headers: { range: 'bytes=0-7' } });
      expect([ranged.status, ranged.headers.get('content-type'), (await ranged.arrayBuffer()).byteLength]).toEqual([206, 'video/mp4', 8]);
    } finally { await app?.close(); await rm(workspace, { recursive: true, force: true }); }
  }, 30000);
});

// 64x48, 1 s testsrc from ffmpeg (H.264, yuv420p).
const TINY_MP4 = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAAIZnJlZQAABuNtZGF0AAACrQYF//+p3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NSByMzIyMiBiMzU2MDVhIC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyNSAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTUgc2NlbmVjdXQ9NDAgaW50cmFfcmVmcmVzaD0wIHJjX2xvb2thaGVhZD00MCByYz1jcmYgbWJ0cmVlPTEgY3JmPTIzLjAgcWNvbXA9MC42MCBxcG1pbj0wIHFwbWF4PTY5IHFwc3RlcD00IGlwX3JhdGlvPTEuNDAgYXE9MToxLjAwAIAAAAKoZYiEAJ/tZYjs09H+C1nY/gIJK7+Bo9PqOK6E0BMH/zB+De6mk9Xp7SoGUqhYHIjCwTalX8Yyh0BKA2aTF7SnOM8eUDMYbOYr9ZigwrtKmp3FfjQVbqVtlcJ0PxrAyEzcWLErRQfbpXbWbaM5ZMWGG4EMKBFRIRRqznS4cpPDZ7etqDIBgKaKpF9B25lVaPzohH4HiqeyczBQb/zDSOfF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';
