import { lstat, mkdir, open, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join } from 'node:path';
import { HISTORY_LIMIT, SAVE_DEBOUNCE } from '../../shared/config.ts';
import type { Commit, Doc, HistoryRow } from '../../shared/types.ts';
import { migrate } from './migrate.ts';
import { serialize } from './file.ts';

const unknownCheckpoint = (turn: string) => `Unknown checkpoint ${turn}. list_checkpoints lists the turn ids you can restore.`;
const ignoreEnoent = (error: unknown) => { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; };

export function createHistory(deps: { folder: string; now?: () => Date }) {
  const dir = join(deps.folder, '.history');
  const now = deps.now ?? (() => new Date());
  let rows: (HistoryRow & { labels: { text: string; count: number }[]; nodes: string[] })[] = [];
  let indexTimer: ReturnType<typeof setTimeout> | undefined;
  let indexDirty = false;
  let indexSaving: Promise<void> = Promise.resolve();
  async function safeDir() {
    // Non-recursive: never recreate a deleted .chort bundle folder just to flush .history/.
    await mkdir(dir).catch(error => { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; });
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Unsafe history path');
  }
  async function safeRead(path: string) {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try { if (!(await handle.stat()).isFile()) throw Error('Unsafe history file'); return await handle.readFile('utf8'); }
    finally { await handle.close(); }
  }
  async function saveIndex(snapshot: string) {
    await safeDir();
    const temp = join(dir, `index-${crypto.randomUUID()}.tmp`);
    try {
      const handle = await open(temp, 'wx');
      try { await handle.writeFile(snapshot); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temp, join(dir, 'index.json'));
    } catch (error) { await rm(temp, { force: true }).catch(() => {}); throw error; }
  }
  function scheduleIndex() {
    indexDirty = true;
    if (indexTimer) clearTimeout(indexTimer);
    indexTimer = setTimeout(() => { indexTimer = undefined; void flushIndex().catch(() => {}); }, SAVE_DEBOUNCE);
    indexTimer.unref?.();
  }
  async function flushIndex() {
    if (indexTimer) { clearTimeout(indexTimer); indexTimer = undefined; }
    const run = async () => {
      while (indexDirty) {
        indexDirty = false;
        try { await saveIndex(JSON.stringify(rows, null, 2) + '\n'); } catch (error) { indexDirty = true; throw error; }
      }
      await dropPruned();
    };
    const next = indexSaving.then(run, run);
    indexSaving = next.catch(() => {});
    await next;
  }
  let pruned: string[] = [];
  async function dropPruned() {
    const gone = pruned.filter(id => !rows.some(row => row.id === id)); pruned = [];
    for (const id of gone) await rm(join(dir, `${id}.json`), { force: true }).catch(ignoreEnoent);
  }
  async function cleanOrphans() {
    const keep = new Set(rows.map(row => `${row.id}.json`));
    let entries: string[];
    try { entries = await readdir(dir); } catch (error) { ignoreEnoent(error); return; }
    for (const name of entries) if (/^[0-9a-f-]{36}\.json$/.test(name) && !keep.has(name)) await rm(join(dir, name), { force: true }).catch(ignoreEnoent);
  }
  return {
    async load() {
      if (indexTimer) { clearTimeout(indexTimer); indexTimer = undefined; }
      indexDirty = false;
      try {
        await safeDir();
        const parsed = JSON.parse(await safeRead(join(dir, 'index.json')));
        if (!Array.isArray(parsed) || parsed.some(row => !row || typeof row !== 'object' || !/^[0-9a-f-]{36}$/.test(row.id) || !row.actor || !['human', 'agent'].includes(row.actor.kind) || typeof row.actor.id !== 'string' || typeof row.actor.name !== 'string' || typeof row.startedAt !== 'string' || typeof row.endedAt !== 'string' || typeof row.summary !== 'string' || !Number.isInteger(row.nodeCount) || row.nodeCount < 0 || typeof row.current !== 'boolean' || !Array.isArray(row.labels) || row.labels.some((label: { text?: unknown; count?: unknown }) => !label || typeof label.text !== 'string' || !Number.isInteger(label.count)) || !Array.isArray(row.nodes) || row.nodes.some((id: unknown) => typeof id !== 'string'))) throw Error('Invalid history index');
        rows = parsed;
        await cleanOrphans();
      }
      catch (error) { ignoreEnoent(error); }
    },
    async record(previous: Doc, _next: Doc, commit: Commit) {
      // A record changes row fields, labels and the row list; node lists are replaced, never mutated.
      const original = rows.map(row => ({ ...row, labels: [...row.labels] }));
      let newRow = false;
      try {
        let row = rows.find(item => item.id === commit.turn);
        if (!row) {
          await safeDir(); newRow = true;
          await writeFile(join(dir, `${commit.turn}.json`), serialize(previous), { flag: 'wx' });
          row = { id: commit.turn, actor: commit.actor, startedAt: now().toISOString(), endedAt: now().toISOString(), summary: commit.label, nodeCount: 0, current: true, labels: [], nodes: [] };
          rows.unshift(row);
        }
        row.endedAt = now().toISOString();
        row.labels.push({ text: commit.label, count: Object.keys(commit.touched).length });
        row.nodes = [...new Set([...row.nodes, ...Object.keys(commit.touched)])];
        row.nodeCount = row.nodes.length;
        // The newest distinct labels first, up to three, so a late rename or delete still shows; undo and redo only when nothing else is there.
        const texts = row.labels.map(item => item.text).reverse(), edits = texts.filter(text => !/^(Undo|Redo) /.test(text));
        const distinct = [...new Set(edits.length ? edits : texts)];
        row.summary = distinct.slice(0, 3).join(', ') + (distinct.length > 3 ? ` and ${distinct.length - 3} more` : '');
        rows.forEach((item, index) => { item.current = index === 0; });
        // A rollback restores pruned rows, so their snapshots go only once index.json is written without them.
        pruned.push(...rows.splice(HISTORY_LIMIT).map(item => item.id));
        scheduleIndex();
        return async () => { rows = original; indexDirty = true; await flushIndex(); if (newRow) await rm(join(dir, `${commit.turn}.json`), { force: true }).catch(ignoreEnoent); };
      } catch (error) { rows = original; indexDirty = true; await flushIndex(); if (newRow) await rm(join(dir, `${commit.turn}.json`), { force: true }).catch(ignoreEnoent); throw error; }
    },
    list: (): HistoryRow[] => { if (indexDirty) void flushIndex().catch(() => {}); return rows.map(({ labels: _labels, nodes: _nodes, ...row }) => ({ ...row })); },
    async before(turn: string): Promise<Doc> { await flushIndex(); if (!rows.some(row => row.id === turn)) throw Error(unknownCheckpoint(turn)); await safeDir(); return migrate(JSON.parse(await safeRead(join(dir, `${turn}.json`)))); },
    async after(turn: string, current: Doc): Promise<Doc> {
      await flushIndex();
      const index = rows.findIndex(row => row.id === turn);
      if (index < 0) throw Error(unknownCheckpoint(turn));
      return index === 0 ? structuredClone(current) : this.before(rows[index - 1].id);
    },
    close: () => flushIndex(),
  };
}
