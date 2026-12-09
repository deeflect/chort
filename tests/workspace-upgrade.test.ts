import { expect, it, vi } from 'vitest';
import { lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDocumentFile } from '../src/core/doc/file.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createApplication } from '../src/core/main.ts';
import { upgradeWorkspaceMetadata } from '../src/core/workspace/metadata.ts';

it('converts nested and archived designs, preserves legacy data, and resumes safely after a restart', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-upgrade-'));
  const external = await mkdtemp(join(tmpdir(), 'chort-upgrade-outside-'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let app: Awaited<ReturnType<typeof createApplication>> | undefined;
  const at = (path: string) => join(workspace, path);
  const doc = emptyDoc();
  doc.pages.p1 = { id: 'p1', name: 'Saved page', order: 'a', background: '#fff' };
  doc.nextId = 2;
  async function bundle(file: string, root = workspace) {
    const path = join(root, file);
    await mkdir(path, { recursive: true });
    await createDocumentFile(join(path, 'doc.json')).save(doc);
  }
  async function boot() {
    const probe = createServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const address = probe.address();
    if (!address || typeof address === 'string') throw Error('Test port unavailable');
    await new Promise<void>(resolve => probe.close(() => resolve()));
    return createApplication({ workspace, port: address.port, dev: false });
  }
  try {
    for (const file of ['Current.chort', 'Home.aiui', 'Folder/Deep.aiui', 'Folder/node_modules/Local.aiui', 'archive/preview.chort/Old.aiui', 'Blocked.aiui', 'Both.aiui', 'Both.chort', 'Interrupted.chort', 'node_modules/Dependency.aiui']) {
      await bundle(file);
    }
    await writeFile(at('node_modules/.package-lock.json'), '{}');
    await mkdir(at('Blocked.chort')); // not a document, but must not be overwritten
    await bundle('External.aiui', external);
    await symlink(external, at('Linked'), 'dir');
    await symlink(join(external, 'External.aiui'), at('Linked.aiui'), 'dir');
    const asset = `assets/${'a'.repeat(64)}.png`;
    for (const dir of ['Home.aiui/assets', 'Home.aiui/.cache', 'Home.aiui/.history', '.aiui/fonts']) await mkdir(at(dir), { recursive: true });
    await writeFile(at(`Home.aiui/${asset}`), 'saved art');
    await writeFile(at('Home.aiui/.cache/thumb.webp'), 'saved thumbnail');
    await writeFile(at('Home.aiui/.history/preserved'), 'saved history');
    await writeFile(at('.aiui/fonts/test.woff2'), 'saved font');
    const when = '2026-11-01T00:00:00.000Z';
    const caseInsensitive = await lstat(at('home.aiui')).then(() => true, () => false);
    const previousHome = caseInsensitive ? 'home.aiui' : 'Home.aiui';
    const interrupted = await lstat(at('Interrupted.chort'), { bigint: true });
    await writeFile(at('.aiui/state.json'), JSON.stringify({
      opened: { [previousHome]: when, 'Interrupted.aiui': when, 'Linked/External.aiui': when, 'Both.aiui': when },
      agents: { codex: { firstSeen: when, lastSeen: when } },
      legacyFiles: { 'Interrupted.aiui': `${interrupted.dev}:${interrupted.ino}` },
    }));

    app = await boot();
    expect(await app.files.list()).toEqual([
      expect.objectContaining({ file: 'Blocked.aiui' }),
      expect.objectContaining({ file: 'Both.aiui', openedAt: when }),
      expect.objectContaining({ file: 'Both.chort' }),
      expect.objectContaining({ file: 'Current.chort' }),
      expect.objectContaining({ file: 'Folder/Deep.chort', legacyFile: 'Folder/Deep.aiui', parent: 'Folder' }),
      expect.objectContaining({ file: 'Folder/node_modules/Local.chort', parent: 'Folder/node_modules' }),
      expect.objectContaining({ file: 'Home.chort', legacyFile: 'Home.aiui', openedAt: when, thumb: '/api/thumb?file=Home.chort' }),
      expect.objectContaining({ file: 'Interrupted.chort', legacyFile: 'Interrupted.aiui', openedAt: when }),
      expect.objectContaining({ file: 'archive/preview.chort/Old.chort', legacyFile: 'archive/preview.chort/Old.aiui', archived: true }),
    ]);
    expect(warn).toHaveBeenCalledWith('chort left Blocked.aiui in place:', 'Blocked.chort already exists');
    expect(await lstat(at('Blocked.chort'))).toBeDefined();
    for (const old of ['Home.aiui', 'Folder/Deep.aiui', 'archive/preview.chort/Old.aiui', '.aiui']) await expect(lstat(at(old))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await lstat(at('Linked.aiui'))).isSymbolicLink()).toBe(true);
    expect((await lstat(join(external, 'External.aiui'))).isDirectory()).toBe(true);
    expect((await lstat(at('node_modules/Dependency.aiui'))).isDirectory()).toBe(true);
    expect(app.state.get().agents.codex.firstSeen).toBe(when);
    expect(await readFile(at('Home.chort/.history/preserved'), 'utf8')).toBe('saved history');

    const get = async (path: string) => (await fetch(`http://127.0.0.1:${app!.port}${path}`)).text();
    expect(await get(`/files/Home.aiui/${asset}`)).toBe('saved art');
    expect(await get('/api/thumb?file=Home.aiui')).toBe('saved thumbnail');
    expect(await get('/fonts/test.woff2')).toBe('saved font');
    const open = async (args: Record<string, string>) => (await app!.registry.call('open_file', args)).text.split('\n', 1)[0];
    expect(await open({ fileId: 'Home.aiui' })).toBe('Home.chort');
    expect(await open({ fileId: previousHome })).toBe('Home.chort');
    expect(await open({ name: 'Home' })).toBe('Home.chort');
    expect(await open({ name: 'Blocked' })).toBe('Blocked.aiui');
    expect(await open({ fileId: 'Both.aiui' })).toBe('Both.aiui');
    await expect(app.files.rename('Blocked.aiui', 'Blocked')).rejects.toThrow('File already exists');
    await expect(app.files.moveResources(['Blocked.aiui'], null, 'Blocked')).rejects.toThrow('Resource already exists');
    expect((await app.files.duplicate('Blocked.aiui')).file).toBe('Blocked copy.chort');
    expect((await app.files.rename('Current.chort', 'current')).file).toBe('current.chort');
    expect((await app.files.moveResources(['current.chort'], null, 'Current')).moved).toEqual(['Current.chort']);
    await app.files.rename('Home.chort', 'Renamed');
    expect((await app.files.create('Home')).file).toBe('Home.chort');
    await expect(open({ fileId: 'Home.aiui' })).rejects.toThrow('Unknown file: Home.aiui');

    await app.close();
    app = undefined;
    app = await boot();
    expect(await open({ fileId: 'Folder/Deep.aiui' })).toBe('Folder/Deep.chort');
    await expect(open({ fileId: 'Home.aiui' })).rejects.toThrow('Unknown file: Home.aiui');
    expect(await get(`/files/Home.aiui/${asset}`)).toBe('Not found');
    expect(await readFile(at('Renamed.chort/.history/preserved'), 'utf8')).toBe('saved history');
  } finally {
    try { await app?.close(); }
    finally {
      warn.mockRestore();
      await rm(workspace, { recursive: true, force: true });
      await rm(external, { recursive: true, force: true });
    }
  }
}, 30_000);

it('keeps unrelated and unsafe metadata paths in place across starts', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-upgrade-metadata-'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const paths = (name: string) => join(workspace, name);
  try {
    await mkdir(paths('.aiui'));
    await writeFile(paths('.aiui/keep.txt'), 'keep legacy path');
    await writeFile(paths('.chort'), 'keep occupied path');
    const metadata = paths('.chort-state');
    expect(await upgradeWorkspaceMetadata(workspace)).toBe(metadata);
    expect(await readFile(paths('.aiui/keep.txt'), 'utf8')).toBe('keep legacy path');
    expect(await readFile(paths('.chort'), 'utf8')).toBe('keep occupied path');
    await symlink(paths('.chort'), paths('.aiui/state.json'));
    expect(await upgradeWorkspaceMetadata(workspace)).toBe(metadata);
    expect((await lstat(paths('.aiui/state.json'))).isSymbolicLink()).toBe(true);
  } finally {
    warn.mockRestore();
    await rm(workspace, { recursive: true, force: true });
  }
});

it('sets an empty or torn state.json aside and starts from the empty state', async () => {
  const { createWorkspaceState } = await import('../src/core/workspace/state.ts');
  const { readdir } = await import('node:fs/promises');
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    for (const raw of ['', '{', 'null']) {
      const dir = await mkdtemp(join(tmpdir(), 'chort-state-torn-'));
      try {
        await writeFile(join(dir, 'state.json'), raw);
        const state = createWorkspaceState(dir, dir);
        expect(await state.load()).toEqual({ opened: {}, agents: {} });
        expect(state.get().codeTrust).toBeUndefined();
        expect((await readdir(dir)).filter(name => name.startsWith('state.json.corrupt-'))).toHaveLength(1);
        await state.update(next => { next.opened.a = 'now'; });
        expect(JSON.parse(await readFile(join(dir, 'state.json'), 'utf8')).opened).toEqual({ a: 'now' });
        expect((await readdir(dir)).filter(name => name.endsWith('.tmp'))).toEqual([]);
      } finally { await rm(dir, { recursive: true, force: true }); }
    }
  } finally { warn.mockRestore(); }
});
