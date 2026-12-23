import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { repoMatcher } from '../src/core/code/repo-matches.ts';
import { createApplication } from '../src/core/main.ts';
import type { NewNode } from '../src/shared/ops.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-handoff-test-')));
  app = await createApplication({ workspace: root, dev: false, port: await freePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
const call = async (action: string, args: Record<string, unknown>) => (await app.api('code/' + action, args)).body;

// Every file under dir with its bytes, so untracked additions and edits to existing files both show up.
async function inventory(dir: string) {
  const out: Record<string, string> = {};
  for (const item of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) out[join(item.parentPath, item.name).slice(dir.length + 1)] = (await readFile(join(item.parentPath, item.name))).toString('base64');
  }
  return out;
}
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0, 0, 13, 73, 68, 65, 84, 120, 156, 99, 248, 15, 4, 0, 9, 251, 3, 253, 167, 163, 187, 137, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);

// Three settings layouts sharing one avatar image; the middle one is the pick.
async function drafts() {
  const canvas = (await app.files.create('Settings')).file;
  const entry = await app.open.get(canvas);
  const avatar = await app.assets.ingestBytes(PNG, app.files.path(canvas), 'image/png');
  const board = (name: string): NewNode => ({ type: 'frame', name, styles: [['width', '960px'], ['height', '600px'], ['background-color', 'var(--surface)']],
    children: [{ type: 'image', name: 'Avatar', styles: [['width', '64px'], ['height', '64px']], src: avatar.url }, { type: 'text', name: 'Title', styles: [], text: 'Settings' }] });
  await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', { name: 'batch', args: { operations: [
    { name: 'setTokens', args: { set: { '--surface': '#fafaf9' }, meta: { '--surface': { type: 'color' } } } },
    { name: 'insertNodes', args: { parent: 'p1', nodes: [board('Single page'), board('Grouped sections'), board('Sidebar')] } },
  ] } });
  const nodes = Object.values(entry.store.snapshot().nodes);
  return { canvas, entry, picked: nodes.find(n => n.name === 'Grouped sections')!, others: nodes.filter(n => n.name === 'Single page' || n.name === 'Sidebar') };
}

// A linked checkout with a tracked screen, an untracked note and a pre-existing uncommitted edit.
async function linked() {
  const repo = join(root, 'repo');
  await mkdir(join(repo, 'src/boards'), { recursive: true });
  await writeFile(join(repo, 'src/boards/settings.board.tsx'), 'export function Settings() { return <main>Settings</main>; } // local edit\n');
  await writeFile(join(repo, 'notes.untracked.md'), 'keep me\n');
  const file = (await call('create', { name: 'App' }) as { file: string }).file;
  await writeFile(join(root, file, 'chort.json'), JSON.stringify({ version: 1, linkedRoot: 'repo', boards: [{ id: 'settings', name: 'Settings', module: 'src/boards/settings.board.tsx', export: 'Settings', viewports: [{ width: 1280, height: 800 }] }] }));
  await call('trust', { file }); await call('link', { file, root: repo });
  return { repo, file };
}

async function packet(file: string, portId: string) {
  const dir = join(root, file, '.chort-port', portId);
  return { md: await readFile(join(dir, 'PORT.md'), 'utf8'), manifest: JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) };
}

it('leaves the linked checkout untouched when an image-bearing draft is suggested on an existing screen', async () => {
  const { repo, file } = await linked();
  const { canvas, picked } = await drafts();
  const before = await inventory(repo);
  const pin = await call('promote', { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'pin', targetBoardId: 'settings' } }) as { assetsCopied: number; items: { portId: string; threadId?: string }[] };
  expect(await inventory(repo)).toEqual(before);
  expect(pin.assetsCopied).toBe(0);
  // The suggestion keeps its image inside Chort's own packet.
  expect((await readdir(join(root, file, '.chort-port', pin.items[0].portId, 'assets'))).length).toBe(1);
  expect(pin.items[0].threadId).toBeTruthy();
  const { md, manifest } = await packet(file, pin.items[0].portId);
  expect(md).toContain('## Existing repo matches');
  expect(md).toContain('conventions');
  expect(md).not.toMatch(/ui\/|components\/|motion\.ts|tokens\.css|--done/);
  expect(manifest.existingRepoMatches).toMatchObject({ components: [], tokens: [] });
  expect(manifest.nodes.map((n: NewNode) => n.name)).toEqual(['Grouped sections', 'Avatar', 'Title']);
  expect(manifest.tokens).toEqual({ '--surface': '#fafaf9' });
});

type Plan = import('../src/shared/code.ts').PromotePlan;
const changes = (before: Record<string, string>, after: Record<string, string>) => ({
  create: Object.keys(after).filter(path => !(path in before)).sort(),
  modify: Object.keys(after).filter(path => path in before && before[path] !== after[path]).sort(),
  removed: Object.keys(before).filter(path => !(path in after)),
});
const planned = (plan: Plan, where: 'repo' | 'project') => ({
  create: plan.files.filter(f => f.where === where && f.change === 'create').map(f => f.path).sort(),
  modify: plan.files.filter(f => f.where === where && f.change === 'modify').map(f => f.path).sort(),
  removed: [],
});

it('reports exact system, exported component and CSS matches on a suggestion without guessing or changing the checkout', async () => {
  const { repo, file } = await linked();
  const { canvas, entry, picked } = await drafts();
  const human = { kind: 'human' as const, id: 'local', name: 'You' };
  const [main] = (await entry.store.commit(human, 'main', { name: 'insertNodes', args: { parent: 'p1', nodes: [
    { type: 'frame', name: 'Account control', styles: [] },
  ] } })).created;
  await entry.store.commit(human, 'component', { name: 'createComponent', args: { id: main } });
  const [instance] = (await entry.store.commit(human, 'place', { name: 'insertInstance', args: { component: main, parent: picked.id } })).created;
  await entry.store.commit(human, 'rename', { name: 'renameNodes', args: { ids: [instance], name: 'My account' } });
  await entry.store.commit(human, 'tokens', { name: 'setTokens', args: {
    set: { '--radius': '6px', '--ink': '#123', '--unmatched': '7px' }, themes: { dark: { '--ink': 'white' } },
  } });
  const path = join(root, file, 'chort.json'), manifest = JSON.parse(await readFile(path, 'utf8'));
  manifest.system = {
    elements: [{ id: 'avatar', name: 'Avatar', module: 'src/profile.tsx', export: 'Avatar' }],
    components: [{ id: 'account', name: 'Account control', module: 'src/demo.tsx', export: 'Demo', source: 'src/account.tsx' }],
  };
  await writeFile(path, JSON.stringify(manifest));
  await writeFile(join(repo, 'src/profile.tsx'), 'throw Error("never run"); export const Avatar = () => <img />; export function Title() { return <h1/> }');
  await writeFile(join(repo, 'src/other.jsx'), 'export default function Title() { return <h2/> }');
  await writeFile(join(repo, 'src/demo.tsx'), 'export function Demo() { return <div/> }');
  await writeFile(join(repo, 'src/index.css'), `
    /* --unmatched: 7px; */
    :root { --canvas: #fafaf9; --paper: #fafaf9; --radius: 8px; --ink: #123; }
    .dark { --text: white; }
    .box { --unmatched: 7px; }
  `);
  const before = await inventory(repo);
  const args = { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'pin', targetBoardId: 'settings' } };
  const plan = await call('promote-preview', args) as Plan;
  expect(await inventory(repo)).toEqual(before);
  await call('promote', { ...args, expect: plan.id });
  expect(await inventory(repo)).toEqual(before);
  const result = await packet(file, plan.items[0].portId);
  const matches = result.manifest.existingRepoMatches;
  expect(matches.truncated).toBe(false);
  expect(matches.components).toMatchObject([
    { name: 'Avatar', ambiguous: false, candidates: [{ module: 'src/profile.tsx', export: 'Avatar', systemId: 'avatar' }] },
    { name: 'Title', ambiguous: true, candidates: [{ module: 'src/other.jsx', export: 'default' }, { module: 'src/profile.tsx', export: 'Title' }] },
    { nodeId: instance, name: 'My account', componentName: 'Account control', ambiguous: false, candidates: [{ systemId: 'account', source: 'src/account.tsx' }] },
  ]);
  expect(matches.tokens).toMatchObject([
    { name: '--surface', ambiguous: true, candidates: [{ name: '--canvas', by: 'value' }, { name: '--paper', by: 'value' }] },
    { name: '--radius', ambiguous: false, candidates: [{ name: '--radius', by: 'name', value: '8px' }] },
    { name: '--ink', ambiguous: false, candidates: [{ name: '--ink', by: 'name and value' }] },
    { name: '--ink', theme: 'dark', candidates: [{ name: '--text', by: 'value', theme: 'dark' }] },
  ]);
  expect(result.manifest.tokens['--unmatched']).toBe('7px');
  for (const text of ['Account control', 'src/account.tsx', 'src/profile.tsx#Avatar', 'src/other.jsx#default', '(ambiguous)', '--canvas', '--paper', 'src/index.css']) expect(result.md).toContain(text);
  expect(JSON.stringify(matches)).not.toContain(repo);
  expect(await readFile(join(root, file, '.chort-port', plan.items[0].portId, 'board.jsx'), 'utf8')).not.toContain('<Avatar');
}, 30000);

it('limits export discovery and ambiguous CSS suggestions while keeping the original Draft data', async () => {
  const { entry } = await drafts();
  const { repo } = await linked();
  const doc = entry.store.snapshot();
  await writeFile(join(repo, 'many.tsx'), Array.from({ length: 201 }, (_, i) => `export function Item${i}() { return <i/> }`).join('\n'));
  await writeFile(join(repo, 'theme.css'), ':root {' + Array.from({ length: 12 }, (_, i) => `--paper${i}: #fafaf9;`).join('') + '}');
  const match = await repoMatcher(repo, { version: 1, boards: [] }, doc);
  const result = match([{ id: 'a', name: 'Item0' }, { id: 'b', name: 'Item200' }]);
  expect(result.truncated).toBe(true);
  expect(result.components.map(c => c.name)).toEqual(['Item0']);
  expect(result.tokens[0].ambiguous).toBe(true);
  expect(result.tokens[0].candidates).toHaveLength(8);
  expect(doc.tokens).toEqual({ '--surface': '#fafaf9' });
});

it('rescans a linked implementation on refresh, ignores the seed and refuses a replaced checkout', async () => {
  const { repo, file } = await linked();
  const { canvas, others } = await drafts();
  const sidebar = others.find(n => n.name === 'Sidebar')!;
  await writeFile(join(repo, 'src/Title.tsx'), 'export default () => <p />');
  await writeFile(join(repo, 'src/avatar.test.tsx'), 'export function Avatar() {}');
  await writeFile(join(repo, 'src/large.tsx'), 'export function Title() {}' + ' '.repeat(256 * 1024));
  await writeFile(join(root, 'external.css'), ':root { --surface: #fafaf9; }');
  await symlink(join(root, 'external.css'), join(repo, 'src/index.css'));
  const args = { sourceFile: canvas, nodeIds: [sidebar.id], target: { file, mode: 'component' } };
  const plan = await call('promote-preview', args) as Plan;
  await call('promote', { ...args, expect: plan.id });
  const { id, portId } = plan.items[0];
  const initial = await packet(file, portId);
  expect(initial.manifest.existingRepoMatches).toEqual({ components: [], tokens: [], truncated: true });
  expect(initial.md).toContain('scan was limited');
  await writeFile(join(repo, 'src/labels.tsx'), 'export const Title = () => <h1 />; export const avatar = () => <img />;');
  await writeFile(join(repo, 'src/theme.css'), ':root { --surface: #fafaf9; }');
  const before = await inventory(repo);
  const refreshed = await call('origin', { file, id, action: 'refresh' }) as { origin: { portId: string } };
  expect(await inventory(repo)).toEqual(before);
  expect(await packet(file, portId)).toEqual(initial);
  const next = await packet(file, refreshed.origin.portId);
  expect(next.manifest.existingRepoMatches).toMatchObject({
    components: [{ name: 'Title', candidates: [{ module: 'src/labels.tsx' }] }],
    tokens: [{ name: '--surface', candidates: [{ source: 'src/theme.css', by: 'name and value' }] }],
  });
  expect(next.md).toContain('chort code origin sidebar --done');
  expect(next.md).not.toContain('motion.ts');
  await rename(repo, repo + '-original');
  await mkdir(repo);
  const bundle = await inventory(join(root, file));
  await expect(call('origin', { file, id, action: 'refresh' })).rejects.toThrow('Link the trusted repo');
  await expect(call('promote-preview', args)).rejects.toThrow('Link the trusted repo');
  expect(await inventory(join(root, file))).toEqual(bundle);
}, 30000);

it('previews an implementation without writing, then writes exactly the previewed files for the picked draft only', async () => {
  const { repo, file } = await linked();
  const { canvas, picked } = await drafts();
  const bundle = join(root, file);
  const before = { repo: await inventory(repo), bundle: await inventory(bundle) };
  const args = { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'board' } };

  const plan = await call('promote-preview', args) as Plan;
  expect({ repo: await inventory(repo), bundle: await inventory(bundle) }).toEqual(before);
  expect(plan).toMatchObject({
    source: { file: canvas }, mode: 'board',
    destination: { file, created: false, root: repo, linked: true },
    items: [{ nodeId: picked.id, name: 'Grouped sections', id: 'grouped-sections', module: 'src/boards/grouped-sections.board.tsx', width: 960, height: 600 }],
    tokens: { policy: 'packet', count: 1, added: 0 },
  });
  expect(plan.assets).toEqual([{ path: expect.stringMatching(/^public\/assets\/[a-f0-9]{64}\.png$/), bytes: PNG.length, state: 'copy' }]);

  const done = await call('promote', { ...args, expect: plan.id }) as { assetsCopied: number };
  expect(done.assetsCopied).toBe(1);
  expect(changes(before.repo, await inventory(repo))).toEqual(planned(plan, 'repo'));
  expect(changes(before.bundle, await inventory(bundle))).toEqual(planned(plan, 'project'));
  // The two rejected layouts contribute nothing anywhere.
  expect(Object.keys({ ...await inventory(repo), ...await inventory(bundle) }).filter(path => /single-page|sidebar/.test(path))).toEqual([]);
  expect(plan.files.filter(f => f.where === 'repo').map(f => f.path).sort()).toEqual([plan.assets[0].path, 'src/boards/grouped-sections.board.tsx']);
});

it('refuses a write whose preview went stale and leaves the checkout and workspace as they were', async () => {
  const { repo, file } = await linked();
  const { canvas, entry, picked } = await drafts();
  const args = { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'board' } };
  const plan = await call('promote-preview', args) as Plan;
  const before = { repo: await inventory(repo), bundle: await inventory(join(root, file)) };

  // The draft changes after the preview was shown.
  await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, 'edit', { name: 'setStyles', args: { ids: [picked.id], set: [['width', '1024px']] } });
  expect(entry.store.rev).toBeGreaterThan(plan.source.rev);
  await expect(call('promote', { ...args, expect: plan.id })).rejects.toThrow('out of date');
  expect({ repo: await inventory(repo), bundle: await inventory(join(root, file)) }).toEqual(before);

  // A new project whose previewed name gets taken is not created under another name.
  const fresh = { sourceFile: canvas, nodeIds: [picked.id], name: 'Settings App' };
  const freshPlan = await call('promote-preview', fresh) as Plan;
  expect(freshPlan.destination).toMatchObject({ file: 'Settings App.chort-code', created: true });
  await call('create', { name: 'Settings App' });
  const listed = (await app.files.list()).map(f => f.file).sort();
  const trust = JSON.stringify(app.state.get().codeTrust);
  await expect(call('promote', { ...fresh, expect: freshPlan.id })).rejects.toThrow('out of date');
  expect((await app.files.list()).map(f => f.file).sort()).toEqual(listed);
  expect(JSON.stringify(app.state.get().codeTrust)).toBe(trust);
});

it('previews a new project without creating it and creates exactly the previewed starter', async () => {
  const { canvas, picked } = await drafts();
  const listed = (await app.files.list()).map(f => f.file);
  const args = { sourceFile: canvas, nodeIds: [picked.id], name: 'Settings App' };
  const plan = await call('promote-preview', args) as Plan;
  expect((await app.files.list()).map(f => f.file)).toEqual(listed);
  expect(plan.destination).toEqual({ file: 'Settings App.chort-code', created: true, root: join(root, 'Settings App.chort-code'), linked: false });
  expect(plan.tokens).toEqual({ policy: 'merge', count: 1, added: 1 });
  expect(plan.files.every(f => f.where === 'project' && f.change === 'create')).toBe(true);
  expect(plan.files.filter(f => !f.starter).map(f => f.path)).toEqual(expect.arrayContaining(['boards/grouped-sections.board.tsx', 'main.tsx', 'tokens.css', 'chort.json']));
  expect(plan.files.map(f => f.path)).not.toContain('boards/welcome.board.tsx');
  expect(plan.files.some(f => f.path.startsWith('node_modules/'))).toBe(false);

  const done = await call('promote', { ...args, expect: plan.id }) as { file: string; created: boolean };
  expect(done).toMatchObject({ file: plan.destination.file, created: true });
  const createdFiles = Object.keys(await inventory(plan.destination.root));
  expect(createdFiles.filter(p => !p.startsWith('.cache/')).sort()).toEqual(plan.files.map(f => f.path).sort());
  expect(createdFiles.filter(p => p.startsWith('.cache/')).sort()).toEqual(['.cache/board-grouped-sections.webp', '.cache/thumb.webp']);
  const { md, manifest } = await packet(done.file, plan.items[0].portId);
  expect(md).toContain('Extract repeated atomic controls into `ui/`');
  expect(md).toContain('motion.ts');
  expect(manifest).not.toHaveProperty('existingRepoMatches');
});

it('opens an implemented draft and suggests on an existing screen without creating a second implementation', async () => {
  const { repo, file } = await linked();
  const { canvas, picked, others } = await drafts();
  const context = async () => await call('handoff', { sourceFile: canvas }) as import('../src/shared/code.ts').HandoffContext;
  expect((await context()).drafts.map(d => d.name)).toEqual(['Single page', 'Grouped sections', 'Sidebar']);
  expect((await context()).implementations).toEqual([]);

  await call('promote', { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'board' } });
  const implemented = [{ file, id: 'grouped-sections', name: 'Grouped sections', kind: 'board', module: 'src/boards/grouped-sections.board.tsx', nodeId: picked.id, rev: expect.any(Number) }];
  const before = { repo: await inventory(repo), bundle: await inventory(join(root, file)), files: (await app.files.list()).map(f => f.file) };

  // Reopening: the lookup and the project open are all Open implementation does.
  expect((await context()).implementations).toEqual(implemented);
  await call('open', { file });
  expect({ repo: await inventory(repo), bundle: await inventory(join(root, file)), files: (await app.files.list()).map(f => f.file) }).toEqual(before);

  // Suggesting, even the implemented draft itself, adds a packet and a comment but no board.
  const boards = async () => (await call('boards', { file }) as { boards: { id: string }[] }).boards.map(b => b.id);
  const boardsBefore = await boards();
  const suggest = { sourceFile: canvas, nodeIds: [others[0].id], target: { file, mode: 'pin', targetBoardId: 'grouped-sections' } };
  const plan = await call('promote-preview', suggest) as Plan;
  expect(plan).toMatchObject({ mode: 'pin', tokens: { policy: 'packet' }, items: [{ board: { id: 'grouped-sections', name: 'Grouped sections' } }], assets: [{ state: 'packet' }] });
  expect(plan.files.filter(f => f.where === 'repo')).toEqual([]);
  await call('promote', { ...suggest, expect: plan.id });
  expect(await inventory(repo)).toEqual(before.repo);
  expect(changes(before.bundle, await inventory(join(root, file)))).toEqual(planned(plan, 'project'));
  expect(await boards()).toEqual(boardsBefore);
  expect((await context()).implementations).toEqual(implemented);

  // Implementing the same draft again is possible, but the preview says it duplicates.
  const again = await call('promote-preview', { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'board' } }) as Plan;
  expect(again.warnings.join('\n')).toContain('already implemented as "Grouped sections"');
  expect(again.items[0].id).toBe('grouped-sections-2');
});

it('names the three handoffs in the file and layer menus and never requests a write without a picked draft', async () => {
  const { defaultKind, handoffMenu, promoteRequest, describePlan, openImplementation, takeImplementation } = await import('../src/web/app/editor/handoff.ts');
  const picks: string[] = [];
  expect(defaultKind([{ parent: 'page' }], { page: true })).toBe('board');
  expect(defaultKind([{ parent: 'page', component: true }], { page: true })).toBe('component');
  expect(defaultKind([{ parent: 'nested' }], { page: true })).toBe('element');
  expect(defaultKind([{ parent: 'nested', source: 'button' }], { page: true })).toBe('component');
  const menu = handoffMenu(intent => picks.push(intent));
  if (menu === 'separator' || 'content' in menu) throw Error('Expected a submenu');
  expect(menu.submenu?.map(item => item !== 'separator' && item.label)).toEqual(['Create from draft…', 'Comment on existing screen…', 'Open implementation']);
  for (const item of menu.submenu ?? []) if (item !== 'separator' && !('content' in item)) item.onSelect?.();
  expect(picks).toEqual(['implement', 'suggest', 'open']);

  // Choices with nowhere to go are off, and a layer inside an implemented board opens that board.
  const { handoffReach, implementedLayer } = await import('../src/web/app/editor/handoff.ts');
  const info = (file: string, extra = {}) => ({ file, name: file, archived: false, parent: null, ...extra }) as import('../src/shared/types.ts').FileInfo;
  const code = info('App.chort-code', { kind: 'code', draftFile: 'A.chort', projectIndex: { pages: [], flows: [], system: 0, origins: ['board'] } });
  const nodes = { nodes: { board: { id: 'board', parent: 'p1' }, title: { id: 'title', parent: 'board' }, other: { id: 'other', parent: 'p1' } } } as unknown as import('../src/shared/types.ts').Doc;
  expect(handoffReach([info('A.chort')], 'A.chort')).toEqual({ suggest: false, open: false });
  expect(handoffReach([info('A.chort'), code], 'A.chort')).toEqual({ suggest: true, open: true });
  expect(handoffReach([info('B.chort'), code], 'B.chort')).toEqual({ suggest: true, open: false });
  expect(handoffReach([info('A.chort'), code], 'A.chort', [])).toEqual({ suggest: true, open: false });
  expect(['title', 'other'].map(id => implementedLayer([info('A.chort'), code], 'A.chort', nodes, id))).toEqual(['board', undefined]);

  const choice = { sourceFile: 'Settings.chort', picked: ['n2'], intent: 'implement' as const, dest: 'new' as const, name: ' Settings App ', targetFile: 'App.chort-code', mode: 'board' as const, targetBoardId: 'settings', includeTokens: true };
  // Home opens the dialog with nothing picked: no request exists, so neither a preview nor a write can go out for "the first page".
  expect(promoteRequest({ ...choice, picked: [] })).toBeNull();
  expect(promoteRequest({ ...choice, picked: [], intent: 'suggest' })).toBeNull();
  expect(promoteRequest({ ...choice, intent: 'open' })).toBeNull();
  expect(promoteRequest(choice)).toEqual({ sourceFile: 'Settings.chort', nodeIds: ['n2'], name: 'Settings App', includeTokens: true });
  expect(promoteRequest({ ...choice, dest: 'existing' })).toEqual({ sourceFile: 'Settings.chort', nodeIds: ['n2'], target: { file: 'App.chort-code', mode: 'board' }, includeTokens: true });
  expect(promoteRequest({ ...choice, intent: 'suggest' })).toEqual({ sourceFile: 'Settings.chort', nodeIds: ['n2'], target: { file: 'App.chort-code', mode: 'pin', targetBoardId: 'settings' } });
  expect(promoteRequest({ ...choice, intent: 'suggest', targetBoardId: '' })).toBeNull();

  // Opening hands the Code editor the linked board once; a later plain open of the project selects nothing special.
  const opened: string[] = [];
  openImplementation({ file: 'App.chort-code', id: 'grouped-sections', kind: 'board' }, target => opened.push(target));
  expect(opened).toEqual(['App.chort-code']);
  expect([takeImplementation('App.chort-code'), takeImplementation('App.chort-code')]).toEqual([{ id: 'grouped-sections', kind: 'board' }, undefined]);
  openImplementation({ file: 'App.chort-code', id: 'card', kind: 'component' }, target => opened.push(target));
  expect(takeImplementation('App.chort-code')).toEqual({ id: 'card', kind: 'component' });

  const { repo, file } = await linked();
  const { canvas, picked } = await drafts();
  const suggestion = describePlan(await call('promote-preview', { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'pin', targetBoardId: 'settings' } }) as Plan);
  expect(suggestion).toMatchObject({
    draft: expect.stringMatching(/^Grouped sections · 960 × 600 · rev \d+$/), destination: 'Comment on Settings in App', paths: [],
    checkout: 'The linked checkout is not changed', assets: '1 file kept with the reference, outside the checkout', tokens: 'Nothing is merged. 1 token saved with the reference',
  });
  expect(suggestion.groups.every(group => group.where === 'project')).toBe(true);
  const implementation = describePlan(await call('promote-preview', { sourceFile: canvas, nodeIds: [picked.id], target: { file, mode: 'board' } }) as Plan);
  expect(implementation).toMatchObject({ destination: 'App, linked checkout', paths: [repo, 'src/boards/grouped-sections.board.tsx'], checkout: '2 files written to the linked checkout', assets: '1 file copied to public/assets', tokens: 'The checkout keeps its own tokens. 1 token saved with the reference' });
  // Every real path is listed, grouped, checkout writes first; the count says how many are new and how many edit a file.
  expect(implementation.groups.map(group => [group.where, group.label, group.files.length])).toEqual([
    ['repo', 'Source', 1], ['repo', 'Assets', 1], ['project', 'Draft reference', expect.any(Number)], ['project', 'Project settings', 1],
  ]);
  expect(implementation.groups[0].files).toEqual([{ path: 'src/boards/grouped-sections.board.tsx', change: 'create' }]);
  expect(implementation.groups[1].files[0].path).toMatch(/^public\/assets\//);
  expect(implementation.groups[2].files.every(f => f.path.startsWith('.chort-port/grouped-sections/'))).toBe(true);
  expect(implementation.groups[3].files).toEqual([{ path: 'chort.json', change: 'modify' }]);
  const total = implementation.groups.reduce((n, group) => n + group.files.length, 0);
  expect(implementation.changes).toBe(`${total - 1} new files, 1 edited file`);
  expect(implementation.detail).toMatch(/^960 × 600 · rev \d+$/);
});

it('keeps Astro handoff as a suggestion without writing a React starter to the site', async () => {
  const { repo, file } = await linked(), { canvas, picked } = await drafts();
  const module = 'src/pages/index.astro';
  await mkdir(join(repo,'src/pages'));
  await writeFile(join(repo, module), '<h1>Settings</h1>');
  await writeFile(join(root, file, 'chort.json'), JSON.stringify({ version: 1, linkedRoot: 'repo', boards: [
    { id: 'index', name: 'Home', module, export: 'default', viewports: [{width: 900, height: 600}] },
  ] }));
  const before = await inventory(repo);
  const args = { sourceFile: canvas, nodeIds: [picked.id] };
  await expect(call('promote-preview', { ...args, target: { file } })).rejects.toThrow(/Suggest/);
  await call('promote', { ...args, target: { file, mode: 'pin', targetBoardId: 'index' } });
  expect(await call('comments', { file })).toMatchObject([{ boardId: 'index', source: module + ':1:1' }]);
  expect(await inventory(repo)).toEqual(before);
});

it('hands off only the selected draft to a strict Astro project and shares its editable tokens with the next page', async () => {
  const { canvas, picked, others } = await drafts();
  const args = { sourceFile: canvas, nodeIds: [picked.id], framework: 'astro', name: 'Studio' };
  const plan = await call('promote-preview', args) as import('../src/shared/code.ts').PromotePlan;
  expect(plan.items[0].module).toBe('src/pages/index.astro');
  expect(plan.tokens).toMatchObject({ policy: 'astro', count: 1, added: 1 });
  expect(plan.files.map(f => f.path)).toContain('src/styles/tokens.css');
  expect(plan.files.some(f => /\.tsx?$|board\.jsx$/.test(f.path))).toBe(false);
  await expect(call('promote', { ...args, framework: 'react', expect: plan.id })).rejects.toThrow(/out of date/);
  const { file } = await call('promote', { ...args, expect: plan.id }) as { file: string };
  const dir = join(root, file);
  const astroFiles = Object.keys(await inventory(dir));
  expect(astroFiles.filter(p => !p.startsWith('.cache/')).sort()).toEqual(plan.files.map(f => f.path).sort());
  expect(astroFiles.filter(p => p.startsWith('.cache/')).sort()).toEqual(['.cache/board-grouped-sections.webp', '.cache/thumb.webp']);
  const source = await readFile(join(dir,'src/pages/index.astro'),'utf8');
  expect(source).toContain('../styles/tokens.css');
  const task = await readFile(join(dir,'.chort-port',plan.items[0].portId,'PORT.md'),'utf8');
  expect(task).toContain('src/pages/index.astro');
  expect(task).not.toMatch(/React|tailwind|board\.jsx|3-tier/i);
  expect(await call('open',{file})).toMatchObject({trusted:false});
  await expect(call('trust',{file})).rejects.toThrow(/Astro/);
  await call('trust',{file,astro:true});
  const theme = await call('tokens',{file}) as { hash:string; tokens:{name:string;uses:number}[] };
  expect(theme.tokens.find(t=>t.name==='--surface')?.uses).toBeGreaterThan(0);
  const second = { sourceFile:canvas, nodeIds:[others[0].id], target:{file} };
  const next = await call('promote-preview', second) as typeof plan;
  expect(next.tokens.added).toBe(0);
  expect(await call('token',{file,name:'--surface',value:'#fafafa',hash:theme.hash})).toMatchObject({conflict:false});
  await expect(call('promote',{...second,expect:next.id})).rejects.toThrow(/out of date/);
  await call('promote', second);
  expect(await readFile(join(dir,'src/styles/tokens.css'),'utf8')).toContain('--surface: #fafafa');
  expect(await readdir(join(dir,'src/pages'))).toHaveLength(2);
  expect(await readFile(join(dir,'src/pages/index.astro'),'utf8')).toBe(source);
}, 60_000);

it('adds a native page to an approved Astro checkout without replacing existing routes, components or tokens', async () => {
  const { canvas, picked } = await drafts();
  const site = join(root, 'native');
  await mkdir(join(site,'src/pages'),{recursive:true});
  await mkdir(join(site,'src/styles'),{recursive:true});
  await mkdir(join(site,'node_modules/astro'),{recursive:true});
  await writeFile(join(site,'package.json'), '{"dependencies":{"astro":"^7"}}');
  await writeFile(join(site,'node_modules/astro/package.json'),'{"version":"7.4.12"}');
  await writeFile(join(site,'src/pages/grouped-sections.astro'),'<h1>Original</h1>');
  await writeFile(join(site,'src/styles/tokens.css'),':root { --surface: #fff; }');
  const before = await inventory(site);
  const setup = await call('setup-inspect', {root:site}) as import('../src/shared/code.ts').RepoSetup;
  const { file } = await call('setup-open', {root:site,identity:setup.identity,...setup.candidates[0],trust:true,astro:true}) as {file:string};
  const args = {sourceFile:canvas,nodeIds:[picked.id],target:{file}};
  const preview = await call('promote-preview',args) as import('../src/shared/code.ts').PromotePlan;
  expect(preview.tokens.added).toBe(0);
  expect(preview.warnings.join(' ')).toContain('--surface');
  await call('promote',{...args,expect:preview.id});
  const after = await inventory(site);
  expect(after).toMatchObject(before);
  expect(Object.keys(after).filter(p=>!(p in before)).sort()).toEqual(preview.files.filter(f=>f.where==='repo').map(f=>f.path).sort());
  expect(preview.items[0].module).toMatch(/^src\/pages\/grouped-sections-\d+.astro$/);
  const css = await readFile(join(site,'src/styles/chort',preview.items[0].id+'.css'),'utf8');
  expect(css).toContain('../tokens.css');
  expect(css).not.toContain('--surface:');
});

it('keeps linked Code projects attached when their source draft is renamed or moved into a folder', async () => {
  const { canvas, picked } = await drafts();
  const plan = await call('promote-preview', { sourceFile: canvas, nodeIds: [picked.id], framework: 'astro', name: 'RenamedLink' }) as import('../src/shared/code.ts').PromotePlan;
  const { file } = await call('promote', { sourceFile: canvas, nodeIds: [picked.id], framework: 'astro', name: 'RenamedLink', expect: plan.id }) as { file: string };
  expect((await app.files.info(file)).draftFile).toBe(canvas);
  const renamed = await app.files.rename(canvas, 'Renamed Draft');
  expect((await app.files.info(file)).draftFile).toBe(renamed.file);
  const folder = await app.files.createFolder('Moved');
  await app.files.moveResources([renamed.file], folder.id);
  expect((await app.files.info(file)).draftFile).toBe(`${folder.id}/${renamed.file}`);
});
