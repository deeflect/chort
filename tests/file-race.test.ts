import { afterAll, expect, test, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { emptyDoc } from '../src/core/doc/migrate.ts';

const race = vi.hoisted(() => ({ hold: false, reads: 0, entered: () => {}, release: () => {} }));
vi.mock('node:fs/promises', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs/promises')>();
  return { ...fs, readFile: async (...args: any[]) => {
    race.reads++;
    const bytes = await (fs.readFile as any)(...args);
    if (race.hold) { race.hold = false; race.entered(); await new Promise<void>(resolve => { race.release = resolve; }); }
    return bytes;
  } };
});

const { createDocumentFile, serialize } = await import('../src/core/doc/file.ts');
const dir = await mkdtemp(join(tmpdir(), 'chort-file-race-'));
afterAll(() => rm(dir, { recursive: true, force: true }));

test('own save cannot race a queued watcher read into a false external reload', async () => {
  const path = join(dir, 'doc.json');
  const initial = emptyDoc();
  let reloaded = 0;
  const file = createDocumentFile(path, { onExternal: async () => { reloaded++; } });
  await file.save(initial);
  await file.load();
  const stop = file.watch();
  const entered = new Promise<void>(resolve => { race.entered = resolve; });
  try {
    race.hold = true;
    await writeFile(path, serialize(initial));
    await entered;
    file.schedule({ ...initial, nextId: 2 });
    const saving = file.flush();
    await new Promise(resolve => setTimeout(resolve, 150));
    race.release();
    await saving;
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(reloaded).toBe(0);
    file.schedule({ ...initial, nextId: 3 });
    await expect(file.flush()).resolves.toBeUndefined();
  } finally { race.release(); stop(); await file.close().catch(() => {}); }
});

test('a save after our own save skips the read-back', async () => {
  const path = join(dir, 'fast.json');
  const file = createDocumentFile(path);
  await file.save(emptyDoc());
  await file.save({ ...emptyDoc(), nextId: 2 });
  race.reads = 0;
  await file.save({ ...emptyDoc(), nextId: 3 });
  expect(race.reads).toBe(0);
});
