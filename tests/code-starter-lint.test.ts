import { execFile } from 'node:child_process';
import { constants, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApplication } from '../src/core/main.ts';
import { projectChecks, STARTER_OXLINT } from '../src/core/code/check.ts';
import { createCode } from '../src/core/code/service.ts';
import { classifyErrorKind } from '../src/shared/telemetry.ts';

const template = join(process.cwd(), 'templates/code');
const fakeRuntime = { start: async () => ({ origin: 'http://127.0.0.1:49999', bundle: 'b' }), status: () => ({ running: true, revision: 1 }), stop: async () => {}, forget: async () => {}, close: async () => {} } as never;
const cleanReview = async () => ({ errors: [], findings: [], bytes: undefined, thumbnail: undefined, boardThumbnail: undefined });
type Report = { ok: boolean; diagnostics: string; validation: string; lint: { rule: string }[] };

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-starter-lint-')));
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  app = await createApplication({ workspace: root, dev: false, port });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
const service = () => createCode({ files: app.files, state: app.state, template, parents: [], runtime: fakeRuntime, reviewBoard: cleanReview });
const created = async () => {
  const { file } = await app.api('code/create', { name: 'Starter' }).then(r => r.body as { file: string });
  await app.api('code/trust', { file });
  return { file, dir: join(root, file) };
};
// Stands in for oxlint: records its arguments and fails on `debugger`, as the real rule does.
const FAKE = `const fs = require('node:fs');
fs.appendFileSync('oxlint-calls', JSON.stringify(process.argv.slice(2)) + '\\n');
const bad = fs.readdirSync('boards').filter(f => fs.readFileSync('boards/' + f, 'utf8').includes('debugger'));
if (bad.length) { console.log(bad.map(f => 'boards/' + f + ': warning eslint(no-debugger)').join('\\n')); process.exit(1); }`;
async function fakeOxlint(dir: string, source = FAKE) {
  await mkdir(join(dir, 'node_modules/oxlint/bin'), { recursive: true });
  await writeFile(join(dir, 'node_modules/oxlint/bin/oxlint'), source);
}
// Without installed React types the real tsc fails, so the fast tests stub it as passing.
async function fakeTsc(dir: string) {
  await mkdir(join(dir, 'node_modules/typescript/bin'), { recursive: true });
  await writeFile(join(dir, 'node_modules/typescript/bin/tsc'), '');
}
const calls = (dir: string) => readFile(join(dir, 'oxlint-calls'), 'utf8').then(s => s.trim().split('\n').map(line => JSON.parse(line)), () => []);

it('ships lint, check and format scripts with oxlint and oxfmt locked at the same versions as the Astro starter', async () => {
  const pkg = JSON.parse(await readFile(join(template, 'package.json'), 'utf8'));
  expect(pkg.scripts.lint).toBe(['oxlint', ...STARTER_OXLINT].join(' '));
  expect(pkg.scripts).toMatchObject({ check: 'tsc --noEmit', 'format:check': expect.stringMatching(/^oxfmt --check /), format: expect.stringMatching(/^oxfmt --write /) });
  const locked = async (dir: string) => JSON.parse(await readFile(join(dir, 'package-lock.json'), 'utf8')).packages;
  const [react, astro] = await Promise.all([locked(template), locked(join(process.cwd(), 'templates/astro'))]);
  for (const name of ['oxlint', 'oxfmt']) {
    expect(react[''].devDependencies[name]).toBe(JSON.parse(await readFile(join(process.cwd(), 'templates/astro/package.json'), 'utf8')).devDependencies[name]);
    expect(react['node_modules/' + name].version).toBe(astro['node_modules/' + name].version);
  }
});

it('runs oxlint beside tsc for a new starter, blocks on its findings and on a missing or broken tool, and caches only real results', async () => {
  const { file, dir } = await created();
  await fakeTsc(dir);
  const code = service();
  try {
    const missing = await code.call('check', { file }) as Report;
    expect(missing).toMatchObject({ ok: false, validation: 'tsc + oxlint', diagnostics: expect.stringContaining('Missing node_modules/oxlint/bin/oxlint') });
    // Same revision once the tool is installed: the missing result was not kept.
    await fakeOxlint(dir);
    expect(await code.call('check', { file })).toMatchObject({ ok: true, diagnostics: '', validation: 'tsc + oxlint' });
    expect(await calls(dir)).toEqual([STARTER_OXLINT]);
    await code.call('check', { file });
    expect(await calls(dir)).toHaveLength(1);

    const board = join(dir, 'boards/welcome.board.tsx'), clean = await readFile(board, 'utf8');
    await writeFile(board, clean.replace('const [saved', 'debugger;\n  const [saved'));
    expect(await code.call('check', { file })).toMatchObject({ ok: false, diagnostics: expect.stringContaining('no-debugger') });
    await writeFile(board, clean);
    expect(await code.call('check', { file })).toMatchObject({ ok: true, diagnostics: '' });

    await fakeOxlint(dir, 'process.exit(1)');
    await writeFile(board, clean + '\n');
    expect((await code.call('check', { file }) as Report).ok).toBe(false);
  } finally { await code.close(); }
});

it('keeps tsc alone, with an honest label, for a starter made before oxlint and for a linked repo that has its own', async () => {
  const old = await created();
  const pkg = JSON.parse(await readFile(join(old.dir, 'package.json'), 'utf8'));
  delete pkg.devDependencies.oxlint;
  await writeFile(join(old.dir, 'package.json'), JSON.stringify(pkg));
  await fakeOxlint(old.dir);
  await fakeTsc(old.dir);

  const repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  await writeFile(join(repo, 'package.json'), JSON.stringify({ devDependencies: { oxlint: '1.98.0' } }));
  await writeFile(join(repo, 'src/home.tsx'), 'export function Home() { return <main>Home</main>; }\n');
  await fakeOxlint(repo);
  await fakeTsc(repo);
  const linked = await created();
  await writeFile(join(linked.dir, 'chort.json'), JSON.stringify({ version: 1, linkedRoot: 'repo', boards: [{ id: 'home', name: 'Home', module: 'src/home.tsx', export: 'Home', viewports: [{ width: 1280, height: 800 }] }] }));
  await app.api('code/link', { file: linked.file, root: repo });

  const code = service();
  try {
    expect(await code.call('check', { file: old.file })).toMatchObject({ ok: true, validation: 'tsc only. This project predates the oxlint starter' });
    expect(await code.call('check', { file: linked.file })).toMatchObject({ ok: true, validation: 'tsc only. Chort does not run the repo’s own linter' });
    expect(await calls(old.dir)).toEqual([]);
    expect(await calls(repo)).toEqual([]);
  } finally { await code.close(); }
});

it('direct project checks share one oxlint run per revision and rerun after a failed lookup', async () => {
  const dir = join(root, 'p');
  await mkdir(join(dir, 'boards'), { recursive: true });
  await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { noEmit: true, strict: true }, include: ['**/*.ts'] }));
  await writeFile(join(dir, 'boards/a.ts'), 'export const a: number = 1;\n');
  const check = projectChecks();
  expect((await check(dir, 'r', false, true)).diagnostics).toContain('Missing node_modules/oxlint/bin/oxlint');
  await fakeOxlint(dir);
  await Promise.all([check(dir, 'r', false, true), check(dir, 'r', false, true)]);
  expect(await calls(dir)).toHaveLength(1);
  await check(dir, 'r', false, false);
  expect(await calls(dir)).toHaveLength(1);
});

it('drops the missing starter welcome board on code/link and reports missing board modules cleanly on check', async () => {
  const repo = join(root, 'minimal-react');
  await mkdir(join(repo, 'src'), { recursive: true });
  await writeFile(join(repo, 'package.json'), JSON.stringify({ name: 'minimal-react', private: true }));
  await writeFile(join(repo, 'src/App.tsx'), 'export function App() { return <main>Hi</main>; }\n');
  await fakeTsc(repo);

  const { file, dir } = await created();
  await app.api('code/link', { file, root: repo });
  const manifest = JSON.parse(await readFile(join(dir, 'chort.json'), 'utf8')) as { linkedRoot: string; boards: unknown[] };
  expect(manifest.linkedRoot).toBe('repo');
  expect(manifest.boards).toEqual([]);

  const code = service();
  try {
    const clean = await code.call('check', { file }) as Report & { boards: { boardId: string; errors: string[] }[] };
    expect(clean.ok).toBe(true);
    expect(clean.boards).toEqual([]);

    // If a manifest explicitly lists a board file that does not exist, check reports a clean message instead of raw realpath ENOENT.
    await writeFile(join(dir, 'chort.json'), JSON.stringify({
      version: 1,
      linkedRoot: 'repo',
      boards: [{ id: 'ghost', name: 'Ghost', module: 'boards/ghost.board.tsx', export: 'Ghost', viewports: [{ width: 960, height: 640 }] }],
    }));
    const missing = await code.call('check', { file }) as Report & { boards: { boardId: string; errors: string[] }[] };
    expect(missing.ok).toBe(false);
    expect(missing.boards).toEqual([expect.objectContaining({
      boardId: 'ghost',
      errors: ['Missing board module "boards/ghost.board.tsx". Add the file or update chort.json.'],
    })]);
  } finally { await code.close(); }
});

it('tells CLI code/link callers to run chort code trust for React while preserving Astro and MCP trust boundaries', async () => {
  const repo = join(root, 'untrusted-repo');
  await mkdir(repo, { recursive: true });
  const { file } = await app.api('code/create', { name: 'Kite Linked' }).then(r => r.body as { file: string });

  let linkError: unknown;
  try { await app.api('code/link', { file, root: repo }); } catch (e) { linkError = e; }
  expect(linkError).toBeInstanceOf(Error);
  expect((linkError as Error).message).toBe(`Trust this Code project first. Run \`chort code trust ${JSON.stringify(file)}\` (or click Trust in the Chort window), then retry.`);
  expect(classifyErrorKind(linkError)).toBe('TrustError');

  // Non-link actions reachable from MCP keep the UI Trust prompt.
  await expect(app.api('code/check', { file })).rejects.toThrow('Ask the user to click Trust in the Chort window, then retry.');

  // Native Astro projects (with .astro boards) still require UI Astro approval even for code/link.
  const astro = await app.files.createCode('Astro Untrusted', join(process.cwd(), 'templates/astro'));
  await writeFile(join(root, astro.file, 'chort.json'), JSON.stringify({
    version: 1,
    boards: [{ id: 'home', name: 'Home', module: 'src/pages/index.astro', export: 'default', viewports: [{ width: 1280, height: 800 }] }],
  }));
  await expect(app.api('code/link', { file: astro.file, root: repo })).rejects.toThrow('Trust this Code project first. Open it in Chort and approve Astro execution.');
});

// CHORT_CODE_LINT_SMOKE=1 installs the starter's locked packages once (npm cache) and runs the real tools.
it.runIf(process.env.CHORT_CODE_LINT_SMOKE === '1')('lints, checks and formats a real starter and an actual Draft handoff, failing on planted faults and passing once fixed', async () => {
  const tools = join(root, 'tools');
  await cp(template, tools, { recursive: true });
  const npm = (cwd: string, ...args: string[]) => promisify(execFile)('npm', args, { cwd });
  await npm(tools, 'ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund');
  const install = (dir: string) => cp(join(tools, 'node_modules'), join(dir, 'node_modules'), { recursive: true, mode: constants.COPYFILE_FICLONE });

  const starter = await created();
  await install(starter.dir);
  for (const script of ['lint', 'check', 'format:check']) await npm(starter.dir, 'run', script);
  const code = service();
  try {
    expect(await code.call('check', { file: starter.file })).toMatchObject({ ok: true, diagnostics: '', validation: 'tsc + oxlint' });
    const board = join(starter.dir, 'boards/welcome.board.tsx'), clean = await readFile(board, 'utf8');
    const faults: [string, string, RegExp][] = [
      ['type', clean.replace('useState(false)', 'useState<number>(false)'), /TS2345/],
      ['syntax', clean.replace('return (', 'return ((('), /TS1005|Expected/],
      ['lint only', clean.replace('const [saved', 'debugger;\n  const [saved'), /no-debugger/],
      ['react lint', clean.replace('<h1 className="text-3xl">{fixture.title}</h1>', '{[1, 2].map(n => <h1>{n}</h1>)}'), /jsx-key/],
    ];
    for (const [name, source, expected] of faults) {
      await writeFile(board, source);
      const report = await code.call('check', { file: starter.file }) as Report;
      expect(report.ok, name).toBe(false);
      expect(report.diagnostics, name).toMatch(expected);
      await expect(npm(starter.dir, 'run', name.includes('lint') ? 'lint' : 'check'), name).rejects.toThrow();
    }
    await writeFile(board, clean);
    expect(await code.call('check', { file: starter.file })).toMatchObject({ ok: true, diagnostics: '' });

    // An actual Draft handoff into a new starter.
    const canvas = (await app.files.create('Settings')).file;
    const entry = await app.open.get(canvas);
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', { name: 'batch', args: { operations: [
      { name: 'setTokens', args: { set: { '--surface': '#fafaf9' }, meta: { '--surface': { type: 'color' } } } },
      { name: 'insertNodes', args: { parent: 'p1', nodes: [{ type: 'frame', name: 'Settings', styles: [['width', '960px'], ['height', '600px'], ['background-color', 'var(--surface)']],
        children: [{ type: 'text', name: 'Title', styles: [], text: 'Settings' }, { type: 'frame', name: 'Row', styles: [['display', 'flex']], children: [{ type: 'text', name: 'Label', styles: [], text: 'Email' }] }] }] } },
    ] } });
    const picked = Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Settings')!;
    const args = { sourceFile: canvas, nodeIds: [picked.id], name: 'Settings App' };
    const plan = (await app.api('code/promote-preview', args)).body as { id: string };
    const done = (await app.api('code/promote', { ...args, expect: plan.id })).body as { file: string };
    const handoff = join(root, done.file);
    await app.api('code/trust', { file: done.file });
    await install(handoff);
    const report = await code.call('check', { file: done.file }) as Report;
    expect(report).toMatchObject({ diagnostics: '', validation: 'tsc + oxlint' });
    expect(report.lint.map(item => item.rule)).toEqual(['unported-seed']);
    for (const script of ['lint', 'check', 'format:check']) await npm(handoff, 'run', script);
  } finally { await code.close(); }
}, 180_000);
