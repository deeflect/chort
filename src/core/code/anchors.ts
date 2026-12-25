import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { privateDir } from './comments.ts';
import { digest, parseAnchor } from './source.ts';

// Recent versions of commented files by hash, so an anchor made on one version can be found in the next.
const texts = new Map<string, string>();
export function remember(code: string) {
  const hash = digest(code);
  texts.delete(hash); texts.set(hash, code);
  if (texts.size > 200) texts.delete(texts.keys().next().value!);
  return hash;
}

function tagColumns(line: string, tag: string) {
  const columns: number[] = [];
  for (let col = line.indexOf(tag); col >= 0; col = line.indexOf(tag, col + 1)) if (!/[\w.:-]/.test(line[col + tag.length] ?? '')) columns.push(col);
  return columns;
}
// Which of a line's like tags is the nth one of the old line: the one that reads the same, else the one in its place. With neither it is gone.
function sameTag(before: string, old: number[], nth: number, after: string, next: number[]): number | undefined {
  const whole = (line: string, cols: number[], i: number) => line.slice(cols[i], cols[i + 1]);
  const open = (line: string, cols: number[], i: number) => /^[^>]*>?/.exec(whole(line, cols, i))![0];
  for (const read of [whole, open]) {
    const mine = read(before, old, nth), like = next.filter((_, i) => read(after, next, i) === mine);
    if (like.length === 1 && old.filter((_, i) => read(before, old, i) === mine).length === 1) return like[0];
  }
  return next.length === old.length ? next[nth] : old.length === 1 ? next[0] : undefined;
}

const LIMIT = 4_000_000; // compared line pairs; a larger rewrite leaves the anchor where it was
// Where the tag at `source` stands after an edit, or null when that tag is gone. Compares lines, so half-written code and Astro work too.
export function movedAnchor(before: string, after: string, source: string): string | null {
  const { file, line, column } = parseAnchor(source, true), at = line - 1;
  const a = before.split('\n'), b = after.split('\n'), text = a[at];
  const tag = text && /^<[\w.:-]+/.exec(text.slice(column - 1))?.[0];
  if (!tag) return null;
  const indent = (s: string) => s.length - s.trimStart().length;
  const same = (i: number, j: number) => a[i].trim() === b[j].trim();
  const found = (j: number, col: number) => `${file}:${j + 1}:${col + 1}`;
  let head = 0, tail = 0;
  while (head < a.length && head < b.length && same(head, head)) head++;
  while (tail < a.length - head && tail < b.length - head && same(a.length - 1 - tail, b.length - 1 - tail)) tail++;
  const shifted = (j: number) => found(j, column - 1 + indent(b[j]) - indent(text));
  if (at < head) return shifted(at);
  if (at >= a.length - tail) return shifted(at + b.length - a.length);
  const rows = a.length - tail - head, cols = b.length - tail - head;
  if (!cols || rows * cols > LIMIT) return null;
  // Longest common run of lines inside the changed part.
  const best = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
  for (let i = rows - 1; i >= 0; i--) for (let j = cols - 1; j >= 0; j--) {
    best[i][j] = same(head + i, head + j) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  let from = 0, to = cols; // the new lines between this line's nearest kept neighbours
  for (let i = 0, j = 0; i < rows && j < cols;) {
    if (same(head + i, head + j)) {
      if (head + i === at) return shifted(head + j);
      if (head + i < at) from = j + 1; else { to = j; break; }
      i++; j++;
    } else if (best[i + 1][j] >= best[i][j + 1]) i++; else j++;
  }
  // The line itself changed: the same tag among the lines that replaced it, closest to the old text.
  const words = (s: string) => new Set(s.match(/[\w-]+/g) ?? []), mine = words(text);
  const columns = tagColumns(text, tag), nth = columns.indexOf(column - 1);
  let pick: string | null = null, score = -1;
  for (let j = from; j < to; j++) {
    const line = b[head + j], theirs = words(line), shared = [...mine].filter(word => theirs.has(word)).length / Math.max(mine.size, theirs.size, 1);
    const col = shared > score ? sameTag(text, columns, nth, line, tagColumns(line, tag)) : undefined;
    if (col !== undefined) { score = shared; pick = found(head + j, col); }
  }
  return pick;
}

type Anchored = { source: string; sourceHash?: string; call?: { source: string; hash: string }; area?: { inside: { source: string }[] } };
// Moves saved comments to where their elements stand in the files now. Unknown versions and removed elements stay as they were.
export async function follow<T extends Anchored>(dir: string, threads: T[], read: (file: string) => Promise<string>): Promise<{ threads: T[]; changed: boolean }> {
  if (!threads.length) return { threads, changed: false };
  const current = new Map<string, Promise<string | undefined>>(), store = join(await privateDir(dir, '.cache'), 'comment-source');
  const now = (file: string) => current.get(file) ?? current.set(file, read(file).catch(() => undefined)).get(file)!;
  const old = async (hash: string) => texts.get(hash) ?? await readFile(join(store, hash), 'utf8').catch(() => undefined);
  const keep = new Map<string, string>();
  let changed = false;
  const move = async (source: string, hash: string): Promise<{ source: string; hash: string } | null> => {
    const after = await now(parseAnchor(source, true).file);
    if (after === undefined) return null;
    const next = remember(after);
    if (next === hash) { keep.set(hash, after); return null; }
    const before = await old(hash);
    if (before === undefined) return null;
    const to = movedAnchor(before, after, source);
    keep.set(to ? next : hash, to ? after : before);
    return to ? { source: to, hash: next } : null;
  };
  const next: T[] = [];
  for (const thread of threads) {
    let item = thread;
    const { sourceHash, call, area } = thread, file = parseAnchor(thread.source, true).file;
    if (sourceHash) {
      const at = await move(thread.source, sourceHash);
      if (at) {
        const inside = area && await Promise.all(area.inside.map(async part =>
          parseAnchor(part.source, true).file === file ? { ...part, source: (await move(part.source, sourceHash))?.source ?? part.source } : part));
        item = { ...item, source: at.source, sourceHash: at.hash, ...(area && { area: { ...area, inside } }) };
      }
    }
    if (call) {
      const at = await move(call.source, call.hash);
      if (at) item = { ...item, call: { ...call, ...at } };
    }
    changed ||= item !== thread;
    next.push(item);
  }
  // The version each comment is pinned to outlives a restart; versions no comment needs are dropped.
  const saved = new Set(await readdir(store).catch(() => []));
  await mkdir(store, { recursive: true });
  for (const [hash, code] of keep) if (!saved.has(hash)) await writeFile(join(store, hash), code);
  for (const name of saved) if (!keep.has(name)) await rm(join(store, name), { force: true });
  return { threads: next, changed };
}

export async function moveNodes(nodes: { source: string; hash?: string }[], read: (file: string) => Promise<string>) {
  return Promise.all(nodes.map(async ({ source, hash }) => {
    const after = await read(parseAnchor(source, true).file).catch(() => undefined);
    if (after === undefined) return null;
    const next = remember(after), before = hash && texts.get(hash);
    if (next === hash) return { source, hash: next };
    const to = before ? movedAnchor(before, after, source) : null;
    return to ? { source: to, hash: next } : null;
  }));
}
