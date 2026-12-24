import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { createConnection } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { createAgents } from '../src/core/agents.ts';
import { createApi } from '../src/core/api.ts';
import { createAssets } from '../src/core/assets.ts';
import { createDepthModels } from '../src/core/depth.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { applyOperation } from '../src/core/doc/ops.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { createEvents } from '../src/core/events.ts';
import { createFocus } from '../src/core/focus.ts';
import { createHttp, guard } from '../src/core/http.ts';
import { createSocket } from '../src/core/socket.ts';
import { createToolRegistry } from '../src/core/tools/registry.ts';
import { createTurns } from '../src/core/turns.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import type { Actor, Doc } from '../src/shared/types.ts';
import type { WorkerBridge } from '../src/shared/worker.ts';

const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const makePng = (seed: number) => Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, seed, 1, 2, 3]);
const makePngDataUrl = (seed: number) => `data:image/png;base64,${makePng(seed).toString('base64')}`;

async function makeWorkspace() {
  const root = await mkdtemp(join(tmpdir(), 'chort-maintain-core-'));
  dirs.push(root);
  const events = createEvents();
  const state = createWorkspaceState(root);
  await state.load();
  let open!: ReturnType<typeof createOpenDocuments>;
  const files = createFiles({
    root, events, state,
    flush: file => open.flush(file),
    exclusive: (file, fn) => open.exclusive(file, fn),
    rekey: (from, to) => open.move(from, to),
  });
  open = createOpenDocuments({ files, state, events });
  const turns = createTurns({ events });
  const agents = createAgents({ events, state });
  const assets = createAssets({ root });
  const focus = createFocus();
  return { root, events, state, files, open, turns, agents, assets, focus };
}

function fakeWorker(overrides: Record<string, unknown> = {}): WorkerBridge {
  return {
    mount: vi.fn(async () => {}),
    apply: vi.fn(async () => {}),
    rollback: vi.fn(async () => {}),
    screenshot: vi.fn(async () => ({ data: '', width: 100, height: 100 })),
    imageJpeg: vi.fn(async () => ({ data: '', width: 100, height: 100 })),
    computed: vi.fn(async () => ({})),
    textValues: vi.fn(async () => ({})),
    measure: vi.fn(async () => ({})),
    measureCanvas: vi.fn(async () => ({})),
    rect: vi.fn(async () => ({ x: 0, y: 0, width: 100, height: 100 })),
    check: vi.fn(async () => ({ issues: [] })),
    fonts: vi.fn(async () => []),
    normalizeBatch: vi.fn(async (items: unknown[]) => items.map(() => ({}))),
    sanitizeMarkupBatch: vi.fn(async (items: { id: string }[]) => Object.fromEntries(items.map(i => [i.id, i]))),
    compileShaders: vi.fn(async () => []),
    close: vi.fn(async () => {}),
    ...overrides,
  } as unknown as WorkerBridge;
}

describe('maintain slice B core fixes', () => {
  it('relinkDraftOrigins updates chort.json atomically with CAS and moveResources reuses file list', async () => {
    const ws = await makeWorkspace();
    try {
      await ws.files.createFolder('Designs');
      const draft = await ws.files.create('Hero', undefined, 'Designs');
      const codeDir = join(ws.root, 'Site.chort-code');
      await mkdir(codeDir, { recursive: true });
      const manifest = {
        version: 1,
        boards: [{ id: 'b1', name: 'Hero', module: 'src/Hero.tsx', export: 'Hero', viewports: [{ width: 1280, height: 800 }], origin: { file: draft.file, nodeId: 'n2', rev: 1 } }],
        system: {
          elements: [{ id: 'e1', name: 'Button', module: 'src/Button.tsx', export: 'Button', origin: { file: draft.file, nodeId: 'n3', rev: 1 } }],
          components: [{ id: 'c1', name: 'Card', module: 'src/Card.tsx', export: 'Card', origin: { file: draft.file, nodeId: 'n4', rev: 1 } }],
        },
      };
      const manifestPath = join(codeDir, 'chort.json');
      await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');

      // Moving the parent folder renames the nested draft and relinks all origin references.
      await ws.files.createFolder('ArchiveDest');
      const moved = await ws.files.moveResources(['Designs'], 'ArchiveDest');
      expect(moved.moved).toEqual(['ArchiveDest/Designs']);

      const updated = JSON.parse(await readFile(manifestPath, 'utf8'));
      const expectedFile = 'ArchiveDest/Designs/Hero.chort';
      expect(updated.boards[0].origin.file).toBe(expectedFile);
      expect(updated.system.elements[0].origin.file).toBe(expectedFile);
      expect(updated.system.components[0].origin.file).toBe(expectedFile);

      // No leftover atomic temp files in the code project directory.
      const entries = await readdir(codeDir);
      expect(entries.some(name => name.startsWith('.chort-') && name.endsWith('.tmp'))).toBe(false);

      // Workspace listing reflects the updated draftFile link.
      const listed = await ws.files.list();
      expect(listed.find(f => f.file === 'Site.chort-code')?.draftFile).toBe(expectedFile);
    } finally {
      await ws.open.close();
      ws.turns.close();
    }
  });

  it('socket handles ws and wss errors without crashing core on bad frames', async () => {
    const ws = await makeWorkspace();
    const api = createApi({ root: ws.root, port: 0, files: ws.files, open: ws.open, agents: ws.agents, assets: ws.assets });
    const server = await createHttp({ port: 0, api: (method, args) => api(method, args) });
    const port = (server.address() as AddressInfo).port;
    const socket = createSocket({ server, open: ws.open, events: ws.events, turns: ws.turns, focus: ws.focus, guard: headers => guard({ headers }, port) });

    const uncaught: Error[] = [];
    const onUncaught = (err: Error) => { uncaught.push(err); };
    process.on('uncaughtException', onUncaught);

    try {
      // Emitting an error on wss does not crash.
      expect(() => socket.wss.emit('error', new Error('synthetic wss error'))).not.toThrow();

      // Send a raw WebSocket handshake followed by an invalid frame (reserved bit RSV1 set without extension + unmasked).
      await new Promise<void>((resolve, reject) => {
        const raw = createConnection({ host: '127.0.0.1', port }, () => {
          const key = Buffer.from('0123456789abcdef').toString('base64');
          raw.write(
            `GET /ws HTTP/1.1\r\n` +
            `Host: 127.0.0.1:${port}\r\n` +
            `Upgrade: websocket\r\n` +
            `Connection: Upgrade\r\n` +
            `Sec-WebSocket-Key: ${key}\r\n` +
            `Sec-WebSocket-Version: 13\r\n\r\n`,
          );
        });
        let upgraded = false;
        raw.on('data', chunk => {
          if (!upgraded && chunk.toString().includes('101 Switching Protocols')) {
            upgraded = true;
            // Bad frame: FIN=1, RSV1=1 (0xc1), MASK=0, payload len=4 -> protocol error in ws.
            raw.write(Buffer.from([0xc1, 0x04, 0x62, 0x61, 0x64, 0x21]));
          }
        });
        raw.on('close', () => resolve());
        raw.on('error', err => {
          if ((err as NodeJS.ErrnoException).code === 'ECONNRESET') resolve();
          else reject(err);
        });
      });

      // Healthy WebSocket client still works after the bad frame.
      const file = (await ws.files.create('Healthy')).file;
      const client = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise<void>((resolve, reject) => { client.once('open', resolve); client.once('error', reject); });
      const snapshot = new Promise<any>(resolve => client.on('message', bytes => {
        const msg = JSON.parse(bytes.toString());
        if (msg.type === 'snapshot') resolve(msg);
      }));
      client.send(JSON.stringify({ type: 'watch', file }));
      expect((await snapshot).file).toBe(file);
      client.close();
      expect(uncaught).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
      await socket.close();
      await ws.open.close();
      ws.turns.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('glob matcher is linear-time (no ReDoS), preserves literal ?, and find_nodes pre-compiles filters', async () => {
    const ws = await makeWorkspace();
    const file = (await ws.files.create('GlobTest')).file;
    const entry = await ws.open.get(file);
    const pageId = Object.keys(entry.store.snapshot().pages)[0];
    await entry.store.commit(human, 'seed', {
      name: 'batch',
      args: {
        operations: [
          {
            name: 'insertNodes',
            args: {
              parent: pageId,
              nodes: [{
                type: 'frame',
                name: 'Board',
                styles: [['width', '400px'], ['height', '400px']],
                children: [
                  { type: 'text', name: 'Question', text: 'Why?', styles: [['color', 'var(--accent)']] },
                  { type: 'text', name: 'Exclaim', text: 'Why!', styles: [['color', '#ff0000']] },
                  { type: 'text', name: 'Long', text: 'a'.repeat(400), styles: [['background-color', 'rgb(0, 128, 255)']] },
                ],
              }],
            },
          },
          { name: 'setTokens', args: { set: { '--accent': '#ff0000', ['--' + 'a'.repeat(200)]: '#00ff00' } } },
        ],
      },
    });
    const nodes = Object.values(entry.store.snapshot().nodes);
    const qId = nodes.find(n => n.name === 'Question')!.id;
    const eId = nodes.find(n => n.name === 'Exclaim')!.id;
    const lId = nodes.find(n => n.name === 'Long')!.id;

    const worker = fakeWorker({
      textValues: vi.fn(async () => ({ [qId]: 'Why?', [eId]: 'Why!', [lId]: 'a'.repeat(400) })),
      computed: vi.fn(async () => ({
        [qId]: { styles: { color: 'rgb(255, 0, 0)' } },
        [eId]: { styles: { color: 'rgb(255, 0, 0)' } },
        [lId]: { styles: { 'background-color': 'rgb(0, 128, 255)' } },
      })),
    });
    const registry = createToolRegistry({
      files: ws.files, open: ws.open, focus: ws.focus, turns: ws.turns, agents: ws.agents,
      assets: ws.assets,
      workers: { get: () => worker, close: async () => {} } as any,
      fonts: {} as any,
      exporter: {} as any,
    });

    try {
      // Exact existing semantics: ? is literal, * is case-insensitive wildcard.
      const literalQ = JSON.parse((await registry.call('find_nodes', { fileId: file, textValue: 'why?' }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(literalQ.map((n: { id: string }) => n.id)).toEqual([qId]);

      const starMatch = JSON.parse((await registry.call('find_nodes', { fileId: file, textValue: 'WHY*' }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(starMatch.map((n: { id: string }) => n.id).sort()).toEqual([qId, eId].sort());

      // Style filters match authored token, hex color equivalence, and globbed property names.
      const byToken = JSON.parse((await registry.call('find_nodes', { fileId: file, filters: [{ styleName: '*color', styleValue: '--accent' }] }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(byToken.map((n: { id: string }) => n.id)).toEqual([qId]);

      const byHex = JSON.parse((await registry.call('find_nodes', { fileId: file, filters: [{ styleName: 'color', styleValue: '#f00' }] }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(byHex.map((n: { id: string }) => n.id).sort()).toEqual([qId, eId].sort());

      // Adversarial ReDoS pattern finishes in linear time across find_nodes and get_tokens.
      const evilPattern = '*a'.repeat(35) + 'b';
      const started = performance.now();
      const redosText = JSON.parse((await registry.call('find_nodes', { fileId: file, textValue: evilPattern }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(redosText).toEqual([]);
      const redosFilter = JSON.parse((await registry.call('find_nodes', { fileId: file, filters: [{ styleName: evilPattern, styleValue: evilPattern }] }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(redosFilter).toEqual([]);
      const redosTokens = JSON.parse((await registry.call('get_tokens', { fileId: file, namePattern: '--' + evilPattern }, 'Test')).text.split('\n').slice(1).join('\n'));
      expect(redosTokens).toEqual([]);
      expect(performance.now() - started).toBeLessThan(200);
    } finally {
      await ws.open.close();
      ws.turns.close();
    }
  });

  it('setTokens rename preserves $ patterns in markup attributes and validates target token names', () => {
    const doc: Doc = emptyDoc();
    doc.pages.p1 = { id: 'p1', name: 'Page 1', order: 'a0', background: 'var(--old)' };
    doc.tokens['--old'] = '#112233';
    doc.nodes.n1 = {
      id: 'n1', type: 'text', name: 'Copy', parent: 'p1', order: 'a0',
      styles: [['color', 'var(--old)']],
      text: `<span style="content: '$& $$ $1 $\\' $\`'; color: var(--old)">Price</span>`,
    };
    doc.nodes.n2 = {
      id: 'n2', type: 'svg', name: 'Icon', parent: 'p1', order: 'a1',
      styles: [],
      svg: `<svg><rect fill="var(--old)" style="content: '$& $$ $1'; stroke: var(--old)"/></svg>`,
    };

    // parseOperation rejects invalid target token names in rename.
    expect(() => parseOperation('setTokens', { rename: { '--old': '--bad$&' } }, human)).toThrow();
    expect(() => parseOperation('setTokens', { rename: { '--old': '--bad name' } }, human)).toThrow();
    expect(() => parseOperation('setTokens', { rename: { '--old': 'no-dashes' } }, human)).toThrow();

    // Direct applyOperation also rejects invalid target token names.
    expect(() => applyOperation(structuredClone(doc), { name: 'setTokens', args: { rename: { '--old': '--bad$1' } } })).toThrow('Invalid token rename');

    // Valid rename rewrites bindings without expanding $ patterns in markup attributes.
    applyOperation(doc, parseOperation('setTokens', { rename: { '--old': '--new-accent' } }, human));
    expect(doc.tokens['--new-accent']).toBe('#112233');
    expect(doc.tokens['--old']).toBeUndefined();
    expect(doc.nodes.n1.text).toBe(`<span style="content: '$& $$ $1 $\\' $\`'; color: var(--new-accent)">Price</span>`);
    expect(doc.nodes.n2.svg).toBe(`<svg><rect fill="var(--new-accent)" style="content: '$& $$ $1'; stroke: var(--new-accent)"/></svg>`);
  });

  it('depth.save validates dataUrl, preserves shared/concurrent assets on rollback, and HTTP refuses model traversal', async () => {
    const ws = await makeWorkspace();
    const cacheDir = await mkdtemp(join(tmpdir(), 'chort-depth-cache-'));
    dirs.push(cacheDir);
    await writeFile(join(cacheDir, 'secret.txt'), 'top-secret');
    const depthModels = createDepthModels({ cacheDir });
    const api = createApi({ root: ws.root, port: 0, files: ws.files, open: ws.open, agents: ws.agents, assets: ws.assets, depthModels });
    const server = await createHttp({ port: 0, api: (method, args) => api(method, args), depthModel: name => depthModels.resolve(name) });
    const port = (server.address() as AddressInfo).port;

    try {
      // HTTP /models/depth-anything-v2-small/ refuses path traversal.
      for (const badPath of ['/models/depth-anything-v2-small/../secret.txt', '/models/depth-anything-v2-small/%2e%2e%2fsecret.txt']) {
        const res = await fetch(`http://127.0.0.1:${port}${badPath}`);
        expect(res.status).toBe(404);
      }

      const file = (await ws.files.create('DepthFile')).file;
      const fileDir = ws.files.path(file);
      const entry = await ws.open.get(file);
      const pageId = Object.keys(entry.store.snapshot().pages)[0];
      const origImg = await ws.assets.ingestBytes(makePng(10), fileDir, 'image/png');
      expect(origImg.created).toBe(true);
      const secondIngest = await ws.assets.ingestBytes(makePng(10), fileDir, 'image/png');
      expect(secondIngest.created).toBe(false);

      // Insert an image node and a box sharing a CSS background-image asset + comment attachment.
      const sharedPng = makePngDataUrl(20);
      const sharedAsset = await ws.assets.ingest(sharedPng, fileDir);
      expect(sharedAsset.created).toBe(true);
      await entry.store.commit(human, 'seed', {
        name: 'insertNodes',
        args: {
          parent: pageId,
          nodes: [{
            type: 'frame',
            name: 'Board',
            styles: [['width', '400px'], ['height', '400px']],
            children: [
              { type: 'image', name: 'Photo', src: origImg.url, styles: [['width', '200px'], ['height', '200px']] },
              { type: 'frame', name: 'Card', styles: [['background-image', `url(${sharedAsset.url})`]] },
            ],
          }],
        },
      });
      const photoId = Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Photo')!.id;
      const cardId = Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Card')!.id;
      await entry.store.commit(human, 'comment', parseOperation('addComment', {
        nodeId: cardId, offset: { x: 1, y: 1 }, text: 'ref', attachments: [{ url: sharedAsset.url, name: 'shared.png' }],
      }, human));

      // Invalid data URL is rejected.
      await expect(api('depth.save', { file, nodeId: photoId, dataUrl: 'data:image/jpeg;base64,AAAA' })).rejects.toThrow('base64 PNG');

      // Valid depth.save persists depthSrc and applies depth-relight shader.
      const validDepthUrl = makePngDataUrl(30);
      const saved = await api('depth.save', { file, nodeId: photoId, dataUrl: validDepthUrl, expectedSrc: origImg.url });
      const savedBody = saved.body as { depthSrc: string; rev: number };
      expect(savedBody.depthSrc).toMatch(/^assets\/[a-f0-9]{64}\.png$/);
      expect(existsSync(join(fileDir, savedBody.depthSrc))).toBe(true);
      const updatedNode = entry.store.snapshot().nodes[photoId];
      expect(updatedNode.depthSrc).toBe(savedBody.depthSrc);
      expect(updatedNode.shader?.kind).toBe('depth-relight');

      // Rollback when expectedSrc mismatches during commit: pre-existing shared CSS/attachment asset is NOT unlinked.
      const altImg = await ws.assets.ingestBytes(makePng(40), fileDir, 'image/png');
      const origIngest = ws.assets.ingest;
      const raceAssets = {
        ...ws.assets,
        ingest: async (src: string, dir: string, signal?: AbortSignal, origin?: string) => {
          const result = await origIngest(src, dir, signal, origin);
          // Simulate concurrent src change after ingest and before depth.save commits.
          await entry.store.commit(human, 'race-src', parseOperation('setImage', { updates: [{ id: photoId, src: altImg.url }] }, human));
          return result;
        },
      };
      const raceApi = createApi({ root: ws.root, port, files: ws.files, open: ws.open, agents: ws.agents, assets: raceAssets, depthModels });
      await expect(raceApi('depth.save', { file, nodeId: photoId, dataUrl: sharedPng, expectedSrc: origImg.url })).rejects.toThrow('Image source changed');
      expect(existsSync(sharedAsset.path)).toBe(true);

      // Rollback when a brand-new asset is ingested AND no node/style/comment references it: file IS unlinked.
      const brandNewUrl = makePngDataUrl(50);
      let brandNewPath = '';
      const rollbackAssets = {
        ...ws.assets,
        ingest: async (src: string, dir: string, signal?: AbortSignal, origin?: string) => {
          const result = await origIngest(src, dir, signal, origin);
          brandNewPath = result.path;
          await entry.store.commit(human, 'race-src-2', parseOperation('setImage', { updates: [{ id: photoId, src: origImg.url }] }, human));
          return result;
        },
      };
      const rollbackApi = createApi({ root: ws.root, port, files: ws.files, open: ws.open, agents: ws.agents, assets: rollbackAssets, depthModels });
      await expect(rollbackApi('depth.save', { file, nodeId: photoId, dataUrl: brandNewUrl, expectedSrc: altImg.url })).rejects.toThrow('Image source changed');
      expect(brandNewPath).not.toBe('');
      expect(existsSync(brandNewPath)).toBe(false);

      // Rollback when a brand-new asset is concurrently referenced in CSS background-image before commit fails: file IS preserved!
      const concurrentUrl = makePngDataUrl(60);
      let concurrentPath = '';
      const concurrentAssets = {
        ...ws.assets,
        ingest: async (src: string, dir: string, signal?: AbortSignal, origin?: string) => {
          const result = await origIngest(src, dir, signal, origin);
          concurrentPath = result.path;
          await entry.store.commit(human, 'race-ref', {
            name: 'batch',
            args: {
              operations: [
                parseOperation('setImage', { updates: [{ id: photoId, src: altImg.url }] }, human),
                parseOperation('setStyles', { ids: [cardId], set: [['background-image', `url(${result.url})`]] }, human),
              ],
            },
          });
          return result;
        },
      };
      const concurrentApi = createApi({ root: ws.root, port, files: ws.files, open: ws.open, agents: ws.agents, assets: concurrentAssets, depthModels });
      await expect(concurrentApi('depth.save', { file, nodeId: photoId, dataUrl: concurrentUrl, expectedSrc: origImg.url })).rejects.toThrow('Image source changed');
      expect(existsSync(concurrentPath)).toBe(true);
    } finally {
      await ws.open.close();
      ws.turns.close();
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });

  it('SVG sanitizer strips animate/set targeting on* and entity-encoded href/on* attributeName while keeping safe animations', async () => {
    const ws = await makeWorkspace();
    const fileDir = join(ws.root, 'svg-test.chort');
    await mkdir(fileDir);
    const svg = [
      '<svg viewBox="0 0 10 10">',
      '<set attributeName="onclick" to="alert(1)"/>',
      '<animate attributeName="onload" to="alert(1)"/>',
      '<animate attributeName="onbegin" to="alert(1)">inner</animate>',
      '<set attributeName="&#111;nclick" to="alert(1)"/>',
      '<animate attributeName="&#x6f;nload" to="alert(1)"/>',
      '<set attributeName="&#x68;ref" to="javascript:alert(1)"/>',
      '<set attributeName="xlink&colon;href" to="javascript:alert(1)"/>',
      '<set attributeName="x:href" to="javascript:alert(1)"/>',
      '<set attributeName="x&#x3a;href" to="javascript:alert(1)"/>',
      '<set attributeName="  &#111;nmouseover  " to="alert(1)"/>',
      '<rect width="10" height="10"><animate attributeName="opacity" from="0" to="1" dur="1s"/><set attributeName="fill" to="red"/></rect>',
      '</svg>',
    ].join('');
    const ingested = await ws.assets.ingestBytes(Buffer.from(svg), fileDir, 'image/svg+xml');
    const cleaned = await readFile(ingested.path, 'utf8');
    expect(cleaned).not.toMatch(/onclick|onload|onbegin|onmouseover|javascript:|xlink:href|x:href|&#111;|&#x6f;|&#x68;|&colon;|&#x3a;/i);
    expect(cleaned).not.toContain('inner');
    expect(cleaned).toContain('attributeName="opacity"');
    expect(cleaned).toContain('attributeName="fill"');
    await ws.open.close();
    ws.turns.close();
  });

  it('set_shader cleans up newly generated depth PNGs when entries are skipped or commit fails', async () => {
    const ws = await makeWorkspace();
    const file = (await ws.files.create('ShaderCleanup')).file;
    const fileDir = ws.files.path(file);
    const entry = await ws.open.get(file);
    const pageId = Object.keys(entry.store.snapshot().pages)[0];
    const imgA = await ws.assets.ingestBytes(makePng(70), fileDir, 'image/png');
    const imgB = await ws.assets.ingestBytes(makePng(71), fileDir, 'image/png');
    const imgAlt = await ws.assets.ingestBytes(makePng(72), fileDir, 'image/png');
    await entry.store.commit(human, 'seed', {
      name: 'insertNodes',
      args: {
        parent: pageId,
        nodes: [{
          type: 'frame',
          name: 'Board',
          styles: [['width', '400px'], ['height', '400px']],
          children: [
            { type: 'image', name: 'ImgA', src: imgA.url, styles: [['width', '100px'], ['height', '100px']] },
            { type: 'image', name: 'ImgB', src: imgB.url, styles: [['width', '100px'], ['height', '100px']] },
          ],
        }],
      },
    });
    const allNodes = Object.values(entry.store.snapshot().nodes);
    const idA = allNodes.find(n => n.name === 'ImgA')!.id;
    const idB = allNodes.find(n => n.name === 'ImgB')!.id;

    let ingestStep = 0;
    const depthUrls: Record<string, string> = {
      [imgA.url]: makePngDataUrl(80),
      [imgB.url]: makePngDataUrl(81),
      [imgAlt.url]: makePngDataUrl(90),
    };
    const origIngest = ws.assets.ingest;
    const raceAssets = {
      ...ws.assets,
      ingest: async (src: string, dir: string, signal?: AbortSignal, origin?: string) => {
        const result = await origIngest(src, dir, signal, origin);
        ingestStep++;
        if (ingestStep === 1) {
          // Concurrent change on ImgA's src after ingest so ImgA is skipped during commit while ImgB commits.
          await entry.store.commit(human, 'swap-a', parseOperation('setImage', { updates: [{ id: idA, src: imgAlt.url }] }, human));
        } else if (ingestStep === 3) {
          // Concurrent rev bump before commit so expectedRev conflicts and fails commit.
          await entry.store.commit(human, 'bump-rev', parseOperation('renameNodes', { ids: [idA], name: 'ImgA2' }, human));
        }
        return result;
      },
    };
    const worker = fakeWorker({
      estimateDepth: vi.fn(async (src: string) => ({ dataUrl: depthUrls[src] ?? makePngDataUrl(82), provider: 'wasm' as const, width: 4, height: 4, ms: 1 })),
    });
    const depthModels = { ensure: vi.fn(async () => ({ ready: true as const, modelId: 'test', cachedBytes: 1 })) } as any;
    const registry = createToolRegistry({
      files: ws.files, open: ws.open, focus: ws.focus, turns: ws.turns, agents: ws.agents,
      assets: raceAssets, depthModels,
      workers: { get: () => worker, close: async () => {} } as any,
      fonts: {} as any,
      exporter: {} as any,
    });

    try {
      // Read nodes first so field-check allows set_shader.
      await registry.call('get_node_info', { fileId: file, nodeIds: [idA, idB] }, 'Test', undefined, 's1');
      const res = await registry.call('set_shader', {
        fileId: file,
        nodeIds: [idA, idB],
        shader: { kind: 'depth-relight' },
      }, 'Test', undefined, 's1');
      const body = JSON.parse(res.text.split('\n').slice(1).join('\n'));
      expect(Object.keys(body.depth)).toEqual([idB]);
      const assetsDir = join(fileDir, 'assets');
      const filesAfterSkip = await readdir(assetsDir);
      // ImgB's depth PNG is kept; ImgA's skipped depth PNG was cleaned up!
      expect(filesAfterSkip).toContain(body.depth[idB].replace(/^assets\//, ''));
      expect(filesAfterSkip).toHaveLength(4); // imgA, imgB, imgAlt, depthB only (no leaked depthA)

      // Now test failed commit (expectedRev mismatch triggered after ingest): newly generated depth PNG is cleaned up.
      const beforeFail = new Set(await readdir(assetsDir));
      const revNow = entry.store.rev;
      await expect(registry.call('set_shader', {
        fileId: file,
        nodeIds: [idA],
        shader: { kind: 'depth-relight' },
        generateDepth: true,
        expectedRev: revNow,
      }, 'Test', undefined, 's1')).rejects.toThrow(/revision conflict/i);
      const afterFail = new Set(await readdir(assetsDir));
      expect([...afterFail].sort()).toEqual([...beforeFail].sort());
      // Concurrent identical-bytes ingest invalidates first caller's rollback claim so shared asset stays on disk.
      const claimA = await ws.assets.ingestBytes(makePng(99), fileDir, 'image/png');
      expect(claimA.created).toBe(true);
      expect(ws.assets.canDelete(claimA.path, claimA.claim)).toBe(true);
      const claimB = await ws.assets.ingestBytes(makePng(99), fileDir, 'image/png');
      expect(claimB.created).toBe(false);
      expect(ws.assets.canDelete(claimA.path, claimA.claim)).toBe(false);
    } finally {
      await ws.open.close();
      ws.turns.close();
    }
  });
});
