import { flows, isAstroSystemComponent, projectLinks, projectPages, sharedElements, type ProjectIndex } from '../../shared/project-nav.ts';
import { cp, lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { FileInfo } from '../../shared/types.ts';
import { manifestSchema } from '../../shared/code.ts';
import { readManifest } from '../code/manifest.ts';
import { replaceFile } from '../code/source.ts';
import { CODE_SUFFIX, isCodePath, bundleSuffix, DOCUMENT_SUFFIX, LEGACY_DOCUMENT_SUFFIX, isDocumentPath, stripDocumentSuffix } from '../../shared/document-path.ts';
import { emptyDoc } from '../doc/migrate.ts';
import { createTemplateDoc, type TemplateId } from '../templates.ts';
import { orderAfter } from '../doc/order.ts';
import { createDocumentFile } from '../doc/file.ts';
import { createEvents } from '../events.ts';
import { createWorkspaceState } from './state.ts';

type Deps = { root: string; events: ReturnType<typeof createEvents>; state: ReturnType<typeof createWorkspaceState>; flush?: (file: string) => Promise<void>; exclusive?: <T>(file: string, fn: () => Promise<T>) => Promise<T>; rekey?: (from: string, to: string) => Promise<void> };
export const starterPath = (path: string) => !path.split(sep).some(part => ['node_modules', 'dist', '.cache', '.astro', '.DS_Store'].includes(part));
const validName = (name: string) => !!name.trim() && name === name.trim() && !name.startsWith('.') && !/[\\/\0]/.test(name) && !name.includes('..') && name !== 'archive';

async function exists(target: string) {
  try { await lstat(target); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return false; }
}

async function directoryIdentity(target: string) {
  try {
    const entry = await lstat(target, { bigint: true });
    return entry.isDirectory() ? `${entry.dev}:${entry.ino}` : null;
  } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; return null; }
}

export function createFiles(deps: Deps) {
  const root = resolve(deps.root);
  const validPath = (resource: string) => resource.split('/').every((part, i) => i === 0 && part === 'archive' || validName(part)) && !resource.includes('\\');
  const path = (file: string) => {
    const stem = stripDocumentSuffix(file);
    if (!isDocumentPath(file) || !validPath(stem)) throw Error('Invalid file path');
    const full = resolve(root, file);
    if (!full.startsWith(`${root}${sep}`)) throw Error('File outside workspace');
    return full;
  };
  const nameOf = (file: string) => stripDocumentSuffix(basename(file));
  const contained = async (target: string) => {
    const actualRoot = await realpath(root);
    const actual = await realpath(target);
    if (!actual.startsWith(`${actualRoot}${sep}`)) throw Error('Path escapes workspace');
    return actual;
  };
  const parentOf = (resource: string) => { const parent = dirname(resource); return parent === '.' || parent === 'archive' ? null : parent; };
  const archiveOf = (resource: string) => resource.startsWith('archive/');
  const isBundle = async (dir: string, name: string) => isCodePath(name) || name.endsWith(LEGACY_DOCUMENT_SUFFIX) ||
    name.endsWith(DOCUMENT_SUFFIX) && await exists(join(dir, 'doc.json'));
  const folderPath = (folder: string) => {
    if (!validPath(folder)) throw Error('Invalid folder path');
    const full = resolve(root, folder);
    if (!full.startsWith(`${root}${sep}`)) throw Error('Folder outside workspace');
    return full;
  };
  const safeParent = async (target: string, create = false, allowMissing = false) => {
    const parent = dirname(target), parts = relative(root, parent).split(sep).filter(Boolean);
    if (parts.includes('..')) throw Error('Path escapes workspace');
    const created: string[] = [];
    let current = root;
    for (const part of parts) {
      current = join(current, part);
      try {
        const entry = await lstat(current);
        if (!entry.isDirectory() || await isBundle(current, part)) throw Error('Unsafe workspace folder');
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || !create && !allowMissing) throw error;
        if (create) { await mkdir(current); created.push(current); }
      }
    }
    return created;
  };
  async function walk(base: string, prefix: string, files: string[], folders: string[]): Promise<{ hasBundle: boolean; hasRegularFile: boolean }> {
    let hasBundle = false, hasRegularFile = false;
    for (const entry of await readdir(base, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue;
      if (!entry.isDirectory()) { if (entry.isFile()) hasRegularFile = true; continue; }
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(base, entry.name);
      await contained(full);
      if (entry.name === 'node_modules' && (await exists(join(full, '.package-lock.json')) || await exists(join(full, '.pnpm')) || await exists(join(full, '.yarn-integrity')))) continue;
      if (await isBundle(full, entry.name)) { files.push(relative); hasBundle = true; }
      else {
        const subFolders: string[] = [];
        const sub = await walk(full, relative, files, subFolders);
        if (sub.hasBundle) hasBundle = true;
        if (sub.hasRegularFile) hasRegularFile = true;
        // Skip asset/media-only folders (regular files, zero bundles in subtree) so they do not crowd workspace listings.
        if (sub.hasBundle || !sub.hasRegularFile) {
          if (relative !== 'archive') folders.push(relative);
          folders.push(...subFolders);
        }
      }
    }
    return { hasBundle, hasRegularFile };
  }
  // Page and board counts per file, reused while its inode, mtime and size are unchanged, so a relist does not parse every document.
  const counts = new Map<string, { key: string; pages: number; artboards: number; draftFile?: string; draft?: ProjectIndex['pages']; code?: Omit<ProjectIndex, 'pages'> }>();
  // The file exists as a real folder with a doc.json inside the workspace, without parsing it.
  async function located(file: string) {
    const dir = path(file);
    try {
      await safeParent(dir);
      const entry = await lstat(dir);
      if (!entry.isDirectory() || entry.isSymbolicLink()) throw Error('Unsafe workspace path');
      await contained(dir);
      const filename = isCodePath(file) ? 'chort.json' : 'doc.json';
      const docPath = await contained(join(dir, filename));
      if (!(await lstat(join(dir, filename))).isFile()) throw Error('Unsafe workspace path');
      return { dir, docPath };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error(`Unknown file "${file}". Call list_resources to see available files.`);
      throw error;
    }
  }
  // Exact paths win for legacy documents left in place, including conflicting or unsafe entries.
  async function resolveFileId(file: string) {
    let normalized = file;
    if (normalized.startsWith('~/') || normalized === '~') {
      normalized = join(homedir(), normalized.slice(1));
    }
    if (isAbsolute(normalized)) {
      const absRoot = await realpath(root).catch(() => root);
      const candidate = resolve(normalized);
      const candidateReal = await realpath(candidate).catch(() => candidate);
      outer: for (const base of new Set([root, absRoot])) {
        for (const target of new Set([candidate, candidateReal])) {
          if (target.startsWith(`${base}${sep}`)) {
            const rel = relative(base, target).split(sep).join('/');
            if (isDocumentPath(rel) && validPath(stripDocumentSuffix(rel))) {
              normalized = rel;
              break outer;
            }
          }
        }
      }
    }
    file = normalized;
    const aliases = deps.state.get().legacyFiles;
    if (!file.endsWith(LEGACY_DOCUMENT_SUFFIX) || !aliases) return file;
    const from = path(file), requested = stripDocumentSuffix(file) + DOCUMENT_SUFFIX;
    await safeParent(from, false, true);
    if (await exists(from)) return file;
    const identity = await directoryIdentity(path(requested));
    if (!identity) return file;
    if (aliases[file] === identity) return requested;
    // A case variant only resolves if the filesystem sees the same directory.
    for (const [legacy, remembered] of Object.entries(aliases)) {
      if (remembered !== identity || legacy.toLowerCase() !== file.toLowerCase()) continue;
      const canonical = stripDocumentSuffix(legacy) + DOCUMENT_SUFFIX;
      if (await directoryIdentity(path(canonical)) === identity) return canonical;
    }
    return file;
  }
  async function upgradeLegacyDocuments() {
    const entries: string[] = [];
    await walk(root, '', entries, []);
    const candidates: { from: string; to: string; identity: string }[] = [];
    for (const from of entries.filter(file => file.endsWith(LEGACY_DOCUMENT_SUFFIX))) {
      try {
        const { dir } = await located(from);
        const identity = await directoryIdentity(dir);
        if (!identity) throw Error('Document directory disappeared');
        const to = stripDocumentSuffix(from) + DOCUMENT_SUFFIX;
        if (await exists(path(to))) throw Error(`${to} already exists`);
        candidates.push({ from, to, identity });
      } catch (error) { console.warn(`chort left ${from} in place:`, (error as Error).message); }
    }
    // Write the aliases first so a restart can repair IDs after any number of successful moves.
    if (candidates.length) {
      await deps.state.update(state => {
        state.legacyFiles ??= {};
        for (const { from, identity } of candidates) state.legacyFiles[from] = identity;
      });
    }
    for (const { from, to, identity } of candidates) {
      try {
        const { dir } = await located(from);
        if (await directoryIdentity(dir) !== identity) throw Error('Document directory changed');
        if (await exists(path(to))) throw Error(`${to} already exists`);
        await rename(path(from), path(to));
      } catch (error) { console.warn(`chort left ${from} in place:`, (error as Error).message); }
    }
    const opened = deps.state.get().opened;
    const remapped: { from: string; to: string }[] = [];
    for (const from of Object.keys(opened)) {
      if (!from.endsWith(LEGACY_DOCUMENT_SUFFIX)) continue;
      try {
        const to = await resolveFileId(from);
        if (to !== from) remapped.push({ from, to });
      } catch (error) { console.warn(`chort kept the old recent file ID ${from}:`, (error as Error).message); }
    }
    if (remapped.length) await deps.state.update(state => {
      for (const { from, to } of remapped) {
        if (!state.opened[to] || state.opened[from] > state.opened[to]) state.opened[to] = state.opened[from];
        delete state.opened[from];
      }
    });
  }
  async function info(file: string): Promise<FileInfo> {
    const { dir, docPath } = await located(file);
    const stats = await stat(docPath);
    const key = `${stats.ino}:${stats.mtimeMs}:${stats.size}`;
    let count = counts.get(file);
    if (count?.key !== key && isCodePath(file)) {
      const manifest = await readManifest(docPath);
      const entries = [...manifest.boards, ...manifest.system?.elements ?? [], ...manifest.system?.components ?? []];
      const origins = new Set(entries.flatMap(entry => entry.origin ? [entry.origin.file] : []));
      count = { key, pages: 1, artboards: manifest.boards.length, draftFile: origins.size === 1 ? [...origins][0] : undefined };
      if (count.draftFile) {
        const known = new Set([
          ...(manifest.system?.elements ?? []).map(e => e.source ?? e.module),
          ...(manifest.system?.components ?? []).map(c => c.source ?? c.module),
          ...sharedElements(manifest).map(s => s.path),
        ]);
        let astroExtra = 0;
        if (!manifest.linkedRoot && manifest.boards.some(b => b.module.endsWith('.astro'))) {
          const walkAstro = async (rel: string): Promise<void> => {
            for (const entry of await readdir(join(dir, rel), { withFileTypes: true }).catch(() => [])) {
              if (entry.name.startsWith('.')) continue;
              const child = `${rel}/${entry.name}`;
              if (entry.isDirectory()) await walkAstro(child);
              else if (entry.isFile() && isAstroSystemComponent(child) && !known.has(child)) { known.add(child); astroExtra++; }
            }
          };
          await walkAstro('src/components');
        }
        count.code = {
          origins: [...new Set(entries.flatMap(entry => entry.origin ? [entry.origin.nodeId] : []))],
          flows: [...flows(manifest.boards)].map(([key, boards]) => [key, boards.length]),
          system: (manifest.system?.elements?.length ?? 0) + (manifest.system?.components?.length ?? 0) + sharedElements(manifest).length + astroExtra,
        };
      }
      counts.set(file, count);
    } else if (count?.key !== key) {
      const doc = await createDocumentFile(docPath).load();
      count = { key, draft: projectPages(doc), pages: Object.values(doc.pages).filter(page => !page.archive).length, artboards: Object.values(doc.nodes).filter(node => Object.hasOwn(doc.pages, node.parent) && !doc.pages[node.parent].archive).length };
      counts.set(file, count);
    }
    let thumb: string | null = null, thumbMtime = 0;
    try {
      const thumbPath = await contained(join(dir, '.cache', 'thumb.webp'));
      thumbMtime = (await stat(thumbPath)).mtimeMs;
      thumb = `/api/thumb?file=${encodeURIComponent(file)}`;
    } catch { /* no cached thumbnail */ }
    const legacy = stripDocumentSuffix(file) + LEGACY_DOCUMENT_SUFFIX;
    const legacyFile = !isCodePath(file) && file !== legacy && await resolveFileId(legacy) === file ? legacy : undefined;
    const modifiedAt = new Date(Math.max(stats.mtimeMs, thumbMtime)).toISOString();
    return { ...(isCodePath(file) && { kind: 'code' as const, ...(count.draftFile && { draftFile: count.draftFile }) }), file, name: nameOf(file), parent: parentOf(file), archived: archiveOf(file), modifiedAt, openedAt: deps.state.get().opened[file] ?? null, pages: count.pages, artboards: count.artboards, thumb, ...(legacyFile && { legacyFile }) };
  }
  async function list(folders: string[] = []): Promise<FileInfo[]> {
    const entries: string[] = [];
    await walk(root, '', entries, folders);
    // A file renamed, moved or deleted, here or outside the app, drops its counts at the next list.
    const present = new Set(entries);
    for (const file of counts.keys()) if (!present.has(file)) counts.delete(file);
    const files: FileInfo[] = [];
    for (const file of entries) {
      try { files.push(await info(file)); }
      catch (error) {
        console.error(`Unreadable chort file ${file}:`, error);
        // Listed all the same: a damaged file that vanished would look deleted.
        const modifiedAt = await stat(join(root, file)).then(stats => stats.mtime.toISOString(), () => null);
        if (modifiedAt) files.push({ ...(isCodePath(file) && { kind: 'code' as const }), damaged: true, file, name: nameOf(file), parent: parentOf(file), archived: archiveOf(file), modifiedAt, openedAt: null, pages: 0, artboards: 0, thumb: null });
      }
    }
    // The sidebar can list both sides without opening a Draft or running the Code project.
    const links = projectLinks(files);
    for (const item of files) if (item.draftFile) {
      const draft = links.get(item.file)?.draft;
      const pages = draft && counts.get(draft)?.draft, code = counts.get(item.file)?.code;
      if (pages && code) item.projectIndex = { pages, ...code };
    }
    return files.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  }
  const folderItem = async (id: string) => ({ type: 'folder' as const, id, name: basename(id), parentId: parentOf(id), archived: archiveOf(id), open: false, active: false, modifiedAt: (await stat(folderPath(id))).mtime.toISOString() });
  async function listFolders() {
    const folders: string[] = [];
    await walk(root, '', [], folders);
    return Promise.all(folders.sort((a, b) => a < b ? -1 : a > b ? 1 : 0).map(folderItem));
  }
  async function listResources() {
    const folders: string[] = [];
    const files = await list(folders);
    const folderItems = await Promise.all(folders.map(folderItem));
    return [...files.map(item => ({ type: 'file' as const, id: item.file, name: item.name, parentId: item.parent, archived: item.archived, ...(item.kind && { kind: item.kind }), ...(item.draftFile && { draftFile: item.draftFile }), open: !!item.openedAt, active: false, modifiedAt: item.modifiedAt })), ...folderItems];
  }
  async function createFolder(name: string, parent: string | null = null) {
    if (!validName(name) || isDocumentPath(name)) throw Error('Invalid folder name');
    const id = parent ? `${parent}/${name}` : name;
    if (parent) { await contained(folderPath(parent)); await safeParent(join(folderPath(parent), 'probe')); if ((await lstat(folderPath(parent))).isSymbolicLink()) throw Error('Unsafe workspace path'); if (archiveOf(parent)) throw Error('Cannot create inside archive'); }
    const target = folderPath(id);
    await safeParent(target);
    await mkdir(target);
    deps.events.emit('files', {});
    return (await listResources()).find(item => item.id === id)!;
  }
  // Empty folders only, never recursive: rmdir itself refuses a folder that gained something since the check.
  async function removeFolder(id: string) {
    const target = folderPath(id);
    if (id === 'archive' || archiveOf(id)) throw Error('Cannot delete a folder in the archive');
    await safeParent(join(target, 'probe'));
    await contained(target);
    const notEmpty = () => Error(`“${basename(id)}” is not empty`);
    const entries = await readdir(target, { withFileTypes: true });
    if (entries.some(entry => entry.name !== '.DS_Store' || !entry.isFile())) throw notEmpty();
    if (entries.length) await rm(join(target, '.DS_Store'), { force: true });
    try { await rmdir(target); }
    catch (error) { throw (error as NodeJS.ErrnoException).code === 'ENOTEMPTY' ? notEmpty() : error; }
    deps.events.emit('files', {});
    return { ok: true as const };
  }
  // Keep Code projects linked when their source draft is renamed, moved, archived or restored.
  async function relinkDraftOrigins(renames: { from: string; to: string }[], knownCodeFiles?: string[]) {
    const map = new Map(renames.filter(r => r.from !== r.to && !isCodePath(r.from)).map(r => [r.from, r.to]));
    if (!map.size) return;
    let codeFiles = knownCodeFiles;
    if (!codeFiles) {
      const entries: string[] = [];
      await walk(root, '', entries, []);
      codeFiles = entries.filter(isCodePath);
    }
    for (const file of codeFiles) {
      try {
        const { docPath } = await located(file);
        for (let attempt = 0; attempt < 2; attempt++) {
          const info = await lstat(docPath);
          if (!info.isFile() || info.size > 1024 * 1024) throw Error('Invalid chort.json');
          const raw = await readFile(docPath, 'utf8');
          const manifest = manifestSchema.parse(JSON.parse(raw));
          let changed = false;
          for (const entry of [...manifest.boards, ...(manifest.system?.elements ?? []), ...(manifest.system?.components ?? [])]) {
            if (!entry.origin) continue;
            const next = map.get(entry.origin.file);
            if (next) { entry.origin.file = next; changed = true; }
          }
          if (!changed) break;
          if (await replaceFile(docPath, JSON.stringify(manifest, null, 2) + '\n', raw)) {
            counts.delete(file);
            break;
          }
          if (attempt === 1) throw Error('Manifest changed while relinking');
        }
      } catch (error) { console.warn(`chort could not update draft link in ${file}:`, (error as Error).message); }
    }
  }
  async function moveResources(ids: string[], parent: string | null, renamed?: string) {
    if (!ids.length || new Set(ids).size !== ids.length) throw Error('Invalid resource ids');
    const resources = await listResources();
    const byId = new Map(resources.map(item => [item.id, item]));
    const targetParent = parent === 'root' ? null : parent;
    if (targetParent && targetParent !== 'archive' && (!byId.has(targetParent) || byId.get(targetParent)?.type !== 'folder' || archiveOf(targetParent) && renamed === undefined)) throw Error('Unknown destination folder');
    const moves = ids.map(id => {
      const item = byId.get(id);
      if (!item) throw Error(`Unknown resource: ${id}`);
      if (item.archived && targetParent !== null && targetParent !== 'archive' && !(renamed !== undefined && targetParent === dirname(id))) throw Error('Restore resource before moving into a folder');
      const name = renamed === undefined ? basename(id) : item.type === 'file' ? `${renamed}${bundleSuffix(id)}` : renamed;
      if (item.type === 'file' ? !validName(stripDocumentSuffix(name)) : !validName(name) || renamed !== undefined && isDocumentPath(name)) throw Error('Invalid resource name');
      const to = targetParent === 'archive' ? `archive/${renamed === undefined ? id.replace(/^archive\//, '') : name}` : item.archived && targetParent === null ? id.slice('archive/'.length) : `${targetParent ? `${targetParent}/` : ''}${name}`;
      if (item.type === 'folder' && to !== id && to.startsWith(`${id}/`)) throw Error('Cannot move folder into itself');
      if (ids.some(other => other !== id && id.startsWith(`${other}/`))) throw Error('Overlapping resources');
      if (to !== id && byId.has(to)) throw Error(`Resource already exists: ${to}`);
      return { from: id, to, type: item.type };
    });
    if (new Set(moves.map(item => item.to)).size !== moves.length) throw Error('Duplicate destination');
    const affected = resources.filter(item => item.type === 'file').flatMap(item => moves.filter(move => item.id === move.from || move.type === 'folder' && item.id.startsWith(`${move.from}/`)).map(move => ({ from: item.id, to: `${move.to}${item.id.slice(move.from.length)}` })));
    const lock = async <T>(files: string[], fn: () => Promise<T>): Promise<T> => files.length && deps.exclusive ? deps.exclusive(files[0], () => lock(files.slice(1), fn)) : fn();
    return lock([...new Set(affected.map(item => item.from))].sort(), async () => {
      for (const item of affected) await deps.flush?.(item.from);
      const destinations: string[] = [];
      for (const move of moves) {
        const source = move.type === 'file' ? path(move.from) : folderPath(move.from);
        await safeParent(source);
        await contained(source);
        const sourceIdentity = await directoryIdentity(source);
        if (!sourceIdentity) throw Error('Unsafe workspace path');
        const destination = move.type === 'file' ? path(move.to) : folderPath(move.to);
        await safeParent(destination, false, archiveOf(move.to) || archiveOf(move.from));
        if (move.from !== move.to && await exists(destination) && await directoryIdentity(destination) !== sourceIdentity) throw Error(`Resource already exists: ${move.to}`);
        destinations.push(destination);
      }
      const done: typeof moves = [], rekeyed: typeof affected = [], createdDirs: string[] = [];
      try {
        for (const destination of destinations) createdDirs.push(...await safeParent(destination, true));
        for (const move of moves) { if (move.from !== move.to) { await rename(move.type === 'file' ? path(move.from) : folderPath(move.from), move.type === 'file' ? path(move.to) : folderPath(move.to)); done.push(move); } }
        for (const item of affected) if (item.from !== item.to) { await deps.rekey?.(item.from, item.to); rekeyed.push(item); }
        await deps.state.update(state => { for (const item of affected) if (item.from !== item.to && state.opened[item.from]) { state.opened[item.to] = state.opened[item.from]; delete state.opened[item.from]; } });
      } catch (error) {
        for (const move of done.reverse()) await rename(move.type === 'file' ? path(move.to) : folderPath(move.to), move.type === 'file' ? path(move.from) : folderPath(move.from));
        for (const item of rekeyed.reverse()) await deps.rekey?.(item.to, item.from);
        for (const dir of createdDirs.reverse()) await rmdir(dir).catch(() => {});
        throw error;
      }
      const movedCode = new Map(affected.filter(item => isCodePath(item.from)).map(item => [item.from, item.to]));
      const codeFiles = resources.filter(item => item.type === 'file' && isCodePath(item.id)).map(item => movedCode.get(item.id) ?? item.id);
      await relinkDraftOrigins(affected, codeFiles);
      for (const item of affected) if (item.from !== item.to) deps.events.emit('fileMoved', { from: item.from, to: item.to });
      deps.events.emit('files', {});
      return { moved: moves.filter(item => item.from !== item.to).map(item => item.to), alreadyThere: moves.filter(item => item.from === item.to).map(item => item.to) };
    });
  }
  // Exclusive mkdir claims the destination atomically; EEXIST (including a case-only alias or an unreadable file) means occupied.
  async function claim(prefix: string, name: string, next?: (i: number) => string, suffix = DOCUMENT_SUFFIX) {
    for (let i = 2, candidate = name; ; candidate = next!(i++)) {
      const file = `${prefix}${candidate}${suffix}`;
      try {
        if (suffix === CODE_SUFFIX || !await exists(path(`${prefix}${candidate}${LEGACY_DOCUMENT_SUFFIX}`))) { await mkdir(path(file)); return file; }
        if (!next) throw Error('File already exists');
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || !next) throw (error as NodeJS.ErrnoException).code === 'EEXIST' ? Error('File already exists') : error; }
    }
  }
  async function create(name = 'Untitled', signal?: AbortSignal, parent: string | null = null, template?: TemplateId) {
    if (!validName(name)) throw Error('Invalid file name');
    const prefix = parent ? `${parent}/` : '';
    if (parent) { await contained(folderPath(parent)); await safeParent(join(folderPath(parent), 'probe')); if ((await lstat(folderPath(parent))).isSymbolicLink()) throw Error('Unsafe workspace path'); if (archiveOf(parent)) throw Error('Cannot create inside archive'); }
    signal?.throwIfAborted();
    const file = await claim(prefix, name, i => `${name} ${i}`);
    try {
      signal?.throwIfAborted();
      let doc;
      if (template && template !== 'blank') {
        doc = createTemplateDoc(template);
      } else {
        doc = emptyDoc();
        doc.pages.p1 = { id: 'p1', name: 'Page 1', order: orderAfter(null), background: '#0A0A0A' };
        doc.nextId = 2;
      }
      await createDocumentFile(join(path(file), 'doc.json')).save(doc);
      signal?.throwIfAborted();
      await writeFile(join(path(file), '.gitignore'), '.history/\n.cache/\n');
      signal?.throwIfAborted();
    } catch (error) { await rm(path(file), { recursive: true, force: true }); throw error; }
    deps.events.emit('files', {});
    return info(file);
  }
  async function move(file: string, destination: string) {
    const action = async () => {
      await info(file);
      if (file === destination) return info(file);
      await deps.flush?.(file);
      await safeParent(path(destination), true);
      if (await exists(path(destination)) && await directoryIdentity(path(destination)) !== await directoryIdentity(path(file))) throw Error('File already exists');
      await rename(path(file), path(destination));
      try { await deps.rekey?.(file, destination); }
      catch (error) { await rename(path(destination), path(file)); throw error; }
      counts.delete(file);
      try { await deps.state.update(state => { if (state.opened[file]) { state.opened[destination] = state.opened[file]; delete state.opened[file]; } }); }
      catch (error) { console.error(`chort opened-state save after moving ${file}:`, error); }
      await relinkDraftOrigins([{ from: file, to: destination }]);
      deps.events.emit('fileMoved', { from: file, to: destination });
      deps.events.emit('files', {});
      return info(destination);
    };
    return deps.exclusive ? deps.exclusive(file, action) : action();
  }
  return {
    // The file createCode would claim for this name, without claiming it.
    async previewCode(name: string) {
      if (!validName(name)) throw Error('Invalid file name');
      for (let i = 2, candidate = name; ; candidate = `${name} ${i++}`) if (!await exists(path(`${candidate}${CODE_SUFFIX}`))) return `${candidate}${CODE_SUFFIX}`;
    },
    async createCode(name: string, template: string) {
      if (!validName(name)) throw Error('Invalid file name');
      const file = await claim('', name, i => `${name} ${i}`, CODE_SUFFIX);
      try {
        await cp(template, path(file), { recursive: true, filter: source => starterPath(relative(template, source)) });
        await writeFile(join(path(file), '.gitignore'), 'node_modules/\ndist/\n.cache/\n' + (template.endsWith('/astro') ? '.astro/\n.chort-port/\ncomments.json\n' : ''));
        const result = await info(file);
        deps.events.emit('files', {});
        return result;
      } catch (error) { await rm(path(file), { recursive: true, force: true }); throw error; }
    },
    path, list, info, located, create, listFolders, listResources, createFolder, removeFolder, moveResources, resolveFileId, upgradeLegacyDocuments,
    async rename(file: string, name: string) { if (!validName(name)) throw Error('Invalid file name'); return move(file, `${dirname(file) === '.' ? '' : `${dirname(file)}/`}${name}${bundleSuffix(file)}`); },
    async archive(file: string, archived: boolean) { return move(file, `${archived ? 'archive/' : ''}${file.replace(/^archive\//, '')}`); },
    async duplicate(file: string, requested?: string, parent?: string) {
      const action = async () => {
      await info(file); await deps.flush?.(file);
      if (requested !== undefined && !validName(requested)) throw Error('Invalid file name');
      if (parent) { await contained(folderPath(parent)); await safeParent(join(folderPath(parent), 'probe')); if (archiveOf(parent)) throw Error('Cannot create inside archive'); }
      const base = `${nameOf(file)} copy`;
      const target = parent ?? (dirname(file) === '.' ? '' : dirname(file));
      const prefix = target ? `${target}/` : '';
      await safeParent(path(`${prefix}${base}${DOCUMENT_SUFFIX}`));
      const to = await claim(prefix, requested ?? base, requested === undefined ? i => `${base} ${i}` : undefined, bundleSuffix(file));
      const srcRoot = path(file);
      try { await cp(srcRoot, path(to), { recursive: true, filter: source => !relative(srcRoot, source).split(sep).some(part => part === '.history' || part === '.cache' || isCodePath(file) && (part === 'node_modules' || part === 'dist')) }); }
      catch (error) { await rm(path(to), { recursive: true, force: true }); throw error; }
      deps.events.emit('files', {});
      return info(to);
      };
      return deps.exclusive ? deps.exclusive(file, action) : action();
    },
    // An empty file reveals the workspace folder itself (Settings, General).
    async reveal(file: string) { if (file) await info(file); const { spawn } = await import('node:child_process'); await new Promise<void>((resolve, reject) => { const child = spawn('open', ['-R', file ? path(file) : root]); child.on('error', reject); child.on('exit', code => code === 0 ? resolve() : reject(Error('Finder failed'))); }); return { ok: true }; },
  };
}
