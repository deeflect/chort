import { afterEach, describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor, Commit } from '../src/shared/types.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { createHistory } from '../src/core/doc/history.ts';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const agent: Actor = { kind: 'agent', id: 'codex', name: 'Codex' };
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
const temp = async () => { const dir = await mkdtemp(join(tmpdir(), 'chort-audit-doc-')); dirs.push(dir); return dir; };
const row = (turn: string, i: number): Commit => ({ id: crypto.randomUUID(), rev: i + 1, actor: human, turn, label: `Edit ${i}`, patches: [], inverse: [], touched: {}, created: [] });

async function boards() {
  const store = createStore({ file: 'test.chort', doc: emptyDoc() });
  await store.commit(human, 'p', { name: 'addPage', args: { name: 'Page' } });
  const page = Object.keys(store.snapshot().pages)[0];
  const made = await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'A', styles: [['color', 'black']] }, { type: 'frame', name: 'B', styles: [] }] } });
  return { store, page, a: made.created[0], b: made.created[1] };
}

describe('redo after agent edits (#17)', () => {
  it('stays refused once the conflicting agent edit falls out of the capped undo stack', async () => {
    const { store, a, b } = await boards();
    await store.commit(human, 'h', { name: 'setStyles', args: { ids: [a], set: [['color', 'red']] } });
    await store.undo();
    await store.commit(agent, 'x', { name: 'setStyles', args: { ids: [a], set: [['color', 'blue']] } });
    for (let i = 0; i < 200; i++) await store.commit(agent, `y${i}`, { name: 'setStyles', args: { ids: [b], set: [['padding', `${i}px`]] } });
    await expect(store.redo()).rejects.toThrow("Can't redo");
    expect(store.snapshot().nodes[a].styles).toContainEqual(['color', 'blue']);
  });
  it('still redoes after only unrelated agent edits', async () => {
    const { store, a, b } = await boards();
    await store.commit(human, 'h', { name: 'setStyles', args: { ids: [a], set: [['color', 'red']] } });
    await store.undo();
    for (let i = 0; i < 5; i++) await store.commit(agent, `y${i}`, { name: 'setStyles', args: { ids: [b], set: [['padding', `${i}px`]] } });
    await store.redo();
    expect(store.snapshot().nodes[a].styles).toContainEqual(['color', 'red']);
    expect(store.snapshot().nodes[b].styles).toContainEqual(['padding', '4px']);
  });
});

describe('checkpoint recovery (#11)', () => {
  it('keeps the index dirty after a failed write so a retried close persists it', async () => {
    const dir = await temp();
    const history = createHistory({ folder: dir }); await history.load();
    const turn = crypto.randomUUID();
    await history.record(emptyDoc(), emptyDoc(), row(turn, 0));
    const blocker = join(dir, '.history', 'index.json');
    await mkdir(blocker); await writeFile(join(blocker, 'x'), 'x'); // a directory in the way makes the index rename fail
    await expect(history.close()).rejects.toThrow();
    await rm(blocker, { recursive: true, force: true });
    await history.close();
    const reopened = createHistory({ folder: dir }); await reopened.load();
    expect(reopened.list().map(item => item.id)).toEqual([turn]);
    await expect(reopened.before(turn)).resolves.toMatchObject({ pages: {} });
  });
  it('keeps the oldest snapshot when the commit that pruned it rolls back', async () => {
    const dir = await temp();
    const history = createHistory({ folder: dir }); await history.load();
    for (let i = 0; i < 50; i++) await history.record(emptyDoc(), emptyDoc(), row(crypto.randomUUID(), i));
    const oldest = history.list().at(-1)!.id;
    const rollback = await history.record(emptyDoc(), emptyDoc(), row(crypto.randomUUID(), 50));
    await rollback();
    expect(history.list()).toHaveLength(50);
    expect(history.list().at(-1)!.id).toBe(oldest);
    await expect(history.before(oldest)).resolves.toMatchObject({ pages: {} });
    await history.close();
    const reopened = createHistory({ folder: dir }); await reopened.load();
    await expect(reopened.before(oldest)).resolves.toMatchObject({ pages: {} });
  });
  it('keeps a pruned snapshot on disk until index.json is actually written without it', async () => {
    const dir = await temp();
    const history = createHistory({ folder: dir }); await history.load();
    for (let i = 0; i < 50; i++) await history.record(emptyDoc(), emptyDoc(), row(crypto.randomUUID(), i));
    const oldest = history.list().at(-1)!.id;
    // Back-to-back commits within the index debounce window must not delete the pruned snapshot before index.json flushes.
    await history.record(emptyDoc(), emptyDoc(), row(crypto.randomUUID(), 50));
    await history.record(emptyDoc(), emptyDoc(), row(crypto.randomUUID(), 51));
    await expect(access(join(dir, '.history', `${oldest}.json`))).resolves.toBeUndefined();
    await history.close();
    await expect(access(join(dir, '.history', `${oldest}.json`))).rejects.toThrow();
  });
});

describe('page copy (#15)', () => {
  it('keeps the page note on a duplicated page', async () => {
    const { store, page } = await boards();
    await store.commit(human, 'n', { name: 'setNote', args: { id: page, note: 'Launch page' } });
    await store.commit(human, 'd', { name: 'duplicatePage', args: { id: page } });
    const copy = Object.values(store.snapshot().pages).find(item => item.id !== page)!;
    expect(copy.note).toBe('Launch page');
  });
});

describe('open file deleted outside chort (CORE-1)', () => {
  async function opened() {
    const root = await temp();
    const events = createEvents(), state = createWorkspaceState(root); await state.load();
    const files = createFiles({ root, events, state });
    const open = createOpenDocuments({ files, events, state });
    const file = (await files.create('Gone')).file;
    const entry = await open.get(file);
    const moved: unknown[] = [];
    events.on('fileMoved', event => moved.push(event));
    return { open, file, entry, folder: files.path(file), moved };
  }
  const exists = (path: string) => access(path).then(() => true, () => false);

  it('lets close resolve and drops the file without recreating its folder', async () => {
    const { open, file, folder, moved } = await opened();
    await rm(folder, { recursive: true, force: true });
    await expect(open.close()).resolves.toBeUndefined();
    expect(await exists(folder)).toBe(false);
    expect(open.list()).toEqual([]);
    expect(moved).toEqual([{ from: file, to: null }]);
  });

  it('does not recreate the folder from a pending save', async () => {
    const { open, entry, folder } = await opened();
    await entry.store.commit(human, 'p', { name: 'addPage', args: { name: 'Second' } });
    await rm(folder, { recursive: true, force: true });
    await expect(entry.disk.flush()).rejects.toThrow('Document was moved or deleted outside chort');
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(await exists(join(folder, 'doc.json'))).toBe(false);
    await expect(open.close()).rejects.toThrow('Document was moved or deleted outside chort');
  });
});
