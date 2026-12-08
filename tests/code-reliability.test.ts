import { afterEach, beforeEach, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createApplication } from '../src/core/main.ts';
import { createCode } from '../src/core/code/service.ts';
import type { createRuntimes } from '../src/core/code/runtime.ts';
import { reviewBoard, withReviewBrowser } from '../src/core/worker/code-board.ts';
import { createEvents } from '../src/core/events.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';

async function freeCodePort() {
  const socket = createNetServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

const run = promisify(execFile);
const exists = (p: string) => access(p).then(() => true, () => false);

function makeVp8(width: number, height: number) {
  const buf = Buffer.alloc(34);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(26, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8 ', 12, 'ascii');
  buf.writeUInt32LE(14, 16);
  buf[23] = 0x9d; buf[24] = 0x01; buf[25] = 0x2a;
  buf.writeUInt16LE(width & 0x3fff, 26);
  buf.writeUInt16LE(height & 0x3fff, 28);
  return buf;
}

function pngSize(buf: Buffer) {
  if (buf.length < 24 || buf.toString('ascii', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

async function installMockVite(dir: string) {
  const viteDir = join(dir, 'node_modules/vite');
  await mkdir(join(viteDir, 'dist/client'), { recursive: true });
  await writeFile(join(viteDir, 'package.json'), JSON.stringify({ name: 'vite', version: '8.0.0', type: 'module', main: './index.js' }));
  await writeFile(join(viteDir, 'index.js'), [
    "import { createServer as http } from 'node:http';",
    "import { join } from 'node:path';",
    "export const version = '8.0.0';",
    "export const createLogger = () => ({ error() {} });",
    "export async function createServer({ root, plugins }) {",
    "  const fns = [], watchFns = [], invalidated = [], reloaded = [];",
    "  const cssMod = { id: join(root, 'tokens.css'), file: join(root, 'tokens.css') };",
    "  const virtualMods = new Map();",
    "  const fileToModulesMap = new Map([[cssMod.file, new Set([cssMod])], [join(root, 'node_modules/pkg/a.css'), new Set([{ id: 'nm' }])]]);",
    "  const moduleGraph = {",
    "    fileToModulesMap,",
    "    getModuleById(id) { return virtualMods.get(id); },",
    "    invalidateModule(mod) { invalidated.push(mod.id); },",
    "  };",
    "  const loadVirtual = async (id) => { for (const p of plugins) { const out = await p.load?.(id); if (out !== undefined) return out; } };",
    "  const httpServer = http(async (req, res) => {",
    "    if (req.url === '/__test-state') {",
    "      res.writeHead(200, { 'content-type': 'application/json' });",
    "      res.end(JSON.stringify({ invalidated, reloaded }));",
    "      return;",
    "    }",
    "    if (req.url?.startsWith('/__test-watch?')) {",
    "      const u = new URL(req.url, 'http://127.0.0.1');",
    "      for (const fn of watchFns) fn(u.searchParams.get('event'), join(root, u.searchParams.get('path')));",
    "      res.writeHead(200); res.end('ok'); return;",
    "    }",
    "    if (req.url?.startsWith('/__test-virtual?')) {",
    "      const id = '\\0' + new URL(req.url, 'http://127.0.0.1').searchParams.get('id');",
    "      virtualMods.set(id, { id });",
    "      res.writeHead(200, { 'content-type': 'text/plain' });",
    "      res.end(String(await loadVirtual(id) ?? ''));",
    "      return;",
    "    }",
    "    let i = 0;",
    "    const next = () => { const fn = fns[i++]; if (fn) fn(req, res, next); else { res.statusCode = 200; res.end('ok'); } };",
    "    next();",
    "  });",
    "  const server = {",
    "    httpServer, moduleGraph,",
    "    async reloadModule(mod) { reloaded.push(mod.id); },",
    "    middlewares: { use(fn) { fns.push(fn); } },",
    "    watcher: { on(_ev, fn) { watchFns.push(fn); } },",
    "    ws: { on() {} },",
    "    transformIndexHtml: async (_u, h) => h,",
    "    listen: () => new Promise(r => httpServer.listen(0, '127.0.0.1', r)),",
    "    close: () => new Promise(r => httpServer.close(() => r())),",
    "  };",
    "  for (const p of plugins) p.configureServer?.(server);",
    "  return server;",
    "}",
  ].join('\n'));
}

let root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-code-rel-')));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('invalidates CSS on file add/mount, invalidates virtual board modules on manifest change, and restarts on lockfile change', async () => {
  const app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
  try {
    const { file } = (await app.api('code/create', { name: 'Live' })).body as { file: string };
    const dir = join(root, file);
    await installMockVite(dir);
    await app.api('code/trust', { file });
    const started = (await app.api('code/start', { file })).body as { origin: string; boards: { id: string; url: string }[] };
    const bundle = new URL(started.boards[0].url).searchParams.get('bundle')!;

    // First mount registers virtual entry and invalidates local CSS (never node_modules CSS).
    const mount1 = await (await fetch(`${started.origin}/__mount/welcome.js?bundle=${bundle}`)).text();
    const virtualId = /import\("\/@id\/([^"]+)"\)/.exec(mount1)![1];
    const code1 = await (await fetch(`${started.origin}/__test-virtual?id=${encodeURIComponent(virtualId)}`)).text();
    expect(code1).toContain('m?.["Welcome"]');

    // Updating chort.json export invalidates the cached virtual module so the next load serves the new export.
    const manifest = JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8'));
    manifest.boards[0].export = 'UpdatedBoard';
    await writeFile(join(dir, 'chort.json'), JSON.stringify(manifest));
    await fetch(`${started.origin}/__mount/welcome.js?bundle=${bundle}`);
    const code2 = await (await fetch(`${started.origin}/__test-virtual?id=${encodeURIComponent(virtualId)}`)).text();
    expect(code2).toContain('m?.["UpdatedBoard"]');

    // Adding a new .tsx file triggers reloadModule on tokens.css so Tailwind rescans new utilities.
    await fetch(`${started.origin}/__test-watch?event=add&path=sections/NewCard.tsx`);
    const state = await (await fetch(`${started.origin}/__test-state`)).json() as { invalidated: string[]; reloaded: string[] };
    expect(state.invalidated).toContain(join(dir, 'tokens.css'));
    expect(state.invalidated).toContain('\0' + virtualId);
    expect(state.invalidated).not.toContain('nm');
    expect(state.reloaded).toContain(join(dir, 'tokens.css'));

    // Changing package-lock.json triggers automatic runner restart on the next start.
    await writeFile(join(dir, 'package-lock.json'), JSON.stringify({ name: 'live', lockfileVersion: 3, packages: { '': {} } }));
    const restarted = (await app.api('code/start', { file })).body as { origin: string };
    expect(restarted.origin).not.toBe(started.origin);

    // Explicit code/restart stops and relaunches cleanly.
    const explicit = (await app.api('code/restart', { file })).body as { running: boolean; origin: string | null };
    expect(explicit.running).toBe(true);
    expect(explicit.origin).toBeTruthy();
    expect(explicit.origin).not.toBe(restarted.origin);
  } finally {
    await app.close();
  }
});

it('normalizes absolute --file paths, exposes status/stop/restart, and returns clean JSON errors from CLI and HTTP', async () => {
  const port = await freeCodePort();
  const app = await createApplication({ workspace: root, dev: false, port });
  const cli = fileURLToPath(new URL('../bin/chort.mjs', import.meta.url));
  const runCli = (args: string[]) => run(process.execPath, [cli, ...args], { env: { ...process.env, CHORT_PORT: String(port) } });
  try {
    const { file } = (await app.api('code/create', { name: 'CliTest' })).body as { file: string };
    const abs = join(root, file);
    await installMockVite(abs);
    await app.api('code/trust', { file });

    // Classic open rejects .chort-code with actionable CLI + MCP guidance while retaining code/open.
    await expect(app.open.get(file)).rejects.toThrow(/chort code.*\?profile=code.*code\/open/);

    // Absolute --file with trailing slash works seamlessly.
    const boardsRes = await runCli(['code', 'boards', '--file', abs + '/', '--json']);
    expect(JSON.parse(boardsRes.stdout)).toMatchObject({ file, trusted: true });

    // status / restart / stop subcommands work via CLI.
    const restarted = JSON.parse((await runCli(['code', 'restart', abs, '--json'])).stdout);
    expect(restarted.running).toBe(true);
    const status = JSON.parse((await runCli(['code', 'status', '--file', abs, '--json'])).stdout);
    expect(status.running).toBe(true);
    const stopped = JSON.parse((await runCli(['code', 'stop', abs, '--json'])).stdout);
    expect(stopped.running).toBe(false);

    // Invalid Zod viewport returns a readable error string from HTTP and structured JSON with --json.
    const bad = await runCli(['code', 'capture', 'welcome', '--file', abs, '--height', '99999', '--json']).catch(e => e);
    expect(bad.code).toBe(1);
    const parsedErr = JSON.parse(bad.stderr);
    expect(parsedErr.ok).toBe(false);
    expect(parsedErr.error).toMatch(/Invalid request:.*height:/);
    expect(parsedErr.error).not.toMatch(/^\s*\[/);
  } finally {
    await app.close();
  }
});

it('captures full-page screenshots, reports HTTP 4xx/5xx URL + body, and avoids heuristic false positives', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/broken') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html data-chort-ready="true"><body><div id="root">Hi</div><script>fetch("/missing.js").catch(()=>{})</script></body></html>');
      return;
    }
    if (req.url === '/missing.js') {
      res.writeHead(400, { 'content-type': 'text/plain' });
      res.end('Unknown board');
      return;
    }
    if (req.url === '/heuristics') {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end([
        '<html data-chort-ready="true"><head><style>',
        ':root { --fg: oklch(0.2 0.02 250); --bg: #ffffff; }',
        'body { margin: 0; background: var(--bg); color: var(--fg); }',
        '.ellip { width: 60px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }',
        '.media { width: 40px; height: 40px; overflow: hidden; }',
        '.grad { background-image: linear-gradient(90deg, #111, #333); color: #ffffff; }',
        '.muted { color: color-mix(in oklab, var(--fg) 70%, transparent); }',
        '.bad-clip { width: 40px; overflow: hidden; white-space: nowrap; }',
        '.bad-contrast { color: #d8d8d8; background: #ffffff; }',
        '</style></head><body><div id="root">',
        '<p class="ellip" data-chort-src="a.tsx:1:1">Very long truncated title text</p>',
        '<div class="media" data-chort-src="a.tsx:2:1"><svg width="120" height="40"></svg></div>',
        '<p class="grad" data-chort-src="a.tsx:3:1">Gradient heading</p>',
        '<p class="muted" data-chort-src="a.tsx:4:1">Muted token text</p>',
        '<p class="bad-clip" data-chort-src="a.tsx:5:1">Unexpectedly clipped text</p>',
        '<p class="bad-contrast" data-chort-src="a.tsx:6:1">Unreadable text</p>',
        '</div></body></html>',
      ].join(''));
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html data-chort-ready="true"><body style="margin:0"><div id="root" style="height:1600px;background:#fff">Tall page</div></body></html>');
  });
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  try {
    const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    await withReviewBrowser(async browser => {
      // Full-page screenshot extends beyond viewport height.
      const full = await reviewBoard(new URL(base + '/tall'), { width: 320, height: 240 }, [], 'png', browser, false, true);
      expect(pngSize(Buffer.from(full.bytes!))).toEqual({ width: 320, height: 1600 });

      // 4xx/5xx responses include status, path, and response body.
      const broken = await reviewBoard(new URL(base + '/broken'), { width: 320, height: 240 }, [], undefined, browser);
      expect(broken.errors.some(e => e.includes('HTTP 400 /missing.js: Unknown board'))).toBe(true);

      // Heuristics suppress intentional ellipsis, media clips, custom token opacity, and gradient contrast while catching real issues.
      const heur = await reviewBoard(new URL(base + '/heuristics'), { width: 640, height: 480 }, [], undefined, browser);
      const clipped = heur.findings.filter(f => f.rule === 'clipped-content').map(f => f.detail);
      const offToken = heur.findings.filter(f => f.rule === 'off-token-color').map(f => f.detail);
      const contrast = heur.findings.filter(f => f.rule === 'text-contrast').map(f => f.detail);
      expect(clipped).toEqual(['a.tsx:5:1']);
      expect(offToken).not.toContain('a.tsx:4:1');
      expect(offToken).toContain('a.tsx:6:1');
      expect(contrast).toEqual(['a.tsx:6:1']);
    });
  } finally {
    await new Promise<void>(r => server.close(() => r()));
  }
}, 30000);

it('retries 504 Outdated Optimize Dep, prunes orphan board thumbs, refreshes thumbs on external revision, and checks all viewports + system elements', async () => {
  let revision = 1;
  let stops = 0;
  const runtime: ReturnType<typeof createRuntimes> = {
    start: async () => ({ origin: 'http://127.0.0.1:9', bundle: 'stub' }),
    status: () => ({ revision, running: true, origin: 'http://127.0.0.1:9', error: null }),
    origins: () => ['http://127.0.0.1:9'],
    forget: async () => {},
    stop: async () => { stops++; },
    close: async () => [],
  };
  const checked: string[] = [];
  let depFails = 2;
  let thumbRuns = 0;
  const state = createWorkspaceState(root);
  await state.load();
  const files = createFiles({ root, events: createEvents(), state });
  const code = createCode({
    files, state, template: join(process.cwd(), 'templates/code'), parents: ['http://127.0.0.1:4117'],
    runtime, thumbDelay: 5,
    reviewBoard: async (url, view, _steps, format, _browser, withThumb, fullPage) => {
      if (format === 'png') {
        if (depFails-- > 0) return { errors: ['HTTP 504 /node_modules/.vite/deps/react.js: Outdated Optimize Dep'], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined };
        const img = makeVp8(view.width, fullPage ? 2000 : view.height);
        return { errors: [], findings: [], bytes: img, thumbnail: withThumb ? img : undefined, boardThumbnail: withThumb ? img : undefined };
      }
      if (format === 'webp') {
        thumbRuns++;
        const img = makeVp8(view.width, view.height);
        return { errors: [], findings: [], bytes: img, thumbnail: img, boardThumbnail: img };
      }
      checked.push(`${url.pathname}@${view.width}x${view.height}`);
      const isMobile = view.width === 390;
      const isEl = url.pathname.startsWith('/__element/');
      return {
        errors: isEl ? ['Element exploded'] : [],
        findings: isMobile ? [{ rule: 'horizontal-overflow', detail: 'html' }] : [],
        bytes: undefined, thumbnail: undefined, boardThumbnail: undefined,
      };
    },
  });
  try {
    const { file } = await code.call('create', { name: 'Multi' }) as { file: string };
    const dir = join(root, file);
    await mkdir(join(dir, 'node_modules/typescript/bin'), { recursive: true });
    await writeFile(join(dir, 'node_modules/typescript/bin/tsc'), '');
    await writeFile(join(dir, 'chort.json'), JSON.stringify({
      version: 1,
      boards: [{ id: 'home', name: 'Home', module: 'boards/welcome.board.tsx', export: 'Welcome', viewports: [{ width: 1440, height: 900 }, { width: 390, height: 844 }] }],
      system: { elements: [{ id: 'btn', name: 'Button', module: 'boards/welcome.board.tsx', export: 'Welcome' }] },
    }));
    await mkdir(join(dir, '.cache'), { recursive: true });
    await writeFile(join(dir, '.cache/board-deleted.webp'), makeVp8(400, 300));
    await code.call('trust', { file });

    // start prunes orphan board-deleted.webp and generates live thumb.
    await code.call('start', { file });
    await new Promise(r => setTimeout(r, 30));
    expect(await exists(join(dir, '.cache/board-deleted.webp'))).toBe(false);
    expect(await exists(join(dir, '.cache/board-home.webp'))).toBe(true);
    expect(thumbRuns).toBe(1);

    // Advancing runner revision (external disk edit) causes status to trigger a background thumb refresh.
    revision = 2;
    await code.call('status', { file });
    await new Promise(r => setTimeout(r, 30));
    expect(thumbRuns).toBe(2);

    // capture retries 504 Outdated Optimize Dep (same runner, then restart) and supports fullPage + height 6000.
    const cap = await code.call('capture', { file, boardId: 'home', height: 6000, fullPage: true }) as { path: string; fullPage?: boolean };
    expect(stops).toBe(1);
    expect(cap.fullPage).toBe(true);
    expect(cap.path).toMatch(/capture-home-1440x6000-full\.png$/);

    // check inspects both desktop + mobile viewports AND system.elements.
    const report = await code.call('check', { file }) as { ok: boolean; boards: { boardId: string; findings: { rule: string; detail: string }[] }[]; elements?: { elementId: string; errors: string[] }[] };
    expect(checked).toEqual(['/__board/home@1440x900', '/__board/home@390x844', '/__element/btn@960x320']);
    expect(report.ok).toBe(false);
    expect(report.boards[0].findings).toEqual([{ rule: 'horizontal-overflow', detail: 'html (390x844)' }]);
    expect(report.elements).toEqual([{ elementId: 'btn', errors: ['Element exploded'], findings: [] }]);
  } finally {
    await code.close();
  }
});
