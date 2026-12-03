import { expect, test, vi } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createEvents } from '../src/core/events.ts';
import { createWorkspaceState } from '../src/core/workspace/state.ts';
import { createFiles } from '../src/core/workspace/files.ts';
import { createOpenDocuments } from '../src/core/workspace/open.ts';

test('first save after renaming an open document does not overwrite an external edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'chort-audit-rename-'));
  const events = createEvents(), state = createWorkspaceState(root); await state.load();
  let open!: ReturnType<typeof createOpenDocuments>;
  const files = createFiles({ root, events, state, flush: file => open.flush(file), exclusive: (file, fn) => open.exclusive(file, fn), rekey: (from, to) => open.move(from, to) });
  open = createOpenDocuments({ files, events, state });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const file = (await files.create('Before')).file;
    await open.get(file);
    const moved = (await files.rename(file, 'After')).file;
    const docPath = join(root, moved, 'doc.json');
    const external = JSON.parse(await readFile(docPath, 'utf8'));
    external.brief = 'Edited outside';
    await writeFile(docPath, JSON.stringify(external));
    const entry = await open.get(moved);
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'addPage', args: { name: 'Second' } });
    const flushed = await open.flush(moved).then(() => null, (error: Error) => error);
    if (flushed) expect(flushed.message).toBe('External edit conflicts with an unsaved commit');
    expect(JSON.parse(await readFile(docPath, 'utf8')).brief).toBe('Edited outside');
  } finally { await open.close().catch(() => {}); vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }); }
});
