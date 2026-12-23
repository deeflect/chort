import { format } from 'oxfmt';
import type { SharedFile } from './astro-source.ts';
import { digest } from './source.ts';

// The Astro starter runs `oxfmt --check` with no config, so generated files get the same pinned oxfmt defaults.
// The API reads no config file and runs no project code, so it is safe on linked repos too.
export async function formatSource(path: string, source: string) {
  const { code, errors } = await format(path, source, {});
  if (errors.length) throw Error(`Could not format generated ${path}: ${errors[0].message}`);
  return code;
}

// raw keeps the unformatted hash, so a shared record written before formatting still recognises its own file.
export async function formatAstro<T extends { page: string; files: [string, string][]; shared: SharedFile[] }>(result: T) {
  return {
    ...result,
    page: await formatSource('page.astro', result.page),
    files: await Promise.all(result.files.map(async ([path, code]): Promise<[string, string]> => [path, await formatSource(path, code)])),
    shared: await Promise.all(result.shared.map(async file => ({ ...file, source: await formatSource(file.path, file.source), raw: digest(file.source) }))),
  };
}
