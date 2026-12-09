import { lstat, readFile, realpath, stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { manifestSchema, sourcePath, type Manifest } from '../../shared/code.ts';
export { id, originSchema, sourcePath, viewport, stepsSchema, type Manifest, type Board, type Origin, type PromoteMode, type PromoteResult, type SystemElement, type SystemComponent, type SystemUsage, type Steps } from '../../shared/code.ts';

export async function readManifest(path: string): Promise<Manifest> {
  if (!(await lstat(path)).isFile() || (await stat(path)).size > 1024 * 1024) throw Error('Invalid chort.json');
  return manifestSchema.parse(JSON.parse(await readFile(path, 'utf8')));
}

export async function localFile(root: string, file: string) {
  sourcePath.parse(file);
  const target = resolve(root, file);
  const actual = await realpath(target);
  if (!actual.startsWith(root + sep) || !(await stat(actual)).isFile()) throw Error('File outside project');
  return actual;
}

export async function identity(dir: string) {
  const entry = await lstat(dir, { bigint: true });
  if (!entry.isDirectory()) throw Error('Expected a project directory');
  // Truncate birthtime to whole seconds: macOS FileProvider / iCloud in ~/Documents can jitter birthtimeNs by tens of ns.
  return [entry.dev, entry.ino, entry.birthtimeNs / 1_000_000_000n].join(':');
}

