import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { readManifest } from '../src/core/code/manifest.ts';

const template = join(process.cwd(), 'templates/astro');
const astroPackages = ['@astrojs/vite-plugin-astro', '@astrojs/compiler-rs', '@astrojs/runtime'];

it('ships an empty Astro project with the preview packages locked at the project root', async () => {
  expect(await readManifest(join(template, 'chort.json'))).toEqual({ version: 1, boards: [] });
  expect((await readdir(template)).sort()).toEqual(['.gitignore', 'chort.json', 'package-lock.json', 'package.json', 'tsconfig.json']);
  const { packages } = JSON.parse(await readFile(join(template, 'package-lock.json'), 'utf8'));
  expect(packages['node_modules/astro'].version).toBe('7.4.12');
  expect(packages['node_modules/vite'].version).toMatch(/^8\./);
  for (const name of astroPackages) expect(packages['node_modules/' + name]).toBeDefined();
});

it.runIf(process.env.CHORT_ASTRO_SMOKE === '1')('checks, lints and builds a typed static page without client JS', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-')));
  const npm = (...args: string[]) => promisify(execFile)('npm', args, {
    cwd: root, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
  });
  try {
    await cp(template, root, { recursive: true });
    await npm('ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund');
    const project = createRequire(join(root, 'package.json'));
    for (const name of ['astro/package.json', 'vite', ...astroPackages]) {
      expect((await realpath(project.resolve(name))).startsWith(root + sep), name).toBe(true);
    }

    await mkdir(join(root, 'src/pages'), { recursive: true });
    await writeFile(join(root, 'src/site.css'), 'h1 { color: rebeccapurple }');
    await writeFile(join(root, 'src/copy.ts'), 'export const title: string = "Welcome";');
    const page = join(root, 'src/pages/index.astro');
    const source = `---
import '../site.css';
import { title } from '../copy.ts';
const heading: string = title.toUpperCase();
---
<html lang="en"><head><title>{title}</title></head><body><h1>{heading}</h1></body></html>`;
    await writeFile(page, source.replace('title.toUpperCase()', 'null'));
    await expect(npm('run', 'check')).rejects.toMatchObject({ stdout: expect.stringContaining('ts(2322)') });
    await writeFile(page, source.replace('const heading', 'debugger; const heading'));
    await expect(npm('run', 'lint')).rejects.toMatchObject({ code: 1 });
    await writeFile(page, source);
    const island = join(root,'src/List.tsx');
    await writeFile(island, 'export const List = () => [1,2].map(n => <li>{n}</li>);');
    await expect(npm('run', 'lint')).rejects.toMatchObject({stdout:expect.stringMatching(/jsx-key/)});
    await rm(island);
    for (const script of ['format', 'format:check', 'lint', 'build']) await npm('run', script);
    const dist = join(root, 'dist');
    const html = await readFile(join(dist, 'index.html'), 'utf8');
    expect(html).toContain('<h1>WELCOME</h1>');
    expect(html).toMatch(/<style>h1\{color:/);
    expect(html).not.toMatch(/<script\b/i);
    expect(await readdir(dist, { recursive: true })).not.toContainEqual(expect.stringMatching(/\.m?js$/));
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);
