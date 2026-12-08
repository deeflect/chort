import { afterEach, expect, test, vi } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';

const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'chort-audit-files-')); roots.push(root);
  const state = createWorkspaceState(root); await state.load();
  return { root, files: createFiles({ root, state, events: createEvents() }) };
}
async function snapshot(dir: string, base = dir, out: Record<string, string> = {}) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) await snapshot(full, base, out);
    else out[relative(base, full)] = (await readFile(full)).toString('base64');
  }
  return out;
}

test('clone onto a case-only alias is refused and leaves the source bytes intact', async () => {
  const { root, files } = await setup();
  await files.create('CaseProbe');
  const dir = join(root, 'CaseProbe.chort');
  await mkdir(join(dir, 'assets')); await writeFile(join(dir, 'assets', 'a.png'), Buffer.from([137, 80, 78, 71]));
  await mkdir(join(dir, '.history')); await writeFile(join(dir, '.history', 'checkpoint.json'), '{"rev":1}');
  const before = await snapshot(dir);
  const insensitive = await stat(join(root, 'caseprobe.chort')).then(() => true, () => false);
  const result = files.duplicate('CaseProbe.chort', 'caseprobe');
  if (insensitive) await expect(result).rejects.toThrow('File already exists');
  else expect((await result).file).toBe('caseprobe.chort');
  expect(await snapshot(dir)).toEqual(before);
});

test('clone never overwrites an occupied destination whose document is unreadable', async () => {
  const { root, files } = await setup();
  await files.create('Source');
  const occupied = join(root, 'Taken.chort');
  await mkdir(occupied); await writeFile(join(occupied, 'doc.json'), '{not json'); await writeFile(join(occupied, 'keep'), 'mine');
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await expect(files.duplicate('Source.chort', 'Taken')).rejects.toThrow('File already exists');
  expect(await snapshot(occupied)).toEqual({ 'doc.json': Buffer.from('{not json').toString('base64'), keep: Buffer.from('mine').toString('base64') });
  // An unreadable auto-name is skipped, not reused.
  await mkdir(join(root, 'Source copy.chort'));
  expect((await files.duplicate('Source.chort')).file).toBe('Source copy 2.chort');
  expect(await readdir(join(root, 'Source copy.chort'))).toEqual([]);
});

test('two clones racing for one explicit name: exactly one wins', async () => {
  const { files } = await setup();
  await files.create('Source');
  const results = await Promise.allSettled([files.duplicate('Source.chort', 'Race'), files.duplicate('Source.chort', 'Race')]);
  expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.filter(r => r.status === 'rejected')).toHaveLength(1);
  expect((await files.list()).map(f => f.file)).toEqual(['Race.chort', 'Source.chort']);
});

test('an ordinary clone opens with the source pages', async () => {
  const { files } = await setup();
  const source = await files.create('Source');
  const copy = await files.duplicate('Source.chort');
  expect(copy).toMatchObject({ file: 'Source copy.chort', pages: source.pages });
  expect((await files.duplicate('Source.chort')).file).toBe('Source copy 2.chort');
});

test('next default name is claimed directly, without a full listing per collision', async () => {
  const { root, files } = await setup();
  for (let i = 0; i < 5; i++) await files.create();
  // An unreadable file logs once per full listing; claiming candidates directly lists nothing.
  await mkdir(join(root, 'Broken.chort')); await writeFile(join(root, 'Broken.chort', 'doc.json'), '{');
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  expect((await files.create()).file).toBe('Untitled 6.chort');
  expect(error).not.toHaveBeenCalled();
});

test('duplicate filters relative to the bundle, not ancestor directories named dist or .cache', async () => {
  const base = await mkdtemp(join(tmpdir(), 'chort-audit-dist-')); roots.push(base);
  const root = join(base, 'dist', 'ws');
  await mkdir(root, { recursive: true });
  const state = createWorkspaceState(root); await state.load();
  const files = createFiles({ root, state, events: createEvents() });
  await files.create('Alpha');
  await mkdir(join(root, 'Alpha.chort', '.cache'), { recursive: true });
  await writeFile(join(root, 'Alpha.chort', '.cache', 'thumb.webp'), 'x');
  const copy = await files.duplicate('Alpha.chort');
  expect(copy.file).toBe('Alpha copy.chort');
  expect(await stat(join(root, copy.file, '.cache')).then(() => true, () => false)).toBe(false);
});

test('createCode auto-increments colliding names like Untitled 2.chort-code', async () => {
  const { files } = await setup();
  const template = fileURLToPath(new URL('../templates/code', import.meta.url));
  const first = await files.createCode('Untitled', template);
  const second = await files.createCode('Untitled', template);
  expect(first.file).toBe('Untitled.chort-code');
  expect(second.file).toBe('Untitled 2.chort-code');
});
