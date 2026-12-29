import { id as boardIdSchema } from '../shared/code.ts';
import { createCode } from './code/service.ts';
import { isCodePath } from '../shared/document-path.ts';
import { mkdir } from 'node:fs/promises';
import { readFile, realpath } from 'node:fs/promises';
import { mkdirSync, realpathSync } from 'node:fs';
import { acquireWorkspaceLock, parseWorkspaceLock, releaseWorkspaceLock } from '../../electron/lock.mjs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Server } from 'node:http';
import { DEFAULT_PORT } from '../shared/config.ts';
import { createEvents } from './events.ts';
import { createHttp, guard } from './http.ts';
import { createApi } from './api.ts';
import { createWorkspaceState } from './workspace/state.ts';
import { upgradeWorkspaceMetadata } from './workspace/metadata.ts';
import { createFiles } from './workspace/files.ts';
import { createOpenDocuments } from './workspace/open.ts';
import { createTurns } from './turns.ts';
import { createAgents } from './agents.ts';
import { createSocket } from './socket.ts';
import { createFocus } from './focus.ts';
import { createWorkerManager } from './worker/bridge.ts';
import { createAssets } from './assets.ts';
import { createDepthModels } from './depth.ts';
import { createFonts } from './fonts.ts';
import { createIcons } from './icons.ts';
import { createExporter } from './export.ts';
import { createThumbs } from './thumbs.ts';
import { createToolRegistry } from './tools/registry.ts';
import { createMcp } from './mcp.ts';
import { createImporter } from './import.ts';
import { firstPage } from '../shared/pages.ts';
import { appRoot } from './root.ts';
import { captureLogs, systemInfo } from './report.ts';
import { createTelemetry } from './telemetry.ts';
import { chrome } from './worker/browser.ts';
import {
  clampInt,
  classifyErrorKind,
  normalizeApiMethod,
  normalizeBrowserName,
  normalizeClientId,
  normalizeExportFormat,
  normalizeTemplate,
} from '../shared/telemetry.ts';

export async function createApplication(options: { workspace: string; port: number; root?: string; browserPort?: number; browserOrigin?: string; dev?: boolean; now?: () => number }) {
  const { workspace, port: fixedPort } = options;
  if (!Number.isInteger(fixedPort) || fixedPort < 1 || fixedPort > 65535) throw Error('Invalid chort port');
  const root = appRoot(options.root);
  captureLogs();
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  const version = String(pkg.version);
  const system = systemInfo(root, pkg);
  const mode = process.env.CHORT_TELEMETRY_MODE === 'desktop' ? 'desktop' : 'cli';
  const telemetry = createTelemetry({ system, dev: options.dev, now: options.now });
  await mkdir(workspace, { recursive: true });
  const workspaceRoot = await realpath(workspace);
  const metadata = await upgradeWorkspaceMetadata(workspace);
  const events = createEvents();
  const state = createWorkspaceState(workspace, metadata);
  await state.load();
  let open: ReturnType<typeof createOpenDocuments>;
  const focus = createFocus();
  const assets = createAssets({ root: workspace });
  const depthModels = createDepthModels();
  let workers: ReturnType<typeof createWorkerManager>;
  const fonts = createFonts({ root: workspace, metadata, localFonts: () => workers.localFonts() });
  const icons = createIcons({ root: workspace, metadata });
  workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${fixedPort}`, assetPrefix: file => `/files/${encodeURIComponent(file)}/assets/`, onCrash: reason => telemetry.track('worker_crash', { reason }), ensureFonts: async found => {
    const generic = new Set(['arial', 'helvetica', 'times new roman', 'serif', 'sans-serif', 'monospace', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace']);
    const families = new Map<string, Set<number>>();
    for (const { family, weight } of found) if (!generic.has(family.toLowerCase())) {
      const weights = families.get(family) ?? new Set<number>(); weights.add(weight); families.set(family, weights);
    }
    const rules = await Promise.all([...families].sort(([a], [b]) => a < b ? -1 : 1).map(async ([family, weights]) => fonts.ensure(family, [...weights].sort()).catch(() => '')));
    return rules.filter(Boolean).join('\n');
  } });
  const capture = async (file: string, nodeId: string, format: 'png' | 'jpg' | 'webp' | 'pdf' | 'svg', scale: number, options?: { transparent?: boolean; maxLongEdge?: number; maxAspect?: number; region?: { x: number; y: number; width: number; height: number }; state?: string; theme?: string }) => {
    const entry = await open.get(file);
    return entry.store.run(() => workers.capture(file, nodeId, format, scale, options));
  };
  // Same per-document queue as captures, so thumbnails and other exports cannot interleave frames.
  const record = async (file: string, nodeId: string, format: 'mp4' | 'webm', scale: number, seconds: number) => (await open.get(file)).store.run(() => workers.record(file, nodeId, format, scale, seconds));
  const exporter = createExporter({ capture, record });
  const thumbs = createThumbs({ root: workspace, capture, emitFiles: () => events.emit('files', {}), onError: error => console.error('Thumbnail:', error) });
  const files = createFiles({ root: workspace, events, state, flush: file => open.flush(file), exclusive: (file, fn) => open.exclusive(file, fn), rekey: async (from, to) => { if (isCodePath(from)) await code.runtime.forget(join(workspaceRoot,from)); await open.move(from, to); focus.move(from, to); turns.rekey(from, to); thumbs.rekey(from, to); } });
  await files.upgradeLegacyDocuments();
  open = createOpenDocuments({ files, state, events, worker: (file, doc) => Promise.resolve(workers.open(file, doc)), onCommit: (file, doc) => {
    const page = firstPage(doc)?.id;
    const first = Object.values(doc.nodes).find(node => node.parent === page) ?? Object.values(doc.nodes).find(node => Object.hasOwn(doc.pages, node.parent) && !doc.pages[node.parent].archive);
    thumbs.schedule(file, doc.thumbnail && doc.nodes[doc.thumbnail] ? doc.thumbnail : first?.id);
  } });
  const turns = createTurns({ events, now: options.now, doc: file => open.current(file) });
  const agents = createAgents({ events, state, root, now: options.now ? () => new Date(options.now!()) : undefined, turn: id => { const turn = turns.forActor(id); return turn ? { file: turn.file, status: turn.status, targets: turn.targets } : null; } });
  const parents = [fixedPort, options.browserPort].filter(Boolean).flatMap(p => ['http://127.0.0.1:'+p,'http://localhost:'+p]);
  if (options.browserOrigin) parents.push(options.browserOrigin);
  const sanitize = async (file: string, items: { id: string; text?: string; svg?: string }[]) => {
    const worker = workers.get(file);
    if (!worker) return Object.fromEntries(items.map(item => [item.id, item.text !== undefined ? { text: item.text } : { svg: item.svg }]));
    return (await open.get(file)).store.run(() => worker.sanitizeMarkupBatch(items));
  };
  const importer = createImporter({ files, open, workers, assets });
  const fontSource = (family: string) => fonts.info(family).then(info => (info as { source?: string })?.source, () => undefined);
  const code: ReturnType<typeof createCode> = createCode({
    files, state, parents, template: join(root,'templates/code'),
    open: () => open, assets, exporter, captureDoc: workers.captureDoc, sanitize, fontSource, fonts, importer,
    emitFiles: () => events.emit('files', {}),
    emitComment: event => events.emit('codeComment', event),
    emitSelection: event => events.emit('codeSelection', event),
    emitEdit: event => events.emit('codeEdit', event),
  });
  const rawApi = createApi({ workers, code, events, telemetry, root: workspace, assets, depthModels, port: fixedPort, version, system, files, open, agents, turns, fonts, exporter, importer, sanitize, captureDoc: workers.captureDoc });
  const CODE_TRACKED = new Set(['setup-inspect', 'setup-open', 'link', 'trust', 'project-mode', 'preview', 'check', 'finish']);
  const IMPORT_KIND: Record<string, string> = { 'files.importPaper': 'paper', 'nodes.import': 'html', 'nodes.snapshot': 'url_snapshot', 'tokens.importCss': 'css_tokens', 'files.importFrom': 'from_doc' };
  const api: typeof rawApi = async (method, args, signal) => {
    const t0 = Date.now();
    const a = (args && typeof args === 'object' && !Array.isArray(args)) ? args as Record<string, unknown> : {};
    if (!method.startsWith('telemetry.')) telemetry.recordApiCall();
    try {
      const result = await rawApi(method, args, signal);
      const ms = clampInt(Date.now() - t0, 0, 3_600_000);
      const body = result.body as Record<string, unknown> | undefined;
      if (method === 'agents.connect' && body && typeof body.outcome === 'string') {
        telemetry.track('agent_connect', { client_id: normalizeClientId(a.id), profile: a.profile === 'code' ? 'code' : 'default', outcome: body.outcome });
      } else if (method === 'files.create') {
        telemetry.track('file_created', { kind: 'draft', template: normalizeTemplate(a.template ?? 'blank') });
      } else if (method === 'code/create') {
        telemetry.track('file_created', { kind: 'code', template: 'code' });
      } else if (method in IMPORT_KIND && !(method === 'files.importFrom' && a.preview === true)) {
        telemetry.track('import_used', { kind: IMPORT_KIND[method], ok: true, duration_ms: ms });
      } else if (method === 'export') {
        const scale = typeof a.scale === 'number' && Number.isInteger(a.scale) && a.scale >= 1 && a.scale <= 4 ? a.scale : undefined;
        telemetry.track('export_used', { format: normalizeExportFormat(a.format), ok: true, duration_ms: ms, ...(scale ? { scale } : {}) });
      } else if (method === 'export.handoff') {
        telemetry.track('export_used', { format: 'handoff', ok: true, duration_ms: ms });
      } else if (method === 'nodes.check') {
        const issues = clampInt(Array.isArray(body?.issues) ? body.issues.length : 0, 0, 10_000);
        telemetry.track('design_check', { mobile: a.mobile === true, issue_count: issues, ok: true });
      } else if (method.startsWith('code/') && CODE_TRACKED.has(method.slice(5))) {
        const action = method.slice(5).replace(/-/g, '_');
        telemetry.track('code_action', { action, ok: true, duration_ms: ms });
      } else if (method === 'history.diff') {
        telemetry.trackFeatureOnce('history_diff');
      } else if (method === 'depth.prepare' || method === 'depth.save') {
        telemetry.trackFeatureOnce('depth');
      } else if (method === 'report.send') {
        telemetry.track('feature_used', { feature: 'report_sent' });
      }
      if (method === 'info.get' && result.body && typeof result.body === 'object') {
        return { ...result, body: { ...result.body, port: fixedPort, defaultPort: DEFAULT_PORT } };
      }
      return result;
    } catch (error) {
      if (!signal?.aborted && method !== 'wait' && telemetry.state().enabled) {
        const ms = clampInt(Date.now() - t0, 0, 3_600_000);
        const errorKind = classifyErrorKind(error);
        if (method in IMPORT_KIND) telemetry.track('import_used', { kind: IMPORT_KIND[method], ok: false, duration_ms: ms, error_kind: errorKind });
        else if (method === 'export') telemetry.track('export_used', { format: normalizeExportFormat(a.format), ok: false, duration_ms: ms, error_kind: errorKind });
        else if (method === 'export.handoff') telemetry.track('export_used', { format: 'handoff', ok: false, duration_ms: ms, error_kind: errorKind });
        else if (method === 'nodes.check') telemetry.track('design_check', { mobile: a.mobile === true, issue_count: 0, ok: false });
        else if (method.startsWith('code/') && CODE_TRACKED.has(method.slice(5))) telemetry.track('code_action', { action: method.slice(5).replace(/-/g, '_'), ok: false, duration_ms: ms, error_kind: errorKind });
        const expectedFontMiss = method === 'fonts.info' && error instanceof Error && /^Unknown font family\b/.test(error.message);
        if (!method.startsWith('telemetry.') && !expectedFontMiss) telemetry.track('api_error', { method: normalizeApiMethod(method), error_kind: errorKind });
      }
      throw error;
    }
  };
  const registry = createToolRegistry({ files, open, focus, turns, agents, workers, assets, depthModels, fonts, icons, exporter, appRoot: root, system, codeOpen: file => code.isRunning(file) });
  const mcp = createMcp({ registry, code, agents, turns, files, telemetry, version, openCode: async (file, by) => { await state.update(s => { s.opened[file] = new Date().toISOString(); }); events.emit('opened', { file, by }); } });
  events.on('saveError', ({ state: errState }) => {
    if (errState) telemetry.track('save_error', { conflict: errState.conflict, error_kind: errState.conflict ? 'ConflictError' : 'Error' });
  });
  events.on('opened', ({ file, by }) => {
    telemetry.trackFileOpenedOnce(file, isCodePath(file) ? 'code' : 'draft', by === 'editor' ? 'editor' : 'agent');
  });
  events.on('codeComment', ({ kind }) => {
    telemetry.track('comment_activity', { surface: 'code', action: kind === 'comment' ? 'created' : 'reply' });
  });
  events.on('codeEdit', () => { telemetry.recordCommit(); });
  events.on('commit', ({ commit }) => {
    telemetry.recordCommit();
    for (const patch of commit.patches) {
      if (patch.path[0] === 'comments' && patch.op === 'add') {
        telemetry.track('comment_activity', { surface: 'draft', action: patch.path.length === 2 ? 'created' : 'reply' });
        break;
      }
      if (patch.path[0] === 'comments' && patch.path[2] === 'status' && patch.value === 'resolved') {
        telemetry.track('comment_activity', { surface: 'draft', action: 'resolved' });
        break;
      }
      if (patch.path[0] === 'nodes' && patch.path[2] === 'shader' && patch.value) telemetry.trackFeatureOnce('shader');
      if (patch.path[0] === 'nodes' && patch.path[2] === 'motion' && patch.value) telemetry.trackFeatureOnce('motion');
      if (patch.path[0] === 'nodes' && patch.path[2] === 'component' && patch.value) telemetry.trackFeatureOnce('component');
    }
  });
  const bytes = {
    frameOrigins: code.runtime.origins,
    thumb: async (id: string, board?: string) => {
      const file = await files.resolveFileId(id);
      await files.info(file);
      const name = board ? `board-${boardIdSchema.parse(board)}.webp` : 'thumb.webp';
      const path = join(await realpath(files.path(file)), '.cache', name);
      if (await realpath(path) !== path) throw Error('Unsafe thumbnail');
      return { bytes: await readFile(path), mime: 'image/webp' };
    },
    portRef: async (id: string, portId: string) => {
      const file = await files.resolveFileId(id);
      if (!isCodePath(file)) throw Error('Code projects only');
      await files.info(file);
      const safeId = boardIdSchema.parse(portId);
      const path = join(await realpath(files.path(file)), '.chort-port', safeId, 'screenshot.png');
      if (await realpath(path) !== path) throw Error('Unsafe port reference');
      return { bytes: await readFile(path), mime: 'image/png' };
    },
    asset: async (id: string, hash: string, ext?: string) => { const file = await files.resolveFileId(id); if (isCodePath(file)) throw Error('Canvas assets only'); await files.located(file); const { path, mime } = await assets.resolve(files.path(file), hash, ext); return { path, mime }; },
    upload: async (id: string, bytes: Uint8Array, mime: string) => { const file = await files.resolveFileId(id); if (isCodePath(file)) throw Error('Canvas assets only'); await files.info(file); return open.exclusive(file, () => assets.ingestBytes(bytes, files.path(file), mime)); },
    font: async (name: string) => ({ bytes: await fonts.read(name), mime: 'font/woff2' }),
    depthModel: async (name: string) => depthModels.resolve(name),
  };
  // vite is a devDependency, so a packaged production build never loads it.
  const vite = options.dev === false ? undefined : await (await import('vite')).createServer({ configFile: join(root, 'vite.config.ts'), root: join(root, 'src/web'), server: { middlewareMode: true, hmr: false } });
  const browserOrigin = options.browserOrigin;
  const servers: Server[] = [];
  const sockets: ReturnType<typeof createSocket>[] = [];
  async function close() {
    thumbs.dispose(); turns.close();
    await open.close(); await code.close();
    await Promise.all(sockets.map(socket => socket.close()));
    await agents.flush(); await state.flush(); await workers.close(); await vite?.close();
    await telemetry.close();
    await Promise.all(servers.map(server => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); })));
  }
  let listening = fixedPort;
  await telemetry.init();
  try {
    const fixed = await createHttp({ port: fixedPort, root, vite, api, mcp, browserOrigin, ...bytes });
    servers.push(fixed);
    sockets.push(createSocket({ server: fixed, open, events, turns, focus, guard: headers => guard({ headers }, fixedPort, browserOrigin) }));
    if (options.browserPort && options.browserPort !== fixedPort) {
      const port = listening = options.browserPort;
      const browser = await createHttp({ port, root, vite, api, mcp, browserOrigin, ...bytes });
      servers.push(browser);
      sockets.push(createSocket({ server: browser, open, events, turns, focus, guard: headers => guard({ headers }, port, browserOrigin) }));
    }
  } catch (error) {
    telemetry.dispose();
    await close();
    if ((error as NodeJS.ErrnoException).code === 'EADDRINUSE') throw new Error(`chort port ${listening} is already in use`);
    throw error;
  }
  events.emit('files', {});
  void files.list().then(list => {
    const browser = chrome();
    const seenAgents = agents.list().filter(a => normalizeClientId(a.id) !== 'agent');
    telemetry.track('app_start', {
      mode,
      browser_found: browser.found,
      browser_name: normalizeBrowserName(browser.name),
      draft_files: clampInt(list.filter(f => !f.archived && f.kind !== 'code').length, 0, 10_000),
      code_files: clampInt(list.filter(f => !f.archived && f.kind === 'code').length, 0, 10_000),
      connected_agents_count: clampInt(seenAgents.length, 0, 20),
    });
  }).catch(() => {});
  return { workspace, port: fixedPort, defaultPort: DEFAULT_PORT, events, state, files, open, turns, agents, focus, api, registry, workers, assets, fonts, exporter, thumbs, telemetry, close };
}

export { parseWorkspaceLock };

export function claimWorkspaceLock(workspace: string, options: { name?: string; pid?: number } = {}): () => void {
  const lock = join(workspace, '.chort-open');
  const pid = options.pid ?? process.pid;
  mkdirSync(workspace, { recursive: true });
  const heldBy = acquireWorkspaceLock(lock, pid, options.name ?? 'chort CLI');
  if (heldBy) throw new Error(`${heldBy.name} (PID ${heldBy.pid}) is already using ${workspace}. Quit it first or set CHORT_SKIP_LOCK=1.`);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    releaseWorkspaceLock(lock, pid);
  };
}

// Embeddable entry: no explicit port tries DEFAULT_PORT and the next nine; an explicit one fails if taken.
export async function start(options: { workspace: string; port?: number; root?: string; production?: boolean; browserPort?: number; browserOrigin?: string; lock?: boolean }) {
  const { port: wanted, production, lock, ...rest } = options;
  const skipLock = lock === false
    || (process.env.CHORT_SKIP_LOCK ?? process.env.AIUI_SKIP_LOCK) === '1'
    || process.env.CHORT_DESKTOP_LOCKED === '1'
    || wanted === 0
    || (lock !== true && (Boolean(process.env.VITEST) || process.env.NODE_ENV === 'test'));
  const releaseLock = skipLock ? undefined : claimWorkspaceLock(options.workspace);
  if (releaseLock) process.once('exit', releaseLock);
  const dropLock = () => { if (!releaseLock) return; process.off('exit', releaseLock); releaseLock(); };
  try {
    for (let port = wanted ?? DEFAULT_PORT; ; port++) {
      try {
        const app = await createApplication({ ...rest, port, dev: !production });
        if (wanted === undefined && port !== DEFAULT_PORT) console.warn(`chort port ${DEFAULT_PORT} is in use; using ${port}`);
        const close = async () => { await app.close(); dropLock(); };
        return { workspace: app.workspace, port, defaultPort: DEFAULT_PORT, url: `http://127.0.0.1:${port}`, mcpUrl: `http://127.0.0.1:${port}/mcp`, close };
      } catch (error) {
        if (wanted !== undefined || port >= DEFAULT_PORT + 9 || (error as Error).message !== `chort port ${port} is already in use`) throw error;
      }
    }
  } catch (error) {
    dropLock();
    throw error;
  }
}

export async function main() {
  const portArg = process.argv.indexOf('--port');
  const raw = portArg < 0 ? process.env.CHORT_PORT ?? process.env.AIUI_PORT : process.argv[portArg + 1];
  const app = await start({ workspace: process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : process.env.CHORT_WORKSPACE ?? process.env.AIUI_WORKSPACE ?? process.cwd(), port: raw === undefined ? undefined : Number(raw), browserPort: process.env.PORT ? Number(process.env.PORT) : undefined, browserOrigin: process.env.PORTLESS_URL, production: process.env.NODE_ENV === 'production' });
  const shutdown = shutdownHandler(app.close);
  process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
  console.log(`chort workspace ${app.workspace} on ${app.url}`);
}

export function shutdownHandler(close: () => Promise<void>, exit: (code: number) => void = code => process.exit(code)) {
  let closing = false;
  return () => {
    if (closing) return;
    closing = true;
    void close().then(() => exit(0), error => {
      console.error('chort could not save. The server remains open; resolve the error and press Ctrl+C again.', error);
      closing = false;
    });
  };
}

// Run only as the entry script (symlinks resolved), so importing this module has no side effects.
const entry = (() => { try { return realpathSync(process.argv[1] ?? ''); } catch { return ''; } })();
if (entry === fileURLToPath(import.meta.url)) await main();
