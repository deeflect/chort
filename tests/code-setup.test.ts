import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import type { RepoSetup } from '../src/shared/code.ts';

let app: Awaited<ReturnType<typeof createApplication>>, root: string, repo: string;
beforeEach(async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-setup-test-')));
  root = join(dir, 'workspace'); repo = join(dir, 'checkout');
  await mkdir(root);
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  app = await createApplication({ workspace: root, dev: false, port });
});
afterEach(async () => { await app.close(); await rm(dirname(root), { recursive: true, force: true }); });

const call = async (action: string, args: Record<string, unknown>) => (await app.api('code/' + action, args)).body;
const inspect = () => call('setup-inspect', { root: repo }) as Promise<RepoSetup>;
async function put(dir: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) { await mkdir(dirname(join(dir, name)), { recursive: true }); await writeFile(join(dir, name), text); }
}
// Every path under the repo with its bytes: a setup step may add only what it listed.
async function inventory(dir = repo): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    const path = join(entry.parentPath, entry.name);
    out[path.slice(repo.length + 1)] = entry.isFile() ? await readFile(path, 'utf8') : '';
  }
  return out;
}
const APP = {
  'package.json': JSON.stringify({ name: 'shop', dependencies: { react: '^19.0.0', 'react-dom': '^19.0.0', 'react-router-dom': '^7.0.0' }, devDependencies: { vite: '^7.0.0', tailwindcss: '^3.4.0' } }),
  'package-lock.json': '{}', 'vite.config.ts': 'export default {};\n',
  'src/main.tsx': "import './index.css';\nimport './styles/app.css';\nimport App from './App';\n",
  'src/index.css': 'body { margin: 0; }\n', 'src/styles/app.css': 'main { padding: 8px; }\n',
  'src/App.tsx': "function App() {\n  return <main>Shop</main>;\n}\nexport default App;\n",
  'src/screens/Settings.tsx': "import { useNavigate } from 'react-router-dom';\ntype Props = { title: string; plan: 'free' | 'pro'; seats: number; onSave: () => void; user: User; note?: string };\nexport function Settings({ title }: Props) {\n  return <main>{title}</main>;\n}\nexport const useSettings = () => 1;\nexport const routes = [];\n",
  'src/screens/Settings.test.tsx': 'export function Hidden() { return <p />; }\n',
};
const INSTALLED = Object.fromEntries(['react', 'react-dom'].map(name => [`node_modules/${name}/package.json`, JSON.stringify({ name, version: '19.0.0' })]));

it('inspects a fresh checkout without writing and lists the screens, packages, wrapper and limits it found', async () => {
  await put(repo, APP);
  const before = await inventory();
  const setup = await inspect();
  expect(await inventory()).toEqual(before);
  expect(await app.files.list()).toEqual([]);
  expect(setup).toMatchObject({ root: repo, name: 'checkout', blockers: [], existing: [], truncated: false, deps: { ready: false, auto: true, command: 'npm ci --include=dev --ignore-scripts --no-audit --no-fund' } });
  expect(setup.limits.map(text => text.split(' ').slice(0, 4).join(' '))).toEqual(['Chort runs its own', 'This repo is not', 'Tailwind compiles in the']);
  expect(setup.candidates.map(c => `${c.module}:${c.export}`)).toEqual(['src/App.tsx:default', 'src/screens/Settings.tsx:Settings']);
  const [home, settings] = setup.candidates;
  // src/index.css is loaded by the preview itself; only the stylesheet the entry alone imports needs the wrapper.
  expect(home).toMatchObject({ name: 'App', reasons: [expect.stringContaining('src/styles/app.css is loaded only by src/main.tsx')], wrapper: { path: 'src/chort/App.board.tsx', exists: false } });
  expect(home.wrapper!.code).toContain('import "../styles/app.css";\nimport App from "../App";');
  expect(settings.reasons).toEqual([expect.stringContaining('(title, plan, seats, onSave, user)'), expect.stringContaining('src/styles/app.css'), expect.stringContaining('react-router-dom')]);
  expect(settings.wrapper!.code).toContain(`return <Settings title={"title"} plan={'free'} seats={1} onSave={() => {}} user={undefined as never} />;`);
  expect(settings.wrapper!.code).toContain('// TODO: wrap the screen in the providers it needs (react-router-dom).');

  // Packages are missing: nothing is installed or created without the caller asking for the install.
  const open = { root: repo, identity: setup.identity, plan: home.plan, module: 'src/App.tsx', export: 'default', trust: true };
  await expect(call('setup-open', open)).rejects.toThrow('Install this repo’s packages first: npm ci');
  await expect(call('setup-open', { ...open, trust: false })).rejects.toThrow();
  expect(await inventory()).toEqual(before);
  expect(await app.files.list()).toEqual([]);

  // A partial node_modules is never replaced by npm ci; the wizard names the command instead.
  await mkdir(join(repo, 'node_modules'));
  expect((await inspect()).deps).toEqual({ ready: false, auto: false, command: 'npm install' });
  await expect(call('setup-open', { ...open, install: true })).rejects.toThrow('Install this repo’s packages first: npm install');
});

it('opens the chosen export as a trusted linked project and writes only the previewed wrapper, once', async () => {
  await put(repo, { ...APP, ...INSTALLED });
  const before = await inventory(), setup = await inspect();
  expect(setup.deps.ready).toBe(true);
  const open = { root: repo, identity: setup.identity, plan: setup.candidates[1].plan, module: 'src/screens/Settings.tsx', export: 'Settings', trust: true };
  await expect(call('setup-open', { ...open, identity: 'stale' })).rejects.toThrow('changed since you confirmed');
  await expect(call('setup-open', { ...open, export: 'Missing' })).rejects.toThrow('no longer exports Missing');

  const wrapper = setup.candidates[1].wrapper!;
  // A wrapper folder that links out of the repo is refused before anything is written.
  await mkdir(join(dirname(repo), 'outside'));
  await symlink(join(dirname(repo), 'outside'), join(repo, 'src/chort'));
  await expect(call('setup-open', { ...open, wrapper: true })).rejects.toThrow('leads outside this repo');
  expect(await readdir(join(dirname(repo), 'outside'))).toEqual([]);
  await rm(join(repo, 'src/chort'));
  expect(await app.files.list()).toEqual([]);
  const opened = await call('setup-open', { ...open, wrapper: true }) as { file: string; wrote: string[]; installed: boolean };
  expect(opened).toEqual({ file: 'checkout.chort-code', wrote: ['src/chort/Settings.board.tsx'], installed: false });
  expect(await inventory()).toEqual({ ...before, 'src/chort': '', 'src/chort/Settings.board.tsx': wrapper.code });
  // The bundle keeps only what lends Vite to the repo: no starter app, and no absolute repo path in the manifest.
  expect((await readdir(join(root, opened.file))).sort()).toEqual(['.gitignore', 'chort.json', 'package-lock.json', 'package.json']);
  const manifest = await readFile(join(root, opened.file, 'chort.json'), 'utf8');
  expect(manifest).not.toContain(repo);
  expect(JSON.parse(manifest)).toMatchObject({ linkedRoot: 'repo', boards: [{ id: 'settings', name: 'Settings', module: 'src/chort/Settings.board.tsx', export: 'default' }] });
  expect(Object.values(app.state.get().codeTrust ?? {})).toMatchObject([{ link: { alias: 'repo', root: repo, identity: setup.identity } }]);
  expect(await call('open', { file: opened.file })).toMatchObject({ trusted: true });
  expect(await call('status', { file: opened.file })).toMatchObject({ running: false });

  // Checking the folder again finds the project and the wrapper, and never overwrites either.
  const again = await inspect();
  expect(again.existing).toEqual([{ file: opened.file, name: 'checkout' }]);
  expect(again.candidates.map(c => c.module)).toContain('src/chort/Settings.board.tsx');
  expect(again.candidates.find(c => c.export === 'Settings')!.wrapper!.exists).toBe(true);
  await writeFile(join(repo, wrapper.path), '// edited by hand\n' + wrapper.code);
  await expect(call('setup-open', { ...open, wrapper: true })).rejects.toThrow('already exists and was left unchanged');
  expect(await readFile(join(repo, wrapper.path), 'utf8')).toContain('// edited by hand');
  expect((await app.files.list()).map(f => f.file)).toEqual([opened.file]);
});

it('stops at folders it cannot run: no package.json, no Vite, or packages hoisted to a parent', async () => {
  await mkdir(repo);
  expect((await inspect()).blockers).toEqual([expect.stringContaining('No package.json')]);
  await put(repo, { 'package.json': JSON.stringify({ dependencies: { react: '^19.0.0', next: '^16.0.0' } }), 'src/App.tsx': 'export default function App() { return <p />; }\n' });
  const next = await inspect();
  expect(next).toMatchObject({ blockers: [expect.stringContaining('built with Vite')], candidates: [] });
  await expect(call('setup-open', { root: repo, identity: next.identity, plan: 'blocked', module: 'src/App.tsx', export: 'default', trust: true })).rejects.toThrow('built with Vite');
  await put(repo, { 'package.json': JSON.stringify({ dependencies: { react: '^19.0.0' }, devDependencies: { vite: '^8.0.0' } }) });
  // React installed somewhere above is not a workspace; a parent package.json that declares workspaces is.
  await put(dirname(repo), { 'node_modules/react/package.json': '{}' });
  expect((await inspect()).blockers).toEqual([]);
  await put(dirname(repo), { 'package.json': JSON.stringify({ workspaces: ['checkout'] }) });
  expect((await inspect()).blockers).toEqual([expect.stringContaining('hoisted workspaces are not supported yet')]);
  await expect(call('setup-inspect', { root: 'relative/path' })).rejects.toThrow('full path');
  await expect(call('setup-inspect', { root: join(repo, 'missing') })).rejects.toThrow('No folder at');
  expect(await app.files.list()).toEqual([]);
});

it('requires a new preview if the chosen screen or the install lock changed', async () => {
  await put(repo, { ...APP, ...INSTALLED });
  const setup = await inspect(), pick = setup.candidates[1];
  const args = { root: repo, identity: setup.identity, module: pick.module, export: pick.export, plan: pick.plan, wrapper: true, trust: true };
  await put(repo, { [pick.module]: APP['src/screens/Settings.tsx'].replace('title: string', 'title: number') });
  const before = await inventory();
  await expect(call('setup-open', args)).rejects.toThrow('changed since');
  expect(await inventory()).toEqual(before);
  await rm(join(repo, 'node_modules'), { recursive: true });
  const fresh = await inspect();
  await put(repo, { 'package-lock.json': '{"name":"changed"}' });
  const changed = await inventory();
  await expect(call('setup-open', { ...args, plan: fresh.candidates[1].plan, install: true })).rejects.toThrow('changed since');
  expect(await inventory()).toEqual(changed);
  expect(await app.files.list()).toEqual([]);
});

it('requires explicit Astro approval, links static pages with no source writes and traces review pins through frontmatter', async () => {
  const page = 'src/pages/docs/index.astro', part = 'src/components/Title.astro';
  await put(repo, {
    'package.json': JSON.stringify({ dependencies: { astro: '^7.4.0' } }),
    'node_modules/astro/package.json': '{"version":"7.4.12"}',
    'node_modules/vite/package.json': '{"version":"8.4.1"}',
    [page]: '---\nimport Title from "../../components/Title.astro";\nconst title: string = "Hello";\n---\n<Title title={title}/>',
    [part]: '<h1>{Astro.props.title}</h1>',
    'src/pages/[slug].astro': '<p>dynamic</p>', 'src/pages/_helper.astro': '<p>skip</p>',
    'src/pages/_private/item.astro': '<p>skip</p>', 'src/Other.tsx': 'export function Other() {return <p/>}',
  });
  const before = await inventory(), setup = await inspect();
  expect(setup.blockers).toEqual([]);
  expect(setup.deps.ready).toBe(true);
  expect(setup.candidates.map(c => c.module)).toEqual([page]);
  const args = { root: repo, identity: setup.identity, plan: setup.candidates[0].plan, module: page, export: 'default', trust: true };
  await expect(call('setup-open', args)).rejects.toThrow(/Astro/);
  expect(await app.files.list()).toEqual([]);
  const { file } = await call('setup-open', { ...args, astro: true }) as { file: string };
  expect(Object.values(app.state.get().codeTrust ?? {})).toMatchObject([{ link: { astro: true } }]);
  const { boards: [board] } = JSON.parse(await readFile(join(root, file, 'chort.json'), 'utf8'));
  const source = part + ':1:1';
  const { id } = await call('comment', { file, boardId: board.id, source, text: 'Change the title' }) as { id: string };
  expect(await call('selection', { file, threadId: id })).toMatchObject({ source, scope: { boards: [board.id] } });
  await expect(call('text', { file, source, hash: 'a'.repeat(64), text: 'bad' })).rejects.toThrow('Invalid JSX');
  expect(await inventory()).toEqual(before);
});

it('lists TSX components separately in Astro projects and never upgrades React trust to Astro execution', async () => {
  await put(repo, { ...INSTALLED, 'package.json': JSON.stringify({ dependencies: { astro: '^7', react: '^19', 'react-dom': '^19' } }),
    'node_modules/astro/package.json': '{"version":"7.4.12"}', 'src/pages/index.astro': '<p>Home</p>', 'src/App.tsx': APP['src/App.tsx'] });
  const setup = await inspect();
  expect(setup.candidates.map(c => c.module)).toEqual(['src/pages/index.astro', 'src/App.tsx']);
  const { module, plan } = setup.candidates[1];
  await call('setup-open', { root: repo, identity: setup.identity, plan, module, export: 'default', trust: true, astro: true });
  expect(Object.values(app.state.get().codeTrust ?? {})[0].link).not.toHaveProperty('astro');
});

it('uses exported names for aliased components and invalidates Astro plan when astro.config changes', async () => {
  await put(repo, {
    ...INSTALLED,
    'package.json': JSON.stringify({ dependencies: { astro: '^7', react: '^19', 'react-dom': '^19', vite: '^8' } }),
    'node_modules/astro/package.json': '{"version":"7.4.12"}',
    'src/pages/index.astro': '<p>Home</p>',
    'src/Aliased.tsx': 'function impl() { return <div />; }\nfunction Lower() { return <div />; }\nexport { impl as PricingCard, Lower as lowerCard };',
  });
  const before = await inspect();
  expect(before.candidates.filter(c => c.module === 'src/Aliased.tsx').map(c => [c.export, c.name])).toEqual([['PricingCard', 'PricingCard']]);
  const pagePlan = before.candidates.find(c => c.module === 'src/pages/index.astro')!.plan;
  await put(repo, { 'astro.config.mjs': 'export default { base: "/docs" };' });
  await expect(call('setup-open', {
    root: repo, identity: before.identity, plan: pagePlan, module: 'src/pages/index.astro', export: 'default', trust: true, astro: true, project: true,
  })).rejects.toThrow(/changed since the preview/);
});
