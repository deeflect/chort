import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';
import puppeteer from 'puppeteer-core';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createApplication } from '../src/core/main.ts';
import { chromeCandidates, findChrome } from '../src/core/worker/browser.ts';
import type { PromotePlan } from '../src/shared/code.ts';
import type { NewNode, Operation } from '../src/shared/ops.ts';
import type { Actor } from '../src/shared/types.ts';

async function freePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}

let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-system-')));
  app = await createApplication({ workspace: root, dev: false, port: await freePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });
const call = async (action: string, args: Record<string, unknown>) => (await app.api('code/' + action, args)).body;
const human: Actor = { kind: 'human', id: 'local', name: 'You' };

// A Dish card main on a components board and five menu boards placing instances of it with their own text and picks.
async function menus() {
  const canvas = (await app.files.create('Menus')).file;
  const entry = await app.open.get(canvas);
  const commit = (op: Operation) => entry.store.commit(human, 'seed', op);
  const page = Object.keys(entry.store.snapshot().pages)[0];
  const board = (name: string): NewNode => ({ type: 'frame', name, styles: [['width', '720px'], ['height', '360px'], ['background-color', 'var(--surface)'],
    ['color', 'var(--ink)'], ['font-family', 'Arial'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '24px'], ['padding', '40px'], ['box-sizing', 'border-box']],
  children: [{ type: 'text', name: 'Heading', tag: 'h1', styles: [['font-size', '32px'], ['font-weight', '700']], text: name },
    { type: 'frame', name: 'Dishes', tag: 'section', styles: [['display', 'flex'], ['gap', '16px']] }] });
  await commit({ name: 'setTokens', args: { set: { '--surface': '#fafaf9', '--ink': '#1c1917', '--card': '#ffffff', '--accent': '#fde68a' } } });
  const [shelf] = (await commit({ name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Components', styles: [['width', '400px'], ['height', '300px']],
    children: [{ type: 'frame', name: 'Dish card', tag: 'article', styles: [['position', 'absolute'], ['left', '40px'], ['top', '40px'], ['width', '180px'],
      ['padding', '16px'], ['border-radius', '12px'], ['background-color', 'var(--card)'], ['display', 'flex'], ['flex-direction', 'column'], ['gap', '8px']],
    children: [{ type: 'text', name: 'Name', tag: 'h2', styles: [['font-size', '18px'], ['font-weight', '700']], text: 'Dish' },
      { type: 'text', name: 'Price', tag: 'p', styles: [['font-size', '14px']], text: '$0' }] }] }] } })).created;
  const names = ['Lunch', 'Dinner', 'Supper', 'Brunch', 'Tea'];
  await commit({ name: 'insertNodes', args: { parent: page, nodes: names.map(board) } });
  const find = (name: string, parent?: string) => Object.values(entry.store.snapshot().nodes).find(n => n.name === name && (!parent || n.parent === parent))!;
  const main = find('Dish card', shelf).id;
  await commit({ name: 'createComponent', args: { id: main } });
  await commit({ name: 'editStates', args: { id: main, add: ['selected'] } });
  await commit({ name: 'setStyles', args: { ids: [main], set: [['background-color', 'var(--accent)']], state: 'selected' } });
  const dishes: Record<string, [string, string, string?][]> = {
    Lunch: [['Ramen', '$14'], ['Udon', '$12'], ['Gyoza', '$8']], Dinner: [['Curry', '$16'], ['Katsu', '$18', 'selected']],
    Supper: [['Soba', '$11', 'sold-out']], Brunch: [['Tamago', '$9']], Tea: [['Mochi', '$6']],
  };
  for (const name of names) {
    for (const [dish, price, state] of dishes[name]) {
      const [instance] = (await commit({ name: 'insertInstance', args: { component: main, parent: find('Dishes', find(name).id).id,
        styles: { remove: ['position', 'left', 'top'] } } })).created;
      const doc = entry.store.snapshot(), kids = Object.values(doc.nodes).filter(n => n.parent === instance);
      await commit({ name: 'setText', args: { id: kids.find(n => n.name === 'Name')!.id, text: dish } });
      await commit({ name: 'setText', args: { id: kids.find(n => n.name === 'Price')!.id, text: price } });
      if (state === 'selected') await commit({ name: 'pickState', args: { ids: [instance], state } });
    }
  }
  return { canvas, entry, commit, main, board: (name: string) => find(name).id, pick: async (board: string, state: string) => {
    const doc = entry.store.snapshot(), dishes = find('Dishes', find(board).id).id;
    await commit({ name: 'pickState', args: { ids: Object.values(doc.nodes).filter(n => n.parent === dishes).map(n => n.id), state } });
  } };
}

const shared = (plan: PromotePlan) => plan.files.filter(f => /^src\/(components\/chort\/[^/]+|layouts\/[^/]+)$/.test(f.path)).map(f => [f.path, f.change]);

async function handoff() {
  const draft = await menus();
  const first = { sourceFile: draft.canvas, nodeIds: [draft.board('Lunch')], framework: 'astro', name: 'Menus' };
  const plan = await call('promote-preview', first) as PromotePlan;
  expect(shared(plan)).toEqual([['src/components/chort/DishCard.astro', 'create'], ['src/layouts/Layout.astro', 'create']]);
  const { file } = await call('promote', { ...first, expect: plan.id }) as { file: string };
  await call('trust', { file, astro: true });
  const dir = join(root, file), read = (path: string) => readFile(join(dir, path), 'utf8');
  return { ...draft, file, dir, read, next: (name: string) => ({ sourceFile: draft.canvas, nodeIds: [draft.board(name)], target: { file } }) };
}

it('shares a Draft main as one typed component across pages, updates it for a new variant and never rewrites local edits', async () => {
  const { file, dir, read, next, commit, main, pick } = await handoff();
  const card = await read('src/components/chort/DishCard.astro');
  expect(card).toContain('interface Props {\n  name: string;\n  price: string;\n  state?: "selected";\n  class?: string;\n}');
  expect(card).toContain('<article class:list={["dish-card", className]} data-state={state} {...attrs}>');
  expect(card).toContain('.dish-card[data-state="selected"] {\n    background-color: var(--accent);');
  expect(card).not.toMatch(/position|left:|top:|Ramen/);
  const lunch = await read('src/components/chort/lunch/Lunch.astro');
  expect(lunch).toContain('import DishCard from "../DishCard.astro";');
  expect(lunch).toContain('const dishCards = [\n  { name: "Ramen", price: "$14" },\n  { name: "Udon", price: "$12" },\n  { name: "Gyoza", price: "$8" },\n] satisfies ComponentProps<typeof DishCard>[];');
  expect(lunch).toContain('{dishCards.map((item) => (\n      <DishCard {...item} />\n    ))}');
  expect(await read('src/pages/index.astro')).toContain('import Layout from "../layouts/Layout.astro";');

  // A second board reuses both shared files unchanged and shows its own pick through the variant prop.
  const dinner = await call('promote-preview', next('Dinner')) as PromotePlan;
  expect(shared(dinner)).toEqual([]);
  await call('promote', { ...next('Dinner'), expect: dinner.id });
  expect(await read('src/components/chort/dinner/Dinner.astro')).toContain('{ name: "Katsu", price: "$18", state: "selected" }');
  expect(await read('src/components/chort/DishCard.astro')).toBe(card);

  // A new variant on the main updates the unedited shared file for every page, after a refused stale write.
  await commit({ name: 'editStates', args: { id: main, add: ['sold-out'] } });
  await commit({ name: 'setStyles', args: { ids: [main], set: [['opacity', '0.5']], state: 'sold-out' } });
  await pick('Supper', 'sold-out');
  const supper = await call('promote-preview', next('Supper')) as PromotePlan;
  expect(shared(supper)).toEqual([['src/components/chort/DishCard.astro', 'modify']]);
  expect(supper.warnings).toContain('Updates src/components/chort/DishCard.astro, also used by lunch, dinner.');
  const edited = card.replace('gap: 8px;', 'gap: 10px;');
  await writeFile(join(dir, 'src/components/chort/DishCard.astro'), edited);
  await expect(call('promote', { ...next('Supper'), expect: supper.id })).rejects.toThrow(/out of date/);
  expect(await read('src/components/chort/DishCard.astro')).toBe(edited);
  await writeFile(join(dir, 'src/components/chort/DishCard.astro'), card);
  await call('promote', { ...next('Supper'), expect: supper.id });
  const updated = await read('src/components/chort/DishCard.astro');
  expect(updated).toContain('state?: "selected" | "sold-out";');
  expect(updated).toContain('.dish-card[data-state="sold-out"] {\n    opacity: 0.5;');

  // Local edits stay: an unchanged main keeps the edited file, a changed main forks a new file instead of rewriting it.
  const custom = updated.replace('gap: 8px;', 'gap: 10px;');
  await writeFile(join(dir, 'src/components/chort/DishCard.astro'), custom);
  const brunch = await call('promote-preview', next('Brunch')) as PromotePlan;
  expect(shared(brunch)).toEqual([]);
  expect(brunch.warnings).toContain('Keeps your edits in src/components/chort/DishCard.astro.');
  await call('promote', { ...next('Brunch'), expect: brunch.id });
  await commit({ name: 'setStyles', args: { ids: [main], set: [['border-radius', '16px']] } });
  const tea = await call('promote-preview', next('Tea')) as PromotePlan;
  expect(shared(tea)).toEqual([['src/components/chort/DishCard2.astro', 'create']]);
  expect(tea.warnings).toContain('src/components/chort/DishCard.astro has local edits, so this page uses a new src/components/chort/DishCard2.astro. Merge them when ready.');
  await call('promote', { ...next('Tea'), expect: tea.id });
  expect(await read('src/components/chort/DishCard.astro')).toBe(custom);
  expect(await read('src/components/chort/tea/Tea.astro')).toContain('import DishCard2 from "../DishCard2.astro";');
  expect(await read('src/components/chort/DishCard2.astro')).toContain('border-radius: 16px;');
  const packet = await readFile(join(dir, '.chort-port', tea.items[0].portId, 'PORT.md'), 'utf8');
  expect(packet).toContain('Shared by other pages: src/components/chort/DishCard2.astro, src/layouts/Layout.astro.');
  const manifest = JSON.parse(await read('chort.json'));
  expect(manifest.shared.map((item: { path: string; boards: string[] }) => [item.path, item.boards])).toEqual([
    ['src/components/chort/DishCard2.astro', ['tea']], ['src/layouts/Layout.astro', ['lunch', 'dinner', 'supper', 'brunch', 'tea']],
  ]);
  expect((await readdir(join(dir, 'src/pages'))).sort()).toEqual(['brunch.astro', 'dinner.astro', 'index.astro', 'supper.astro', 'tea.astro']);
  expect(file).toBeTruthy();
}, 120_000);

it('forks instead of changing an unedited shared component when its props change, and rolls the update back on a failed write', async () => {
  const { dir, read, next, commit, entry, main } = await handoff();
  const card = await read('src/components/chort/DishCard.astro');
  await commit({ name: 'insertNodes', args: { parent: main, nodes: [{ type: 'text', name: 'Note', tag: 'p', styles: [], text: 'Spicy' }] } });
  const dinner = await call('promote-preview', next('Dinner')) as PromotePlan;
  expect(shared(dinner)).toEqual([['src/components/chort/DishCard2.astro', 'create']]);
  expect(dinner.warnings).toContain('DishCard changed its props, so this page uses a new src/components/chort/DishCard2.astro and lunch keep the old one.');
  await commit({ name: 'removeNodes', args: { ids: [Object.values(entry.store.snapshot().nodes).find(n => n.name === 'Note' && n.parent === main)!.id] } });
  await commit({ name: 'setStyles', args: { ids: [main], set: [['border-radius', '16px']] } });
  const supper = await call('promote-preview', next('Supper')) as PromotePlan;
  expect(shared(supper)).toEqual([['src/components/chort/DishCard.astro', 'modify']]);
  // A page write that fails after the shared file was rewritten puts the shared file back.
  await symlink(join(dir, 'missing'), join(dir, 'src/pages/supper.astro'));
  await expect(call('promote', { ...next('Supper'), expect: supper.id })).rejects.toThrow(/Refused to overwrite/);
  expect(await read('src/components/chort/DishCard.astro')).toBe(card);
  expect(JSON.parse(await read('chort.json')).boards.map((b: { id: string }) => b.id)).toEqual(['lunch']);
}, 120_000);

it('keeps every earlier shared name for its own main when other mains share its name, alone or ahead of it on a page', async () => {
  const { dir, read, next, commit, entry, board } = await handoff();
  const card = await read('src/components/chort/DishCard.astro');
  const nodes = () => Object.values(entry.store.snapshot().nodes);
  const shelf = nodes().find(n => n.name === 'Components')!.id;
  const dishes = (name: string) => nodes().find(n => n.name === 'Dishes' && n.parent === board(name))!.id;
  // Two more mains called "Dish card", each with its own look.
  const twin = async (border: string) => {
    const [id] = (await commit({ name: 'insertNodes', args: { parent: shelf, nodes: [{ type: 'frame', name: 'Dish card', tag: 'article',
      styles: [['border', border]], children: [{ type: 'text', name: 'Name', tag: 'h2', styles: [], text: 'Dish' }] }] } })).created;
    await commit({ name: 'createComponent', args: { id } });
    return id;
  };
  const place = async (component: string, parent: string, text: string, before?: string) => {
    const [instance] = (await commit({ name: 'insertInstance', args: { component, parent, before } })).created;
    await commit({ name: 'setText', args: { id: nodes().find(n => n.parent === instance)!.id, text } });
  };
  const first = await twin('1px solid var(--ink)'), second = await twin('2px dashed var(--ink)');

  // A later page that only uses another same-named main never takes the earlier file.
  await commit({ name: 'removeNodes', args: { ids: nodes().filter(n => n.parent === dishes('Tea')).map(n => n.id) } });
  await place(first, dishes('Tea'), 'Matcha');
  const tea = await call('promote-preview', next('Tea')) as PromotePlan;
  expect(shared(tea)).toEqual([['src/components/chort/DishCard2.astro', 'create']]);
  await call('promote', { ...next('Tea'), expect: tea.id });
  expect(await read('src/components/chort/DishCard.astro')).toBe(card);

  // A page placing a new same-named main ahead of both known ones imports each file once, keeps local edits and refuses stale writes.
  const custom = card.replace('gap: 8px;', 'gap: 10px;');
  await writeFile(join(dir, 'src/components/chort/DishCard.astro'), custom);
  const firstDish = nodes().find(n => n.parent === dishes('Dinner'))!.id;
  await place(second, dishes('Dinner'), 'Sake', firstDish);
  await place(first, dishes('Dinner'), 'Yuzu', firstDish);
  const dinner = await call('promote-preview', next('Dinner')) as PromotePlan;
  expect(shared(dinner)).toEqual([['src/components/chort/DishCard3.astro', 'create']]);
  expect(dinner.warnings).toContain('Keeps your edits in src/components/chort/DishCard.astro.');
  const twinCard = await read('src/components/chort/DishCard2.astro');
  await writeFile(join(dir, 'src/components/chort/DishCard2.astro'), twinCard + '\n');
  await expect(call('promote', { ...next('Dinner'), expect: dinner.id })).rejects.toThrow(/out of date/);
  await writeFile(join(dir, 'src/components/chort/DishCard2.astro'), twinCard);
  await call('promote', { ...next('Dinner'), expect: dinner.id });
  const page = await read('src/components/chort/dinner/Dinner.astro');
  for (const name of ['DishCard', 'DishCard2', 'DishCard3']) expect(page.split(`import ${name} from "../${name}.astro";`)).toHaveLength(2);
  expect(await read('src/components/chort/DishCard.astro')).toBe(custom);
  expect(await read('src/components/chort/DishCard2.astro')).toBe(twinCard);
  expect(await read('src/components/chort/DishCard3.astro')).toContain('border: 2px dashed var(--ink);');
  const manifest = JSON.parse(await read('chort.json'));
  expect(manifest.shared.map((item: { path: string; boards: string[] }) => [item.path, item.boards])).toEqual([
    ['src/components/chort/DishCard.astro', ['lunch', 'dinner']], ['src/layouts/Layout.astro', ['lunch', 'tea', 'dinner']],
    ['src/components/chort/DishCard2.astro', ['tea', 'dinner']], ['src/components/chort/DishCard3.astro', ['dinner']],
  ]);
}, 120_000);

it.runIf(process.env.CHORT_ASTRO_SMOKE === '1')('builds the shared two-page app with native checks, zero client JS and the Draft look', async () => {
  const { dir, next } = await handoff();
  const dinner = await call('promote-preview', next('Dinner')) as PromotePlan;
  await call('promote', { ...next('Dinner'), expect: dinner.id });
  const npm = (...args: string[]) => promisify(execFile)('npm', args, { cwd: dir, env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' } })
    .catch(({ stdout, stderr }) => { throw Error(`npm ${args.join(' ')}\n${stdout}${stderr}`); });
  await npm('ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund');
  for (const script of ['check', 'lint', 'format:check', 'build']) await npm('run', script);
  const dist = join(dir, 'dist');
  expect(await readdir(dist, { recursive: true })).not.toContainEqual(expect.stringMatching(/\.m?js$/));
  const browser = await puppeteer.launch({ executablePath: findChrome(chromeCandidates(), existsSync)!, headless: true });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 720, height: 360 });
    for (const [html, portId] of [['index.html', 'lunch'], ['dinner/index.html', dinner.items[0].portId]]) {
      const source = await readFile(join(dist, html), 'utf8');
      expect(source).not.toMatch(/<script\b/i);
      await page.goto('file://' + join(dist, html));
      const shot = PNG.sync.read(Buffer.from(await page.screenshot({ clip: { x: 0, y: 0, width: 720, height: 360 } })));
      const draft = PNG.sync.read(await readFile(join(dir, '.chort-port', portId, 'screenshot.png')));
      expect([draft.width, draft.height]).toEqual([720, 360]);
      const diff = pixelmatch(shot.data, draft.data, undefined, 720, 360, { threshold: 0.1 });
      expect(diff / (720 * 360), html).toBeLessThan(0.01);
    }
  } finally { await browser.close(); }
}, 300_000);

it('re-declares existing :root token aliases inside incremental Astro theme blocks without overwriting user theme overrides', async () => {
  const { astroTokens } = await import('../src/core/code/astro-tokens.ts');
  const { mkdir } = await import('node:fs/promises');
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-tokens-')));
  try {
    await mkdir(join(dir, 'src/styles'), { recursive: true });
    await writeFile(join(dir, 'src/styles/tokens.css'), ':root {\n  --bg: #ffffff;\n  --surface: var(--bg);\n  --card: var(--bg);\n}\n\n[data-theme="dark"] {\n  --card: #222222;\n}\n');
    const doc = {
      schema: 2 as const, nextId: 2, pages: {}, nodes: {}, dividers: {}, comments: {}, tokenMeta: {},
      tokens: { '--bg': '#ffffff', '--surface': 'var(--bg)', '--card': 'var(--bg)' },
      themes: { dark: { '--bg': '#111111' } },
    };
    const res = await astroTokens(dir, doc, false);
    const appended = res.css.slice(res.existing.length);
    expect(appended).toContain('[data-theme="dark"]');
    expect(appended).toContain('--bg: #111111;');
    expect(appended).toContain('--surface: var(--bg);');
    expect(appended).not.toContain('--card:');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
