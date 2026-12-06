import { lstat, mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { workspaceMetadataDir } from './metadata.ts';

export type WorkspaceState = { opened: Record<string, string>; agents: Record<string, { firstSeen: string; lastSeen: string }>; codeTrust?: Record<string, { identity: string; link?: { alias: string; root: string; identity: string } }>; legacyFiles?: Record<string, string> };

export function createWorkspaceState(root: string, dir = workspaceMetadataDir(root)) {
  const path = join(dir, 'state.json');
  let state: WorkspaceState = { opened: Object.create(null), agents: Object.create(null) };
  let pending = Promise.resolve();
  async function safePath() {
    await mkdir(dir, { recursive: true });
    if ((await lstat(dir)).isSymbolicLink()) throw Error('Workspace state directory is a symlink');
    try { if ((await lstat(path)).isSymbolicLink()) throw Error('Workspace state file is a symlink'); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  return {
    async load() {
      await safePath();
      try {
        const raw = JSON.parse(await readFile(path, 'utf8')) as WorkspaceState;
        if (!raw || typeof raw !== 'object' || !raw.opened || !raw.agents) throw Error('Invalid workspace state');
        state = raw;
      } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      return state;
    },
    get: () => state,
    update(fn: (state: WorkspaceState) => void) {
      pending = pending.catch(() => {}).then(async () => {
        const next = structuredClone(state);
        fn(next);
        await safePath();
        try { await writeFile(join(dir, '.gitignore'), '*\n', { flag: 'wx' }); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
        const temp = join(dir, `state-${crypto.randomUUID()}.tmp`);
        await writeFile(temp, JSON.stringify(next, null, 2) + '\n');
        await rename(temp, path);
        state = next;
      });
      return pending;
    },
    flush: () => pending,
  };
}
