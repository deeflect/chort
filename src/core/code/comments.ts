import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { id, sourcePath } from './manifest.ts';
import { parseAnchor, replaceFile } from './source.ts';

export async function privateDir(dir: string, name: '.cache' | '.chort-port') {
  const path = join(dir, name);
  await mkdir(path).catch(error => { if (error.code !== 'EEXIST') throw error; });
  if (!(await lstat(path)).isDirectory()) throw Error('Unsafe project metadata');
  return path;
}
const anchor = z.string().max(1100).refine(s => {
  try { return sourcePath.safeParse(parseAnchor(s).file).success; } catch { return false; }
});
export const selection = z.object({ boardId: id, source: anchor, instanceHint: z.int().nonnegative().optional() });
const thread = selection.extend({
  id: z.uuid(), offset: z.object({ x: z.number(), y: z.number() }), status: z.enum(['open','resolved']),
  messages: z.array(z.object({ text: z.string().trim().min(1).max(16000), at: z.string() })).min(1),
  edit: z.object({ prop: z.string(), from: z.string(), to: z.string() }).optional(),
});

export async function comments(dir: string, action: string, args: Record<string,unknown>) {
  const path = join(dir,'comments.json');
  const info = await lstat(path).catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (info && (!info.isFile() || info.size > 8*1024*1024)) throw Error('Invalid comment storage');
  const previous = info ? await readFile(path,'utf8') : undefined;
  const threads = z.array(thread).parse(previous ? JSON.parse(previous) : []);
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
      item.status = args.resolved === false ? 'open' : 'resolved';
      if (typeof args.note === 'string' && args.note.trim()) item.messages.push({ text: z.string().trim().max(16000).parse(args.note), at: new Date().toISOString() });
    }
    else if (action === 'reply') item.messages.push(message());
    else if (action === 'delete-comment') threads.splice(index,1);
    else throw Error('Unknown comment action');
  }
  if (!await replaceFile(path,JSON.stringify(threads,null,2)+'\n',previous)) throw Error('Comment thread changed');
  return item;
}
