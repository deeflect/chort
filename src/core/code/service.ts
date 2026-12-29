import { access, open, readdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { acceptedDrift, manifestSchema, type CheckedTarget, type LocalPackage, type Thread } from '../../shared/code.ts';
import type { createAssets } from '../assets.ts';
import type { createExporter } from '../export.ts';
import type { DocCapturer } from '../handoff.ts';
import type { createImporter } from '../import.ts';
import type { createFiles } from '../workspace/files.ts';
import type { createOpenDocuments } from '../workspace/open.ts';
import type { createWorkspaceState, WorkspaceState } from '../workspace/state.ts';
import { isCodePath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { FALLBACK_BOARD_HEIGHT, FALLBACK_BOARD_WIDTH, placeNextBoard, type LayoutRect } from '../../shared/layout.ts';
import { firstPage } from '../../shared/pages.ts';
import { reviewBoard, stitchMatrix, withReviewBrowser } from '../worker/code-board.ts';
import { comparePort, diffBoardPng, driftFingerprint, readPortReference } from './drift.ts';
import { buildStarter, checkFormat } from './quality.ts';
import { createRuntimes } from './runtime.ts';
import { identity, id as boardIdSchema, localFile, readManifest, stepsSchema, viewport, type Manifest } from './manifest.ts';
import { moveNodes, remember } from './anchors.ts';
import { comments, privateDir, selection } from './comments.ts';
import { digest, editStyle, editText, editToken, parseAnchor, readTokens, replaceFile } from './source.ts';
import { lintManifest, lintProjectArchitecture, lintSystemGraph, projectChecks, projectRevision, sortLintIssues, splitLint } from './check.ts';
import { editProp, readCallProps } from './props.ts';
import { importGraph, linkedScope, systemUsageAnalyzer } from './graph.ts';
import { approvePackages, astroSurface, grantPackages, inspectRepo, linkPackages, openRepo } from './setup.ts';
import { explorationNote, handoffContext } from './implementations.ts';
import { planPromote, portRefsForManifest, promoteToCode, updateOrigin, type PromoteDeps } from './promote.ts';
import { captureBaseline, compareBaseline, crop, editScope } from './impact.ts';

import type { Events } from '../events.ts';

import { webpSize } from './webp.ts';
export { webpSize } from './webp.ts';

const rect = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });
type Rect = z.infer<typeof rect>;
type Sanitizer = (file: string, items: { id: string; text?: string; svg?: string }[]) => Promise<Record<string, { text?: string; svg?: string }>>;
type Exporter = Pick<ReturnType<typeof createExporter>, 'render'>;
type Deps = {
  files: ReturnType<typeof createFiles>;
  state: ReturnType<typeof createWorkspaceState>;
  template: string;
  parents: string[];
  open?: () => ReturnType<typeof createOpenDocuments>;
  assets?: ReturnType<typeof createAssets>;
  exporter?: Exporter;
  captureDoc?: DocCapturer;
  sanitize?: Sanitizer;
  fontSource?: (family: string) => Promise<string | undefined>;
  fonts?: PromoteDeps['fonts'];
  importer?: ReturnType<typeof createImporter>;
  emitFiles?: () => void;
  emitComment?: (event: Events['codeComment'] & { source?: string; fileHash?: string; edit?: { prop: string; from: string; to: string } }) => void;
  emitSelection?: (event: { file: string; boardId: string; source: string; rect?: Rect; fileHash?: string; at: string }) => void;
  emitEdit?: (event: Events['codeEdit']) => void;
  runtime?: ReturnType<typeof createRuntimes>;
  reviewBoard?: typeof reviewBoard;
  thumbDelay?: number;
};
// Runs fn over items with at most `limit` in flight; results keep input order.
async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

// A packaged app ships the CLI beside its templates and never puts it on PATH, so agents are told where it is.
const cliPath = async (template: string) => {
  for (const name of ['chort', 'chort.mjs']) {
    const path = join(dirname(dirname(template)), 'bin', name);
    if (await access(path).then(() => true, () => false)) return path;
  }
};
// An agent needs the targets with something to act on; a clean one is only a name.
const needsWork = (item: CheckedTarget) => item.errors.length > 0 || item.findings.length > 0 || !!item.portDrift?.worstRegion;

function untrustedError(native: boolean, linkFile?: string) {
  if (native) return 'Trust this Code project first. Open it in Chort and approve Astro execution.';
  if (linkFile) return `Trust this Code project first. Run \`chort code trust ${JSON.stringify(linkFile)}\` (or click Trust in the Chort window), then retry.`;
  return 'Ask the user to click Trust in the Chort window, then retry.';
}

type Grant = NonNullable<WorkspaceState['codeTrust']>[string];
// What a bundle may run for Astro pages: nothing, page frontmatter in the static preview, or the project's own dev server.
function astroMode(manifest: Manifest, grant: Grant | undefined) {
  const scope = manifest.linkedRoot ? grant?.link : grant;
  return scope?.astro !== true ? false : scope.project === true ? 'project' as const : true;
}

export function createCode(deps: Deps) {
  const runtime = deps.runtime ?? createRuntimes(deps.parents), checks = projectChecks(), usage = systemUsageAnalyzer();
  const runReview = deps.reviewBoard ?? reviewBoard;
  const withBrowser: typeof withReviewBrowser = deps.reviewBoard ? fn => fn(undefined as never) : withReviewBrowser;
  const picks = new Map<string,z.infer<typeof selection> & { rect?: Rect; hash: string }>();
  const pending = new Map<string,Promise<unknown>>();
  const thumbTimers = new Map<string,ReturnType<typeof setTimeout>>();
  const thumbInFlight = new Map<string,Promise<void>>();
  const thumbQueued = new Set<string>();
  const thumbSynced = new Map<string,number>();
  const activeRoots = new Map<string,string>();
  let closed = false;
  async function enqueue<T>(keys: string[], fn: () => Promise<T>): Promise<T> {
    const unique = [...new Set(keys)];
    const prev = unique.map(k => pending.get(k)).filter((p): p is Promise<unknown> => !!p);
    const work = (prev.length ? Promise.allSettled(prev) : Promise.resolve()).then(fn);
    for (const k of unique) pending.set(k, work);
    try { return await work; } finally {
      for (const k of unique) if (pending.get(k) === work) pending.delete(k);
    }
  }
  function verifyTrust(manifest: Manifest, stamp: string, root: string, rootStamp: string) {
    const native = !manifest.linkedRoot && manifest.boards.some(b => b.module.endsWith('.astro'));
    const grant = deps.state.get().codeTrust?.[stamp];
    const trusted = grant?.identity === stamp && (!native || grant.astro === true);
    if (!trusted) {
      throw Error(untrustedError(native));
    }
    if (manifest.linkedRoot) {
      const link = grant.link;
      if (!link || link.alias !== manifest.linkedRoot || link.root !== root || link.identity !== rootStamp) {
        throw Error('Link the trusted repo checkout first');
      }
    }
    return { grant, mode: astroMode(manifest, grant) };
  }
  async function startTrustedRuntime(root: string, dir: string, rootStamp: string, stamp: string, manifest: Manifest) {
    const { grant, mode } = verifyTrust(manifest, stamp, root, rootStamp);
    return { ...await runtime.start(root, dir, rootStamp, stamp, mode, manifest.linkedRoot ? grant.link?.packages : undefined), mode };
  }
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
        let stamp = '';
        try {
          const { dir: path, docPath } = await deps.files.located(file);
          const dir = await realpath(path), manifest = await readManifest(docPath);
          if (!manifest.boards.length) return;
          stamp = await identity(dir);
          const initialGrant = deps.state.get().codeTrust?.[stamp];
          const native = !manifest.linkedRoot && manifest.boards.some(b => b.module.endsWith('.astro'));
          if (initialGrant?.identity !== stamp || (native && initialGrant.astro !== true)) return;
          const root = manifest.linkedRoot ? initialGrant.link?.root : dir;
          const rootStamp = manifest.linkedRoot ? initialGrant.link?.identity : stamp;
          if (!root || !rootStamp) return;
          const liveGrant = () => {
            if (closed) return null;
            const g = deps.state.get().codeTrust?.[stamp];
            if (g?.identity !== stamp || (native && g.astro !== true)) return null;
            if (manifest.linkedRoot && (!g.link || g.link.alias !== manifest.linkedRoot || g.link.root !== root || g.link.identity !== rootStamp)) return null;
            return g;
          };
          const started = await enqueue([...new Set([dir, root])].map(r => `root:${r}:review`), async () => {
            const g = liveGrant();
            if (!g) return null;
            const mode = astroMode(manifest, g);
            if (!runtime.status(root, mode === 'project').running) return null;
            const startRev = runtime.status(root).revision ?? 0;
            const session = await runtime.start(root, dir, rootStamp, stamp, mode, manifest.linkedRoot ? g.link?.packages : undefined);
            if (!liveGrant()) { await runtime.forget(dir).catch(() => {}); return null; }
            return { ...session, startRev };
          });
          if (!started) return;
          const { origin, bundle, startRev } = started;
          await pruneBoardThumbs(dir, new Set(manifest.boards.map(b => b.id)));
          let allOk = true;
          await withBrowser(async browser => {
            for (let i = 0; i < manifest.boards.length && !closed && liveGrant(); i++) {
              const b = manifest.boards[i];
              try {
                const { thumbnail, boardThumbnail, errors } = await runReview(new URL('/__board/'+b.id+'?bundle='+bundle,origin), b.viewports[0], [], 'webp', browser);
                if (closed || !liveGrant()) break;
                if (thumbnail && !errors.length) {
                  await writeThumb(dir, boardThumbnail ?? thumbnail, b.id);
                  if (i === 0) await writeThumb(dir, thumbnail);
                } else allOk = false;
              } catch { allOk = false; continue; }
            }
          });
          if (allOk && !closed && liveGrant() && !thumbQueued.has(file)) thumbSynced.set(file, startRev);
        } catch { /* Best-effort background thumbnail refresh. */ }
        finally {
          thumbInFlight.delete(file);
          if (thumbQueued.delete(file) && !closed && (!stamp || deps.state.get().codeTrust?.[stamp]?.identity === stamp)) scheduleThumb(file, 0);
        }
      })();
      thumbInFlight.set(file, job);
    }, delay));
  }
  async function dispatch(action: string, a: Record<string,unknown>) {
    const str = (k: string) => z.string().min(1).parse(a[k]);
    if (action === 'create') return deps.files.createCode(str('name'),deps.template);
    if (action === 'setup-inspect') return inspectRepo(deps,str('root'));
    if (action === 'setup-open') return openRepo(deps,a);
    if (action === 'setup-packages') {
      const { root, files } = await approvePackages(deps,a);
      // A running preview still serves the folders it started with.
      return enqueue([`root:${root}`, `root:${root}:review`], async () => { await runtime.stop(root); return { files }; });
    }
    if (action === 'handoff') {
      if (!deps.open) throw Error('Canvas promotion unavailable');
      return handoffContext({ files: deps.files, open: deps.open() }, await deps.files.resolveFileId(str('sourceFile')));
    }
    if (action === 'promote' || action === 'promote-preview') {
      if (!deps.open || !deps.assets) throw Error('Canvas promotion unavailable');
      const rawParsed = z.object({
        framework: z.enum(['astro', 'react']).optional(),
        sourceFile: z.string().min(1),
        nodeIds: z.array(z.string().min(1)).optional(),
        target: z.object({
          file: z.string().min(1),
          mode: z.enum(['board', 'element', 'component', 'pin']).optional(),
          targetBoardId: z.string().min(1).optional(),
        }).optional(),
        name: z.string().optional(),
        includeTokens: z.boolean().optional(),
        expect: z.string().min(1).optional(),
        fromMcp: z.boolean().optional(),
      }).parse(a);
      const parsed = {
        ...rawParsed,
        sourceFile: await deps.files.resolveFileId(rawParsed.sourceFile),
        ...(rawParsed.target ? { target: { ...rawParsed.target, file: await deps.files.resolveFileId(rawParsed.target.file) } } : {}),
      };
      return (action === 'promote' ? promoteToCode : planPromote)({
        files: deps.files,
        open: deps.open(),
        state: deps.state,
        assets: deps.assets,
        template: deps.template,
        exporter: deps.exporter,
        captureDoc: deps.captureDoc,
        sanitize: deps.sanitize,
        fontSource: deps.fontSource,
        fonts: deps.fonts,
        emitFiles: deps.emitFiles,
        emitComment: deps.emitComment,
        scheduleThumb,
      }, parsed);
    }
    if (action === 'boards' && a.file === undefined) return (await deps.files.list()).filter(f => f.kind === 'code');
    const file = await deps.files.resolveFileId(str('file'));
    if (!isCodePath(file)) throw Error('Expected a .chort-code project');
    const { dir: path, docPath } = await deps.files.located(file);
    const dir = await realpath(path), manifest = await readManifest(docPath), stamp = await identity(dir);
    const grant = deps.state.get().codeTrust?.[stamp];
    const native = !manifest.linkedRoot && manifest.boards.some(board => board.module.endsWith('.astro'));
    if (action === 'trust') {
      if (native && a.trusted !== false && a.astro !== true) throw Error('Review Astro server execution in Chort before trusting this project. Open it in the Chort UI to approve Astro static preview or Project mode.');
      // The project grant is its own decision: it is never implied by trust, by Astro page execution or by a link.
      const project = a.trusted !== false && a.project === true;
      const link = grant?.link;
      if (project && !(native ? a.astro === true : link?.astro === true && manifest.boards.some(board => board.module.endsWith('.astro')))) {
        throw Error('Only a project that already runs Astro pages can run its Astro config and integrations.');
      }
      if (project && link && (await realpath(link.root).catch(() => '') !== link.root || await identity(link.root) !== link.identity)) throw Error('Link the trusted repo checkout first');
      const active = activeRoots.get(file);
      const roots = [dir, ...(link?.root ? [link.root] : []), ...(active ? [active] : [])];
      return enqueue(roots.flatMap(r => [`root:${r}`, `root:${r}:review`]), async () => {
        picks.delete(stamp); thumbSynced.delete(file);
        if (a.trusted === false) {
          const timer = thumbTimers.get(file);
          if (timer) { clearTimeout(timer); thumbTimers.delete(file); }
          thumbQueued.delete(file);
          activeRoots.delete(file);
          await deps.state.update(s => {
            s.codeTrust ??= {};
            delete s.codeTrust[stamp];
          });
          await runtime.forget(dir);
          return { trusted: false };
        }
        await runtime.forget(dir);
        await deps.state.update(s => {
          s.codeTrust ??= {};
          if (native) s.codeTrust[stamp] = { identity: stamp, astro: true, ...(project && { project: true as const }) };
          else {
            const next = s.codeTrust[stamp] ??= { identity: stamp };
            if (next.link && a.project !== undefined) { if (project) next.link.project = true; else delete next.link.project; }
          }
        });
        return { trusted: true };
      });
    }
    const trusted = grant?.identity === stamp && (!native || grant.astro === true);
    const validLinkRoot = async () => {
      if (!manifest.linkedRoot) return dir;
      const link = trusted ? grant?.link : undefined;
      if (!link || link.alias !== manifest.linkedRoot) return null;
      return realpath(link.root).then(async r => r === link.root && await identity(link.root) === link.identity ? link.root : null, () => null);
    };
    const readUsage = async () => {
      const usageRoot = await validLinkRoot();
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
      // Only a trusted project that already runs Astro pages, on the folder it was granted for, is offered project mode.
      const scope = trusted ? manifest.linkedRoot ? grant?.link : grant : undefined, link = grant?.link;
      const target = scope?.astro !== true || !manifest.boards.some(board => board.module.endsWith('.astro')) ? null
        : !manifest.linkedRoot ? { root: dir, identity: stamp }
        : link && link.alias === manifest.linkedRoot && await realpath(link.root).then(async r => r === link.root && await identity(r) === link.identity, () => false) ? { root: link.root, identity: link.identity } : null;
      const projectMode = target && { project: scope!.project === true, ...target, ...await astroSurface(target.root) };
      return { file, trusted, manifest, ...(projectMode && { projectMode }), ...(systemUsage && { systemUsage }), ...(Object.keys(portRefs).length ? { portRefs } : {}), folder:dir, packages, thumb: (await deps.files.info(file)).thumb, ...await boardThumbs(dir, file, manifest.boards) };
    }
    if (action === 'boards' || action === 'layout') {
      const systemUsage = await readUsage();
      const unlinked = action === 'layout' && trusted && Boolean(manifest.linkedRoot) && !(await validLinkRoot());
      const portRefs = action === 'layout' ? await portRefsForManifest(dir, file, manifest) : undefined;
      // compact (MCP list_boards) drops UI-only thumbnails and the columns alias of viewports.
      const compact = action === 'boards' && a.compact === true;
      const cli = compact ? await cliPath(deps.template) : undefined;
      return { file, trusted, ...(unlinked && { unlinked: true }), ...(cli && { cli }), ...(!manifest.linkedRoot && { root: dir }), boards: manifest.boards.map((b,row) => compact ? { ...b, row } : { ...b, row, columns: b.viewports }), ...(action === 'layout' && manifest.shared && { shared: manifest.shared }), ...(manifest.system && { system: manifest.system }), ...(systemUsage && { systemUsage }), ...(portRefs && Object.keys(portRefs).length ? { portRefs } : {}), ...(!compact && await boardThumbs(dir, file, manifest.boards)) };
    }
    if (!trusted) throw Error(untrustedError(native, action === 'link' ? file : undefined));
    if (action === 'link') {
      const root = await realpath(str('root'));
      const active = activeRoots.get(file);
      const roots = [dir, root, ...(grant?.link?.root ? [grant.link.root] : []), ...(active ? [active] : [])];
      return enqueue(roots.flatMap(r => [`root:${r}`, `root:${r}:review`]), async () => {
        const currentGrant = deps.state.get().codeTrust?.[stamp];
        if (currentGrant?.identity !== stamp || (native && currentGrant.astro !== true)) {
          throw Error(untrustedError(native, file));
        }
        const rootIdentity = await identity(root);
        const linked = { alias: manifest.linkedRoot ?? 'repo', root, identity: rootIdentity };
        // Whoever may link a checkout may already run its code, so the local packages it imports come with it.
        const listed = await linkPackages(root);
        let changed = false, packages: LocalPackage[] | undefined;
        await runtime.forget(dir);
        activeRoots.delete(file);
        let rollback: { raw: string; updated: string } | undefined;
        if (!manifest.linkedRoot) {
          const raw = await readFile(docPath,'utf8');
          const next = { ...JSON.parse(raw), linkedRoot: linked.alias };
          // Drop the untouched starter welcome board when the linked repo does not have it.
          if (Array.isArray(next.boards) && next.boards.length === 1
            && next.boards[0]?.id === 'welcome' && next.boards[0]?.module === 'boards/welcome.board.tsx' && !next.boards[0]?.origin
            && !await localFile(root, 'boards/welcome.board.tsx').then(() => true, () => false)) {
            next.boards = [];
          }
          const updated = JSON.stringify(next, null, 2) + '\n';
          if (!await replaceFile(docPath, updated, raw)) throw Error('Manifest changed');
          rollback = { raw, updated };
        }
        try {
          await deps.state.update(s => {
            if (s.codeTrust?.[stamp]?.identity !== stamp) throw Error('Trust this Code project first');
            const before = Object.values(s.codeTrust).find(g => g.link?.root === root && g.link.identity === rootIdentity && g.link.packages)?.link?.packages;
            packages = listed ?? before;
            changed = JSON.stringify(before ?? []) !== JSON.stringify(packages ?? []);
            s.codeTrust[stamp].link = linked;
            grantPackages(s, { root, identity: rootIdentity, packages: packages ?? [] });
          });
        } catch (err) {
          if (rollback) await replaceFile(docPath, rollback.raw, rollback.updated).catch(() => {});
          throw err;
        }
        if (rollback) deps.emitFiles?.();
        // A running preview still serves the folders it started with.
        if (changed) await runtime.stop(root);
        return { linkedRoot: linked.alias, root, ...(packages?.length && { packages: packages.map(p => p.root) }) };
      });
    }
    let root = dir, rootStamp = stamp, packages: LocalPackage[] = [];
    if (manifest.linkedRoot) {
      const link = grant.link;
      if (!link || link.alias !== manifest.linkedRoot || await realpath(link.root) !== link.root || await identity(link.root) !== link.identity) throw Error('Link the trusted repo checkout first');
      root = link.root; rootStamp = link.identity; packages = link.packages ?? [];
    }
    if (action === 'project-mode') {
      // Switches an already trusted Astro project between the static preview and its own dev server. It never trusts, links or widens anything else.
      const on = z.boolean().parse(a.project);
      return enqueue([dir, root].flatMap(r => [`root:${r}`, `root:${r}:review`]), async () => {
        const { mode } = verifyTrust(manifest, stamp, root, rootStamp);
        if (mode === false || !manifest.boards.some(b => b.module.endsWith('.astro'))) throw Error('Only a trusted project that already runs Astro pages can run its Astro config and integrations.');
        if (a.identity !== rootStamp) throw Error('The project folder changed since you reviewed it. Review it again.');
        await runtime.forget(dir); await runtime.stop(root); picks.delete(stamp);
        await deps.state.update(s => {
          const entry = s.codeTrust?.[stamp], scope = manifest.linkedRoot ? entry?.link : entry;
          if (!scope || scope.identity !== rootStamp || scope.astro !== true) throw Error('Trust this Code project first');
          if (on) scope.project = true; else delete scope.project;
        });
        return { project: on };
      });
    }
    if (action === 'status') {
      const st = runtime.status(root, astroMode(manifest, grant) === 'project');
      if (st.running && thumbSynced.has(file) && thumbSynced.get(file) !== (st.revision ?? 0) && !thumbTimers.has(file) && !thumbInFlight.has(file)) {
        scheduleThumb(file);
      }
      return st;
    }
    if (action === 'stop') {
      return enqueue([dir, root].flatMap(r => [`root:${r}`, `root:${r}:review`]), async () => {
        await runtime.stop(root);
        activeRoots.delete(file);
        return runtime.status(root, astroMode(manifest, deps.state.get().codeTrust?.[stamp]) === 'project');
      });
    }
    if (action === 'restart') {
      return enqueue([dir, root].flatMap(r => [`root:${r}`, `root:${r}:review`]), async () => {
        await runtime.stop(root);
        const { mode } = await startTrustedRuntime(root, dir, rootStamp, stamp, manifest);
        activeRoots.set(file, root);
        return runtime.status(root, mode === 'project');
      });
    }
    const target = action === 'drift' || (action === 'origin' && a.action === 'accept-drift') ? boardIdSchema.parse(a.id) : a.boardId;
    const board = manifest.boards.find(b => b.id === target);
    const systemElement = !board ? manifest.system?.elements?.find(e => e.id === target) : undefined;
    const systemComponent = !board && !systemElement ? manifest.system?.components?.find(c => c.id === target) : undefined;
    if (target !== undefined && !board && !systemElement && !systemComponent) {
      const ids = [...manifest.boards, ...manifest.system?.elements ?? [], ...manifest.system?.components ?? []].map(x => x.id);
      throw Error(`Unknown board "${String(target)}". Available: ${ids.join(', ') || 'none'}`);
    }
    const unknownState = (kind: string, states?: Record<string, unknown>) => Error(`Unknown ${kind} state "${String(a.state)}". Available: ${Object.keys(states ?? {}).join(', ') || 'none'}`);
    const edited = <R extends { conflict: boolean }>(kind: Events['codeEdit']['kind'], res: R) => {
      if (res.conflict) return res;
      scheduleThumb(file);
      deps.emitEdit?.({ file, kind, at: new Date().toISOString() });
      return res;
    };
    const readSource = async (path: string) => readFile(await localFile(root,path), 'utf8');
    if (action === 'anchors') return moveNodes(z.array(z.object({ source: z.string(), hash: z.string().optional() })).max(10).parse(a.nodes), readSource);
    if (['comments','comment','reply','delete-comment','resolve'].includes(action)) {
      if (action === 'comment') {
        const source = str('source'), [at] = await moveNodes([{ source, hash: a.sourceHash as string | undefined }], readSource);
        if (at) a = { ...a, source: at.source, sourceHash: at.hash };
        else if (a.sourceHash === undefined) {
          const sourceHash = await readSource(parseAnchor(source, true).file).then(remember, () => undefined);
          if (sourceHash) a = { ...a, sourceHash };
        }
      }
      const result = await comments(dir,action,a,readSource);
      if ((action === 'comment' || action === 'reply') && result && !Array.isArray(result)) {
        const last = result.messages.at(-1);
        const fileHash = await localFile(root,parseAnchor(result.source, true).file).then(readFile).then(digest, () => undefined);
        if (last) deps.emitComment?.({ file, kind: action, threadId: result.id, boardId: result.boardId, text: last.text, at: last.at, source: result.source, ...(fileHash && { fileHash }), ...(result.edit && { edit: result.edit }) });
      }
      return result;
    }
    if (action === 'capture' && a.threadId !== undefined) {
      const threadId = z.uuid().parse(a.threadId);
      const item = (await comments(dir, 'comments', {}, readSource) as Thread[]).find(t => t.id === threadId);
      if (!item) throw Error('Unknown comment thread');
      if (item.boardId !== a.boardId) throw Error(`Comment ${threadId} is on board "${item.boardId}"`);
      const states = (board ?? systemComponent)?.states;
      if (item.state && a.state === undefined && a.steps === undefined && states && Object.hasOwn(states, item.state)) a = { ...a, state: item.state };
      // An area crops to its own viewport and document position, whatever size was asked for.
      if (item.area) {
        const pad = 24, { page, width, height, viewport: view } = item.area;
        const x = Math.min(Math.max(0, Math.floor(page.x - pad)), Math.max(0, view.width - 1));
        const y = Math.max(0, Math.floor(page.y - pad));
        const right = Math.min(view.width, Math.ceil(page.x + width + pad));
        const bottom = Math.max(y + 1, Math.ceil(page.y + height + pad));
        a = { ...a, width: view.width, height: view.height, clip: { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) }, ...(bottom > view.height && { fullPage: true }) };
      }
    }
    if (action === 'tokens') return readTokens(root);
    if (action === 'impact') return editScope(dir, root, manifest, str('source'));
    if (action === 'token') {
      return edited('token', await editToken(root,str('name'),str('value'),z.string().optional().parse(a.hash),z.string().optional().parse(a.theme)));
    }
    if (action === 'text') {
      return edited('text', await editText(root,str('source'),str('hash'),z.string().max(16000).parse(a.text)));
    }
    if (action === 'style') {
      if (!a.hash) return { conflict: true };
      return edited('style', await editStyle(root,str('source'),{
        prop: z.string().optional().parse(a.prop),
        value: z.string().optional().parse(a.value),
        hash: str('hash'),
        revert: z.string().max(4000).optional().parse(a.revert),
      }));
    }
    if (action === 'props') return readCallProps(root,manifest,str('source'),str('hash'));
    if (action === 'prop') {
      const literal = z.union([z.boolean(), z.string().max(4000), z.number()]);
      const result = await editProp(root,manifest,str('source'),{
        hash: str('hash'),
        name: z.string().max(256).optional().parse(a.name),
        value: z.union([literal, z.array(literal).max(64)]).optional().parse(a.value),
        reset: z.boolean().optional().parse(a.reset),
        instances: z.int().optional().parse(a.instances),
        revert: z.string().max(4000).optional().parse(a.revert),
      });
      // An unchanged value writes nothing, so it is not an edit.
      return 'revert' in result ? edited('prop', result) : result;
    }
    if (action === 'selection') {
      if (a.source !== undefined) {
        const box = rect.optional().parse(a.rect);
        const pick = { ...selection.parse(a), ...(box && { rect: box }) };
        const hash = digest(await readFile(await localFile(root,parseAnchor(pick.source, true).file)));
        if (a.hash !== undefined && a.hash !== hash) {
          picks.delete(stamp);
          return null;
        }
        picks.set(stamp,{ ...pick, hash });
        deps.emitSelection?.({ file, boardId: pick.boardId, source: pick.source, ...(pick.rect && { rect: pick.rect }), fileHash: hash, at: new Date().toISOString() });
        return picks.get(stamp);
      }
      const threadId = z.uuid().optional().parse(a.threadId);
      const fromThread = async () => {
        const list = await comments(dir, 'comments', {}, readSource);
        const item = Array.isArray(list) && list.find(t => t.id === threadId);
        if (!item) throw Error('Unknown comment thread');
        if (a.boardId && item.boardId !== a.boardId) throw Error('Comment belongs to another board');
        return { ...selection.parse(item), hash: item.sourceHash, ...(item.area && { area: item.area }) };
      };
      const pick = threadId ? await fromThread() : picks.get(stamp);
      if (!pick || (a.boardId && pick.boardId !== a.boardId)) return null;
      const stale = () => {
        if (threadId) return { threadId, stale: true, boardId: pick.boardId, source: pick.source, ...('area' in pick && { area: pick.area }) };
        if (picks.get(stamp) === pick) picks.delete(stamp);
        return null;
      };
      const module = parseAnchor(pick.source, true).file;
      const caller = pick.call && parseAnchor(pick.call.source).file;
      // Read the anchored line from the same bytes that passed the hash check. Only an opening tag
      // is useful here, and a minified module must never turn a selection into a full source dump.
      const anchored = async (source: string, hash: string) => {
        const { file, line, column } = parseAnchor(source, true);
        const bytes = await localFile(root, file).then(readFile).catch(() => undefined);
        if (!bytes || digest(bytes) !== hash) return null;
        if (!a.inline) return {};
        const text = bytes.toString('utf8').split('\n', line)[line - 1]?.slice(column - 1);
        return { line: text?.startsWith('<') ? text.slice(0, 240).trimEnd() : undefined };
      };
      const target = pick.hash && await anchored(pick.source, pick.hash);
      if (target === null) return stale();
      const callSite = pick.call && await anchored(pick.call.source, pick.call.hash);
      if (callSite === null) return stale();
      if (!a.inline && !threadId) return pick;
      const props = pick.call && await readCallProps(root, manifest, pick.call.source, pick.call.hash);
      if (props?.conflict && props.reason === 'stale') return stale();
      const graph = await importGraph(root);
      const scope = await editScope(dir, root, manifest, module, graph);
      const callScope = caller && caller !== module ? await editScope(dir, root, manifest, caller, graph) : undefined;
      return { ...pick, threadId, scope, callScope, props, ...(target && target.line && { sourceLine: target.line }),
        ...(callSite?.line && { callLine: callSite.line }), ...(!pick.hash && { unverified: true }) };
    }
    let acceptance: { fingerprint: string; save: () => ReturnType<typeof updateOrigin> } | undefined;
    if (action === 'origin') {
      const { open, assets } = deps;
      if (!open || !assets) throw Error('Origin actions unavailable');
      const parsed = z.object({
        id: boardIdSchema, action: z.enum(['status', 'refresh', 'clear-seeded', 'unlink', 'diff', 'request', 'accept-drift']), offset: z.int().nonnegative().optional(),
        changes: z.array(z.int().nonnegative()).min(1).max(500).optional(), review: z.string().regex(/^[a-f0-9]{16}$/).optional(), accept: acceptedDrift.optional(),
      }).parse(a);
      if (parsed.action === 'request' && (!parsed.changes || !parsed.review)) throw Error('Pick changes from a review and pass its review token.');
      const save = () => updateOrigin({
        files: deps.files,
        open: open(),
        state: deps.state,
        assets,
        template: deps.template,
        exporter: deps.exporter,
        captureDoc: deps.captureDoc,
        sanitize: deps.sanitize,
        fontSource: deps.fontSource,
        fonts: deps.fonts,
        emitFiles: deps.emitFiles,
        emitComment: deps.emitComment,
        scheduleThumb,
      }, { file, ...parsed });
      if (parsed.action !== 'accept-drift') return save();
      if (!parsed.accept) throw Error('Provide the comparison fingerprint and a reason.');
      acceptance = { fingerprint: parsed.accept.fingerprint, save };
    }
    const finishing = action === 'finish';
    if (finishing && (manifest.linkedRoot || !board?.origin)) throw Error('Finish requires a board created from a Draft in a standalone project. For regular or linked boards, run check with final: true instead.');
    if (!acceptance && !finishing && !['start','capture','check','compare','drift','to-canvas'].includes(action)) throw Error('Unknown Code Canvas action');
    const isReviewAction = action === 'capture' || action === 'check' || action === 'drift' || action === 'compare' || action === 'finish' || !!acceptance;
    const rootKeys = [...new Set([dir, root])].map(r => `root:${r}${isReviewAction ? ':review' : ''}`);
    return enqueue(rootKeys, async () => {
    const { grant: live, mode: currentAstroMode } = verifyTrust(manifest, stamp, root, rootStamp);
    if (manifest.linkedRoot) packages = live.link?.packages ?? []; // An approval may have landed while this waited.
    if ((finishing || action === 'check') && native && currentAstroMode !== 'project' && (await astroSurface(root)).config) {
      throw Error('Enable Project mode in Chort before checking a custom Astro config.');
    }
    let { origin, bundle } = await startTrustedRuntime(root, dir, rootStamp, stamp, manifest);
    activeRoots.set(file, root);
    const boardUrl = (id: string, kind: 'board' | 'element' | 'component' = 'board') => new URL(`/__${kind}/${id}?bundle=${bundle}`,origin);
    if (action === 'to-canvas') {
      if (!deps.importer || !deps.open) throw Error('Snapshot to Canvas unavailable');
      if (!board) throw Error('Expected boardId');
      const { width, height } = viewport.parse({ ...board.viewports[0], ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) });
      const state = a.state === undefined ? undefined : str('state');
      if (state !== undefined && !Object.hasOwn(board.states ?? {}, state)) throw unknownState('board', board.states);
      const steps = state === undefined ? [] : board.states![state];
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
        const page = firstPage(openDoc.store.snapshot());
        if (!page) throw Error('Target Canvas file has no page');
        const capture = a.width === undefined && a.height === undefined && state === undefined ? undefined : { height, steps };
        const shot = await deps.importer.snapshot(targetFile, boardUrl(board.id).href, width, page.id, capture);
        let placedPos: { x: number; y: number } | undefined;
        if (!createdHere) {
          const existing: LayoutRect[] = Object.values(openDoc.store.snapshot().nodes)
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
          return { ...n, name: board.name, note: explorationNote(file, board.id), styles };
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
    let restart: Promise<void> | undefined;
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
      audit = false,
    ) => {
      const attempt = () => {
        const url = boardUrl(id, kind);
        if (audit && kind === 'element') url.searchParams.set('reference', '1');
        return runReview(url, view, steps, format, sharedBrowser, withThumb, fullPage, audit ? undefined : maxLongEdge, { ...(!audit && clip && { clip }), ...(audit && { audit }) });
      };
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
          // Concurrent inspections share one runner restart per call.
          restart ??= runtime.stop(root).then(() => startTrustedRuntime(root, dir, rootStamp, stamp, manifest)).then(next => { ({ origin, bundle } = next); });
          await restart;
          res = await attempt();
        }
      }
      return res;
    };
    const rev = await projectRevision(root, packages);
    const fullPage = z.boolean().optional().parse(a.fullPage) ?? false;
    const maxLongEdge = z.number().int().min(64).max(2400).optional().parse(a.maxLongEdge);
    const clip = z.object({ x: z.number().nonnegative(), y: z.number().nonnegative(), width: z.number().positive(), height: z.number().positive() }).optional().parse(a.clip);
    const inspect = async (
      b: typeof manifest.boards[number],
      format?: 'png' | 'webp',
    ) => {
      const view = viewport.parse({ ...b.viewports[0], ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) });
      if (a.state && !Object.hasOwn(b.states ?? {}, str('state'))) throw unknownState('board', b.states);
      const steps = stepsSchema.parse(a.steps ?? (a.state ? b.states![str('state')] : []));
      const isDefaultView = view.width === b.viewports[0].width && view.height === b.viewports[0].height;
      const withThumb = Boolean(format) && isDefaultView && !fullPage && steps.length === 0 && !clip;
      return { ...await reviewWithRetry(b.id, 'board', view, steps, format, undefined, withThumb, fullPage), viewport: view, steps, withThumb };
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
    if (action === 'compare') {
      // Opt-in before/after replay of the boards that reach one source file; never part of a check.
      return withBrowser(browser => {
        const compare = {
          dir, root, packages, manifest, rev,
          map: <T, R>(items: T[], fn: (item: T) => Promise<R>) => pool(items, 3, fn),
          capture: async (shot: { boardId: string; width: number; height: number; steps: z.infer<typeof stepsSchema> }) => {
            const res = await reviewWithRetry(shot.boardId, 'board', { width: shot.width, height: shot.height }, shot.steps, 'png', browser, false, true);
            if (res.errors.length || !res.bytes) throw Error(res.errors.join('\n') || 'No capture');
            return res.bytes;
          },
        };
        return a.baseline === true ? captureBaseline(compare, str('source')).then(baseline => ({ baseline }))
          : compareBaseline(compare, a.source === undefined ? undefined : str('source'));
      });
    }
    const captureReference = async (format: 'png' | 'webp') => {
      const item = board ?? systemElement ?? systemComponent;
      if (!item?.origin) throw Error('No draft reference');
      const { width, height, bytes: draft } = await readPortReference(dir, item.origin);
      const view = { width, height };
      const shot = await reviewWithRetry(item.id, board ? 'board' : systemElement ? 'element' : 'component', view, [], format, undefined, false, false, true);
      return { ...shot, draft, source: item.origin, viewport: view, steps: [], withThumb: false };
    };
    if (action === 'drift' || acceptance) {
      // CLI acceptance carries just the image fingerprint. The inspector also pins the source revision.
      const fingerprint = acceptance?.fingerprint ?? acceptedDrift.shape.fingerprint.parse(a.fingerprint);
      const stale = Error('The Draft or implementation changed. Run checks again.');
      if ((!acceptance || a.rev !== undefined) && a.rev !== rev) throw stale;
      const { draft, bytes, source } = await captureReference('png');
      if (!bytes || driftFingerprint(draft, bytes) !== fingerprint ||
          await projectRevision(root, packages) !== rev || JSON.stringify(await readManifest(docPath)) !== JSON.stringify(manifest) ||
          !(await readPortReference(dir, source)).bytes.equals(draft)) throw stale;
      if (acceptance) return acceptance.save();
      const { worstRegion, firstChangedX } = diffBoardPng(draft, bytes);
      if (!worstRegion) throw Error('No changed pixels to review.');
      return {
        draft: 'data:image/png;base64,' + draft.toString('base64'),
        implementation: 'data:image/png;base64,' + Buffer.from(bytes).toString('base64'),
        draftCrop: crop(draft, worstRegion, firstChangedX), implementationCrop: crop(bytes, worstRegion, firstChangedX),
      };
    }
    if (action === 'capture') {
      const targetId = board?.id ?? systemElement?.id ?? systemComponent?.id;
      if (!targetId) throw Error('Expected boardId');
      const format = z.enum(['png','webp']).parse(a.format ?? 'png');
      const boardId = boardIdSchema.parse(targetId), prefix = `capture-${boardId}-`, cutoff = Date.now() - 86_400_000, cache = join(dir, '.cache');
      for (const name of await readdir(cache).catch(() => [])) {
        if (!name.startsWith(prefix)) continue;
        const old = join(cache, name);
        if ((await stat(old).then(s => s.isFile() ? s.mtimeMs : Infinity, () => Infinity)) < cutoff) await rm(old, { force: true }).catch(() => {});
      }
      if (z.boolean().optional().parse(a.matrix)) {
        const item = (board ?? systemElement ?? systemComponent)!, kind = board ? 'board' : systemElement ? 'element' : 'component';
        const states = ['default', ...Object.keys(item.states ?? {})].slice(0, 6);
        const viewports = board ? board.viewports
          : systemComponent ? (systemComponent.widths ?? [1280, 390]).map(w => ({ width: w, height: systemComponent.height ?? 320 }))
          : [{ width: 960, height: systemElement!.height ?? 320 }];
        const pairs = states.flatMap(state => viewports.map(view => ({ state, view })));
        const sheet = await withBrowser(async browser => stitchMatrix(await pool(pairs, 3, async ({ state, view }) => {
          const res = await reviewWithRetry(item.id, kind, view, state === 'default' ? [] : item.states![state], 'png', browser, false, fullPage);
          if (res.errors.length || !res.bytes) throw Error(`[${state} ${view.width}x${view.height}] ${res.errors.join('\n') || 'No capture'}`);
          // PNG IHDR holds the real tile size (fullPage/maxLongEdge change it).
          const png = Buffer.from(res.bytes);
          return { label: `${state} · ${view.width}x${view.height}`, bytes: res.bytes, width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
        }), format, browser));
        const path = await writeCacheFile(dir, `${prefix}matrix.${format}`, sheet.bytes);
        return { path, rev, boardId: targetId, matrix: { states, viewports }, mime: 'image/'+format, ...(a.inline === true && { data: Buffer.from(sheet.bytes).toString('base64') }) };
      }
      const result = a.reference === true ? await captureReference(format) : board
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
      const suffix = `${shotView.width}x${shotView.height}${a.state ? '-' + boardIdSchema.parse(a.state) : ''}${fullPage ? '-full' : ''}${clip ? '-clip' : ''}`;
      const path = await writeCacheFile(dir, `${prefix}${suffix}.${format}`, bytes!);
      return { path, rev, boardId: targetId, viewport: shotView, steps, mime: 'image/'+format, ...(fullPage && { fullPage: true }), ...(clip && { clip }), ...(a.inline === true && { data: Buffer.from(bytes!).toString('base64') }) };
    }
    const final = finishing || (z.boolean().optional().parse(a.final) ?? false);
    // Validate the prospective implementation, including lint that is suppressed while a module is seeded.
    const original = finishing && board?.origin?.seeded ? await readFile(docPath,'utf8') : undefined;
    if (original && JSON.stringify(manifestSchema.parse(JSON.parse(original))) !== JSON.stringify(manifest)) throw Error('Manifest changed. Run finish again.');
    if (finishing && board?.origin) delete board.origin.seeded;
    const explicitSize = a.width !== undefined || a.height !== undefined;
    const custom = explicitSize || a.state !== undefined || a.steps !== undefined;
    if (final && custom) throw Error('Final check runs every declared state and viewport. Omit state, steps, width and height.');
    // A project grant already covers the site's config, which astro check loads. Without the checker installed it would stop to ask.
    const projectCheck = !native && astroMode(manifest, deps.state.get().codeTrust?.[stamp]) === 'project' && await localFile(root, 'node_modules/@astrojs/check/package.json').then(() => true, () => false);
    const oxlint = !manifest.linkedRoot && !native && await localFile(root, 'package.json')
      .then(file => readFile(file, 'utf8')).then(text => !!JSON.parse(text).devDependencies?.oxlint, () => false);
    const targets = board ? [board] : a.boardId ? [] : manifest.boards;
    const elementTargets = systemElement ? [systemElement] : !a.boardId && !a.state && !a.steps ? (manifest.system?.elements ?? []) : [];
    const componentTargets = systemComponent ? [systemComponent] : !a.boardId && !a.state && !a.steps ? (manifest.system?.components ?? []) : [];
    const jobs = [
      ...targets.map(item => ({ item, kind: 'board' as const, views: item.viewports })),
      ...elementTargets.map(item => ({ item, kind: 'element' as const, views: [{ width: 960, height: item.height ?? 320 }] })),
      ...componentTargets.map(item => ({ item, kind: 'component' as const, views: (item.widths ?? [1280,390]).map(width => ({ width, height: item.height ?? 320 })) })),
    ];
    // Run static checks (tsc/astro check + oxlint), import-graph analysis, and headless browser reviews concurrently,
    // and parallelize across flattened (target × state × viewport) runs so single-board final checks also scale.
    const runBrowserJobs = async (): Promise<CheckedTarget[]> => {
      if (!jobs.length) return [];
      const results: CheckedTarget[] = jobs.map(() => ({ errors: [], findings: [], runs: [], skippedStates: [] }));
      type RunSpec = {
        jobIndex: number;
        item: typeof jobs[number]['item'];
        kind: typeof jobs[number]['kind'];
        view: typeof jobs[number]['views'][number];
        state: string | undefined;
        compare: boolean;
        tag: string;
        reference: Awaited<ReturnType<typeof readPortReference>> | undefined;
        origin: typeof jobs[number]['item']['origin'];
      };
      const specs: RunSpec[] = [];
      for (let jobIndex = 0; jobIndex < jobs.length; jobIndex++) {
        const { item, kind, views } = jobs[jobIndex];
        const result = results[jobIndex];
        const missingModule = await localFile(root, item.module).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT' ? true : Promise.reject(e));
        if (missingModule) {
          result.errors.push(`Missing ${kind} module "${item.module}". Add the file or update chort.json.`);
          continue;
        }
        const origin = item.origin;
        const reference = origin && !custom ? await readPortReference(dir, origin).catch(e => {
          result.errors.push('Canvas reference unavailable — ' + e.message);
          return undefined;
        }) : undefined;
        const sizes = explicitSize ? [viewport.parse({ ...views[0], ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) })] : views;
        const states = final ? [undefined, ...Object.keys(item.states ?? {})] : [a.state === undefined ? undefined : str('state')];
        result.skippedStates = Object.keys(item.states ?? {}).filter(key => !states.includes(key));
        let compared = false;
        for (const state of states) for (const view of sizes) {
          const compare = !!reference && !compared && state === undefined && reference.width === view.width && reference.height === view.height;
          const tag = final || sizes.length > 1 && view !== sizes[0] ? `[${state ? state + ' ' : ''}${view.width}x${view.height}] ` : '';
          specs.push({ jobIndex, item, kind, view, state, compare, tag, reference, origin });
          if (compare) compared = true;
        }
        if (reference && !compared) {
          specs.push({ jobIndex, item, kind, view: { width: reference.width, height: reference.height }, state: undefined, compare: true, tag: '[Canvas size] ', reference, origin });
        }
      }
      if (!specs.length) return results;
      const outcomes = await withBrowser(browser => pool(specs, 4, async spec => {
        const errors: string[] = [];
        const findings: CheckedTarget['findings'] = [];
        let bytes: Uint8Array | undefined;
        try {
          if (spec.state !== undefined && !Object.hasOwn(spec.item.states ?? {}, spec.state)) throw unknownState(spec.kind, spec.item.states);
          const steps = stepsSchema.parse(a.steps ?? (spec.state === undefined ? [] : spec.item.states![spec.state]));
          const res = await reviewWithRetry(spec.item.id, spec.kind, spec.view, steps, spec.compare ? 'png' : undefined, browser, false, false, spec.compare);
          for (const e of res.errors) errors.push(spec.tag + e);
          for (const f of res.findings) findings.push(spec.tag ? { ...f, detail: final || spec.compare ? spec.tag + f.detail : f.detail + ' (' + spec.view.width + 'x' + spec.view.height + ')' } : f);
          if (spec.compare && spec.reference && spec.origin) {
            if (!res.bytes) throw Error('No render returned');
            bytes = res.bytes;
          }
        } catch (e) { errors.push(spec.tag + (spec.compare ? 'Canvas reference comparison failed — ' : '') + (e as Error).message); }
        return { spec, errors, findings, bytes };
      }));
      for (const { spec, errors, findings, bytes } of outcomes) {
        const result = results[spec.jobIndex];
        const beforeErrors = result.errors.length, beforeFindings = result.findings.length;
        result.errors.push(...errors);
        result.findings.push(...findings);
        if (bytes && spec.reference && spec.origin) {
          try { comparePort(result, spec.origin, spec.reference.bytes, bytes); }
          catch (e) { result.errors.push(spec.tag + 'Canvas reference comparison failed — ' + (e as Error).message); }
        }
        result.runs.push({ ...spec.view, ...(spec.state && { state: spec.state }), ...(spec.compare && { reference: true }),
          errors: result.errors.length - beforeErrors, findings: result.findings.length - beforeFindings });
      }
      return results;
    };
    const [{ diagnostics: typeAndLint, lint: rawLint, sources: allSources }, systemUsage, results] = await Promise.all([
      checks(root, rev, projectCheck ? 'project' : native, oxlint),
      usage(root, manifest, rev).catch(() => undefined),
      runBrowserJobs(),
    ]);
    const scope = manifest.linkedRoot ? await linkedScope(root, manifest) : undefined;
    const sources = scope ? new Map([...allSources].filter(([name]) => scope.has(name))) : allSources;
    const allEntries = [...manifest.boards, ...(manifest.system?.elements ?? []), ...(manifest.system?.components ?? [])];
    const seededEntries = allEntries.filter(item => item.origin?.seeded);
    const seededModules = new Set(seededEntries.map(item => item.module));
    const seeded = seededEntries.map(item => item.id);
    const { lint, conventions } = splitLint(sortLintIssues([
      ...rawLint.filter(item => !seededModules.has(item.file) && (!scope || scope.has(item.file))),
      ...lintManifest(manifest),
      ...lintSystemGraph(systemUsage, finishing ? [] : seeded),
      ...lintProjectArchitecture(sources, manifest, seededModules),
    ]), !!manifest.linkedRoot);
    const boards = targets.map((item,i) => ({ boardId: item.id, ...results[i] }));
    const elements = elementTargets.map((item,i) => ({ elementId: item.id, ...results[targets.length + i] }));
    const components = componentTargets.map((item,i) => ({ componentId: item.id, ...results[targets.length + elementTargets.length + i] }));
    const quality = finishing ? await buildStarter(root, native, deps.template) : undefined;
    const format = quality?.format ?? (final && (native || oxlint) ? await checkFormat(root, native) : undefined);
    const diagnostics = [typeAndLint, format && !format.ok && format.diagnostics, quality?.build && !quality.build.ok && quality.build.diagnostics].filter(Boolean).join('\n');
    const runnerRevision = runtime.status(root).revision;
    if (await projectRevision(root, packages) !== rev || (manifest.linkedRoot && JSON.stringify(await readManifest(docPath)) !== JSON.stringify(manifest))) {
      throw Error('Project changed during the check. Run it again against the current revision.');
    }
    const ok = (!quality || !!quality.build?.ok) && !diagnostics && !lint.length && results.every(r => !r.errors.length && r.findings.every(f => f.heuristic));
    if (original && board) {
      if (ok) {
        const updated = JSON.parse(original);
        delete updated.boards.find((b: {id:string}) => b.id === board.id).origin.seeded;
        if (await identity(dir) !== stamp || deps.state.get().codeTrust?.[stamp]?.identity !== stamp ||
            !await replaceFile(docPath, JSON.stringify(updated,null,2)+'\n', original)) throw Error('Project changed. Run finish again.');
        deps.emitFiles?.();
      } else seeded.push(board.id);
    }
    const finalRunnerRevision = runtime.status(root).revision;
    const coverage = systemUsage
      ? {
          unregisteredRepeats: systemUsage.unregisteredRepeats,
          unusedItems: systemUsage.unusedItems,
          ...(systemUsage.layerViolations?.length ? { layerViolations: systemUsage.layerViolations } : {}),
          ...(systemUsage.orphanModules?.length ? { orphanModules: systemUsage.orphanModules } : {}),
        }
      : undefined;
    const compact = a.compact === true;
    // A board still in starter state stays listed: the caller has to finish it even when it renders clean.
    const shown = <T extends CheckedTarget>(items: T[]) => compact ? items.filter(item => needsWork(item) || 'boardId' in item && seeded.includes(String(item.boardId))) : items;
    const [boardRows, elementRows, componentRows] = [shown(boards), shown(elements), shown(components)];
    const listed = new Set<CheckedTarget>([...boardRows, ...elementRows, ...componentRows]);
    return {
      ok, rev: ok && original ? await projectRevision(root, packages) : rev, ...(quality && {quality}), runnerRevision: finalRunnerRevision ?? runnerRevision, scope: final ? 'final' : custom ? 'custom' : 'quick', diagnostics, lint, boards: boardRows,
      ...(compact && { checked: jobs.length, runs: results.reduce((count, item) => count + item.runs.length, 0),
        clean: [...boards, ...elements, ...components].flatMap((item, i) => listed.has(item) ? [] : [jobs[i].item.id]) }),
      validation: (native ? 'astro check + oxlint' : projectCheck ? 'astro check'
        : manifest.boards.some(b => b.module.endsWith('.astro')) ? 'TS files only. Astro checks need the project option and @astrojs/check in the linked repo'
        : oxlint ? 'tsc + oxlint' : manifest.linkedRoot ? 'tsc only. Chort does not run the repo’s own linter' : 'tsc only. This project predates the oxlint starter') + (format ? ' + oxfmt' : '') + (quality?.build ? ' + build' : ''),
      ...(conventions.length ? { conventions } : {}),
      ...(elementRows.length ? { elements: elementRows } : {}),
      ...(componentRows.length ? { components: componentRows } : {}),
      ...(coverage ? { coverage } : {}),
      ...(seeded.length ? { seeded, ...(manifest.linkedRoot && { linked: true }) } : {}),
    };
    });
  }
  return { runtime, isRunning: (file: string) => { const r = activeRoots.get(file); return !!r && runtime.status(r).running; }, async call(action: string, a: Record<string,unknown>): Promise<unknown> {
    const isReview = action === 'capture' || action === 'check' || action === 'drift' || action === 'compare' || action === 'finish' || (action === 'origin' && a.action === 'accept-drift');
    const isLifecycle = action === 'trust' || action === 'project-mode' || action === 'stop' || action === 'restart' || action === 'link';
    const rawKey = a.file ?? (a.target as { file?: string } | undefined)?.file;
    const baseKey = typeof rawKey === 'string' ? await deps.files.resolveFileId(rawKey) : String(a.root ?? '');
    const keys = isLifecycle
      ? [`file:${baseKey}`, `file:${baseKey}:review`]
      : [`file:${baseKey}${isReview ? ':review' : ''}`];
    return enqueue(keys, () => dispatch(action, a));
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
