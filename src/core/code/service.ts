import { access, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { createAssets } from '../assets.ts';
import type { ExportFormat } from '../export.ts';
import type { createImporter } from '../import.ts';
import type { createFiles } from '../workspace/files.ts';
import type { createOpenDocuments } from '../workspace/open.ts';
import type { createWorkspaceState } from '../workspace/state.ts';
import { isCodePath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard, type LayoutRect } from '../../shared/layout.ts';
import { firstPage } from '../../shared/pages.ts';
import { reviewBoard, withReviewBrowser } from '../worker/code-board.ts';
import { createRuntimes } from './runtime.ts';
import { identity, id as boardIdSchema, localFile, readManifest, stepsSchema, viewport } from './manifest.ts';
import { comments, privateDir, selection } from './comments.ts';
import { digest, editStyle, editText, editToken, parseAnchor, readTokens, replaceFile } from './source.ts';
import { lintManifest, lintProjectArchitecture, lintSystemGraph, projectChecks, projectRevision, sortLintIssues } from './check.ts';
import { systemUsageAnalyzer } from './graph.ts';
import { portRefsForManifest, promoteToCode, updateOrigin } from './promote.ts';

import type { Events } from '../events.ts';

export function webpSize(buf: Buffer): { width: number; height: number } | null {
  if (buf.length < 30 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return null;
  const chunk = buf.toString('ascii', 12, 16);
  if (chunk === 'VP8 ' && buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a) {
    return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L' && buf[20] === 0x2f) {
    const bits = buf.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8X') {
    return { width: (buf[24] | (buf[25] << 8) | (buf[26] << 16)) + 1, height: (buf[27] | (buf[28] << 8) | (buf[29] << 16)) + 1 };
  }
  return null;
}

type Sanitizer = (file: string, items: { id: string; text?: string; svg?: string }[]) => Promise<Record<string, { text?: string; svg?: string }>>;
type Exporter = { render: (file: string, nodeId: string, format: ExportFormat, scale: number) => Promise<{ bytes: Uint8Array; mime: string }> };
type Deps = {
  files: ReturnType<typeof createFiles>;
  state: ReturnType<typeof createWorkspaceState>;
  template: string;
  parents: string[];
  open?: () => ReturnType<typeof createOpenDocuments>;
  assets?: ReturnType<typeof createAssets>;
  exporter?: Exporter;
  sanitize?: Sanitizer;
  fontSource?: (family: string) => Promise<string | undefined>;
  importer?: ReturnType<typeof createImporter>;
  emitFiles?: () => void;
  emitComment?: (event: Events['codeComment']) => void;
  emitEdit?: (event: Events['codeEdit']) => void;
  runtime?: ReturnType<typeof createRuntimes>;
  reviewBoard?: typeof reviewBoard;
  thumbDelay?: number;
};
export function createCode(deps: Deps) {
  const runtime = deps.runtime ?? createRuntimes(deps.parents), checks = projectChecks(), usage = systemUsageAnalyzer();
  const runReview = deps.reviewBoard ?? reviewBoard;
  const withBrowser: typeof withReviewBrowser = deps.reviewBoard ? fn => fn(undefined as never) : withReviewBrowser;
  const picks = new Map<string,z.infer<typeof selection>>();
  const pending = new Map<string,Promise<unknown>>();
  const thumbTimers = new Map<string,ReturnType<typeof setTimeout>>();
  const thumbInFlight = new Map<string,Promise<void>>();
  const thumbQueued = new Set<string>();
  const thumbSynced = new Map<string,number>();
  let closed = false;
  async function pruneBoardThumbs(dir: string, boardIds: Set<string>) {
    const cache = join(dir, '.cache');
    for (const name of await readdir(cache).catch(() => [])) {
      const m = /^board-(.+)\.webp$/.exec(name);
      if (m && !boardIds.has(m[1])) await rm(join(cache, name), { force: true }).catch(() => {});
    }
  }
  async function writeCacheFile(dir: string, name: string, bytes: Uint8Array) {
    const cache = await privateDir(dir,'.cache'), path = join(cache,name), temporary = join(cache,crypto.randomUUID()+'.tmp');
    try { await writeFile(temporary,bytes,{ flag:'wx' }); await rename(temporary,path); }
    finally { await rm(temporary,{ force:true }); }
    return path;
  }
  async function writeThumb(dir: string, thumbnail: Uint8Array, boardId?: string) {
    await writeCacheFile(dir, boardId ? `board-${boardIdSchema.parse(boardId)}.webp` : 'thumb.webp', thumbnail);
    deps.emitFiles?.();
  }
  const hasThumb = (dir: string, boardId?: string) => access(join(dir,'.cache', boardId ? `board-${boardId}.webp` : 'thumb.webp')).then(() => true, () => false);
  async function readWebpSize(path: string) {
    let handle;
    try {
      handle = await open(path, 'r');
      const buf = Buffer.allocUnsafe(30);
      const { bytesRead } = await handle.read(buf, 0, 30, 0);
      return webpSize(buf.subarray(0, bytesRead));
    } catch { return null; }
    finally { await handle?.close().catch(() => {}); }
  }
  async function thumbFresh(dir: string, expected: { width: number; height: number }, boardId?: string) {
    const dims = await readWebpSize(join(dir, '.cache', boardId ? `board-${boardId}.webp` : 'thumb.webp'));
    return !!dims && dims.width === expected.width && (boardId ? dims.height >= expected.height : dims.height === expected.height);
  }
  async function boardThumbs(dir: string, file: string, boards: { id: string }[]) {
    const thumbs: Record<string, string> = {};
    const sizes: Record<string, { width: number; height: number }> = {};
    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      const perBoardPath = join(dir, '.cache', `board-${b.id}.webp`);
      const perBoard = await stat(perBoardPath).catch(() => null);
      if (perBoard?.isFile()) {
        thumbs[b.id] = `/api/thumb?file=${encodeURIComponent(file)}&board=${encodeURIComponent(b.id)}&v=${Math.floor(perBoard.mtimeMs)}`;
        const dims = await readWebpSize(perBoardPath);
        if (dims) sizes[b.id] = dims;
      } else if (i === 0) {
        const primaryPath = join(dir, '.cache', 'thumb.webp');
        const primary = await stat(primaryPath).catch(() => null);
        if (primary?.isFile()) {
          thumbs[b.id] = `/api/thumb?file=${encodeURIComponent(file)}&v=${Math.floor(primary.mtimeMs)}`;
          const dims = await readWebpSize(primaryPath);
          if (dims) sizes[b.id] = dims;
        }
      }
    }
    return { boardThumbs: thumbs, boardThumbSizes: sizes };
  }
  function scheduleThumb(file: string, delay = deps.thumbDelay ?? 2500) {
    if (closed || (deps.thumbDelay === undefined && (process.env.VITEST || process.env.NODE_ENV === 'test'))) return;
    thumbSynced.delete(file);
    const prev = thumbTimers.get(file);
    if (prev) clearTimeout(prev);
    thumbTimers.set(file, setTimeout(() => {
      thumbTimers.delete(file);
      if (closed) return;
      if (thumbInFlight.has(file)) { thumbQueued.add(file); return; }
      const job = (async () => {
        try {
          const { dir: path, docPath } = await deps.files.located(file);
          const dir = await realpath(path), manifest = await readManifest(docPath);
          if (!manifest.boards.length) return;
          const stamp = await identity(dir), grant = deps.state.get().codeTrust?.[stamp];
          if (grant?.identity !== stamp) return;
          const root = manifest.linkedRoot ? grant.link?.root : dir;
          if (!root || !runtime.status(root).running) return;
          const rootStamp = manifest.linkedRoot ? grant.link!.identity : stamp;
          const startRev = runtime.status(root).revision ?? 0;
          const { origin, bundle } = await runtime.start(root,dir,rootStamp,stamp);
          await pruneBoardThumbs(dir, new Set(manifest.boards.map(b => b.id)));
          let allOk = true;
          await withBrowser(async browser => {
            for (let i = 0; i < manifest.boards.length && !closed; i++) {
              const b = manifest.boards[i];
              try {
                const { thumbnail, boardThumbnail, errors } = await runReview(new URL('/__board/'+b.id+'?bundle='+bundle,origin), b.viewports[0], [], 'webp', browser);
                if (closed) break;
                if (thumbnail && !errors.length) {
                  await writeThumb(dir, boardThumbnail ?? thumbnail, b.id);
                  if (i === 0) await writeThumb(dir, thumbnail);
                } else allOk = false;
              } catch { allOk = false; continue; }
            }
          });
          if (allOk && !closed && !thumbQueued.has(file)) thumbSynced.set(file, startRev);
        } catch { /* Best-effort background thumbnail refresh. */ }
        finally {
          thumbInFlight.delete(file);
          if (thumbQueued.delete(file) && !closed) scheduleThumb(file, 0);
        }
      })();
      thumbInFlight.set(file, job);
    }, delay));
  }
  async function dispatch(action: string, a: Record<string,unknown>) {
    const str = (k: string) => z.string().min(1).parse(a[k]);
    if (action === 'create') return deps.files.createCode(str('name'),deps.template);
    if (action === 'promote') {
      if (!deps.open || !deps.assets) throw Error('Canvas promotion unavailable');
      const parsed = z.object({
        sourceFile: z.string().min(1),
        nodeIds: z.array(z.string().min(1)).optional(),
        target: z.object({
          file: z.string().min(1),
          mode: z.enum(['board', 'element', 'component', 'pin']).optional(),
          targetBoardId: z.string().min(1).optional(),
        }).optional(),
        name: z.string().optional(),
        includeTokens: z.boolean().optional(),
      }).parse(a);
      return promoteToCode({
        files: deps.files,
        open: deps.open(),
        state: deps.state,
        assets: deps.assets,
        template: deps.template,
        exporter: deps.exporter,
        sanitize: deps.sanitize,
        fontSource: deps.fontSource,
        emitFiles: deps.emitFiles,
        emitComment: deps.emitComment,
        scheduleThumb,
      }, parsed);
    }
    if (action === 'boards' && a.file === undefined) return (await deps.files.list()).filter(f => f.kind === 'code');
    const file = str('file');
    if (!isCodePath(file)) throw Error('Expected a .chort-code project');
    const { dir: path, docPath } = await deps.files.located(file);
    const dir = await realpath(path), manifest = await readManifest(docPath), stamp = await identity(dir);
    const grant = deps.state.get().codeTrust?.[stamp];
    if (action === 'trust') {
      await runtime.forget(dir); picks.delete(stamp);
      await deps.state.update(s => {
        s.codeTrust ??= {};
        if (a.trusted === false) delete s.codeTrust[stamp];
        else s.codeTrust[stamp] ??= { identity: stamp };
      });
      return { trusted: a.trusted !== false };
    }
    const trusted = grant?.identity === stamp;
    const readUsage = async () => {
      let usageRoot: string | null = dir;
      if (manifest.linkedRoot) {
        const link = trusted ? grant?.link : undefined;
        if (!link || link.alias !== manifest.linkedRoot) usageRoot = null;
        else {
          const valid = await realpath(link.root).then(async r => r === link.root && await identity(link.root) === link.identity, () => false);
          usageRoot = valid ? link.root : null;
        }
      }
      if (!usageRoot) return undefined;
      const st = runtime.status(usageRoot);
      const revKey = st.running ? `run:${st.revision ?? 0}` : `disk:${Date.now() >> 11}`;
      return usage(usageRoot, manifest, revKey).catch(() => undefined);
    };
    if (action === 'open') {
      await deps.state.update(s => { s.opened[file] = new Date().toISOString(); });
      await pruneBoardThumbs(dir, new Set(manifest.boards.map(b => b.id)));
      const packages = await localFile(dir,'package-lock.json').then(async path => {
        if ((await stat(path)).size > 4 * 1024 * 1024) return null;
        const lock = JSON.parse(await readFile(path,'utf8'));
        return lock.packages && typeof lock.packages === 'object' ? Object.keys(lock.packages).filter(Boolean).length : null;
      }).catch(() => null);
      const systemUsage = await readUsage();
      const portRefs = await portRefsForManifest(dir, file, manifest);
      return { file, trusted, manifest, ...(systemUsage && { systemUsage }), ...(Object.keys(portRefs).length ? { portRefs } : {}), folder:dir, packages, thumb: (await deps.files.info(file)).thumb, ...await boardThumbs(dir, file, manifest.boards) };
    }
    if (action === 'boards' || action === 'layout') {
      const systemUsage = await readUsage();
      const portRefs = action === 'layout' ? await portRefsForManifest(dir, file, manifest) : undefined;
      // compact (MCP list_boards) drops UI-only thumbnails and the columns alias of viewports.
      const compact = action === 'boards' && a.compact === true;
      return { file, trusted, boards: manifest.boards.map((b,row) => compact ? { ...b, row } : { ...b, row, columns: b.viewports }), ...(manifest.system && { system: manifest.system }), ...(systemUsage && { systemUsage }), ...(portRefs && Object.keys(portRefs).length ? { portRefs } : {}), ...(!compact && await boardThumbs(dir, file, manifest.boards)) };
    }
    if (!trusted) throw Error('Trust this Code project first (run "chort code trust <file>" or click Trust in the chort window)');
    if (action === 'link') {
      const root = await realpath(str('root'));
      const linked = { alias: manifest.linkedRoot ?? 'repo', root, identity: await identity(root) };
      await runtime.forget(dir);
      if (!manifest.linkedRoot) {
        const raw = await readFile(docPath,'utf8');
        if (!await replaceFile(docPath,JSON.stringify({ ...JSON.parse(raw), linkedRoot: linked.alias },null,2)+'\n',raw)) throw Error('Manifest changed');
      }
      await deps.state.update(s => { s.codeTrust![stamp].link = linked; });
      return { linkedRoot: linked.alias, root };
    }
    let root = dir, rootStamp = stamp;
    if (manifest.linkedRoot) {
      const link = grant.link;
      if (!link || link.alias !== manifest.linkedRoot || await realpath(link.root) !== link.root || await identity(link.root) !== link.identity) throw Error('Link the trusted repo checkout first');
      root = link.root; rootStamp = link.identity;
    }
    if (action === 'status') {
      const st = runtime.status(root);
      if (st.running && thumbSynced.has(file) && thumbSynced.get(file) !== (st.revision ?? 0) && !thumbTimers.has(file) && !thumbInFlight.has(file)) {
        scheduleThumb(file);
      }
      return st;
    }
    if (action === 'stop') { await runtime.stop(root); return runtime.status(root); }
    if (action === 'restart') {
      await runtime.stop(root);
      await runtime.start(root, dir, rootStamp, stamp);
      return runtime.status(root);
    }
    const board = manifest.boards.find(b => b.id === a.boardId);
    const systemElement = !board ? manifest.system?.elements?.find(e => e.id === a.boardId) : undefined;
    const systemComponent = !board && !systemElement ? manifest.system?.components?.find(c => c.id === a.boardId) : undefined;
    if (a.boardId !== undefined && !board && !systemElement && !systemComponent) {
      const ids = [...manifest.boards, ...manifest.system?.elements ?? [], ...manifest.system?.components ?? []].map(x => x.id);
      throw Error(`Unknown board "${String(a.boardId)}". Available: ${ids.join(', ') || 'none'}`);
    }
    const unknownState = (kind: string, states?: Record<string, unknown>) => Error(`Unknown ${kind} state "${String(a.state)}". Available: ${Object.keys(states ?? {}).join(', ') || 'none'}`);
    const edited = (kind: 'token' | 'text' | 'style', res: { conflict: boolean }) => {
      if (res.conflict) return res;
      scheduleThumb(file);
      deps.emitEdit?.({ file, kind, at: new Date().toISOString() });
      return res;
    };
    if (['comments','comment','reply','delete-comment','resolve'].includes(action)) {
      const result = await comments(dir,action,a);
      if ((action === 'comment' || action === 'reply') && result && !Array.isArray(result)) {
        const last = result.messages.at(-1);
        if (last) deps.emitComment?.({ file, kind: action, threadId: result.id, boardId: result.boardId, text: last.text, at: last.at });
      }
      return result;
    }
    if (action === 'tokens') return readTokens(root);
    if (action === 'token') {
      return edited('token', await editToken(root,str('name'),str('value'),z.string().optional().parse(a.hash)));
    }
    if (action === 'text') {
      return edited('text', await editText(root,str('source'),str('hash'),z.string().max(16000).parse(a.text)));
    }
    if (action === 'style') {
      return edited('style', await editStyle(root,str('source'),{
        prop: z.string().optional().parse(a.prop),
        value: z.string().optional().parse(a.value),
        hash: z.string().optional().parse(a.hash),
        revert: z.string().max(4000).optional().parse(a.revert),
      }));
    }
    if (action === 'selection') {
      if (a.source !== undefined) {
        const pick = selection.parse(a);
        await localFile(root,parseAnchor(pick.source).file);
        picks.set(stamp,pick);
      }
      const pick = picks.get(stamp);
      if (!pick) return null;
      try { return { ...pick, hash: digest(await readFile(await localFile(root,parseAnchor(pick.source).file))) }; }
      catch (e) {
        // The picked file was deleted or renamed: drop the stale pick instead of leaking its absolute path.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
        picks.delete(stamp);
        return null;
      }
    }
    if (action === 'origin') {
      if (!deps.open || !deps.assets) throw Error('Origin actions unavailable');
      const parsed = z.object({ id: boardIdSchema, action: z.enum(['refresh', 'clear-seeded', 'unlink']) }).parse(a);
      return updateOrigin({
        files: deps.files,
        open: deps.open(),
        state: deps.state,
        assets: deps.assets,
        template: deps.template,
        exporter: deps.exporter,
        sanitize: deps.sanitize,
        fontSource: deps.fontSource,
        emitFiles: deps.emitFiles,
        emitComment: deps.emitComment,
        scheduleThumb,
      }, { file, ...parsed });
    }
    if (!['start','capture','check','to-canvas'].includes(action)) throw Error('Unknown Code Canvas action');
    let { origin, bundle } = await runtime.start(root,dir,rootStamp,stamp);
    const boardUrl = (id: string, kind: 'board' | 'element' | 'component' = 'board') => new URL(`/__${kind}/${id}?bundle=${bundle}`,origin);
    if (action === 'to-canvas') {
      if (!deps.importer || !deps.open) throw Error('Snapshot to Canvas unavailable');
      if (!board) throw Error('Expected boardId');
      const createdHere = !(typeof a.targetFile === 'string' && a.targetFile);
      const safeBoardLabel = board.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim() || board.id;
      const defaultCanvasName = typeof a.name === 'string' && a.name.trim()
        ? a.name.trim()
        : `${stripDocumentSuffix(file.split('/').pop() ?? 'Canvas')} · ${safeBoardLabel}`;
      const targetFile = createdHere
        ? (await deps.files.create(defaultCanvasName)).file
        : await deps.files.resolveFileId(a.targetFile as string);
      if (isCodePath(targetFile)) throw Error('Target must be a Canvas (.chort) file');
      try {
        const openDoc = await deps.open().get(targetFile);
        const doc = openDoc.store.snapshot();
        const page = firstPage(doc);
        if (!page) throw Error('Target Canvas file has no page');
        const width = board.viewports[0]?.width ?? 1280;
        const height = board.viewports[0]?.height ?? 800;
        const shot = await deps.importer.snapshot(targetFile, boardUrl(board.id, 'board').href, width, page.id);
        let placedPos: { x: number; y: number } | undefined;
        if (!createdHere) {
          const existing: LayoutRect[] = Object.values(doc.nodes)
            .filter(n => n.parent === page.id)
            .map(n => {
              const px = (k: string, fb: number) => {
                const v = [...n.styles].reverse().find(([p]) => p === k)?.[1];
                return v && /^-?\d+(\.\d+)?px$/.test(v.trim()) ? Number.parseFloat(v) : fb;
              };
              return { x: px('left', 0), y: px('top', 0), width: px('width', FALLBACK_BOARD_WIDTH), height: px('height', FALLBACK_BOARD_HEIGHT) };
            });
          if (existing.length) placedPos = placeNextBoard(existing, { width, height });
        }
        const nodes = shot.nodes.map((n, idx) => {
          if (idx !== 0) return n;
          const styles = placedPos
            ? [...n.styles.filter(([k]) => k !== 'left' && k !== 'top'), ['left', `${placedPos.x}px`] as [string, string], ['top', `${placedPos.y}px`] as [string, string]]
            : n.styles;
          return { ...n, name: board.name, styles };
        });
        const human = { kind: 'human' as const, id: 'local', name: 'You' };
        const committed = await openDoc.store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page.id, nodes } });
        const createdIds = committed.patches
          .filter(p => p.op === 'add' && p.path[0] === 'nodes' && p.path.length === 2)
          .map(p => String(p.path[1]));
        deps.emitFiles?.();
        return { file: targetFile, nodeIds: createdIds, warnings: shot.warnings };
      } catch (err) {
        if (createdHere) {
          await deps.open().unload(targetFile).catch(() => {});
          await rm(deps.files.path(targetFile), { recursive: true, force: true }).catch(() => {});
          deps.emitFiles?.();
        }
        throw err;
      }
    }
    if (action === 'start') {
      await pruneBoardThumbs(dir, new Set(manifest.boards.map(b => b.id)));
      if (manifest.boards.length) {
        const currentRev = runtime.status(root).revision ?? 0;
        const stale = thumbSynced.get(file) !== currentRev || (await Promise.all(manifest.boards.map(b => thumbFresh(dir, b.viewports[0], b.id)))).some(ok => !ok) || !(await thumbFresh(dir, manifest.boards[0].viewports[0]));
        if (stale) scheduleThumb(file, deps.thumbDelay ?? 400);
      }
      const mountOf = (id: string, kind: 'board' | 'element' | 'component') => {
        const url = boardUrl(id, kind).href, mountId = crypto.randomUUID();
        return { id, url, mountId, frame: '/code-frame?' + new URLSearchParams({ file, url, mountId }) };
      };
      return {
        origin,
        boards: manifest.boards.map(b => mountOf(b.id, 'board')),
        elements: (manifest.system?.elements ?? []).map(el => mountOf(el.id, 'element')),
        components: (manifest.system?.components ?? []).map(cmp => mountOf(cmp.id, 'component')),
      };
    }
    const isOutdatedDep = (msgs: string[]) => msgs.some(m => /Outdated Optimize Dep|HTTP 504\b/i.test(m));
    const reviewWithRetry = async (
      id: string,
      kind: 'board' | 'element' | 'component',
      view: typeof manifest.boards[number]['viewports'][number],
      steps: z.infer<typeof stepsSchema>,
      format?: 'png' | 'webp',
      sharedBrowser?: Parameters<typeof reviewBoard>[4],
      withThumb = true,
      fullPage = false,
    ) => {
      const attempt = () => runReview(boardUrl(id, kind), view, steps, format, sharedBrowser, withThumb, fullPage, maxLongEdge);
      let res: Awaited<ReturnType<typeof reviewBoard>>;
      try { res = await attempt(); }
      catch (e) {
        if (!isOutdatedDep([(e as Error).message])) throw e;
        res = await attempt();
      }
      if (isOutdatedDep(res.errors)) {
        try { res = await attempt(); }
        catch (e) {
          if (!isOutdatedDep([(e as Error).message])) throw e;
          res = { errors: [(e as Error).message], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined };
        }
        if (isOutdatedDep(res.errors)) {
          await runtime.stop(root);
          ({ origin, bundle } = await runtime.start(root, dir, rootStamp, stamp));
          res = await attempt();
        }
      }
      return res;
    };
    const rev = await projectRevision(root);
    const fullPage = z.boolean().optional().parse(a.fullPage) ?? false;
    const maxLongEdge = z.number().int().min(64).max(2400).optional().parse(a.maxLongEdge);
    const inspect = async (
      b: typeof manifest.boards[number],
      format?: 'png' | 'webp',
      sharedBrowser?: Parameters<typeof reviewBoard>[4],
      baseView = b.viewports[0],
    ) => {
      const view = viewport.parse({ ...baseView, ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) });
      if (a.state && !Object.hasOwn(b.states ?? {}, str('state'))) throw unknownState('board', b.states);
      const steps = stepsSchema.parse(a.steps ?? (a.state ? b.states![str('state')] : []));
      const isDefaultView = view.width === b.viewports[0].width && view.height === b.viewports[0].height;
      const withThumb = Boolean(format) && isDefaultView && !fullPage && steps.length === 0;
      return { ...await reviewWithRetry(b.id, 'board', view, steps, format, sharedBrowser, withThumb, fullPage), viewport: view, steps, withThumb };
    };
    const inspectSystem = async (
      item: NonNullable<NonNullable<typeof manifest.system>['elements']>[number] | NonNullable<NonNullable<typeof manifest.system>['components']>[number],
      kind: 'element' | 'component',
      baseView: { width: number; height: number },
      format?: 'png' | 'webp',
      sharedBrowser?: Parameters<typeof reviewBoard>[4],
    ) => {
      const view = viewport.parse({ ...baseView, ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) });
      if (a.state && !Object.hasOwn(item.states ?? {}, str('state'))) throw unknownState(kind, item.states);
      const steps = stepsSchema.parse(a.steps ?? (a.state ? item.states![str('state')] : []));
      return { ...await reviewWithRetry(item.id, kind, view, steps, format, sharedBrowser, false, fullPage), viewport: view, steps, withThumb: false };
    };
    if (action === 'capture') {
      const targetId = board?.id ?? systemElement?.id ?? systemComponent?.id;
      if (!targetId) throw Error('Expected boardId');
      const format = z.enum(['png','webp']).parse(a.format ?? 'png');
      const result = board
        ? await inspect(board, format)
        : systemElement
          ? await inspectSystem(systemElement, 'element', { width: 960, height: systemElement.height ?? 320 }, format)
          : await inspectSystem(systemComponent!, 'component', { width: systemComponent!.widths?.[0] ?? 1280, height: systemComponent!.height ?? 320 }, format);
      const { bytes, thumbnail, boardThumbnail, errors, viewport: shotView, steps, withThumb } = result;
      if (errors.length) throw Error(errors.join('\n'));
      if (board && thumbnail && withThumb) {
        await writeThumb(dir, boardThumbnail ?? thumbnail, board.id);
        if (board.id === manifest.boards[0]?.id || !await hasThumb(dir)) await writeThumb(dir, thumbnail);
      }
      const boardId = boardIdSchema.parse(targetId), prefix = `capture-${boardId}-`, cutoff = Date.now() - 86_400_000, cache = join(dir, '.cache');
      for (const name of await readdir(cache).catch(() => [])) {
        if (!name.startsWith(prefix)) continue;
        const old = join(cache, name);
        if ((await stat(old).then(s => s.isFile() ? s.mtimeMs : Infinity, () => Infinity)) < cutoff) await rm(old, { force: true }).catch(() => {});
      }
      const suffix = `${shotView.width}x${shotView.height}${a.state ? '-' + boardIdSchema.parse(a.state) : ''}${fullPage ? '-full' : ''}`;
      const path = await writeCacheFile(dir, `${prefix}${suffix}.${format}`, bytes!);
      return { path, rev, boardId: targetId, viewport: shotView, steps, mime: 'image/'+format, ...(fullPage && { fullPage: true }), ...(a.inline === true && { data: Buffer.from(bytes!).toString('base64') }) };
    }
    const { diagnostics, lint: rawLint, sources } = await checks(root, rev);
    const allEntries = [...manifest.boards, ...(manifest.system?.elements ?? []), ...(manifest.system?.components ?? [])];
    const seededEntries = allEntries.filter(item => item.origin?.seeded);
    const seededModules = new Set(seededEntries.map(item => item.module));
    const seeded = seededEntries.map(item => item.id);
    const systemUsage = await usage(root, manifest, rev).catch(() => undefined);
    const lint = sortLintIssues([
      ...rawLint.filter(item => !seededModules.has(item.file)),
      ...lintManifest(manifest),
      ...lintSystemGraph(systemUsage, seeded),
      ...lintProjectArchitecture(sources, manifest, seededModules),
    ]);
    const boards: { boardId: string; errors: string[]; findings: Awaited<ReturnType<typeof reviewBoard>>['findings'] }[] = [];
    const elements: { elementId: string; errors: string[]; findings: Awaited<ReturnType<typeof reviewBoard>>['findings'] }[] = [];
    const components: { componentId: string; errors: string[]; findings: Awaited<ReturnType<typeof reviewBoard>>['findings'] }[] = [];
    const hasSpecificTarget = Boolean(board || systemElement || systemComponent);
    const targets = board ? [board] : hasSpecificTarget ? [] : manifest.boards;
    const elementTargets = systemElement ? [systemElement] : !hasSpecificTarget && !a.state && !a.steps ? (manifest.system?.elements ?? []) : [];
    const componentTargets = systemComponent ? [systemComponent] : !hasSpecificTarget && !a.state && !a.steps ? (manifest.system?.components ?? []) : [];
    const explicitSize = a.width !== undefined || a.height !== undefined;
    if (targets.length || elementTargets.length || componentTargets.length) await withBrowser(async browser => {
      for (const b of targets) {
        const views = explicitSize ? [b.viewports[0]] : b.viewports;
        const allErrors: string[] = [];
        const allFindings: Awaited<ReturnType<typeof reviewBoard>>['findings'] = [];
        for (let i = 0; i < views.length; i++) {
          const v = views[i], tag = views.length > 1 && i > 0 ? `[${v.width}x${v.height}] ` : '';
          try {
            const { errors, findings } = await inspect(b, undefined, browser, v);
            for (const e of errors) allErrors.push(tag + e);
            for (const f of findings) allFindings.push(tag ? { ...f, detail: `${f.detail} (${v.width}x${v.height})` } : f);
          } catch (e) { allErrors.push(tag + (e as Error).message); }
        }
        boards.push({ boardId: b.id, errors: allErrors, findings: allFindings });
      }
      for (const el of elementTargets) {
        try {
          const { errors, findings } = await inspectSystem(el, 'element', { width: 960, height: el.height ?? 320 }, undefined, browser);
          elements.push({ elementId: el.id, errors, findings });
        } catch (e) { elements.push({ elementId: el.id, errors: [(e as Error).message], findings: [] }); }
      }
      for (const cmp of componentTargets) {
        const widths = explicitSize ? [cmp.widths?.[0] ?? 1280] : (cmp.widths ?? [1280, 390]);
        const h = cmp.height ?? 320;
        const allErrors: string[] = [];
        const allFindings: Awaited<ReturnType<typeof reviewBoard>>['findings'] = [];
        for (let i = 0; i < widths.length; i++) {
          const w = widths[i], tag = widths.length > 1 ? `[${w}px] ` : '';
          try {
            const { errors, findings } = await inspectSystem(cmp, 'component', { width: w, height: h }, undefined, browser);
            for (const e of errors) allErrors.push(tag + e);
            for (const f of findings) allFindings.push(tag ? { ...f, detail: `${f.detail} (${w}px)` } : f);
          } catch (e) { allErrors.push(tag + (e as Error).message); }
        }
        components.push({ componentId: cmp.id, errors: allErrors, findings: allFindings });
      }
    });
    const ok = !diagnostics && !lint.length
      && boards.every(b => !b.errors.length && b.findings.every(f => f.heuristic))
      && elements.every(e => !e.errors.length && e.findings.every(f => f.heuristic))
      && components.every(c => !c.errors.length && c.findings.every(f => f.heuristic));
    const coverage = systemUsage
      ? {
          unregisteredRepeats: systemUsage.unregisteredRepeats,
          unusedItems: systemUsage.unusedItems,
          ...(systemUsage.layerViolations?.length ? { layerViolations: systemUsage.layerViolations } : {}),
          ...(systemUsage.orphanModules?.length ? { orphanModules: systemUsage.orphanModules } : {}),
        }
      : undefined;
    return {
      ok, rev, diagnostics, lint, boards,
      ...(elements.length ? { elements } : {}),
      ...(components.length ? { components } : {}),
      ...(coverage ? { coverage } : {}),
      ...(seeded.length ? { seeded } : {}),
    };
  }
  return { runtime, async call(action: string, a: Record<string,unknown>): Promise<unknown> {
    const key = String(a.file ?? (a.target as { file?: string } | undefined)?.file ?? '') + (action === 'capture' || action === 'check' ? ':review' : '');
    const work = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(() => dispatch(action,a));
    pending.set(key,work);
    try { return await work; } finally { if (pending.get(key) === work) pending.delete(key); }
  }, async close() {
    closed = true;
    thumbQueued.clear();
    for (const t of thumbTimers.values()) clearTimeout(t);
    thumbTimers.clear();
    await Promise.allSettled(pending.values());
    await Promise.allSettled(thumbInFlight.values());
    await runtime.close();
  } };
}
