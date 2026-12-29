import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { id, sourcePath, viewport } from './manifest.ts';
import { follow } from './anchors.ts';
import { parseAnchor, replaceFile } from './source.ts';

export async function privateDir(dir: string, name: '.cache' | '.chort-port') {
  const path = join(dir, name);
  await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(path)).isDirectory()) throw Error('Unsafe project metadata');
  return path;
}
const anchor = z.string().max(1100).refine(s => {
  try { return sourcePath.safeParse(parseAnchor(s, true).file).success; } catch { return false; }
});
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const selection = z.object({ call: z.object({ source: anchor.refine(s => !s.includes('.astro:')), hash, count: z.int().positive() }).optional(), sourceHash: hash.optional(), boardId: id, source: anchor, instanceHint: z.int().nonnegative().optional() });
const point = z.object({ x: z.number(), y: z.number() });
export const area = point.extend({
  width: z.number().positive().max(3840), height: z.number().positive().max(8000), page: point, viewport,
  inside: z.array(z.object({ source: anchor, instanceHint: z.int().nonnegative() })).max(12),
});
const thread = selection.extend({
  id: z.uuid(), offset: point, area: area.optional(), state: z.string().trim().min(1).max(200).optional(), status: z.enum(['open','resolved']),
  messages: z.array(z.looseObject({ text: z.string().trim().min(1).max(16000), at: z.string() })).min(1),
  edit: z.object({ prop: z.string(), from: z.string(), to: z.string() }).optional(),
});

export const MAX_COMMENTS_BYTES = 8 * 1024 * 1024;
const MAX_RECOVERY_BYTES = 32 * 1024 * 1024;

function serializeComments(threads: unknown[], maxBytes = MAX_COMMENTS_BYTES) {
  const data = JSON.stringify(threads, null, 2) + '\n';
  if (Buffer.byteLength(data, 'utf8') > maxBytes) throw Error('Comment storage exceeds 8 MB limit');
  return data;
}

async function loadComments(dir: string, allowOversize = false) {
  const path = join(dir,'comments.json');
  const info = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  const maxBytes = allowOversize ? MAX_RECOVERY_BYTES : MAX_COMMENTS_BYTES;
  if (info && (!info.isFile() || info.size > maxBytes)) throw Error('Invalid comment storage');
  const previous = info ? await readFile(path,'utf8') : undefined;
  // Stored threads keep fields this build does not know; new ones take only the known shape.
  const threads = z.array(thread.loose()).parse(previous ? JSON.parse(previous) : []);
  return { path, previous, threads };
}

export async function appendComments(dir: string, items: Record<string,unknown>[]) {
  if (!items.length) return [];
  const { path, previous, threads } = await loadComments(dir);
  const created = items.map(args => {
    const message = { text: z.string().trim().min(1).max(16000).parse(args.text), at: new Date().toISOString() };
    return thread.parse({ ...args, id: crypto.randomUUID(), offset: args.offset ?? { x:0,y:0 }, status: 'open', messages: [message] });
  });
  threads.push(...created);
  const data = serializeComments(threads);
  if (!await replaceFile(path,data,previous)) throw Error('Comment thread changed');
  return created;
}

// `read` returns a project file. With it, saved comments first move to where their elements stand now.
export async function comments(dir: string, action: string, args: Record<string,unknown>, read?: (file: string) => Promise<string>) {
  const isDelete = action === 'delete-comment';
  let { path, previous, threads } = await loadComments(dir, isDelete);
  if (read && threads.length && (!isDelete || (previous ? Buffer.byteLength(previous, 'utf8') <= MAX_COMMENTS_BYTES : true))) {
    const moved = await follow(dir, threads, read);
    if (moved.changed) {
      const data = JSON.stringify(moved.threads,null,2)+'\n';
      if (Buffer.byteLength(data, 'utf8') <= MAX_COMMENTS_BYTES) {
        threads = moved.threads;
        if (await replaceFile(path,data,previous)) previous = data;
        else ({ path, previous, threads } = await loadComments(dir, isDelete)); // someone else just wrote; the next read moves these
      }
    }
  }
  if (action === 'comments') return threads.filter(t => !args.boardId || t.boardId === args.boardId);
  const message = () => ({ text: z.string().trim().min(1).max(16000).parse(args.text), at: new Date().toISOString() });
  let item;
  if (action === 'comment') {
    item = thread.parse({ ...args, id: crypto.randomUUID(), offset: args.offset ?? { x:0,y:0 }, status: 'open', messages: [message()] });
    threads.push(item);
  } else {
    const index = threads.findIndex(t => t.id === args.id);
    if (index < 0) throw Error('Unknown comment thread');
    item = threads[index];
    if (action === 'resolve') {
      if (args.boardId && item.boardId !== args.boardId) throw Error('Comment belongs to another board');
      item.status = args.resolved === false ? 'open' : 'resolved';
      if (typeof args.note === 'string' && args.note.trim()) item.messages.push({ text: z.string().trim().max(16000).parse(args.note), at: new Date().toISOString() });
    }
    else if (action === 'reply') item.messages.push(message());
    else if (isDelete) threads.splice(index,1);
    else throw Error('Unknown comment action');
  }
  const previousBytes = previous ? Buffer.byteLength(previous, 'utf8') : 0;
  const writeCap = isDelete && previousBytes > MAX_COMMENTS_BYTES ? previousBytes : MAX_COMMENTS_BYTES;
  const data = serializeComments(threads, writeCap);
  if (!await replaceFile(path,data,previous)) throw Error('Comment thread changed');
  return item;
}
