import { lstat, mkdir, open, readFile, writeFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { LocalPackage } from '../../shared/code.ts';
import { workspaceMetadataDir } from './metadata.ts';

export type WorkspaceState = { opened: Record<string, string>; agents: Record<string, { firstSeen: string; lastSeen: string }>; codeTrust?: Record<string, { identity: string; astro?: true; project?: true; link?: { astro?: true; project?: true; alias: string; root: string; identity: string; packages?: LocalPackage[] } }>; legacyFiles?: Record<string, string> };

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
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state;
        if (!(error instanceof SyntaxError) && (error as Error).message !== 'Invalid workspace state') throw error;
        // A torn or hand-broken file keeps the empty default, so code trust fails closed; the bad copy stays for inspection.
        state = { opened: Object.create(null), agents: Object.create(null) };
        const aside = `${path}.corrupt-${Date.now()}`;
        await rename(path, aside).catch(() => {});
        console.warn(`chort reset unreadable workspace state ${path} (moved to ${aside}):`, (error as Error).message);
      }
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
        try {
          const handle = await open(temp, 'wx');
          try { await handle.writeFile(JSON.stringify(next, null, 2) + '\n'); await handle.sync(); }
          finally { await handle.close(); }
          await rename(temp, path);
        } catch (error) { await unlink(temp).catch(() => {}); throw error; }
        state = next;
      });
      return pending;
    },
    flush: () => pending,
  };
}
