import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { astroTokens } from '../src/core/code/astro-tokens.ts';
import { planShared } from '../src/core/code/astro-shared.ts';
import { formatSource } from '../src/core/code/format.ts';
import { digest } from '../src/core/code/source.ts';
import { createApplication } from '../src/core/main.ts';
import type { PromotePlan } from '../src/shared/code.ts';
import type { Operation } from '../src/shared/ops.ts';
import type { Actor } from '../src/shared/types.ts';

let root: string;
beforeEach(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-format-'))); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const lock = async (path: string) => JSON.parse(await readFile(path, 'utf8')).packages['node_modules/oxfmt'].version;

it('formats with the exact oxfmt the Astro starter locks', async () => {
  const starter = await lock('templates/astro/package-lock.json');
  expect(JSON.parse(await readFile('package.json', 'utf8')).dependencies.oxfmt).toBe(starter);
  expect(await lock('package-lock.json')).toBe(starter);
});

it.each(['astro', 'react'])('hands off %s files that pass the starter format check', async framework => {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  const app = await createApplication({ workspace: root, dev: false, port });
  try {
    const human: Actor = { kind: 'human', id: 'local', name: 'You' };
    const canvas = (await app.files.create('Pier')).file;
    const entry = await app.open.get(canvas);
    const commit = (op: Operation) => entry.store.commit(human, 'seed', op);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    await commit({ name: 'setTokens', args: { set: { '--surface': '#ECECEC', '--ink': '#1C1917' } } });
    const [board] = (await commit({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'North Pier', styles: [['width', '720px'], ['height', '480px'],
      ['background-color', '#ECECEC'], ['color', 'var(--ink)'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '24px'], ['padding', '40px']],
    children: [{ type: 'frame', name: 'Fare', styles: [['display', 'flex'], ['gap', '16px'], ['padding', '16px'], ['border-radius', '12px'], ['background-color', 'var(--surface)']],
      children: [{ type: 'text', name: 'Route', tag: 'h1', styles: [['font-size', '32px'], ['font-weight', '700']], text: 'Ferry to Harbor Island and the long way round the North Pier' },
        { type: 'text', name: 'Price', tag: 'p', styles: [['font-size', '14px']], text: '$12' }] }] }] } })).created;
    const args = { sourceFile: canvas, nodeIds: [board], framework, name: 'Pier' };
    const plan = await app.api('code/promote-preview', args).then(r => r.body as PromotePlan);
    expect((await app.api('code/promote-preview', args).then(r => r.body as PromotePlan)).id).toBe(plan.id);
    const { file } = await app.api('code/promote', { ...args, expect: plan.id }).then(r => r.body as { file: string });
    const dir = join(root, file);
    if (framework === 'astro') {
      expect(await readFile(join(dir, 'src/styles/tokens.css'), 'utf8')).toContain('#ececec');
      expect((await astroTokens(dir, entry.store.snapshot(), false)).conflicts).toEqual([]);
      await commit({ name: 'setTokens', args: { set: { '--ink': '#AAAABB' } } });
      expect((await astroTokens(dir, entry.store.snapshot(), false)).conflicts).toEqual(['--ink']);
    }
    // The real CLI at the starter's locked version, from a folder with no config, as `npm run format:check` runs it.
    await promisify(execFile)(join(process.cwd(), 'node_modules/.bin/oxfmt'), ['--check', ...(framework === 'astro' ? ['src'] : ['**/*.{ts,tsx,css}', '!.chort-port/**'])], { cwd: dir })
      .catch(({ stdout, stderr }) => { throw Error(`${stdout}${stderr}`); });
  } finally { await app.close(); }
}, 60_000);

it('reformats unedited legacy shared files, keeps edited ones and adopts files already formatted', async () => {
  const raw = '---\ninterface Props {\n  title: string\n}\nconst { title } = Astro.props\n---\n<h1 style="color:#ECECEC">{title}</h1>\n';
  const formatted = await formatSource('Card.astro', raw);
  expect(formatted).not.toBe(raw);
  await mkdir(join(root, 'src/components/chort'), { recursive: true });
  const path = 'src/components/chort/Card.astro', write = (text: string) => writeFile(join(root, path), text);
  const record = { key: 'card', path, hash: digest(raw), props: ['title'], states: [], boards: ['one'] };
  const plan = () => planShared(root, [record], 'two', async () => ({ shared: [{ key: 'card', name: 'Card', path, source: formatted, props: ['title'], states: [], raw: digest(raw) }] }));

  await write(raw);
  const unedited = await plan();
  expect(unedited.changes).toEqual([expect.objectContaining({ change: 'modify', previous: raw })]);

  await write(formatted + '<p>mine</p>\n');
  const edited = await plan();
  expect(edited.changes).toEqual([]);
  expect(edited.notices).toEqual([`Keeps your edits in ${path}.`]);
  expect(edited.records[0].hash).toBe(record.hash);

  await write(formatted);
  const adopted = await plan();
  expect([adopted.changes, adopted.notices]).toEqual([[], []]);
  expect(adopted.records[0]).toMatchObject({ hash: digest(formatted), boards: ['one', 'two'] });
});
