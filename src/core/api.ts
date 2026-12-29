import { z } from 'zod';
import type { createCode } from './code/service.ts';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { localIconLibrary } from './icon-library.ts';
import { createAgents } from './agents.ts';
import { createAssets } from './assets.ts';
import { createDepthModels } from './depth.ts';
import { applyOperation, unknownNode } from './doc/ops.ts';
import { pixelDiffPng, summarizeDocDiff } from './doc/diff.ts';
import { parseOperation } from './doc/parse.ts';
import { buildHandoff, captureReference, handoffAssetReader, writeHandoff, type DocCapturer } from './handoff.ts';
import { createFiles } from './workspace/files.ts';
import { createOpenDocuments } from './workspace/open.ts';
import { isVideo, type ExportFormat } from './export.ts';
import type { createImporter } from './import.ts';
import { parsePaperExport } from './migrate-paper.ts';
import { parseCssTokens } from './sync.ts';
import { importFromDoc, TEMPLATE_IDS, type TemplateId } from './templates.ts';
import { chrome } from './worker/browser.ts';
import { recentLogs, sendReport } from './report.ts';
import type { Telemetry } from './telemetry.ts';
import { validateClientEvent } from '../shared/telemetry.ts';
import type { SystemInfo } from '../shared/api.ts';
import { getJsx } from '../shared/jsx.ts';
import { bindTokens } from '../shared/system.ts';
import { defaultLayer, makeShader, shaderLayers } from '../shared/shader.ts';
import { videoSeconds } from '../shared/motion.ts';
import type { Actor, Doc } from '../shared/types.ts';
import type { Operation } from '../shared/ops.ts';
import { firstPage } from '../shared/pages.ts';
import type { createEvents } from './events.ts';
import type { createTurns } from './turns.ts';
import { formatShadcnTokensCss, formatTailwindTokensCss, formatThemeBlocksCss, isSafeTokenDeclaration } from '../shared/tokens.ts';
import { ASSET_PATH } from '../shared/config.ts';
import { planScreenSync, syncScreensInputSchema } from './screens.ts';
import { isCodePath } from '../shared/document-path.ts';

import { stripDocumentSuffix } from '../shared/document-path.ts';
const humanActor: Actor = { kind: 'human', id: 'local', name: 'You' };
type Sanitizer = (file: string, items: { id: string; text?: string; svg?: string }[]) => Promise<Record<string, { text?: string; svg?: string }>>;
type Deps = { workers?: Pick<ReturnType<typeof import('./worker/bridge.ts').createWorkerManager>, 'get'>; code?: ReturnType<typeof createCode>; events?: ReturnType<typeof createEvents>; telemetry?: Telemetry; root: string; port: number; version?: string; system?: SystemInfo; files: ReturnType<typeof createFiles>; open: ReturnType<typeof createOpenDocuments>; agents: ReturnType<typeof createAgents>; fonts?: Pick<ReturnType<typeof import('./fonts.ts').createFonts>, 'list' | 'info'>; exporter?: { render: (file: string, nodeId: string, format: ExportFormat, scale: number, seconds?: number, options?: { includeOverflow?: boolean; state?: string; theme?: string }) => Promise<{ bytes: Uint8Array; mime: string }> }; importer?: ReturnType<typeof createImporter>; sanitize?: Sanitizer; captureDoc?: DocCapturer; assets?: ReturnType<typeof createAssets>; depthModels?: ReturnType<typeof createDepthModels>; turns?: Pick<ReturnType<typeof createTurns>, 'noteCommit'> };

export function createApi(deps: Deps) {
  const mcpUrl = `http://127.0.0.1:${deps.port}/mcp`;
  const assets = deps.assets ?? createAssets({ root: deps.root });
  const depthModels = deps.depthModels ?? createDepthModels();
  return async (method: string, raw: unknown, signal?: AbortSignal): Promise<{ body: unknown; mime?: string }> => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected JSON object');
    let a = raw as Record<string, unknown>;
    if (typeof a.file === 'string') {
      const file = await deps.files.resolveFileId(a.file);
      if (file !== a.file) a = { ...a, file };
    }
    const str = (key: string) => { if (typeof a[key] !== 'string') throw Error(`Expected ${key}`); return a[key] as string; };
    const parent = (key: string) => a[key] === null || a[key] === undefined ? null : str(key);
    if (method.startsWith('code/') && deps.code) return { body: await deps.code.call(method.slice(5),a) };
    const agentUrl = a.profile === 'code' ? mcpUrl + '?profile=code' : mcpUrl;
    switch (method) {
      case 'info.get': return { body: { version: deps.version ?? '0.0.0', system: deps.system, browser: chrome(), workspace: { id: 'local', name: basename(resolve(deps.root)), path: resolve(deps.root) }, port: deps.port, mcpUrl: agentUrl, clients: deps.agents.connect(agentUrl), apps: deps.agents.apps(agentUrl) } };
      case 'telemetry.get': return { body: deps.telemetry ? deps.telemetry.state() : { enabled: false, decided: true, lockedByEnv: false } };
      case 'telemetry.set': {
        if (typeof a.enabled !== 'boolean') throw Error('Expected boolean enabled');
        return { body: deps.telemetry ? await deps.telemetry.setEnabled(a.enabled) : { enabled: false, decided: true, lockedByEnv: false } };
      }
      case 'telemetry.decide': {
        if (typeof a.enabled !== 'boolean') throw Error('Expected boolean enabled');
        return { body: deps.telemetry ? await deps.telemetry.decide(a.enabled) : { enabled: false, decided: true, lockedByEnv: false } };
      }
      case 'telemetry.track': {
        const parsed = validateClientEvent(a);
        deps.telemetry?.track(parsed.event, parsed.props);
        return { body: { ok: true } };
      }
      case 'report.logs': return { body: { text: recentLogs() } };
      case 'report.send': if (!deps.system) throw Error('Reports unavailable'); return { body: await sendReport(a, deps.system, recentLogs()) };
      case 'files.list': return { body: await deps.files.list() };
      case 'files.create': {
        const template = a.template === undefined ? undefined : str('template');
        if (template !== undefined && !TEMPLATE_IDS.includes(template as TemplateId)) throw Error(`Unknown template: ${template}`);
        return { body: await deps.files.create(a.name === undefined ? undefined : str('name'), undefined, null, template as TemplateId | undefined) };
      }
      case 'folders.list': return { body: await deps.files.listFolders() };
      case 'folders.create': return { body: await deps.files.createFolder(str('name'), parent('parent')) };
      case 'folders.delete': return { body: await deps.files.removeFolder(str('folder')) };
      case 'files.move': {
        if (!Object.hasOwn(a, 'parent')) throw Error('Expected parent');
        const file = str('file');
        const moved = await deps.files.moveResources([file], parent('parent'));
        return { body: await deps.files.info(moved.moved[0] ?? moved.alreadyThere[0]) };
      }
      case 'files.rename': return { body: await deps.files.rename(str('file'), str('name')) };
      case 'files.duplicate': return { body: await deps.files.duplicate(str('file')) };
      case 'files.archive': return { body: await deps.files.archive(str('file'), a.archived === true) };
      case 'files.reveal': return { body: await deps.files.reveal(str('file')) };
      case 'agents.list': return { body: deps.agents.list() };
      case 'agents.connect': return { body: await deps.agents.register(str('id'), agentUrl) };
      case 'history.list': return { body: (await deps.open.get(str('file'))).history.list() };
      case 'history.diff': {
        const file = str('file'), turnId = str('turnId');
        const entry = await deps.open.get(file);
        const current = entry.store.snapshot();
        const before = await entry.history.before(turnId);
        const after = await entry.history.after(turnId, current);
        const diff = summarizeDocDiff(before, after);
        const boardOf = (doc: Doc, id: string): string | undefined => {
          let cur = doc.nodes[id];
          while (cur && doc.nodes[cur.parent]) cur = doc.nodes[cur.parent];
          return cur && doc.pages[cur.parent] ? cur.id : undefined;
        };
        const candidateIds = [
          ...(typeof a.nodeId === 'string' ? [a.nodeId] : []),
          ...diff.changed.map(item => item.id),
          ...diff.added.map(item => item.id),
          ...diff.removed.map(item => item.id),
        ];
        const targetBoard = candidateIds.map(id => boardOf(after, id) ?? boardOf(before, id)).find(Boolean)
          ?? Object.values(after.nodes).find(node => after.pages[node.parent] && !after.pages[node.parent].archive)?.id
          ?? Object.values(before.nodes).find(node => before.pages[node.parent] && !before.pages[node.parent].archive)?.id;
        let diffPct: number | null = null;
        let diffImage: string | undefined;
        let beforeImage: string | undefined;
        let afterImage: string | undefined;
        if (targetBoard && deps.captureDoc) {
          try {
            const [bShot, aShot] = await Promise.all([
              before.nodes[targetBoard] ? deps.captureDoc(file, before, targetBoard, 1) : Promise.resolve(null),
              after.nodes[targetBoard] ? deps.captureDoc(file, after, targetBoard, 1) : Promise.resolve(null),
            ]);
            if (bShot) beforeImage = `data:image/png;base64,${Buffer.from(bShot.bytes).toString('base64')}`;
            if (aShot) afterImage = `data:image/png;base64,${Buffer.from(aShot.bytes).toString('base64')}`;
            if (bShot && aShot) {
              const px = pixelDiffPng(bShot.bytes, aShot.bytes);
              diffPct = px.diffPct;
              diffImage = `data:image/png;base64,${Buffer.from(px.diffPng).toString('base64')}`;
            }
          } catch { /* fall back to text summary if capture unavailable */ }
        }
        return { body: { summary: diff.summary, diffPct, ...(diffImage ? { diffImage } : {}), ...(beforeImage ? { beforeImage } : {}), ...(afterImage ? { afterImage } : {}), added: diff.added.length, removed: diff.removed.length, changed: diff.changed.length, ...(targetBoard ? { nodeId: targetBoard } : {}) } };
      }
      case 'tokens.importCss': {
        const file = str('file'), css = str('css'), bind = a.bind === true;
        const parsed = parseCssTokens(css);
        if (!parsed.tokens.length) return { body: { imported: 0, warnings: parsed.warnings } };
        const entry = await deps.open.get(file);
        await entry.store.commit(humanActor, crypto.randomUUID(), async doc => {
          const set = Object.fromEntries(parsed.tokens.map(token => [token.name, token.value]));
          const meta = Object.fromEntries(parsed.tokens.filter(token => token.type).map(token => [token.name, { type: token.type }]));
          const themes = Object.keys(parsed.themes).length ? parsed.themes : undefined;
          const op = parseOperation('setTokens', { set, ...(Object.keys(meta).length ? { meta } : {}), ...(themes ? { themes } : {}) }, humanActor);
          if (!bind) return op;
          const next = structuredClone(doc);
          for (const [k, v] of Object.entries(set)) next.tokens[k] = v;
          for (const [k, m] of Object.entries(meta)) next.tokenMeta[k] = { ...next.tokenMeta[k], ...m };
          const binding = bindTokens(next, Object.keys(set));
          return binding.updates.length ? { name: 'batch', args: { operations: [op, parseOperation('setStyles', { updates: binding.updates }, humanActor)] } } : op;
        });
        deps.turns?.noteCommit(file, humanActor);
        return { body: { imported: parsed.tokens.length, warnings: parsed.warnings } };
      }
      case 'files.importFrom': {
        const file = str('file'), sourceFile = await deps.files.resolveFileId(str('sourceFile'));
        const tokens = a.tokens !== false, components = a.components === true;
        const targetEntry = await deps.open.get(file);
        const sourceEntry = await deps.open.get(sourceFile);
        const sourceDoc = sourceEntry.store.snapshot();
        if (a.preview === true) {
          const doc = targetEntry.store.snapshot();
          const { tokensImported, tokensSkipped, componentsImported } = importFromDoc(doc, sourceDoc, { tokens, components });
          const conflicts = tokens ? Object.keys(sourceDoc.tokens).filter(name => Object.hasOwn(doc.tokens, name)) : [];
          return { body: { tokensImported, tokensSkipped, componentsImported, conflicts } };
        }
        if (tokens || components) {
          // Media is content-addressed: copy each verified source asset referenced by imported tokens or components before they land in the target.
          const planned = importFromDoc(targetEntry.store.snapshot(), sourceDoc, { tokens, components });
          const targetDir = deps.files.path(file), sourceDir = deps.files.path(sourceFile);
          const seen = new Set<string>();
          for (const [path, hash, ext] of JSON.stringify(planned.operations).matchAll(/assets\/([a-f0-9]{64})\.([a-z0-9]+)/g)) {
            if (seen.has(path)) continue;
            seen.add(path);
            let bytes: Uint8Array;
            try { bytes = await readFile((await assets.resolve(sourceDir, hash, ext)).path); } catch { continue; } // already missing in the source
            if ((await assets.ingestBytes(bytes, targetDir)).url !== path) throw Error(`Asset ${path} changed while copying`);
          }
        }
        let summary = { tokensImported: 0, tokensSkipped: 0, componentsImported: 0 };
        await targetEntry.store.commit(humanActor, crypto.randomUUID(), async targetDoc => {
          const imported = importFromDoc(targetDoc, sourceDoc, { tokens, components });
          summary = { tokensImported: imported.tokensImported, tokensSkipped: imported.tokensSkipped, componentsImported: imported.componentsImported };
          if (!imported.operations.length) return { name: 'batch', args: { operations: [] } };
          return imported.operations.length === 1 ? imported.operations[0] : { name: 'batch', args: { operations: imported.operations } };
        }, undefined, undefined, { clonePlan: false });
        deps.turns?.noteCommit(file, humanActor);
        return { body: summary };
      }
      case 'files.importPaper': {
        const content = str('content');
        const parsed = parsePaperExport(content);
        const warnings = [...parsed.warnings];
        let targetFile = typeof a.file === 'string' && a.file ? a.file : '';
        if (!targetFile) {
          const info = await deps.files.create(typeof a.name === 'string' && a.name.trim() ? a.name.trim() : 'Imported from Paper');
          targetFile = info.file;
        }
        const entry = await deps.open.get(targetFile);
        const tokenEntries = Object.entries(parsed.tokens);
        const pages = parsed.pages.length ? parsed.pages : parsed.html.trim() ? [{ name: 'Imported', html: parsed.html }] : [];
        // Prepare every page first, then publish one commit: a refused page leaves the file and its revision untouched.
        const prepared: { name: string; nodes: Awaited<ReturnType<NonNullable<Deps['importer']>['html']>>['nodes'] }[] = [];
        if (deps.importer) {
          const host = firstPage(entry.store.snapshot())?.id ?? ''; // pages are interchangeable normalization targets; new pages do not exist yet
          for (const pageSpec of pages) {
            const res = pageSpec.html.trim() ? await deps.importer.html(targetFile, pageSpec.html, host) : { nodes: [], warnings: [] };
            warnings.push(...res.warnings);
            prepared.push({ name: pageSpec.name, nodes: res.nodes });
          }
        } else if (pages.length) {
          warnings.push('HTML importer unavailable; only tokens were imported.');
        }
        const NOOP = Symbol('noop');
        let importedPages = 0;
        if (tokenEntries.length || prepared.length) {
          try {
            await entry.store.commit(humanActor, crypto.randomUUID(), async doc => {
              const working = structuredClone(doc);
              const ops: Operation[] = [];
              const push = (op: Operation) => { applyOperation(working, op); ops.push(op); };
              importedPages = 0;
              if (tokenEntries.length) push(parseOperation('setTokens', { set: parsed.tokens }, humanActor));
              prepared.forEach((pageSpec, i) => {
                let pageId = i === 0 ? firstPage(working)?.id : undefined;
                if (!pageId) {
                  const before = new Set(Object.keys(working.pages));
                  push(parseOperation('addPage', { name: pageSpec.name || `Page ${i + 1}` }, humanActor));
                  pageId = Object.keys(working.pages).find(id => !before.has(id))!;
                } else if (pageSpec.name && working.pages[pageId].name !== pageSpec.name) push(parseOperation('updatePage', { id: pageId, name: pageSpec.name }, humanActor));
                if (!pageSpec.nodes.length) return;
                const boards = pageSpec.nodes.every(node => node.type === 'frame')
                  ? pageSpec.nodes
                  : [{ type: 'frame' as const, name: pageSpec.name || 'Imported', styles: [['width', '1440px'] as [string, string], ['height', 'fit-content'] as [string, string]], children: pageSpec.nodes }];
                push({ name: 'insertNodes', args: { parent: pageId, nodes: boards } });
                importedPages++;
              });
              if (!ops.length) throw NOOP;
              return ops.length === 1 ? ops[0] : { name: 'batch', args: { operations: ops } };
            }, undefined, undefined, { clonePlan: false });
            deps.turns?.noteCommit(targetFile, humanActor);
          } catch (error) { if (error !== NOOP) throw error; }
        }
        return { body: { file: targetFile, pages: importedPages, tokens: tokenEntries.length, warnings } };
      }
      case 'files.unsaved': {
        const file = str('file');
        if (!deps.open.saveError(file)) throw Error('No unsaved file to recover');
        return { body: (await deps.open.get(file)).store.snapshot() };
      }
      case 'files.export': return { body: (await deps.open.get(str('file'))).store.snapshot() };
      case 'icons.list': {
        const body = [...new Set(localIconLibrary().byId.values())].filter(icon => icon.pack === 'lucide').map(({ name, width, height, body }) => ({
          name, svg: `<svg xmlns="http://www.w3.org/2000/svg" data-icon="${name}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">${body}</svg>`,
        }));
        return { body };
      }
      case 'fonts.list': if (!deps.fonts) throw Error('Fonts unavailable'); return { body: await deps.fonts.list() };
      case 'fonts.info': {
        if (!deps.fonts) throw Error('Fonts unavailable');
        const weights = z.array(z.number().int().min(1).max(1000)).max(1000).optional().parse(a.weights);
        return { body: await deps.fonts.info(str('family'), weights, signal) };
      }
      case 'export': {
        if (!deps.exporter) throw Error('Export unavailable');
        const format = str('format'); const scale = Number(a.scale ?? 1);
        const seconds = Number(a.seconds ?? (isVideo(format) ? videoSeconds((await deps.open.get(str('file'))).store.snapshot(), str('nodeId')) : 5));
        if (!['png', 'jpg', 'webp', 'pdf', 'svg', 'mp4', 'webm'].includes(format) || !Number.isFinite(scale) || scale <= 0 || scale > 4 || !Number.isFinite(seconds)) throw Error('Invalid export options');
        const opts = { includeOverflow: true, ...(typeof a.state === 'string' ? { state: a.state } : {}), ...(typeof a.theme === 'string' ? { theme: a.theme } : {}) };
        const result = await deps.exporter.render(str('file'), str('nodeId'), format as ExportFormat, scale, seconds, opts);
        return { body: result.bytes, mime: result.mime };
      }
      case 'comments.list': {
        const file = str('file');
        const status = a.status === undefined ? 'open' : str('status');
        if (!['open', 'resolved', 'all'].includes(status)) throw Error('Invalid status');
        if (isCodePath(file)) {
          if (!deps.code) throw Error('Code projects unavailable');
          const threads = await deps.code.call('comments', { file }) as { status: string }[];
          return { body: status === 'all' ? threads : threads.filter(t => t.status === status) };
        }
        const entry = await deps.open.get(file);
        const list = Object.values(entry.store.snapshot().comments).filter(c => status === 'all' || c.status === status);
        return { body: list };
      }
      case 'tokens.get': {
        const file = str('file');
        const format = a.format === undefined ? 'json' : str('format');
        if (!['json', 'css', 'tailwind', 'shadcn'].includes(format)) throw Error('Invalid format');
        const doc = (await deps.open.get(file)).store.snapshot();
        const entries = Object.entries(doc.tokens);
        if (format === 'json') return { body: { tokens: doc.tokens, tokenMeta: doc.tokenMeta, ...(doc.themes ? { themes: doc.themes } : {}) } };
        if (format === 'css') {
          const safe = entries.filter(([k, v]) => isSafeTokenDeclaration(k, v));
          return { body: { css: [`:root {\n${safe.map(([k, v]) => `  ${k}: ${v};`).join('\n')}\n}`, ...formatThemeBlocksCss(doc.themes, undefined, { entries: safe })].join('\n\n') } };
        }
        if (format === 'shadcn') return { body: { css: formatShadcnTokensCss(entries, doc.tokenMeta, entries, doc.themes).css } };
        return { body: { css: formatTailwindTokensCss(entries, doc.tokenMeta, entries, doc.themes).css } };
      }
      case 'wait': {
        if (!deps.events) throw Error('Wait unavailable');
        const targetFile = typeof a.file === 'string' && a.file ? a.file : undefined;
        const timeoutMs = a.timeoutMs === undefined ? 1_800_000 : Number(a.timeoutMs);
        if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 86_400_000) throw Error('timeoutMs must be 1 to 86400000');
        if (a.since !== undefined && !z.iso.datetime({ offset: true }).safeParse(a.since).success) throw Error('since must be an ISO 8601 timestamp, e.g. 2026-12-05T10:00:00Z');
        const since = typeof a.since === 'string' ? Date.parse(a.since) : undefined;
        const anyEdit = a.anyEdit === true, includePick = a.includePick === true, screenshot = a.screenshot === true;
        type Rect = { x: number; y: number; width: number; height: number };
        const padRect = (r: Rect, pad: number) => ({ x: Math.max(0, r.x - pad), y: Math.max(0, r.y - pad), width: r.width + 2 * pad, height: r.height + 2 * pad });
        // Best effort: a failed capture still returns the wakeup.
        const withShot = async (body: Record<string, unknown>) => {
          if (!screenshot || !deps.code || typeof body.file !== 'string' || !isCodePath(body.file) || typeof body.boardId !== 'string') return body;
          try {
            const shot = await deps.code.call('capture', { file: body.file, boardId: body.boardId, format: 'webp', ...(body.rect ? { clip: padRect(body.rect as Rect, 24) } : {}) }) as { path: string; mime: string };
            return { ...body, screenshot: { path: shot.path, mime: shot.mime } };
          } catch { return body; }
        };
        const codeExtras = (ev: { source?: string; fileHash?: string; edit?: unknown }) => ({ ...(ev.source ? { source: ev.source } : {}), ...(ev.fileHash ? { fileHash: ev.fileHash } : {}), ...(ev.edit ? { edit: ev.edit } : {}) });
        // Immediate check against comments created after `since` so callers never miss feedback between turns.
        if (since !== undefined) {
          const codeHit = async (file: string) => {
            const threads = await deps.code!.call('comments', { file }) as { id: string; boardId: string; status: string; source?: string; fileHash?: string; edit?: unknown; messages: { text: string; at: string }[] }[];
            for (const t of threads) {
              if (t.status !== 'open') continue;
              const msg = t.messages.find(m => Date.parse(m.at) > since);
              if (msg) return { timedOut: false, event: t.messages.length > 1 ? 'reply' : 'comment', file, threadId: t.id, boardId: t.boardId, text: msg.text, at: msg.at, ...codeExtras(t) };
            }
          };
          if (targetFile && isCodePath(targetFile) && deps.code) {
            const hit = await codeHit(targetFile);
            if (hit) return { body: await withShot(hit) };
          } else {
            const filesToCheck = targetFile ? [targetFile] : deps.open.list();
            for (const f of filesToCheck) {
              if (isCodePath(f)) continue;
              const doc = targetFile ? (await deps.open.get(f)).store.snapshot() : deps.open.current(f);
              if (!doc) continue;
              for (const c of Object.values(doc.comments)) {
                if (c.status !== 'open') continue;
                const msg = c.messages.find(m => m.author.kind === 'human' && Date.parse(m.at) > since);
                if (msg) return { body: { timedOut: false, event: c.messages.length > 1 ? 'reply' : 'comment', file: f, commentId: c.id, nodeId: c.nodeId, author: msg.author.name, text: msg.text, at: msg.at } };
              }
            }
            if (!targetFile && deps.code) for (const f of (await deps.files.list()).filter(x => x.kind === 'code')) {
              const hit = await codeHit(f.file).catch(() => undefined); // untrusted bundles have no readable comments
              if (hit) return { body: await withShot(hit) };
            }
          }
        }
        if (signal?.aborted) throw signal.reason ?? Error('Aborted');
        const hit = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const cleanup = () => { offCommit(); offCode(); offCodeEdit(); offPick(); clearTimeout(timer); signal?.removeEventListener('abort', onAbort); };
          const done = (payload: Record<string, unknown>) => { cleanup(); resolve(payload); };
          const onAbort = () => { cleanup(); reject(signal?.reason ?? Error('Aborted')); };
          const timer = setTimeout(() => done({ timedOut: true }), timeoutMs);
          signal?.addEventListener('abort', onAbort, { once: true });
          const offCommit = deps.events!.on('commit', ({ file, commit }) => {
            if (targetFile && file !== targetFile) return;
            if (commit.actor.kind !== 'human') return;
            for (const patch of commit.patches) {
              if (patch.path[0] === 'comments' && patch.op === 'add') {
                const commentId = String(patch.path[1] ?? '');
                const doc = deps.open.current(file);
                const comment = doc?.comments[commentId];
                const last = comment?.messages.at(-1);
                if (patch.path.length === 2 || patch.path[2] === 'messages') {
                  done({ timedOut: false, event: patch.path.length === 2 ? 'comment' : 'reply', file, rev: commit.rev, commentId, nodeId: comment?.nodeId, author: commit.actor.name, text: last?.text ?? '', at: last?.at ?? new Date().toISOString() });
                  return;
                }
              }
            }
            if (anyEdit) done({ timedOut: false, event: 'edit', file, rev: commit.rev, label: commit.label, author: commit.actor.name, at: new Date().toISOString() });
          });
          const offCode = deps.events!.on('codeComment', ev => {
            if (targetFile && ev.file !== targetFile) return;
            done({ timedOut: false, event: ev.kind, file: ev.file, threadId: ev.threadId, boardId: ev.boardId, text: ev.text, at: ev.at, ...codeExtras(ev) });
          });
          const offPick = deps.events!.on('codeSelection', ev => {
            if (!includePick || (targetFile && ev.file !== targetFile)) return;
            done({ timedOut: false, event: 'selection', file: ev.file, boardId: ev.boardId, source: ev.source, ...(ev.rect ? { rect: ev.rect } : {}), ...(ev.fileHash ? { fileHash: ev.fileHash } : {}), at: ev.at });
          });
          const offCodeEdit = deps.events!.on('codeEdit', ev => {
            if (!anyEdit || (targetFile && ev.file !== targetFile)) return;
            done({ timedOut: false, event: 'edit', file: ev.file, kind: ev.kind, at: ev.at });
          });
        });
        return { body: await withShot(hit) };
      }
      case 'export.handoff': {
        const file = str('file'), nodeId = str('nodeId');
        const fileDir = deps.files.path(file);
        const entry = await deps.open.get(file);
        const doc = entry.store.snapshot();
        const node = doc.nodes[nodeId];
        if (!node) throw Error(unknownNode(nodeId));
        const rev = entry.store.rev;
        const subtree: typeof node[] = [];
        const byParent = new Map<string, typeof node[]>();
        for (const item of Object.values(doc.nodes)) (byParent.get(item.parent) ?? byParent.set(item.parent, []).get(item.parent)!).push(item);
        const walk = (item: typeof node) => { subtree.push(item); for (const child of byParent.get(item.id) ?? []) walk(child); };
        walk(node);
        const items = subtree.filter(item => item.type === 'text' || item.type === 'svg').map(item => ({ id: item.id, ...(item.type === 'text' ? { text: item.text ?? '' } : { svg: item.svg ?? '' }) }));
        const sanitized = items.length ? (deps.sanitize ? await deps.sanitize(file, items) : Object.fromEntries(items.map(item => [item.id, 'text' in item ? { text: item.text } : { svg: item.svg }]))) : {};
        const jsx = getJsx(doc, nodeId, sanitized, { includeNodeIds: true, includeTokens: false, includeRootPositioning: false, format: 'inline-styles', pretty: true });
        const captured = await captureReference(deps, file, doc, nodeId, entry.store.snapshot);
        const built = await buildHandoff({
          doc, nodeId, file: stripDocumentSuffix(file), fileId: file, rev, jsx, exportedAt: new Date().toISOString(), ...captured,
          readAsset: handoffAssetReader(assets, fileDir),
          fontSource: deps.fonts ? family => deps.fonts!.info(family).then(info => (info as { source?: string })?.source, () => undefined) : undefined,
        });
        const folder = await writeHandoff(assets, fileDir, node.name, rev, built.files);
        return { body: { path: folder, files: Object.keys(built.files).sort(), rev, notes: built.notes, assets: built.assets, warnings: built.warnings } };
      }
      case 'nodes.check': {
        const file = str('file'), id = str('nodeId');
        const entry = await deps.open.get(file);
        return entry.store.run(async doc => {
          const board = doc.nodes[id], page = board && doc.pages[board.parent];
          if (board?.type !== 'frame' || !page || page.archive) throw Error('Select a board on a live page');
          const worker = deps.workers?.get(file);
          if (!worker) throw Error('Board checks unavailable');
          const report = await worker.check(id);
          if (a.mobile !== true) return { body: report };
          const mobile = await worker.check(id, undefined, [390]);
          return { body: { issues: [...report.issues, ...mobile.issues] } };
        }, signal);
      }
      case 'nodes.import': if (!deps.importer) throw Error('Import unavailable'); return { body: await deps.importer.html(str('file'), str('html'), str('parent')) };
      case 'depth.status': {
        return { body: await depthModels.status() };
      }
      case 'depth.prepare': {
        return { body: await depthModels.ensure(signal) };
      }
      case 'depth.save': {
        const file = str('file'), nodeId = str('nodeId'), dataUrl = str('dataUrl');
        if (!/^data:image\/png;base64,[A-Za-z0-9+/=\s]+$/i.test(dataUrl)) throw Error('Depth map must be a base64 PNG data URL');
        const expectedSrc = a.expectedSrc === undefined ? undefined : str('expectedSrc');
        const applyShader = a.applyShader !== false;
        const entry = await deps.open.get(file);
        const current = entry.store.snapshot().nodes[nodeId];
        if (!current) throw Error(unknownNode(nodeId));
        if (current.type !== 'image') throw Error('3D Depth requires an image node');
        if (expectedSrc !== undefined && current.src !== expectedSrc) throw Error('Image source changed during depth estimation');
        const fileDir = deps.files.path(file);
        const ingested = await assets.ingest(dataUrl, fileDir, signal);
        let commit;
        try {
          commit = await entry.store.commit(humanActor, crypto.randomUUID(), async doc => {
            const node = doc.nodes[nodeId];
            if (!node) throw Error(unknownNode(nodeId));
            if (node.type !== 'image') throw Error('3D Depth requires an image node');
            if (expectedSrc !== undefined && node.src !== expectedSrc) throw Error('Image source changed during depth estimation');
            const ops: Operation[] = [parseOperation('setDepth', { id: nodeId, depthSrc: ingested.url }, humanActor)];
            if (applyShader) {
              const existing = shaderLayers(node.shader);
              if (!existing.some(l => l.kind === 'depth-relight')) {
                const next = makeShader([defaultLayer('depth-relight'), ...existing]);
                ops.push(parseOperation('setShader', { ids: [nodeId], shader: next }, humanActor));
              }
            }
            return ops.length === 1 ? ops[0] : { name: 'batch', args: { operations: ops } };
          });
        } catch (err) {
          if (ingested.created && deps.assets?.canDelete?.(ingested.path, ingested.claim) !== false) {
            await entry.store.exclusive(async () => {
              if (deps.assets?.canDelete?.(ingested.path, ingested.claim) !== false && !JSON.stringify(entry.store.snapshot()).includes(ingested.url)) {
                await unlink(resolve(deps.files.path(entry.store.file), ingested.url)).catch(() => {});
              }
            }).catch(() => {});
          }
          throw err;
        }
        deps.turns?.noteCommit(file, humanActor);
        return { body: { depthSrc: ingested.url, rev: commit.rev } };
      }
      case 'screens.sync': {
        const parsed = syncScreensInputSchema.parse(a);
        let file = parsed.file;
        if (isCodePath(file)) throw Error('Invalid file path');
        const initialDir = deps.files.path(file);
        const seenKeys = new Set<string>();
        for (const screen of parsed.screens) {
          if (seenKeys.has(screen.key)) throw Error(`Duplicate screen key: ${screen.key}`);
          seenKeys.add(screen.key);
          if (!ASSET_PATH.test(screen.src)) throw Error(`Invalid asset reference: ${screen.src}`);
        }
        let missing = false;
        try {
          await deps.files.info(file);
        } catch (error) {
          const isNotFound = (error as NodeJS.ErrnoException)?.code === 'ENOENT'
            || (error instanceof Error && /^Unknown file\b/.test(error.message));
          if (!isNotFound) throw error;
          const dirExists = await lstat(initialDir).then(() => true, err => {
            if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
            throw err;
          });
          if (dirExists || parsed.create === false) throw error;
          missing = true;
        }
        for (const screen of parsed.screens) {
          const match = ASSET_PATH.exec(screen.src);
          if (!match) throw Error(`Invalid asset reference: ${screen.src}`);
          let resolved: Awaited<ReturnType<typeof assets.resolve>>;
          try {
            resolved = await assets.resolve(initialDir, match[1], match[2]);
          } catch (err) {
            if (missing && (err as NodeJS.ErrnoException)?.code === 'ENOENT') throw Error('Asset not found');
            throw err;
          }
          if (!resolved.mime.startsWith('image/')) throw Error(`Screen "${screen.name}" requires an image asset, got ${resolved.mime}`);
        }
        if (missing) {
          const stem = stripDocumentSuffix(file);
          const folder = dirname(stem) === '.' ? null : dirname(stem);
          const created = await deps.files.create(basename(stem), signal, folder);
          file = created.file;
        }
        const entry = await deps.open.get(file);
        const NOOP = Symbol('noop');
        let plan: ReturnType<typeof planScreenSync> | undefined;
        try {
          await entry.store.commit(humanActor, crypto.randomUUID(), async doc => {
            plan = planScreenSync(doc, parsed.screens, { page: parsed.page, prune: parsed.prune, actor: humanActor });
            if (!plan.operations.length) throw NOOP;
            return plan.operations.length === 1 ? plan.operations[0] : { name: 'batch', args: { operations: plan.operations } };
          }, undefined, undefined, { clonePlan: false });
          deps.turns?.noteCommit(file, humanActor);
        } catch (error) { if (error !== NOOP) throw error; }
        return {
          body: {
            file,
            pageId: plan!.pageId,
            pageName: plan!.pageName,
            added: plan!.added,
            updated: plan!.updated,
            unchanged: plan!.unchanged,
            removed: plan!.removed,
            ...(plan!.keptWithComments.length ? { keptWithComments: plan!.keptWithComments } : {}),
            rev: entry.store.rev,
            boards: plan!.boards,
          },
        };
      }
      case 'nodes.snapshot': {
        if (!deps.importer) throw Error('Import unavailable');
        const width = Number(a.width ?? 1440);
        if (!Number.isInteger(width) || width < 320 || width > 3840) throw Error('Width must be 320 to 3840');
        return { body: await deps.importer.snapshot(str('file'), str('url'), width, str('parent')) };
      }
      default: throw Error(`Unknown API method: ${method}`);
    }
  };
}
