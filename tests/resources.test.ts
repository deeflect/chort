import { afterEach, expect, test, vi } from 'vitest';
import { lstat, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup(flush?: (file: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'chort-resources-')); roots.push(root);
  const state = createWorkspaceState(root); await state.load();
  return { root, state, files: createFiles({ root, state, events: createEvents(), flush }) };
}

test('nested resource lifecycle, atomic validation and pending save', async () => {
  const { root, files } = await setup(async file => { if (file === 'Work/A.chort') await import('node:fs/promises').then(fs => fs.writeFile(join(root, file, 'pending'), 'saved')); });
  const folder = await files.createFolder('Work');
  const file = await files.create('A', undefined, folder.id);
  expect(file.parent).toBe('Work');
  await expect(files.moveResources([file.file, 'missing.chort'], null)).rejects.toThrow('Unknown resource');
  expect(await lstat(join(root, file.file))).toBeDefined();
  await files.moveResources([folder.id], 'archive');
  expect(await readFile(join(root, 'archive/Work/A.chort/pending'), 'utf8')).toBe('saved');
  expect((await files.listResources()).find(item => item.id === 'archive/Work/A.chort')?.archived).toBe(true);
  await files.moveResources(['archive/Work'], null);
  expect((await files.listResources()).find(item => item.id === 'Work/A.chort')?.archived).toBe(false);
  await files.moveResources(['Work'], null, 'Renamed');
  expect((await files.listResources()).find(item => item.id === 'Renamed/A.chort')?.parentId).toBe('Renamed');
});

test('nested traversal and symlink destinations are refused', async () => {
  const { root, files } = await setup();
  await files.createFolder('Work');
  await files.create('A', undefined, 'Work');
  await expect(files.info('Work/../Work/A.chort')).rejects.toThrow();
  await expect(files.moveResources(['Work/A.chort'], '../escape')).rejects.toThrow();
  await mkdir(join(root, 'real'));
  await symlink(join(root, 'real'), join(root, 'link'));
  await expect(files.create('A', undefined, 'link')).rejects.toThrow();
  await expect(files.moveResources(['Work/A.chort'], 'link')).rejects.toThrow();
  await symlink(join(root, 'Work/A.chort'), join(root, 'linked.chort'));
  await expect(files.info('linked.chort')).rejects.toThrow();
  await symlink(join(root, 'Work/A.chort/doc.json'), join(root, 'Work/A.chort/linked-doc.json'));
  await files.createFolder('Other');
  await files.create('B', undefined, 'Other');
  await rm(join(root, 'Other/B.chort/doc.json'));
  await symlink(join(root, 'Work/A.chort/doc.json'), join(root, 'Other/B.chort/doc.json'));
  await expect(files.info('Other/B.chort')).rejects.toThrow();
  await expect(files.info('Work/A.chort/Nested.chort')).rejects.toThrow();
});

test('single-file info does not parse siblings and same-folder move keeps opened time', async () => {
  const { root, state, files } = await setup();
  await files.createFolder('Work');
  await files.create('A', undefined, 'Work');
  await files.create('Broken', undefined, 'Work');
  await import('node:fs/promises').then(fs => fs.writeFile(join(root, 'Work/Broken.chort/doc.json'), '{'));
  await state.update(value => { value.opened['Work/A.chort'] = '2026-01-01T00:00:00Z'; });
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await files.info('Work/A.chort')).openedAt).toBe('2026-01-01T00:00:00Z');
  expect(error).not.toHaveBeenCalled();
  error.mockRestore();
  expect((await files.moveResources(['Work/A.chort'], 'Work')).alreadyThere).toEqual(['Work/A.chort']);
  expect((await files.info('Work/A.chort')).openedAt).toBe('2026-01-01T00:00:00Z');
});

test('failed workspace state save rolls disk and opened map back', async () => {
  const { root, state, files } = await setup();
  await files.createFolder('Work');
  await files.create('A', undefined, 'Work');
  await state.update(value => { value.opened['Work/A.chort'] = '2026-01-01T00:00:00Z'; });
  const statePath = join(root, '.chort', 'state.json');
  await rm(statePath);
  await symlink(join(root, 'outside.json'), statePath);
  await expect(files.moveResources(['Work'], 'archive')).rejects.toThrow('symlink');
  expect(await lstat(join(root, 'Work/A.chort'))).toBeDefined();
  expect(state.get().opened['Work/A.chort']).toBe('2026-01-01T00:00:00Z');
  expect(state.get().opened['archive/Work/A.chort']).toBeUndefined();
});

test('folder move flushes loaded documents and rolls back loaded keys on a later rekey failure', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-resources-open-')); roots.push(root);
  const state = createWorkspaceState(root); await state.load();
  const events = createEvents();
  let open: ReturnType<typeof createOpenDocuments>;
  let fail = false;
  const files = createFiles({ root, state, events, flush: file => open.flush(file), exclusive: (file, fn) => open.exclusive(file, fn), rekey: async (from, to) => { if (fail && to.endsWith('/B.chort')) throw Error('rekey failed'); await open.move(from, to); } });
  open = createOpenDocuments({ files, state, events });
  try {
    await files.createFolder('Work');
    await files.create('A', undefined, 'Work');
    await files.create('B', undefined, 'Work');
    const a = await open.get('Work/A.chort'), b = await open.get('Work/B.chort');
    const human = { kind: 'human' as const, id: 'local', name: 'You' };
    await a.store.commit(human, crypto.randomUUID(), { name: 'addPage', args: { name: 'Pending A' } });
    await b.store.commit(human, crypto.randomUUID(), { name: 'addPage', args: { name: 'Pending B' } });
    fail = true;
    await expect(files.moveResources(['Work'], 'archive')).rejects.toThrow('rekey failed');
    expect((await open.get('Work/A.chort')).store).toBe(a.store);
    expect((await open.get('Work/B.chort')).store).toBe(b.store);
    expect(await readFile(join(root, 'Work/A.chort/doc.json'), 'utf8')).toContain('Pending A');
    expect(await readFile(join(root, 'Work/B.chort/doc.json'), 'utf8')).toContain('Pending B');
    fail = false;
    await files.moveResources(['Work'], 'archive');
    expect((await open.get('archive/Work/A.chort')).store).toBe(a.store);
    expect((await open.get('archive/Work/B.chort')).store).toBe(b.store);
  } finally { await open.close(); }
});

test('listResources omits asset-only folders while keeping empty folders and bundle folders', async () => {
  const { root, files } = await setup();
  await files.createFolder('Empty');
  await files.createFolder('Project');
  await files.create('App', undefined, 'Project');
  await writeFile(join(root, 'Project/README.md'), 'notes');
  await mkdir(join(root, 'Project/images'), { recursive: true });
  await writeFile(join(root, 'Project/images/hero.png'), 'png');
  await mkdir(join(root, 'brand-assets/nested-empty'), { recursive: true });
  await writeFile(join(root, 'brand-assets/logo.svg'), '<svg/>');
  const ids = (await files.listResources()).map(item => item.id).sort();
  expect(ids).toEqual(['Empty', 'Project', 'Project/App.chort']);
  expect((await files.listFolders()).map(item => ({ id: item.id, parentId: item.parentId, archived: item.archived }))).toEqual([
    { id: 'Empty', parentId: null, archived: false },
    { id: 'Project', parentId: null, archived: false },
  ]);
});

test('removeFolder deletes only an empty folder and refuses everything else', async () => {
  const { root, files } = await setup();
  for (const name of ['Empty', 'Finder', 'Notes', 'Hidden', 'Parent', 'archive/Old']) await mkdir(join(root, name), { recursive: true });
  await files.createFolder('Child', 'Parent');
  await files.create('App', undefined, 'Parent');
  await writeFile(join(root, 'Finder/.DS_Store'), '');
  await writeFile(join(root, 'Notes/readme.txt'), 'mine');
  await writeFile(join(root, 'Hidden/.keep'), '');
  const outside = await mkdtemp(join(tmpdir(), 'chort-outside-')); roots.push(outside);
  await symlink(outside, join(root, 'Link'));
  const before = await readdir(root, { recursive: true });
  for (const id of ['Notes', 'Hidden', 'Parent']) await expect(files.removeFolder(id)).rejects.toThrow('is not empty');
  for (const id of ['archive', 'archive/Old', 'Parent/App.chort', 'Link', '..', '../x', '', '.', '/', '.chort', 'Missing']) await expect(files.removeFolder(id), id).rejects.toThrow();
  expect(await readdir(root, { recursive: true })).toEqual(before);
  expect(await lstat(outside)).toBeTruthy();
  for (const id of ['Empty', 'Finder', 'Parent/Child']) await files.removeFolder(id);
  expect((await files.listFolders()).map(folder => folder.id)).not.toEqual(expect.arrayContaining(['Empty']));
  await expect(lstat(join(root, 'Finder'))).rejects.toThrow();
});
