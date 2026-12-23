import { readdir, readFile } from 'node:fs/promises';
import { join, posix } from 'node:path';
import type { Manifest } from '../../shared/code.ts';
import type { SharedFile } from './astro-source.ts';
import { digest } from './source.ts';

type Record = NonNullable<Manifest['shared']>[number];
export type SharedChange = { file: SharedFile; change: 'create' | 'modify'; previous?: string };
type Generate<T> = (known: Map<string, string>, reserved: Set<string>) => Promise<T & { shared: (SharedFile & { raw?: string })[] }>;

const api = (source: string) => /^interface Props \{\r?\n[\s\S]*?^\}$/m.exec(source)?.[0]?.replaceAll('\r\n', '\n');
const nameOf = (path: string) => posix.basename(path, '.astro');

// Decides, per shared file a page needs, whether to reuse, update or fork it. Records hold the hash Chort last wrote, so a
// file whose bytes changed since has local edits and is never rewritten. An unedited file is updated in place only when its
// props stay the same and its variants only grow, so every page already importing it still type-checks; otherwise the page forks.
export async function planShared<T>(root: string, records: Record[], board: string, generate: Generate<T>) {
  const taken = new Set(records.map(record => nameOf(record.path)));
  for (const dir of ['src/components/chort', 'src/layouts']) {
    for (const item of await readdir(join(root, dir), { withFileTypes: true }).catch(() => [])) {
      if (item.name.endsWith('.astro')) taken.add(nameOf(item.name));
    }
  }
  const forked = new Map<string, Record & { edited: boolean }>();
  for (;;) {
    const known = new Map(records.filter(record => !forked.has(record.key)).map(record => [record.key, nameOf(record.path)]));
    const result = await generate(known, taken);
    const changes: SharedChange[] = [], notices: string[] = [];
    const next = new Map(records.map(record => [record.key, record]));
    let again = false;
    for (const file of result.shared) {
      const hash = digest(file.source), record = forked.has(file.key) ? undefined : records.find(item => item.key === file.key);
      const entry = (boards: string[]): Record => ({ key: file.key, path: file.path, hash, props: file.props, states: file.states, boards });
      if (!record) {
        const old = forked.get(file.key);
        if (old) {
          const others = old.boards.filter(item => item !== board);
          notices.push(old.edited ? `${old.path} has local edits, so this page uses a new ${file.path}. Merge them when ready.` :
            `${nameOf(old.path)} changed its props, so this page uses a new ${file.path}${others.length ? ` and ${others.join(', ')} keep the old one` : ''}.`);
        }
        changes.push({ file, change: 'create' });
        next.set(file.key, entry([board]));
        continue;
      }
      const boards = [...record.boards.filter(item => item !== board), board];
      const others = boards.slice(0, -1);
      const disk = await readFile(join(root, record.path), 'utf8').catch(() => undefined);
      if (disk === undefined) {
        notices.push(`Recreates missing ${record.path}.`);
        changes.push({ file, change: 'create' });
        next.set(file.key, entry(boards));
        continue;
      }
      // The file already holds this output, e.g. after the user ran the formatter on an older handoff.
      if (digest(disk) === hash) {
        next.set(file.key, entry(boards));
        continue;
      }
      const edited = digest(disk) !== record.hash;
      // A record written before formatting holds the unformatted hash; only an edited file keeps it, so others get reformatted.
      const same = hash === record.hash || (edited && file.raw === record.hash);
      if (same && (!edited || api(disk) === api(file.source))) {
        if (edited) notices.push(`Keeps your edits in ${record.path}.`);
        next.set(file.key, { ...record, boards });
        continue;
      }
      const compatible = file.props.length === record.props.length && file.props.every(prop => record.props.includes(prop)) &&
        record.states.every(state => file.states.includes(state));
      if (!edited && compatible) {
        notices.push(`Updates ${record.path}${others.length ? `, also used by ${others.join(', ')}` : ''}.`);
        changes.push({ file, change: 'modify', previous: disk });
        next.set(file.key, entry(boards));
        continue;
      }
      forked.set(file.key, { ...record, edited });
      again = true;
    }
    if (!again) return { ...result, changes, notices, records: [...next.values()] };
  }
}
