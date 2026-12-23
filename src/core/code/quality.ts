import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { localFile } from './manifest.ts';

const run = promisify(execFile);

async function verify(root: string, tool: string, ...args: string[]) {
  try {
    const script = await localFile(root, 'node_modules/' + tool);
    await run(process.execPath, [script, ...args], {
      cwd: root, timeout: 90_000, maxBuffer: 1024 * 1024,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ASTRO_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
    });
    return { ok: true };
  } catch (e) {
    const err = e as Error & { stdout?: string; stderr?: string };
    return { ok: false, diagnostics: ((err.stdout ?? '') + (err.stderr ?? '') || err.message).replaceAll(root + '/', '').slice(-4000) };
  }
}

export const checkFormat = (root: string, astro: boolean) =>
  verify(root, 'oxfmt/bin/oxfmt', '--check', ...(astro ? ['src'] : ['**/*.{ts,tsx,css}', '!.chort-port/**']));

// Only for trusted standalone projects. Never run an arbitrary package script or replace the user's dist.
export async function buildStarter(root: string, astro: boolean, template: string) {
  const format = await checkFormat(root, astro);
  if (!format.ok) return { format };
  const output = await mkdtemp(join(tmpdir(), 'chort-build-'));
  try {
    if (astro) return { format, build: await verify(root, 'astro/bin/astro.mjs', 'build', '--outDir', output) };
    const config = await localFile(root, 'vite.config.ts');
    if (!(await readFile(config)).equals(await readFile(join(template, 'vite.config.ts')))) {
      throw Error('Custom Vite config. Run the production build in your checkout.');
    }
    return { format, build: await verify(root, 'vite/bin/vite.js', 'build', '--config', config, '--outDir', output) };
  } finally {
    await rm(output, { recursive: true, force: true });
  }
}
