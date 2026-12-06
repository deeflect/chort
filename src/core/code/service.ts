import { access, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { createFiles } from '../workspace/files.ts';
import type { createWorkspaceState } from '../workspace/state.ts';
import { isCodePath } from '../../shared/document-path.ts';
import { reviewBoard, withReviewBrowser } from '../worker/code-board.ts';
import { createRuntimes } from './runtime.ts';
import { identity, id as boardIdSchema, localFile, readManifest, stepsSchema, viewport } from './manifest.ts';
import { comments, privateDir, selection } from './comments.ts';
import { digest, editStyle, editText, editToken, parseAnchor, readTokens, replaceFile } from './source.ts';
import { projectChecks, projectRevision } from './check.ts';

import type { Events } from '../events.ts';

type Deps = { files: ReturnType<typeof createFiles>; state: ReturnType<typeof createWorkspaceState>; template: string; parents: string[]; emitFiles?: () => void; emitComment?: (event: Events['codeComment']) => void };
export function createCode(deps: Deps) {
  const runtime = createRuntimes(deps.parents), checks = projectChecks();
  const picks = new Map<string,z.infer<typeof selection>>();
  const pending = new Map<string,Promise<unknown>>();
  const thumbTimers = new Map<string,ReturnType<typeof setTimeout>>();
  const thumbInFlight = new Set<string>();
  let closed = false;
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
  async function boardThumbs(dir: string, file: string, boards: { id: string }[]) {
    const out: Record<string, string> = {};
    for (let i = 0; i < boards.length; i++) {
      const b = boards[i];
      const perBoard = await stat(join(dir, '.cache', `board-${b.id}.webp`)).catch(() => null);
      if (perBoard?.isFile()) {
        out[b.id] = `/api/thumb?file=${encodeURIComponent(file)}&board=${encodeURIComponent(b.id)}&v=${Math.floor(perBoard.mtimeMs)}`;
      } else if (i === 0) {
        const primary = await stat(join(dir, '.cache', 'thumb.webp')).catch(() => null);
        if (primary?.isFile()) out[b.id] = `/api/thumb?file=${encodeURIComponent(file)}&v=${Math.floor(primary.mtimeMs)}`;
      }
    }
    return out;
  }
  function scheduleThumb(file: string, delay = 2500) {
    if (closed || process.env.VITEST || process.env.NODE_ENV === 'test') return;
    const prev = thumbTimers.get(file);
    if (prev) clearTimeout(prev);
    thumbTimers.set(file, setTimeout(() => {
      thumbTimers.delete(file);
      if (closed || thumbInFlight.has(file)) return;
      thumbInFlight.add(file);
      void (async () => {
        try {
          const { dir: path, docPath } = await deps.files.located(file);
          const dir = await realpath(path), manifest = await readManifest(docPath);
          if (!manifest.boards.length) return;
          const stamp = await identity(dir), grant = deps.state.get().codeTrust?.[stamp];
          if (grant?.identity !== stamp) return;
          const root = manifest.linkedRoot ? grant.link?.root : dir;
          if (!root || !runtime.status(root).running) return;
          const rootStamp = manifest.linkedRoot ? grant.link!.identity : stamp;
          const { origin, bundle } = await runtime.start(root,dir,rootStamp,stamp);
          await withReviewBrowser(async browser => {
            for (let i = 0; i < manifest.boards.length && !closed; i++) {
              const b = manifest.boards[i];
              const { thumbnail, errors } = await reviewBoard(new URL('/__board/'+b.id+'?bundle='+bundle,origin), b.viewports[0], [], 'webp', browser);
              if (!closed && thumbnail && !errors.length) {
                await writeThumb(dir, thumbnail, b.id);
                if (i === 0) await writeThumb(dir, thumbnail);
              }
            }
          });
        } catch { /* Best-effort background thumbnail refresh. */ }
        finally { thumbInFlight.delete(file); }
      })();
    }, delay));
  }
  async function dispatch(action: string, a: Record<string,unknown>) {
    const str = (k: string) => z.string().min(1).parse(a[k]);
    if (action === 'create') return deps.files.createCode(str('name'),deps.template);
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
    if (action === 'open') {
      await deps.state.update(s => { s.opened[file] = new Date().toISOString(); });
      const packages = await localFile(dir,'package-lock.json').then(async path => {
        if ((await stat(path)).size > 4 * 1024 * 1024) return null;
        const lock = JSON.parse(await readFile(path,'utf8'));
        return lock.packages && typeof lock.packages === 'object' ? Object.keys(lock.packages).filter(Boolean).length : null;
      }).catch(() => null);
      return { file, trusted, manifest, folder:dir, packages, thumb: (await deps.files.info(file)).thumb, boardThumbs: await boardThumbs(dir, file, manifest.boards) };
    }
    if (action === 'boards' || action === 'layout') return { file, trusted, boards: manifest.boards.map((b,row) => ({ ...b, row, columns: b.viewports })), ...(manifest.system && { system: manifest.system }), boardThumbs: await boardThumbs(dir, file, manifest.boards) };
    if (!trusted) throw Error('Trust this Code project first');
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
    if (action === 'status') return runtime.status(root);
    if (action === 'stop') { await runtime.stop(root); return runtime.status(root); }
    const board = manifest.boards.find(b => b.id === a.boardId);
    if (a.boardId !== undefined && !board) throw Error('Unknown board');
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
      const res = await editToken(root,str('name'),str('value'),z.string().optional().parse(a.hash));
      if (!res.conflict) scheduleThumb(file);
      return res;
    }
    if (action === 'text') {
      const res = await editText(root,str('source'),str('hash'),z.string().max(16000).parse(a.text));
      if (!res.conflict) scheduleThumb(file);
      return res;
    }
    if (action === 'style') {
      const res = await editStyle(root,str('source'),{
        prop: z.string().optional().parse(a.prop),
        value: z.string().optional().parse(a.value),
        hash: z.string().optional().parse(a.hash),
        revert: z.string().max(4000).optional().parse(a.revert),
      });
      if (!res.conflict) scheduleThumb(file);
      return res;
    }
    if (action === 'selection') {
      if (a.source !== undefined) {
        const pick = selection.parse(a);
        await localFile(root,parseAnchor(pick.source).file);
        picks.set(stamp,pick);
      }
      const pick = picks.get(stamp);
      return pick ? { ...pick, hash: digest(await readFile(await localFile(root,parseAnchor(pick.source).file))) } : null;
    }
    if (!['start','capture','check'].includes(action)) throw Error('Unknown Code Canvas action');
    const { origin, bundle } = await runtime.start(root,dir,rootStamp,stamp);
    const boardUrl = (id: string, kind: 'board' | 'element' = 'board') => new URL(`/__${kind}/${id}?bundle=${bundle}`,origin);
    if (action === 'start') {
      if (manifest.boards.length) {
        const missing = (await Promise.all(manifest.boards.map(b => hasThumb(dir, b.id)))).some(ok => !ok) || !(await hasThumb(dir));
        if (missing) scheduleThumb(file, 400);
      }
      const mountOf = (id: string, kind: 'board' | 'element') => {
        const url = boardUrl(id, kind).href, mountId = crypto.randomUUID();
        return { id, url, mountId, frame: '/code-frame?' + new URLSearchParams({ file, url, mountId }) };
      };
      return {
        origin,
        boards: manifest.boards.map(b => mountOf(b.id, 'board')),
        elements: (manifest.system?.elements ?? []).map(el => mountOf(el.id, 'element')),
      };
    }
    const rev = await projectRevision(root);
    const inspect = async (b: typeof manifest.boards[number], format?: 'png' | 'webp', sharedBrowser?: Parameters<typeof reviewBoard>[4]) => {
      const view = viewport.parse({ ...b.viewports[0], ...(a.width !== undefined && { width: a.width }), ...(a.height !== undefined && { height: a.height }) });
      if (a.state && !Object.hasOwn(b.states ?? {}, str('state'))) throw Error('Unknown board state');
      const steps = stepsSchema.parse(a.steps ?? (a.state ? b.states![str('state')] : []));
      return { ...await reviewBoard(boardUrl(b.id),view,steps,format,sharedBrowser), viewport: view, steps };
    };
    if (action === 'capture') {
      if (!board) throw Error('Expected boardId');
      const format = z.enum(['png','webp']).parse(a.format ?? 'png');
      const { bytes, thumbnail, errors, viewport, steps } = await inspect(board,format);
      if (errors.length) throw Error(errors.join('\n'));
      if (thumbnail) {
        await writeThumb(dir, thumbnail, board.id);
        if (board.id === manifest.boards[0]?.id || !await hasThumb(dir)) await writeThumb(dir, thumbnail);
      }
      const path = await writeCacheFile(dir, `capture-${boardIdSchema.parse(board.id)}.${format}`, bytes!);
      return { path, rev, boardId: board.id, viewport, steps, mime: 'image/'+format, ...(a.inline === true && { data: Buffer.from(bytes!).toString('base64') }) };
    }
    const project = await checks(root,rev);
    const boards: { boardId: string; errors: string[]; findings: Awaited<ReturnType<typeof reviewBoard>>['findings'] }[] = [];
    const targets = board ? [board] : manifest.boards;
    if (targets.length) await withReviewBrowser(async browser => {
      for (const b of targets) {
        try { const { errors,findings } = await inspect(b, undefined, browser); boards.push({ boardId: b.id,errors,findings }); }
        catch (e) { boards.push({ boardId: b.id, errors: [(e as Error).message], findings: [] }); }
      }
    });
    return { ok: !project.diagnostics && !project.lint.length && boards.every(b => !b.errors.length && b.findings.every(f => f.heuristic)), rev, ...project, boards };
  }
  return { runtime, async call(action: string, a: Record<string,unknown>): Promise<unknown> {
    const key = String(a.file ?? '');
    const work = (pending.get(key) ?? Promise.resolve()).catch(() => {}).then(() => dispatch(action,a));
    pending.set(key,work);
    try { return await work; } finally { if (pending.get(key) === work) pending.delete(key); }
  }, async close() { closed = true; for (const t of thumbTimers.values()) clearTimeout(t); thumbTimers.clear(); await Promise.allSettled(pending.values()); await runtime.close(); } };
}
