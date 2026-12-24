import { cp, mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { projectRevision } from '../src/core/code/check.ts';
import { identity } from '../src/core/code/manifest.ts';
import { createRuntimes } from '../src/core/code/runtime.ts';

it('serves approved local packages, reports their edits and refuses everything else outside the app', async () => {
  // Inside this repo, so the project folder can lend its Vite.
  const dir = await realpath(await mkdtemp(join(process.cwd(), '.packages-preview-')));
  const app = join(dir, 'app'), core = join(dir, 'core'), other = join(dir, 'other'), project = join(dir, 'App.chort-code');
  const runtime = createRuntimes(['http://127.0.0.1:4117']);
  try {
    for (const path of [join(app, 'node_modules'), core, other, project]) await mkdir(path, { recursive: true });
    await writeFile(join(app, 'package.json'), '{"type":"module"}');
    for (const [name, root] of [['core', core], ['other', other]]) {
      await writeFile(join(root, 'package.json'), JSON.stringify({ name, type: 'module', exports: './index.ts' }));
      await writeFile(join(root, 'index.ts'), 'export const size: number = 1;\n');
      await symlink(root, join(app, 'node_modules', name));
    }
    await writeFile(join(app, 'good.ts'), "export { size } from 'core';\n");
    await writeFile(join(app, 'bad.ts'), "export { size } from 'other';\n");
    await writeFile(join(project, 'chort.json'), '{"version":1,"linkedRoot":"repo","boards":[]}');
    // The bundle lends its tools: this checkout has no Vite of its own.
    await mkdir(join(project, 'node_modules'));
    await cp(join(process.cwd(), 'node_modules/vite'), join(project, 'node_modules/vite'), { recursive: true });
    const packages = [{ root: core, identity: await identity(core) }];
    const start = async (list?: typeof packages) => (await runtime.start(app, project, await identity(app), await identity(project), false, list)).origin;
    const status = (url: string) => fetch(url).then(async res => { await res.text(); return res.status; });

    const closed = await start();
    expect(await status(`${closed}/@fs${core}/index.ts`)).toBe(403);
    // A changed approval replaces the running preview.
    const origin = await start(packages);
    expect(origin).not.toBe(closed);
    expect(await status(origin + '/good.ts')).toBe(200);
    expect(await status(`${origin}/@fs${core}/index.ts`)).toBe(200);
    expect(await status(`${origin}/@fs${other}/index.ts`)).toBe(403);

    const rev = await projectRevision(app, packages), before = runtime.status(app).revision ?? 0;
    await writeFile(join(core, 'index.ts'), 'export const size: number = 22;\n');
    await vi.waitFor(() => expect(runtime.status(app).revision).toBeGreaterThan(before), { timeout: 5000 });
    expect(runtime.status(app).changes?.at(-1)?.path).toBe('../core/index.ts');
    expect(await projectRevision(app, packages)).not.toBe(rev);

    // A file no page has loaded yet counts too.
    const loaded = runtime.status(app).revision ?? 0;
    await writeFile(join(core, 'added.ts'), 'export {};\n');
    await vi.waitFor(() => expect(runtime.status(app).revision).toBeGreaterThan(loaded), { timeout: 5000 });
    expect(runtime.status(app).changes?.at(-1)?.path).toBe('../core/added.ts');

    // The approval names a folder, not a path: another folder in its place is refused.
    await rename(core, core + '-old'); await mkdir(core); await writeFile(join(core, 'index.ts'), 'export const size = 3;\n');
    expect(await status(`${origin}/@fs${core}/index.ts`)).toBe(403);

    // Two callers with different approvals never share one preview.
    const now = [{ root: core, identity: await identity(core) }], extra = [...now, { root: other, identity: await identity(other) }];
    const origins = (await Promise.allSettled([start(now), start(extra)])).flatMap(r => r.status === 'fulfilled' ? [r.value] : []);
    expect(origins.length).toBeGreaterThan(0);
    expect(new Set(origins).size).toBe(origins.length);
    expect(await status(`${await start(extra)}/@fs${other}/index.ts`)).toBe(200);
  } finally { await runtime.close(); await rm(dir, { recursive: true, force: true }); }
}, 60_000);
