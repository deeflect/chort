import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Actor, Doc } from '../src/shared/types.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { validate } from '../src/core/doc/validate.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { createDocumentFile, serialize } from '../src/core/doc/file.ts';
import { createHistory } from '../src/core/doc/history.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };
const semantic = (doc: Doc) => ({ ...doc, nextId: 0 });
const dirs: string[] = [];
afterEach(async () => { await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });

describe('document core', () => {
  it('replays a seeded operation sequence through undo and redo without losing styles or IDs', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    const start = store.snapshot();
    await store.commit(human, 't1', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 't2', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Artboard', styles: [] }] } });
    const artboard = Object.keys(store.snapshot().nodes)[0];
    let seed = 42;
    const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed; };
    for (let i = 0; i < 40; i++) {
      const choice = random() % 3;
      if (choice === 0) await store.commit(human, `t${i + 3}`, { name: 'insertNodes', args: { parent: artboard, nodes: [{ type: 'text', name: `T${i}`, styles: [], text: 'Hello' }] } });
      else if (choice === 1) await store.commit(human, `t${i + 3}`, { name: 'setStyles', args: { ids: [artboard], set: [['padding', `${i}px`]] } });
      else await store.commit(human, `t${i + 3}`, { name: 'renameNodes', args: { ids: [artboard], name: `A${i}` } });
      validate(store.snapshot());
    }
    const end = store.snapshot();
    for (let i = 0; i < 42; i++) { await store.undo(); validate(store.snapshot()); }
    expect(semantic(store.snapshot())).toEqual(semantic(start));
    for (let i = 0; i < 42; i++) { await store.redo(); validate(store.snapshot()); }
    expect(semantic(store.snapshot())).toEqual(semantic(end));
    expect(store.snapshot().nextId).toBeGreaterThanOrEqual(end.nextId);
  });

  it('restores authored style order and refuses cycles', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'A', styles: [['color', 'red'], ['margin', '2px'], ['padding', '3px']], children: [{ type: 'frame', name: 'B', styles: [] }] }] } });
    const [a, b] = Object.keys(store.snapshot().nodes);
    await store.commit(human, 'c', { name: 'setStyles', args: { ids: [a], remove: ['margin'] } });
    await store.undo();
    expect(store.snapshot().nodes[a].styles.map(([name]) => name)).toEqual(['color', 'margin', 'padding']);
    await expect(store.commit(human, 'd', { name: 'moveNodes', args: { ids: [a], parent: b } })).rejects.toThrow('descendant');
    validate(store.snapshot());
  });

  it('rejects a conflicting token creation or missing target without partially applying the batch', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'page', { name: 'addPage', args: { name: 'Page' } });
    const parent = Object.keys(store.snapshot().pages)[0];
    const { created: [id] } = await store.commit(human, 'board', { name: 'insertNodes', args: {
      parent, nodes: [{ type: 'frame', name: 'Board', styles: [['background-color', '#3377aa']] }],
    } });
    const bind = (key: string, target: string) => parseOperation('batch', { operations: [
      { name: 'setTokens', args: { createOnly: true, set: { [key]: '#3377aa' }, meta: { [key]: { type: 'color' } } } },
      { name: 'setStyles', args: { ids: [target], set: [['background-color', `var(${key})`]] } },
    ] }, human);
    const pending = bind('--color-brand', id);
    await store.commit(human, 'other', { name: 'setTokens', args: { set: { '--color-brand': '#ffffff' } } });
    const before = structuredClone(store.snapshot());
    await expect(store.commit(human, 'duplicate', pending)).rejects.toThrow('Token already exists');
    await expect(store.commit(human, 'missing', bind('--color-link', 'missing'))).rejects.toThrow();
    expect(store.snapshot()).toEqual(before);
  });

  it('persists hidden declarations through undo, duplication and token rename', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'page', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const created = await store.commit(human, 'node', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['color', 'red']], off: [['box-shadow', 'var(--shadow-old)']] }] } });
    const id = created.created[0];
    await store.commit(human, 'token', { name: 'setTokens', args: { set: { '--shadow-old': '0 1px 2px black' } } });
    await store.commit(human, 'rename-token', { name: 'setTokens', args: { rename: { '--shadow-old': '--shadow-new' } } });
    expect(store.snapshot().nodes[id].off).toEqual([['box-shadow', 'var(--shadow-new)']]);
    await store.commit(human, 'eye', { name: 'setStyles', args: { updates: [{ id, remove: ['color'], off: [['box-shadow', 'var(--shadow-new)'], ['color', 'red']] }] } });
    expect(store.snapshot().nodes[id].styles).toEqual([]);
    await store.undo();
    expect(store.snapshot().nodes[id].styles).toEqual([['color', 'red']]);
    const duplicate = await store.commit(human, 'copy', { name: 'duplicateNodes', args: { ids: [id] } });
    expect(store.snapshot().nodes[duplicate.created[0]].off).toEqual(store.snapshot().nodes[id].off);
    await store.commit(human, 'tool', { name: 'setStyles', args: { ids: [id], set: [['box-shadow', 'none']] } });
    expect(store.snapshot().nodes[id].off).toEqual([]);
  });

  it('reconciles replace IDs and comments, then undo restores removed descendants', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'A', styles: [], children: [{ type: 'frame', name: 'Old', styles: [], children: [{ type: 'text', name: 'Text', styles: [], text: 'before' }] }] }] } });
    const [artboard, frame, text] = Object.keys(store.snapshot().nodes);
    await store.commit(human, 'c', { name: 'addComment', args: { nodeId: text, offset: { x: 2, y: 3 }, author: human, text: 'Keep', at: '2026-01-01T00:00:00Z' } });
    await store.commit(human, 'd', { name: 'replaceNodes', args: { target: artboard, nodes: [{ id: frame, type: 'frame', name: 'New', styles: [], children: [{ id: text, type: 'text', name: 'Text', styles: [], text: 'after' }, { type: 'text', name: 'Added', styles: [], text: 'new' }] }] } });
    expect(store.snapshot().nodes[text].text).toBe('after');
    expect(Object.values(store.snapshot().comments)[0].nodeId).toBe(text);
    await expect(store.commit(human, 'e', { name: 'replaceNodes', args: { target: frame, nodes: [{ id: artboard, type: 'frame', name: 'Hijack', styles: [] }] } })).rejects.toThrow('outside');
    await store.commit(human, 'f', { name: 'replaceNodes', args: { target: artboard, nodes: [] } });
    expect(Object.values(store.snapshot().comments)).toMatchObject([{ nodeId: artboard, messages: [{ text: 'Keep' }] }]);
    await store.undo();
    expect(Object.values(store.snapshot().comments)).toMatchObject([{ nodeId: text, offset: { x: 2, y: 3 } }]);
    validate(store.snapshot());
  });

  // Page > Board (left 100, top 50) > Card (left 10, top 20) > Label, with a pin and an area on Label and a second pin on Card.
  async function pinned(stage?: Parameters<typeof createStore>[0]['stage']) {
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), stage });
    const commit = (op: Parameters<typeof store.commit>[2]) => store.commit(human, 't', op);
    await commit({ name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board, card, label] = (await commit({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [['position', 'absolute'], ['left', '100px'], ['top', '50px']], children: [
      { type: 'frame', name: 'Card', styles: [['position', 'absolute'], ['left', '10px'], ['top', '20px']], children: [{ type: 'text', name: 'Label', styles: [], text: 'Hi' }] }] }] } })).created;
    const at = '2026-01-01T00:00:00Z';
    await commit({ name: 'addComment', args: { nodeId: label, offset: { x: 2, y: 3 }, region: { x: 1, y: 2, width: 30, height: 40 }, author: human, text: 'Label', at } });
    await commit({ name: 'addComment', args: { nodeId: card, offset: { x: 5, y: 6 }, author: human, text: 'Card', at } });
    const ids = Object.keys(store.snapshot().comments);
    return { store, commit, page, board, card, label, ids, comments: () => ids.map(id => store.snapshot().comments[id]) };
  }
  const boxes: Record<string, { x: number; y: number }> = {};
  const measuring = (box: (id: string) => { x: number; y: number } | undefined) => ({
    apply: async () => {}, rollback: async () => {}, inspect: async () => ({}),
    measureCanvas: async (ids: string[]) => Object.fromEntries(ids.map(id => { const at = box(id); return [id, at ? { ...at, width: 10, height: 10 } : null]; })),
  }) as unknown as Parameters<typeof createStore>[0]['stage'];

  it('keeps a pin where it was drawn when its layer is redrawn, reports it, and gives the layer back on undo', async () => {
    const t = await pinned(measuring(id => boxes[id]));
    Object.assign(boxes, { [t.board]: { x: 100, y: 50 }, [t.card]: { x: 110.4, y: 70 }, [t.label]: { x: 131.6, y: 95.2 } });
    const before = structuredClone(t.comments());
    const { notices } = await t.commit({ name: 'replaceNodes', args: { target: t.board, nodes: [{ type: 'frame', name: 'Redrawn', styles: [] }] } });
    expect(t.comments()).toMatchObject([
      { id: t.ids[0], nodeId: t.board, offset: { x: 34, y: 48 }, region: { x: 33, y: 47, width: 30, height: 40 }, messages: [{ text: 'Label' }] },
      { id: t.ids[1], nodeId: t.board, offset: { x: 15, y: 26 } },
    ]);
    expect(notices).toEqual([{ kind: 'commentsReanchored', comments: t.ids.map(id => ({ id, nodeId: t.board })) }]);
    await t.commit({ name: 'setCommentStatus', args: { id: t.ids[0], status: 'resolved', actor: human } });
    await t.store.undo(); await t.store.undo();
    expect(t.comments()).toEqual(before);
    validate(t.store.snapshot());
  });

  it('moves the pins of deleted layers to the nearest layer that stays, then to the page, in one report per batch', async () => {
    const t = await pinned();
    await t.commit({ name: 'removeNodes', args: { ids: [t.label] } });
    expect(t.comments()).toMatchObject([{ nodeId: t.card, offset: { x: 2, y: 3 } }, { nodeId: t.card, offset: { x: 5, y: 6 } }]);
    const { notices } = await t.commit({ name: 'batch', args: { operations: [{ name: 'removeNodes', args: { ids: [t.card] } }, { name: 'removeNodes', args: { ids: [t.board] } }] } });
    // Nothing measured them, so the authored positions keep the pins beside where the board was.
    expect(t.comments()).toMatchObject([{ nodeId: t.page, offset: { x: 112, y: 73 } }, { nodeId: t.page, offset: { x: 115, y: 76 } }]);
    expect(notices).toEqual([{ kind: 'commentsReanchored', comments: t.ids.map(id => ({ id, nodeId: t.page })) }]);
    validate(t.store.snapshot());
    await t.commit({ name: 'addPage', args: { name: 'Other' } });
    await t.commit({ name: 'removePage', args: { id: t.page } });
    expect(t.store.snapshot().comments).toEqual({});
  });

  it('undoes the stage and reports the refusal even when taking back the history fails', async () => {
    const calls: string[] = [], observed: unknown[] = [];
    const stage = { apply: async () => {}, rollback: async () => { calls.push('rollback'); }, inspect: async () => ({}) } as unknown as Parameters<typeof createStore>[0]['stage'];
    const controller = new AbortController();
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), stage, onObserverError: error => { observed.push(error); },
      beforePublish: async () => { controller.abort(Error('refused')); return async () => { throw Error('history is gone'); }; } });
    await expect(store.commit(human, 'a', { name: 'addPage', args: { name: 'Page' } }, controller.signal)).rejects.toThrow('refused');
    expect({ calls, observed: observed.map(e => (e as Error).message) }).toEqual({ calls: ['rollback'], observed: ['history is gone'] });
  });

  it('deep clones without reusing IDs and renames token references atomically', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'A', styles: [], children: [{ type: 'frame', name: 'Card', styles: [['color', 'var(--color-old)']], children: [{ type: 'text', name: 'Text', styles: [], text: 'A' }] }] }] } });
    const [artboard, frame] = Object.keys(store.snapshot().nodes);
    await store.commit(human, 'c', { name: 'setTokens', args: { set: { '--color-old': 'red' } } });
    await store.commit(human, 'd', { name: 'setTokens', args: { rename: { '--color-old': '--color-new' } } });
    expect(store.snapshot().nodes[frame].styles[0][1]).toBe('var(--color-new)');
    const clone = await store.commit(human, 'e', { name: 'insertNodes', args: { parent: artboard, nodes: [{ id: frame, tag: 'x-clone', type: 'frame', name: 'Clone', styles: [['background', 'blue']] }] } });
    expect(clone.created).toHaveLength(2);
    expect(new Set(Object.keys(store.snapshot().nodes)).size).toBe(Object.keys(store.snapshot().nodes).length);
    validate(store.snapshot());
  });

  it('keeps staged failures invisible and observer failures undoable', async () => {
    let fail = true;
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), stage: { apply: async () => { if (fail) throw Error('stage'); }, rollback: async () => {} }, afterPublish: () => { throw Error('observer'); } });
    await expect(store.commit(human, 'a', { name: 'addPage', args: { name: 'P' } })).rejects.toThrow('stage');
    expect(Object.keys(store.snapshot().pages)).toHaveLength(0);
    fail = false;
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'P' } });
    expect((await store.undo())?.label).toContain('Undo');
    expect(Object.keys(store.snapshot().pages)).toHaveLength(0);
  });

  it('puts undo and redo in the person\'s turn row, and restoring that row gives the current state', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-history-')); dirs.push(dir);
    const history = createHistory({ folder: dir }); await history.load();
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), beforePublish: (before, next, commit) => history.record(before, next, commit) });
    const turn = crypto.randomUUID();
    await store.commit(human, turn, { name: 'addPage', args: { name: 'P' } });
    await store.commit(human, turn, { name: 'addPage', args: { name: 'Q' } });
    await store.undo(() => turn); await store.undo(() => turn); await store.redo(() => turn);
    expect(history.list()).toHaveLength(1);
    expect(Object.values(store.snapshot().pages).map(page => page.name)).toEqual(['P']);
    expect(semantic(await history.after(turn, store.snapshot()))).toEqual(semantic(store.snapshot()));
    expect(Object.keys((await history.before(turn)).pages)).toHaveLength(0);
    await history.close();
  });

  it('rolls back a durable history row when cancellation arrives before publish', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-history-')); dirs.push(dir);
    const history = createHistory({ folder: dir }); await history.load();
    const controller = new AbortController();
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), beforePublish: async (before, next, commit) => {
      const undoHistory = await history.record(before, next, commit);
      controller.abort(Error('cancelled'));
      return undoHistory;
    } });
    await expect(store.commit(human, crypto.randomUUID(), { name: 'addPage', args: { name: 'P' } }, controller.signal)).rejects.toThrow('cancelled');
    expect(store.rev).toBe(0);
    expect(history.list()).toHaveLength(0);
    const reloaded = createHistory({ folder: dir }); await reloaded.load();
    expect(reloaded.list()).toHaveLength(0);
  });

  it('hands out a shared document that consumers cannot change', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'P' } });
    const doc = store.snapshot();
    const page = Object.values(doc.pages)[0];
    expect(() => { (page as { name: string }).name = 'Changed'; }).toThrow(TypeError);
    expect(() => { (doc.pages as Record<string, unknown>).x = {}; }).toThrow(TypeError);
    expect(Object.values(store.snapshot().pages).map(item => item.name)).toEqual(['P']);
  });

  it('rolls back a later commit of the same turn to the row as it was', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-history-')); dirs.push(dir);
    const history = createHistory({ folder: dir }); await history.load();
    const doc = emptyDoc(), turn = crypto.randomUUID();
    const commit = (label: string, touched: string[]) => ({ id: crypto.randomUUID(), rev: 1, actor: human, turn, label, patches: [], inverse: [], touched: Object.fromEntries(touched.map(id => [id, true])), created: [] }) as never;
    await history.record(doc, doc, commit('First', ['a']));
    const before = history.list();
    const rollback = await history.record(doc, doc, commit('Second', ['b', 'c']));
    expect(history.list()[0].nodeCount).toBe(3);
    await rollback();
    expect(history.list()).toEqual(before);
    const reloaded = createHistory({ folder: dir }); await reloaded.load();
    expect(reloaded.list()).toEqual(before);
    await reloaded.record(doc, doc, commit('Third', ['a']));
    expect(reloaded.list()[0].summary).toBe('Third, First');
    for (const label of ['Third', 'Rename Card', 'Delete Hero', 'Undo Delete Hero', 'Fill Card']) await reloaded.record(doc, doc, commit(label, ['a']));
    expect(reloaded.list()[0].summary).toBe('Fill Card, Delete Hero, Rename Card and 2 more');
    await reloaded.close();
  });

  it('rejects an incomplete history index instead of exposing malformed rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-history-')); dirs.push(dir);
    await mkdir(join(dir, '.history'));
    await writeFile(join(dir, '.history', 'index.json'), JSON.stringify([{ id: crypto.randomUUID(), labels: [], nodes: [] }]));
    await expect(createHistory({ folder: dir }).load()).rejects.toThrow('Invalid history index');
  });

  it('bounds history snapshots after rows roll off the index', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-history-')); dirs.push(dir);
    const history = createHistory({ folder: dir }); await history.load();
    const doc = emptyDoc();
    for (let i = 0; i < 52; i++) await history.record(doc, doc, { id: crypto.randomUUID(), rev: i + 1, actor: human, turn: crypto.randomUUID(), label: `Edit ${i}`, patches: [], inverse: [], touched: {}, created: [] });
    expect(history.list()).toHaveLength(50);
    await history.close();
    expect((await readdir(join(dir, '.history'))).filter(name => name.endsWith('.json') && name !== 'index.json')).toHaveLength(50);
  });

  it('undoes a turn atomically and publishes replayable allocator patches', async () => {
    let stageCount = 0;
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), stage: { apply: async () => { if (++stageCount === 3) throw Error('undo stage'); }, rollback: async () => {} } });
    const commits = [await store.commit(human, 'turn', { name: 'addPage', args: { name: 'A' } }), await store.commit(human, 'turn', { name: 'addPage', args: { name: 'B' } })];
    const before = store.snapshot();
    await expect(store.undoTurn()).rejects.toThrow('undo stage');
    expect(store.snapshot()).toEqual(before);
    const [undo] = await store.undoTurn();
    const { apply } = await import('mutative');
    let mirror = emptyDoc();
    for (const c of [...commits, undo]) mirror = apply(mirror, c.patches);
    expect(mirror).toEqual(store.snapshot());
    expect(store.snapshot().nextId).toBe(before.nextId);
  });

  it('saves deterministically and reloads external edits, while ignoring its own save', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-doc-')); dirs.push(dir);
    const path = join(dir, 'doc.json');
    const doc = emptyDoc();
    const seen: Doc[] = [];
    const file = createDocumentFile(path, { onExternal: async next => { seen.push(next); } });
    await file.save(doc);
    expect(await file.load()).toEqual(doc);
    const first = await readFile(path, 'utf8');
    expect(first).toBe(serialize(doc));
    await file.save(await file.load());
    expect(await readFile(path, 'utf8')).toBe(first);
    const stop = file.watch();
    const external = { ...doc, nextId: 2 };
    await writeFile(path, serialize(external));
    await expect.poll(() => seen, { timeout: 2000 }).toEqual([external]);
    await writeFile(path, serialize(external));
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(seen).toHaveLength(1);
    await file.save(external);
    await new Promise(resolve => setTimeout(resolve, 250));
    expect(seen).toHaveLength(1);
    stop(); await file.close();
  });

  it('retains a queued save after a failed flush', async () => {
    const doc = emptyDoc();
    const dir = await mkdtemp(join(tmpdir(), 'chort-failed-save-')); dirs.push(dir);
    const path = join(dir, 'doc.json');
    await mkdir(path);
    const file = createDocumentFile(path);
    file.schedule(doc);
    await expect(file.flush()).rejects.toThrow();
    await expect(file.flush()).rejects.toThrow();
  });

  it('does not overwrite an external edit while a local save is pending', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-conflict-')); dirs.push(dir);
    const path = join(dir, 'doc.json');
    const file = createDocumentFile(path);
    await file.save(emptyDoc());
    file.schedule({ ...emptyDoc(), nextId: 2 });
    const external = serialize({ ...emptyDoc(), nextId: 3 });
    await writeFile(path, external);
    await expect(file.flush()).rejects.toThrow('External edit conflicts');
    expect(await readFile(path, 'utf8')).toBe(external);
  });

  it('still sees an external edit after its own saves skip the read-back', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'chort-conflict-')); dirs.push(dir);
    const path = join(dir, 'doc.json');
    const file = createDocumentFile(path);
    await file.save(emptyDoc());
    await file.save({ ...emptyDoc(), nextId: 2 });
    // An editor that saves by rename: same size, new inode.
    const external = serialize({ ...emptyDoc(), nextId: 3 });
    await writeFile(join(dir, 'other.json'), external); await rename(join(dir, 'other.json'), path);
    await expect(file.save({ ...emptyDoc(), nextId: 4 })).rejects.toThrow('External edit conflicts');
    expect(await readFile(path, 'utf8')).toBe(external);
  });
});

describe('undo is the person\'s own', () => {
  const agent: Actor = { kind: 'agent', id: 'a1', name: 'Agent' };
  const refusedUndo = "Can't undo: an agent changed the same layers since. Use History to step back.";
  const refusedRedo = "Can't redo: the same layers changed since.";
  // A page with frames X and Y, made by an agent so the person's stack starts empty.
  async function board() {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(agent, 'setup', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(agent, 'setup', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'X', styles: [['color', 'red']] }, { type: 'frame', name: 'Y', styles: [['color', 'red']] }] } });
    const [x, y] = Object.keys(store.snapshot().nodes);
    return { store, page, x, y };
  }
  const color = (store: ReturnType<typeof createStore>, id: string) => store.snapshot().nodes[id]?.styles.find(([name]) => name === 'color')?.[1];
  const frozen = (store: ReturnType<typeof createStore>) => ({ doc: store.snapshot(), stacks: store.stacks(), rev: store.rev });

  it('undoes the person\'s change under an agent commit and redo puts it back on top', async () => {
    const { store, x, y } = await board();
    const mine = await store.commit(human, 'p', { name: 'setStyles', args: { ids: [x], set: [['color', 'blue']] } });
    const theirs = await store.commit(agent, 'a', { name: 'setStyles', args: { ids: [y], set: [['color', 'green']] } });
    const nextId = store.snapshot().nextId;
    await store.undo();
    expect(color(store, x)).toBe('red'); expect(color(store, y)).toBe('green');
    expect(store.snapshot().nextId).toBeGreaterThanOrEqual(nextId);
    expect(store.stacks().undo.at(-1)).toBe(theirs.id);
    await store.redo();
    expect(color(store, x)).toBe('blue'); expect(color(store, y)).toBe('green');
    expect(store.stacks().undo.slice(-2)).toEqual([theirs.id, mine.id]);
  });

  it('refuses when an agent set the same property, or removed the layer, and changes nothing', async () => {
    for (const remove of [false, true]) {
      const { store, x } = await board();
      await store.commit(human, 'p', { name: 'setStyles', args: { ids: [x], set: [['color', 'blue']] } });
      await store.commit(agent, 'a', remove ? { name: 'removeNodes', args: { ids: [x] } } : { name: 'setStyles', args: { ids: [x], set: [['color', 'green']] } });
      const before = frozen(store);
      await expect(store.undo()).rejects.toThrow(refusedUndo);
      expect(frozen(store)).toEqual(before);
    }
  });

  it('refuses when undo would orphan an agent\'s child', async () => {
    const { store, page } = await board();
    await store.commit(human, 'p', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [] }] } });
    const frame = Object.values(store.snapshot().nodes).find(node => node.name === 'F')!.id;
    await store.commit(agent, 'a', { name: 'insertNodes', args: { parent: frame, nodes: [{ type: 'text', name: 'T', styles: [], text: 'Hi' }] } });
    const before = frozen(store);
    await expect(store.undo()).rejects.toThrow(refusedUndo);
    expect(frozen(store)).toEqual(before);
  });

  it('keeps redo through an agent commit, drops it on the person\'s next commit', async () => {
    const { store, x, y } = await board();
    await store.commit(human, 'p', { name: 'setStyles', args: { ids: [x], set: [['color', 'blue']] } });
    await store.undo();
    await store.commit(agent, 'a', { name: 'setStyles', args: { ids: [y], set: [['color', 'green']] } });
    await store.redo();
    expect(color(store, x)).toBe('blue');
    await store.undo();
    await store.commit(human, 'p2', { name: 'setStyles', args: { ids: [y], set: [['color', 'black']] } });
    expect(await store.redo()).toBeNull();
    expect(color(store, x)).toBe('red');
  });

  it('refuses redo when an agent changed the same property since the undo', async () => {
    const { store, x } = await board();
    await store.commit(human, 'p', { name: 'setStyles', args: { ids: [x], set: [['color', 'blue']] } });
    await store.undo();
    await store.commit(agent, 'a', { name: 'setStyles', args: { ids: [x], set: [['color', 'green']] } });
    const before = frozen(store);
    await expect(store.redo()).rejects.toThrow(refusedRedo);
    expect(frozen(store)).toEqual(before);
  });

  it('does nothing when only agent commits are on the stack', async () => {
    const { store } = await board();
    const before = frozen(store);
    expect(await store.undo()).toBeNull();
    expect(frozen(store)).toEqual(before);
  });

  it('undoTurn then redo brings the agent turn back; a refused undoTurn throws', async () => {
    const { store, x, page } = await board();
    await store.commit(agent, 't', { name: 'setStyles', args: { ids: [x], set: [['color', 'green']] } });
    await store.commit(agent, 't', { name: 'renameNodes', args: { ids: [x], name: 'Z' } });
    const nextId = store.snapshot().nextId;
    expect(await store.undoTurn()).toHaveLength(1);
    expect(color(store, x)).toBe('red');
    expect(store.snapshot().nextId).toBeGreaterThanOrEqual(nextId);
    await store.redo();
    expect(color(store, x)).toBe('green'); expect(store.snapshot().nodes[x].name).toBe('Z');
    // The person's frame F holds an agent child the agent then removes; undoing F leaves the turn's undo with no parent.
    await store.commit(human, 'p', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [] }] } });
    const frame = Object.values(store.snapshot().nodes).find(node => node.name === 'F')!.id;
    const [child] = (await store.commit(agent, 'a', { name: 'insertNodes', args: { parent: frame, nodes: [{ type: 'text', name: 'T', styles: [], text: 'Hi' }] } })).created;
    await store.commit(agent, 'r', { name: 'removeNodes', args: { ids: [child] } });
    await store.undo();
    expect(store.snapshot().nodes[frame]).toBeUndefined();
    const before = frozen(store);
    await expect(store.undoTurn()).rejects.toThrow(refusedUndo);
    expect(frozen(store)).toEqual(before);
  });

  it('⌥ drag duplicate is one commit and one undo removes the copy', async () => {
    const { store, x } = await board();
    const op = parseOperation('duplicateNodes', { ids: [x], styles: [{ set: [['left', '40px']] }] }, human);
    const commits: unknown[] = []; store.subscribe(commit => commits.push(commit));
    const commit = await store.commit(human, 'p', op);
    expect(commits).toHaveLength(1);
    const copy = commit.created[0];
    expect(store.snapshot().nodes[copy].styles).toContainEqual(['left', '40px']);
    expect(store.snapshot().nodes[x].styles).not.toContainEqual(['left', '40px']);
    await store.undo();
    expect(store.snapshot().nodes[copy]).toBeUndefined();
  });
});

describe('parity document migration and ordering', () => {
  it('migrates schema 1 content and persists schema 2 defaults', async () => {
    const root = await mkdtemp(join(tmpdir(), 'chort-schema2-')); dirs.push(root);
    const path = join(root, 'doc.json');
    const old = { schema: 1, nextId: 3, pages: { p1: { id: 'p1', name: 'Old', order: 'a', background: '#fff' } }, nodes: { n2: { id: 'n2', type: 'frame', name: 'Board', parent: 'p1', order: 'a', styles: [['width', '200px']] } }, tokens: { '--x': 'red' }, comments: {} };
    await writeFile(path, JSON.stringify(old));
    const file = createDocumentFile(path);
    const doc = await file.load();
    expect(doc.schema).toBe(2);
    expect(doc.nodes.n2.name).toBe('Board');
    await file.save(doc);
    const reopened = await file.load();
    expect(reopened.dividers).toEqual({});
    expect(reopened.tokenMeta).toEqual({});
    expect(reopened.nodes.n2.styles).toEqual([['width', '200px']]);
  });

  it('requires a complete order and undo restores dividers and page icons', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'First', icon: 'design' } });
    await store.commit(human, 'b', { name: 'addPage', args: { name: 'Second' } });
    const ids = Object.keys(store.snapshot().pages);
    const before = store.snapshot();
    await expect(store.commit(human, 'bad', { name: 'arrangePages', args: { order: [ids[0]] } })).rejects.toThrow('each page');
    expect(store.snapshot()).toEqual(before);
    await store.commit(human, 'arrange', { name: 'arrangePages', args: { order: [ids[1], { type: 'divider' }, ids[0]] } });
    expect(Object.keys(store.snapshot().dividers)).toHaveLength(1);
    expect(store.snapshot().pages[ids[0]].icon).toBe('design');
    await store.undo();
    expect(store.snapshot().dividers).toEqual({});
    expect(store.snapshot().pages).toEqual(before.pages);
  });

  it('removes a page with its nodes and comments, refuses the last page, and undoes', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'First' } });
    await store.commit(human, 'b', { name: 'addPage', args: { name: 'Second' } });
    const [first, second] = Object.keys(store.snapshot().pages);
    await store.commit(human, 'c', { name: 'insertNodes', args: { parent: second, nodes: [{ type: 'frame', name: 'Board', styles: [], children: [{ type: 'text', name: 'T', styles: [], text: 'Hi' }] }] } });
    const board = Object.keys(store.snapshot().nodes)[0];
    await store.commit(human, 'd', { name: 'addComment', args: { nodeId: board, offset: { x: 0, y: 0 }, author: human, text: 'Note', at: '2026-01-01T00:00:00.000Z' } });
    const before = store.snapshot();
    await store.commit(human, 'e', { name: 'removePage', args: { id: second } });
    expect(Object.keys(store.snapshot().pages)).toEqual([first]);
    expect(store.snapshot().nodes).toEqual({});
    expect(store.snapshot().comments).toEqual({});
    validate(store.snapshot());
    await expect(store.commit(human, 'f', { name: 'removePage', args: { id: first } })).rejects.toThrow('last page');
    await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(before));
  });

  it('deletes one comment thread, refuses an unknown id, and undo / redo restore and delete it exactly', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [] }] } });
    const board = Object.keys(store.snapshot().nodes)[0];
    const comment = (key: string, text: string) => store.commit(human, key, parseOperation('addComment', { nodeId: board, offset: { x: 4, y: 5 }, text }, human, '2026-01-01T00:00:00.000Z'));
    await comment('c', 'Keep');
    await comment('d', 'Drop');
    const [keep, drop] = Object.keys(store.snapshot().comments);
    await store.commit(human, 'e', parseOperation('replyComment', { id: drop, text: 'See', attachments: [{ url: `assets/${'a'.repeat(64)}.png`, name: 'crop.png' }] }, human, '2026-01-02T00:00:00.000Z'));
    await store.commit(human, 'f', parseOperation('setCommentStatus', { id: drop, status: 'resolved' }, human));
    const before = store.snapshot();
    const deleted = await store.commit(human, 'g', parseOperation('deleteComment', { id: drop }, human));
    expect(deleted.label).toBe('Deleted comment');
    expect(Object.keys(store.snapshot().comments)).toEqual([keep]);
    expect(store.snapshot().comments[keep]).toEqual(before.comments[keep]);
    expect(store.snapshot().nodes).toEqual(before.nodes);
    await expect(store.commit(human, 'h', parseOperation('deleteComment', { id: 'c999' }, human))).rejects.toThrow('Unknown comment thread: c999');
    expect(() => parseOperation('deleteComment', { id: drop, extra: 1 }, human)).toThrow();
    await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(before));
    await store.redo();
    expect(Object.keys(store.snapshot().comments)).toEqual([keep]);
    validate(store.snapshot());
  });

  it('locks and unlocks nodes as an undoable editor-only field; old nodes load unlocked', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const board = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: [{ type: 'frame', name: 'Board', styles: [['width', '10px']] }] } })).created[0];
    expect(store.snapshot().nodes[board].locked).toBeUndefined();
    const commit = await store.commit(human, 'l', parseOperation('lockNodes', { ids: [board], locked: true }, human));
    expect(commit.label).toBe('Locked 1 layer');
    expect(store.snapshot().nodes[board]).toMatchObject({ locked: true, styles: [['width', '10px']] });
    validate(store.snapshot());
    await store.commit(human, 'u', { name: 'lockNodes', args: { ids: [board], locked: false } });
    expect('locked' in store.snapshot().nodes[board]).toBe(false);
    await store.undo();
    expect(store.snapshot().nodes[board].locked).toBe(true);
    expect(() => parseOperation('lockNodes', { ids: [board] }, human)).toThrow();
  });

  it('sets svg markup on an svg node only, undoably', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [frame, svg] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [], children: [{ type: 'svg', name: 'V', styles: [], svg: '<svg><path d="M0 0L1 1"/></svg>' }] }] } })).created;
    const commit = await store.commit(human, 's', parseOperation('setSvg', { id: svg, svg: '<svg><path d="M0 0L2 2"/></svg>' }, human));
    expect(commit.label).toBe('Edited vector');
    expect(commit.touched[svg]).toBe('*');
    expect(store.snapshot().nodes[svg].svg).toBe('<svg><path d="M0 0L2 2"/></svg>');
    await store.undo();
    expect(store.snapshot().nodes[svg].svg).toBe('<svg><path d="M0 0L1 1"/></svg>');
    await expect(store.commit(human, 'x', parseOperation('setSvg', { id: frame, svg: '<svg/>' }, human))).rejects.toThrow('Not an svg node');
    expect(() => parseOperation('setSvg', { id: svg, svg: 'x'.repeat(1_000_001) }, human)).toThrow();
  });

  it('merges video flags on video nodes only, undoably, and copies them on duplicate', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const insert = parseOperation('insertNodes', { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [], children: [{ type: 'video', name: 'V', styles: [], src: 'assets/x.mp4', video: { muted: true } }] }] }, human);
    const [frame, video] = (await store.commit(human, 'n', insert)).created;
    validate(store.snapshot());
    const commit = await store.commit(human, 's', parseOperation('setVideo', { ids: [video], video: { loop: true } }, human));
    expect(commit.label).toBe('Edited video');
    expect(store.snapshot().nodes[video].video).toEqual({ muted: true, loop: true });
    const [copy] = (await store.commit(human, 'd', { name: 'duplicateNodes', args: { ids: [video] } })).created;
    expect(store.snapshot().nodes[copy].video).toEqual({ muted: true, loop: true });
    await store.undo(); await store.undo();
    expect(store.snapshot().nodes[video].video).toEqual({ muted: true });
    await expect(store.commit(human, 'x', parseOperation('setVideo', { ids: [frame], video: { loop: true } }, human))).rejects.toThrow('Not a video node');
    expect(() => parseOperation('setVideo', { ids: [video], video: { loop: 'yes' } }, human)).toThrow();
    expect(() => parseOperation('setVideo', { ids: [video], video: { controls: true } }, human)).toThrow();
    const doc = structuredClone(store.snapshot());
    doc.nodes[frame].video = { loop: true };
    expect(() => validate(doc)).toThrow('Invalid video');
    delete doc.nodes[frame].video; (doc.nodes[video].video as Record<string, unknown>).loop = 1;
    expect(() => validate(doc)).toThrow('Invalid video');
  });

  it('sets and removes a shader on frames, images and videos, undoably, and copies it on duplicate', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [frame, text, img, vid] = (await store.commit(human, 'n', parseOperation('insertNodes', { parent: page, nodes: [{ type: 'frame', name: 'F', styles: [], children: [
      { type: 'text', name: 'T', styles: [], text: 'x' },
      { type: 'image', name: 'I', styles: [], src: 'assets/a.png' },
      { type: 'video', name: 'V', styles: [], src: 'assets/a.mp4' },
    ] }] }, human))).created;
    const shader = { kind: 'waves', colors: ['#112233', '#445566AA'], speed: 1, scale: 2 };
    const commit = await store.commit(human, 's', parseOperation('setShader', { ids: [frame], shader }, human));
    expect(commit.label).toBe('Edited shader');
    expect(store.snapshot().nodes[frame].shader).toEqual(shader);
    validate(store.snapshot());
    const [copy] = (await store.commit(human, 'd', { name: 'duplicateNodes', args: { ids: [frame] } })).created;
    expect(store.snapshot().nodes[copy].shader).toEqual(shader);
    await store.commit(human, 'r', parseOperation('setShader', { ids: [frame], shader: null }, human));
    expect(store.snapshot().nodes[frame].shader).toBeUndefined();
    await store.undo();
    expect(store.snapshot().nodes[frame].shader).toEqual(shader);
    await store.undo(); await store.undo();
    expect(store.snapshot().nodes[frame].shader).toBeUndefined();
    await store.commit(human, 'm', parseOperation('setShader', { ids: [img, vid], shader: { kind: 'fluted-glass', colors: ['#0F172A', '#5B8CFF'], speed: 0.25, scale: 1 } }, human));
    expect(store.snapshot().nodes[img].shader?.kind).toBe('fluted-glass');
    expect(store.snapshot().nodes[vid].shader?.kind).toBe('fluted-glass');
    validate(store.snapshot());
    await expect(store.commit(human, 'x', parseOperation('setShader', { ids: [text], shader }, human))).rejects.toThrow('Not a frame, image, or video node');
    for (const bad of [{ ...shader, kind: 'plasma' }, { ...shader, colors: ['#112233'] }, { ...shader, colors: ['red', '#112233'] }, { ...shader, colors: Array(5).fill('#112233') }, { ...shader, speed: 3 }, { ...shader, scale: 0.1 }, { ...shader, extra: 1 }])
      expect(() => parseOperation('setShader', { ids: [frame], shader: bad }, human)).toThrow();
    const doc = structuredClone(store.snapshot());
    doc.nodes[text].shader = shader as never;
    expect(() => validate(doc)).toThrow('Invalid shader');
    delete doc.nodes[text].shader; doc.nodes[frame].shader = { ...shader, colors: ['#12', '#112233'] } as never;
    expect(() => validate(doc)).toThrow('Invalid shader');
  });

  it('parses a batch from the wire, validating each operation and refusing a nested batch', () => {
    const op = parseOperation('batch', { operations: [{ name: 'lockNodes', args: { ids: ['n1'], locked: true } }, { name: 'removeNodes', args: { ids: ['n2'] } }] }, human);
    expect(op).toEqual({ name: 'batch', args: { operations: [{ name: 'lockNodes', args: { ids: ['n1'], locked: true } }, { name: 'removeNodes', args: { ids: ['n2'] } }] } });
    expect(() => parseOperation('batch', { operations: [{ name: 'lockNodes', args: { ids: ['n1'] } }] }, human)).toThrow();
    expect(() => parseOperation('batch', { operations: [{ name: 'batch', args: { operations: [] } }] }, human)).toThrow('Nested batch');
    expect(() => parseOperation('batch', { operations: [] }, human)).toThrow();
  });

  it('sets and clears the thumbnail node in one undoable step', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 't1', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 't2', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Artboard', styles: [] }] } });
    const node = Object.keys(store.snapshot().nodes)[0];
    await store.commit(human, 't3', parseOperation('setThumbnail', { nodeId: node }, human));
    expect(store.snapshot().thumbnail).toBe(node);
    expect(JSON.parse(serialize(store.snapshot())).thumbnail).toBe(node);
    await store.commit(human, 't4', parseOperation('setThumbnail', { nodeId: null }, human));
    expect(store.snapshot().thumbnail).toBeUndefined();
    await store.undo();
    expect(store.snapshot().thumbnail).toBe(node);
    await store.undo();
    expect(store.snapshot().thumbnail).toBeUndefined();
    await store.redo();
    expect(store.snapshot().thumbnail).toBe(node);
    await store.redo();
    expect(store.snapshot().thumbnail).toBeUndefined();
    await expect(store.commit(human, 't5', parseOperation('setThumbnail', { nodeId: 'nope' }, human))).rejects.toThrow();
  });

  it('keeps comment attachments that are asset paths and refuses anything else', () => {
    const asset = `assets/${'a'.repeat(64)}.png`;
    const op = parseOperation('replyComment', { id: 'c1', text: 'See this', attachments: [{ url: asset, name: 'crop.png' }] }, human, 'now');
    expect(op.args).toMatchObject({ text: 'See this', attachments: [{ url: asset, name: 'crop.png' }] });
    expect(parseOperation('addComment', { nodeId: 'n1', offset: { x: 0, y: 0 }, text: '', attachments: [{ url: asset, name: 'pasted-image.png' }] }, human, 'now').args).toMatchObject({ text: '', attachments: [{ url: asset, name: 'pasted-image.png' }] });
    expect(parseOperation('replyComment', { id: 'c1', text: '', attachments: [{ url: asset, name: 'pasted-image.png' }] }, human, 'now').args).toMatchObject({ text: '', attachments: [{ url: asset, name: 'pasted-image.png' }] });
    expect(() => parseOperation('addComment', { nodeId: 'n1', offset: { x: 0, y: 0 }, text: '' }, human)).toThrow();
    expect(() => parseOperation('replyComment', { id: 'c1', text: '' }, human)).toThrow();
    expect(() => parseOperation('replyComment', { id: 'c1', text: 'x', attachments: [{ url: 'https://example.com/a.png', name: 'a.png' }] }, human)).toThrow();
    expect(() => parseOperation('replyComment', { id: 'c1', text: 'x', attachments: [{ url: 'assets/../doc.json', name: 'x' }] }, human)).toThrow();
  });

  it('duplicates a page right after the source with new ids and no comments, and undoes', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'First' } });
    await store.commit(human, 'b', { name: 'addPage', args: { name: 'Last' } });
    const [first] = Object.keys(store.snapshot().pages);
    await store.commit(human, 'c', { name: 'insertNodes', args: { parent: first, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '10px']], children: [{ type: 'text', name: 'T', styles: [], text: 'Hi' }] }] } });
    const board = Object.keys(store.snapshot().nodes)[0];
    await store.commit(human, 'd', { name: 'addComment', args: { nodeId: board, offset: { x: 0, y: 0 }, author: human, text: 'Note', at: '2026-01-01T00:00:00.000Z' } });
    const before = store.snapshot();
    const commit = await store.commit(human, 'e', parseOperation('duplicatePage', { id: first }, human));
    const doc = store.snapshot();
    const order = Object.values(doc.pages).sort((x, y) => x.order < y.order ? -1 : 1).map(page => page.name);
    expect(order).toEqual(['First', 'First copy', 'Last']);
    const copy = Object.values(doc.pages).find(page => page.name === 'First copy')!;
    const copied = Object.values(doc.nodes).filter(node => !before.nodes[node.id]);
    expect(copied.map(node => node.name).sort()).toEqual(['Board', 'T']);
    expect(copied.find(node => node.name === 'Board')).toMatchObject({ parent: copy.id, styles: [['width', '10px']] });
    expect(commit.created).toHaveLength(2);
    expect(Object.keys(doc.comments)).toHaveLength(1);
    validate(doc);
    await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(before));
    await store.commit(human, 'f', { name: 'removePage', args: { id: Object.keys(before.pages)[1] } });
    await expect(store.commit(human, 'g', { name: 'removePage', args: { id: first } })).rejects.toThrow('last page');
  });

  it('groups siblings into a new frame at the first one in one undo step', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board, a, b, c] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [], children: [
      { type: 'frame', name: 'A', styles: [['left', '10px']] }, { type: 'frame', name: 'B', styles: [] }, { type: 'frame', name: 'C', styles: [['left', '30px']] }] }] } })).created;
    const before = store.snapshot();
    const commit = await store.commit(human, 'g', parseOperation('groupNodes', { ids: [c, a], name: 'Group', styles: [['position', 'absolute']], updates: [{ id: a, set: [['left', '0px']] }] }, human));
    const doc = store.snapshot();
    const group = commit.created[0];
    const kids = (parent: string) => Object.values(doc.nodes).filter(node => node.parent === parent).sort((x, y) => x.order < y.order ? -1 : 1).map(node => node.id);
    expect(kids(board)).toEqual([group, b]);
    expect(kids(group)).toEqual([c, a]);
    expect(doc.nodes[a].styles).toEqual([['left', '0px']]);
    await expect(store.commit(human, 'x', { name: 'groupNodes', args: { ids: [a, board], name: 'G', styles: [] } })).rejects.toThrow('share a parent');
    await expect(store.commit(human, 'y', { name: 'groupNodes', args: { ids: [board], name: 'G', styles: [] } })).rejects.toThrow('artboards');
    await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(before));
  });

  it('merges touched fields across a batch on one node', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const id = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: [{ type: 'frame', name: 'Board', styles: [] }] } })).created[0];
    const commit = await store.commit(human, 'batch', { name: 'batch', args: { operations: [
      { name: 'setStyles', args: { ids: [id], set: [['color', 'red']] } },
      { name: 'setStyles', args: { ids: [id], set: [['width', '100px']] } },
    ] } });
    expect(commit.touched[id]).toEqual(['color', 'width']);
  });
});

describe('token rename bindings', () => {
  it('updates CSS bindings without changing visible text', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const board = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'B', styles: [], children: [{ type: 'text', name: 'Text', styles: [], text: 'Use var(--old) in CSS <span style="color:var( --old, red)">Hi</span>' }] }] } })).created[0];
    await store.commit(human, 't', { name: 'setTokens', args: { set: { '--old': 'red', '--other': 'var(--old, blue)' }, meta: { '--old': { type: 'color', description: 'Old' } } } });
    await store.commit(human, 'r', { name: 'setTokens', args: { rename: { '--old': '--new' } } });
    const text = Object.values(store.snapshot().nodes).find(node => node.parent === board)!.text;
    expect(text).toContain('Use var(--old) in CSS');
    expect(text).toContain('style="color:var( --new, red)"');
    expect(store.snapshot().tokens['--other']).toBe('var(--new, blue)');
    expect(store.snapshot().tokenMeta['--new'].description).toBe('Old');
    await store.undo();
    expect(store.snapshot().tokens['--old']).toBe('red');
  });

  it('renames token references inside component node.states and marks states touched', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board, btn] = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{
      type: 'frame', name: 'Board', styles: [], children: [
        { type: 'frame', name: 'Button', styles: [['background-color', '#111']], component: true, states: { hover: [['background-color', 'var(--accent-old)'], ['color', '#fff']] } },
      ],
    }] } })).created;
    const [inst] = (await store.commit(human, 'i', { name: 'insertInstance', args: { parent: board, component: btn } })).created;
    await store.commit(human, 't', { name: 'setTokens', args: { set: { '--accent-old': '#ff5500' } } });
    const renamed = await store.commit(human, 'r', { name: 'setTokens', args: { rename: { '--accent-old': '--accent-new' } } });
    expect(renamed.touched[btn]).toContain('states');
    expect(store.snapshot().nodes[btn].states?.hover).toEqual([['background-color', 'var(--accent-new)'], ['color', '#fff']]);
    expect(store.snapshot().nodes[inst].states?.hover).toEqual([['background-color', 'var(--accent-new)'], ['color', '#fff']]);
    expect(store.snapshot().nodes[inst].over).toBeUndefined();
    await store.undo();
    expect(store.snapshot().nodes[btn].states?.hover).toEqual([['background-color', 'var(--accent-old)'], ['color', '#fff']]);
    expect(store.snapshot().nodes[inst].states?.hover).toEqual([['background-color', 'var(--accent-old)'], ['color', '#fff']]);
    await store.redo();
    expect(store.snapshot().nodes[btn].states?.hover).toEqual([['background-color', 'var(--accent-new)'], ['color', '#fff']]);
  });

  it('preserves doc.themes through undo and redo for token+theme commits and theme-only edits/deletes', async () => {
    const { apply } = await import('mutative');
    let mirror = emptyDoc();
    const store = createStore({ file: 'test.chort', doc: emptyDoc(), afterPublish: commit => { mirror = apply(mirror, commit.patches); } });

    // (a) setTokens commit adding a token + theme override for that token
    await store.commit(human, 't1', { name: 'setTokens', args: { set: { '--bg': '#ffffff', '--fg': '#111111' }, themes: { dark: { '--bg': '#000000', '--fg': '#eeeeee' } } } });
    expect(store.snapshot().tokens).toEqual({ '--bg': '#ffffff', '--fg': '#111111' });
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#000000', '--fg': '#eeeeee' } });
    expect(mirror).toEqual(store.snapshot());

    await store.undo();
    expect(store.snapshot().tokens).toEqual({});
    expect(store.snapshot().themes).toBeUndefined();
    expect('themes' in store.snapshot()).toBe(false);
    expect(mirror).toEqual(store.snapshot());
    validate(store.snapshot());

    await store.redo();
    expect(store.snapshot().tokens).toEqual({ '--bg': '#ffffff', '--fg': '#111111' });
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#000000', '--fg': '#eeeeee' } });
    expect(mirror).toEqual(store.snapshot());
    validate(store.snapshot());

    // (b) theme-only edit, override removal, and whole-theme deletion
    await store.commit(human, 't2', { name: 'setTokens', args: { themes: { dark: { '--bg': '#121212', '--fg': null } } } });
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#121212' } });
    await store.undo();
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#000000', '--fg': '#eeeeee' } });
    expect(mirror).toEqual(store.snapshot());
    await store.redo();
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#121212' } });
    expect(mirror).toEqual(store.snapshot());

    await store.commit(human, 't3', { name: 'setTokens', args: { themes: { dark: null } } });
    expect(store.snapshot().themes).toBeUndefined();
    await store.undo();
    expect(store.snapshot().themes).toEqual({ dark: { '--bg': '#121212' } });
    expect(mirror).toEqual(store.snapshot());
    await store.redo();
    expect(store.snapshot().themes).toBeUndefined();
    expect(mirror).toEqual(store.snapshot());
    validate(store.snapshot());
  });
});

describe('node export settings', () => {
  it('survives replacement, duplication, and undo', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const board = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [] }] } })).created[0];
    const exports = [{ format: 'png' as const, scale: '2x' }];
    await store.commit(human, 'e', { name: 'setExports', args: { id: board, exports } });
    await store.commit(human, 'r', { name: 'replaceNodes', args: { target: board, nodes: [{ id: board, type: 'frame', name: 'Updated', styles: [], children: [] }] } });
    expect(store.snapshot().nodes[board].exports).toEqual(exports);
    const copied = (await store.commit(human, 'd', { name: 'duplicateNodes', args: { ids: [board] } })).created[0];
    expect(store.snapshot().nodes[copied].exports).toEqual(exports);
    await store.undo();
    expect(store.snapshot().nodes[board].exports).toEqual(exports);
  });
  it('accepts video entries with seconds 1 to 60', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'P' } });
    const board = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: Object.keys(store.snapshot().pages)[0], nodes: [{ type: 'frame', name: 'Board', styles: [] }] } })).created[0];
    const exports = [{ format: 'mp4', scale: '1x', seconds: 2 }, { format: 'webm', scale: '2x' }, { format: 'handoff', scale: '1x' }];
    await store.commit(human, 'e', parseOperation('setExports', { id: board, exports }, human));
    expect(store.snapshot().nodes[board].exports).toEqual(exports);
    expect(() => validate(store.snapshot())).not.toThrow();
    for (const seconds of [0, 61, '5']) expect(() => parseOperation('setExports', { id: board, exports: [{ format: 'mp4', scale: '1x', seconds }] }, human)).toThrow();
    expect(() => validate({ ...store.snapshot(), nodes: { ...store.snapshot().nodes, [board]: { ...store.snapshot().nodes[board], exports: [{ format: 'webm', scale: '1x', seconds: 90 }] } } })).toThrow('Invalid exports');
  });
});

describe('archive page and notes', () => {
  const setup = async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'a', { name: 'addPage', args: { name: 'Main' } });
    const main = Object.keys(store.snapshot().pages)[0];
    const board = (left: string, width: string) => ({ type: 'frame' as const, name: 'B', styles: [['position', 'absolute'], ['left', left], ['top', '40px'], ['width', width]] as [string, string][], children: [{ type: 'text' as const, name: 'T', styles: [], text: 'Hi' }] });
    await store.commit(human, 'b', { name: 'insertNodes', args: { parent: main, nodes: [board('0px', '300px'), board('500px', '50%'), board('2000px', '200px')] } });
    const boards = Object.values(store.snapshot().nodes).filter(node => node.parent === main).map(node => node.id);
    return { store, main, boards };
  };
  const styleOf = (doc: Doc, id: string, name: string) => doc.nodes[id].styles.find(style => style[0] === name)?.[1];

  it('moveToPage creates the archive lazily, places boards side by side, skips ones already there and undoes', async () => {
    const { store, main, boards: [a, b, c] } = await setup();
    const before = store.snapshot();
    await store.commit(human, 'c', parseOperation('moveToPage', { ids: [a, b], page: 'archive' }, human));
    let doc = store.snapshot();
    const archive = Object.values(doc.pages).find(page => page.archive)!;
    expect(archive).toMatchObject({ name: 'Archive', archive: true, background: before.pages[main].background });
    expect(archive.order > doc.pages[main].order).toBe(true);
    expect([a, b].map(id => [doc.nodes[id].parent, styleOf(doc, id, 'left'), styleOf(doc, id, 'top')])).toEqual([[archive.id, '0px', '0px'], [archive.id, '400px', '0px']]);
    await store.commit(human, 'd', parseOperation('moveToPage', { ids: [b, c], page: 'archive' }, human));
    doc = store.snapshot();
    expect(Object.values(doc.pages).filter(page => page.archive)).toHaveLength(1);
    expect(styleOf(doc, b, 'left')).toBe('400px'); // already there: untouched
    expect(styleOf(doc, c, 'left')).toBe('-300px'); // Unknown right and bottom edges: place c to the left.
    await store.undo(); await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(before));
  });

  it.each([
    ['3000px wide board with unknown height', '3000px', 'fit-content', ['3100px', '0px']],
    ['board with both sizes unknown', 'fit-content', 'fit-content', ['-2100px', '0px']],
    ['board with unknown width and known height', 'fit-content', '1600px', ['0px', '1720px']],
    ['board with pixel minimums', '300px', '200px', ['0px', '1720px']],
  ] as const)('moveToPage clears a %s without a measuring stage', async (name, width, height, expected) => {
    const { store, main, boards: [a, , c] } = await setup();
    const minimums = name === 'board with pixel minimums' ? [['min-width', '3000px'], ['min-height', '1600px']] as [string, string][] : [];
    await store.commit(human, 'size', { name: 'setStyles', args: { updates: [
      { id: a, set: [['width', width], ['height', height], ...minimums] },
      { id: c, set: [['width', '2000px'], ['height', '600px']] },
    ] } });
    await store.commit(human, 'tall child', { name: 'insertNodes', args: { parent: a, nodes: [{ type: 'frame', name: 'Tall child', styles: [['height', '1600px']] }] } });
    await store.commit(human, 'archive', { name: 'moveToPage', args: { ids: [a, c], page: 'archive' } });
    const doc = store.snapshot();
    expect(doc.nodes[a].parent).not.toBe(main);
    expect(doc.nodes[c].parent).toBe(doc.nodes[a].parent);
    expect([styleOf(doc, c, 'left'), styleOf(doc, c, 'top')]).toEqual(expected);
  });

  it('moveToPage wraps below measured percentage positions and intrinsic sizes', async () => {
    const { store, main, boards: [a, , c] } = await setup();
    await store.commit(human, 'page', { name: 'addPage', args: { name: 'Destination' } });
    const page = Object.keys(store.snapshot().pages).find(id => id !== main)!;
    await store.commit(human, 'board', { name: 'moveNodes', args: { ids: [a], parent: page } });
    await store.commit(human, 'size', { name: 'setStyles', args: { updates: [
      { id: a, set: [['left', '10%'], ['top', '20%'], ['width', 'fit-content'], ['height', 'fit-content'], ['min-width', '3000px'], ['min-height', '1600px']] },
      { id: c, set: [['width', '2000px'], ['height', '600px']] },
    ] } });
    store.setStage({
      apply: async () => {}, rollback: async () => {},
      measureCanvas: async ids => {
        expect(ids).toEqual([a, c]);
        return { [a]: { x: 80, y: 120, width: 3200, height: 1750 }, [c]: { x: 2000, y: 40, width: 2000, height: 600 } };
      },
    });
    await store.commit(human, 'move', { name: 'moveToPage', args: { ids: [c], page } });
    const doc = store.snapshot();
    expect([styleOf(doc, c, 'left'), styleOf(doc, c, 'top')]).toEqual(['80px', '1990px']);
  });

  it('moveToPage rejects non-board ids without changing anything', async () => {
    const { store, boards: [a] } = await setup();
    const child = Object.values(store.snapshot().nodes).find(node => node.parent === a)!.id;
    const before = store.snapshot();
    await expect(store.commit(human, 'c', parseOperation('moveToPage', { ids: [a, child], page: 'archive' }, human))).rejects.toThrow('Not a board');
    expect(store.snapshot()).toEqual(before);
  });

  it('validates archive rules, rejects renaming the archive and counts only normal pages for the last-page rule', async () => {
    const { store, main, boards: [a] } = await setup();
    await store.commit(human, 'c', parseOperation('moveToPage', { ids: [a], page: 'archive' }, human));
    const doc = store.snapshot();
    const archive = Object.values(doc.pages).find(page => page.archive)!;
    expect(() => validate({ ...doc, pages: { ...doc.pages, pzz: { id: 'pzz', name: 'A2', order: 'z9', background: '#000', archive: true } }, nextId: 2000 })).toThrow('archive');
    expect(() => validate({ ...doc, pages: { [archive.id]: archive }, nodes: {}, comments: {} })).toThrow('non-archive');
    await expect(store.commit(human, 'd', parseOperation('updatePage', { id: archive.id, name: 'Old' }, human))).rejects.toThrow('cannot be renamed');
    await store.commit(human, 'e', parseOperation('updatePage', { id: archive.id, background: '#111' }, human));
    await expect(store.commit(human, 'f', parseOperation('removePage', { id: main }, human))).rejects.toThrow('last page');
    await store.commit(human, 'g', parseOperation('removePage', { id: archive.id }, human));
    expect(Object.keys(store.snapshot().pages)).toEqual([main]);
  });

  it('setNote sets, trims, deletes and caps notes on pages and nodes; duplicates keep them; notes survive serialise and undo', async () => {
    const { store, main, boards: [a] } = await setup();
    await store.commit(human, 'c', parseOperation('setNote', { id: main, note: '  Page intent  ' }, human));
    await store.commit(human, 'd', parseOperation('setNote', { id: a, note: 'Fades in on hover' }, human));
    expect(store.snapshot().pages[main].note).toBe('Page intent');
    expect(store.snapshot().nodes[a].note).toBe('Fades in on hover');
    expect(() => parseOperation('setNote', { id: a, note: 'x'.repeat(4001) }, human)).toThrow();
    expect(() => validate({ ...store.snapshot(), nodes: { ...store.snapshot().nodes, [a]: { ...store.snapshot().nodes[a], note: 'x'.repeat(4001) } } })).toThrow('note');
    await store.commit(human, 'e', parseOperation('duplicateNodes', { ids: [a] }, human));
    expect(Object.values(store.snapshot().nodes).find(node => node.parent === main && node.id !== a && node.note)?.note).toBe('Fades in on hover');
    await store.commit(human, 'f', parseOperation('moveToPage', { ids: [a], page: 'archive' }, human));
    const round = JSON.parse(serialize(store.snapshot())) as Doc;
    expect(Object.values(round.pages).find(page => page.archive)?.archive).toBe(true);
    expect(round.nodes[a].note).toBe('Fades in on hover');
    expect(round.pages[main].note).toBe('Page intent');
    validate(round);
    await store.commit(human, 'g', parseOperation('setNote', { id: a, note: '   ' }, human));
    expect('note' in store.snapshot().nodes[a]).toBe(false);
    await store.undo();
    expect(store.snapshot().nodes[a].note).toBe('Fades in on hover');
    await store.redo();
    expect('note' in store.snapshot().nodes[a]).toBe(false);
    await expect(store.commit(human, 'h', parseOperation('setNote', { id: 'n999', note: 'x' }, human))).rejects.toThrow('Unknown node n999. Ids change after a delete or a replace');
  });
});

describe('in-place media replace, setImage, granular patches and caps', () => {
  it('replaces an image node in place without an incoming id while preserving metadata', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board, img, sibling] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{
      type: 'frame', name: 'Board', styles: [], children: [
        { type: 'image', name: 'Hero Photo', styles: [['width', '320px'], ['object-fit', 'cover']], off: [['opacity', '0.5']], src: 'assets/old.png', alt: 'Old' },
        { type: 'text', name: 'Caption', styles: [], text: 'Hi' },
      ],
    }] } })).created;
    await store.commit(human, 'e', { name: 'setExports', args: { id: img, exports: [{ format: 'png', scale: '2x' }] } });
    await store.commit(human, 'c', { name: 'addComment', args: { nodeId: img, offset: { x: 1, y: 2 }, author: human, text: 'Swap photo', at: '2026-01-01T00:00:00Z' } });
    const before = store.snapshot().nodes[img];

    // Incoming image has no id, empty styles, and generic default name 'Image'.
    await store.commit(human, 'r1', { name: 'replaceNodes', args: { target: img, nodes: [{ type: 'image', name: 'Image', styles: [], src: 'assets/new.png', alt: 'New' }] } });
    const after = store.snapshot().nodes[img];
    expect(after).toMatchObject({
      id: img,
      parent: board,
      order: before.order,
      name: 'Hero Photo',
      styles: [['width', '320px'], ['object-fit', 'cover']],
      off: [['opacity', '0.5']],
      exports: [{ format: 'png', scale: '2x' }],
      src: 'assets/new.png',
      alt: 'New',
    });
    expect(Object.values(store.snapshot().comments)[0].nodeId).toBe(img);
    expect(store.snapshot().nodes[sibling]).toBeDefined();

    // Non-empty incoming styles and a custom incoming name override the prior ones.
    await store.commit(human, 'r2', { name: 'replaceNodes', args: { target: img, nodes: [{ type: 'video', name: 'Teaser', styles: [['width', '640px']], src: 'assets/clip.mp4' }] } });
    expect(store.snapshot().nodes[img]).toMatchObject({ type: 'video', name: 'Teaser', styles: [['width', '640px']], src: 'assets/clip.mp4' });

    // Multiple nodes targeting a non-frame still fail.
    await expect(store.commit(human, 'r3', { name: 'replaceNodes', args: { target: img, nodes: [{ type: 'image', name: 'A', styles: [] }, { type: 'image', name: 'B', styles: [] }] } })).rejects.toThrow('Replace target must be a frame');
    validate(store.snapshot());
  });

  it('updates image src/alt and video src via setImage, undoably', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board, img, vid] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{
      type: 'frame', name: 'Board', styles: [], children: [
        { type: 'image', name: 'Photo', styles: [], src: 'assets/a.png', alt: 'A' },
        { type: 'video', name: 'Clip', styles: [['width', '160px']], src: 'assets/a.mp4', video: { loop: true, muted: true } },
      ],
    }] } })).created;
    const commit = await store.commit(human, 's', parseOperation('setImage', { updates: [{ id: img, src: 'assets/b.png', alt: 'B' }] }, human));
    expect(commit.label).toBe('Edited image');
    expect(store.snapshot().nodes[img]).toMatchObject({ src: 'assets/b.png', alt: 'B' });
    await store.undo();
    expect(store.snapshot().nodes[img]).toMatchObject({ src: 'assets/a.png', alt: 'A' });
    await store.redo();
    expect(store.snapshot().nodes[img]).toMatchObject({ src: 'assets/b.png', alt: 'B' });
    await store.commit(human, 'v', parseOperation('setImage', { updates: [{ id: vid, src: 'assets/b.mp4' }] }, human));
    expect(store.snapshot().nodes[vid]).toMatchObject({ id: vid, type: 'video', src: 'assets/b.mp4', video: { loop: true, muted: true } });
    await store.undo();
    expect(store.snapshot().nodes[vid]).toMatchObject({ src: 'assets/a.mp4', video: { loop: true, muted: true } });
    await expect(store.commit(human, 'va', parseOperation('setImage', { updates: [{ id: vid, src: 'assets/b.mp4', alt: 'No' }] }, human))).rejects.toThrow('Video nodes do not accept alt text');
    await expect(store.commit(human, 'x', parseOperation('setImage', { updates: [{ id: board, src: 'assets/c.png' }] }, human))).rejects.toThrow('Not an image or video node');
    await expect(store.commit(human, 'dup', { name: 'setImage', args: { updates: [{ id: img, src: 'assets/c.png' }, { id: img, src: 'assets/d.png' }] } })).rejects.toThrow('Invalid image targets');
    expect(() => parseOperation('setImage', { updates: [] }, human)).toThrow();
    expect(() => parseOperation('setImage', { updates: [{ id: img, src: '' }] }, human)).toThrow();
  });

  it('emits granular per-key patches for undo, redo, and restoreCheckpoint', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [, a, b] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{
      type: 'frame', name: 'Board', styles: [], children: [
        { type: 'text', name: 'A', styles: [], text: 'one' },
        { type: 'text', name: 'B', styles: [], text: 'two' },
      ],
    }] } })).created;
    const saved = store.snapshot();
    await store.commit(human, 't1', { name: 'setText', args: { id: a, text: 'changed' } });
    const undone = (await store.undo())!;
    expect(undone.patches.some(patch => patch.path.length === 1 && patch.path[0] === 'nodes')).toBe(false);
    expect(undone.patches.some(patch => patch.path[0] === 'nodes' && patch.path[1] === a)).toBe(true);
    expect(undone.patches.some(patch => patch.path[0] === 'nodes' && patch.path[1] === b)).toBe(false);
    const redone = (await store.redo())!;
    expect(redone.patches.some(patch => patch.path.length === 1 && patch.path[0] === 'nodes')).toBe(false);
    expect(redone.patches.some(patch => patch.path[0] === 'nodes' && patch.path[1] === a)).toBe(true);
    const restored = await store.commit(human, 'restore', { name: 'restoreCheckpoint', args: { doc: saved } });
    expect(restored.patches.some(patch => patch.path.length === 1 && patch.path[0] === 'nodes')).toBe(false);
    expect(restored.patches.some(patch => patch.path[0] === 'nodes' && patch.path[1] === a)).toBe(true);
    expect(restored.patches.some(patch => patch.path[0] === 'nodes' && patch.path[1] === b)).toBe(false);
  });

  it('caps undo stack at 200 entries, supports clonePlan: false, and races planner against signal', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p', { name: 'addPage', args: { name: 'Page' } });
    const page = Object.keys(store.snapshot().pages)[0];
    const [board] = (await store.commit(human, 'n', { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Board', styles: [] }] } })).created;
    for (let i = 0; i < 205; i++) await store.commit(human, `t${i}`, { name: 'renameNodes', args: { ids: [board], name: `B${i}` } });
    expect(store.stacks().undo).toHaveLength(200);

    // clonePlan: false hands the frozen doc reference directly without cloning.
    const snap = store.snapshot();
    let seenDoc: Doc | undefined;
    await store.commit(human, 'plan', async doc => { seenDoc = doc; return { name: 'renameNodes', args: { ids: [board], name: 'Final' } }; }, undefined, undefined, { clonePlan: false });
    expect(seenDoc).toBe(snap);

    // Planner racing against signal rejects immediately on abort.
    const controller = new AbortController();
    const pending = store.commit(human, 'abort', () => new Promise(() => {}), controller.signal);
    controller.abort(new Error('planner aborted'));
    await expect(pending).rejects.toThrow('planner aborted');
  });

  it('enforces node nesting depth (64) and total node count (20,000) caps in parseOperation', () => {
    const makeChain = (depth: number): Record<string, unknown> => {
      let node: Record<string, unknown> = { type: 'frame', name: 'Leaf', styles: [] };
      for (let i = 1; i < depth; i++) node = { type: 'frame', name: `L${i}`, styles: [], children: [node] };
      return node;
    };
    expect(() => parseOperation('insertNodes', { parent: 'p1', nodes: [makeChain(64)] }, human)).not.toThrow();
    expect(() => parseOperation('insertNodes', { parent: 'p1', nodes: [makeChain(65)] }, human)).toThrow('maximum depth of 64');
    expect(() => parseOperation('replaceNodes', { target: 'n1', nodes: [makeChain(65)] }, human)).toThrow('maximum depth of 64');

    const flat = (count: number) => Array.from({ length: count }, (_, i) => ({ type: 'text', name: `T${i}`, styles: [], text: 'x' }));
    expect(() => parseOperation('insertNodes', { parent: 'n1', nodes: flat(20_001) }, human)).toThrow('maximum of 20000 nodes');
    expect(() => parseOperation('batch', { operations: [
      { name: 'insertNodes', args: { parent: 'n1', nodes: flat(10_001) } },
      { name: 'insertNodes', args: { parent: 'n1', nodes: flat(10_000) } },
    ] }, human)).toThrow('maximum of 20000 nodes');
  });

  it('formats top-level document maps one entry per line for clean git diffs', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p1', { name: 'addPage', args: { name: 'One' } });
    await store.commit(human, 'p2', { name: 'addPage', args: { name: 'Two' } });
    await store.commit(human, 'tok', { name: 'setTokens', args: { set: { '--a': '#111', '--b': '#222' } } });
    const json = serialize(store.snapshot());
    expect(json).toContain('  "tokens": {\n    "--a": "#111",\n    "--b": "#222"\n  },');
    expect(json.match(/^\s{4}"p[0-9a-z]+": /gm)).toHaveLength(2);
    expect(JSON.parse(json)).toEqual(store.snapshot());
  });

  it('supports page-anchored canvas comments through validation, replaceNodes, removePage, and undo/redo', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 'p1', { name: 'addPage', args: { name: 'One' } });
    await store.commit(human, 'p2', { name: 'addPage', args: { name: 'Two' } });
    const [p1, p2] = Object.keys(store.snapshot().pages);
    const board = (await store.commit(human, 'b', { name: 'insertNodes', args: { parent: p2, nodes: [{ type: 'frame', name: 'Board', styles: [] }] } })).created[0];
    await store.commit(human, 'c1', parseOperation('addComment', { nodeId: p2, offset: { x: -80, y: 42 }, text: 'Free canvas note' }, human, '2026-01-01T00:00:00.000Z'));
    expect(() => validate(store.snapshot())).not.toThrow();
    await store.commit(human, 'r', { name: 'replaceNodes', args: { target: board, nodes: [] } });
    expect(Object.keys(store.snapshot().comments)).toHaveLength(1);
    const beforeDelete = store.snapshot();
    await store.commit(human, 'rm', { name: 'removePage', args: { id: p2 } });
    expect(store.snapshot().comments).toEqual({});
    await store.undo();
    expect(semantic(store.snapshot())).toEqual(semantic(beforeDelete));
    expect(Object.values(store.snapshot().comments)[0]).toMatchObject({ nodeId: p2, offset: { x: -80, y: 42 } });
    await store.redo();
    expect(store.snapshot().comments).toEqual({});
    expect(Object.keys(store.snapshot().pages)).toEqual([p1]);
  });
});
