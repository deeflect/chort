import { afterEach, beforeEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type AddressInfo } from 'node:net';
import { createServer as createHttpServer } from 'node:http';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import { createCode } from '../src/core/code/service.ts';
import { digest } from '../src/core/code/source.ts';
import type { Board, EditScope, ImpactBaseline, ImpactReport } from '../src/shared/code.ts';
import { ImpactSections, type ImpactView } from '../src/web/app/code/ImpactPanel.tsx';

// Solid white PNG with an optional black rectangle.
function png(width: number, height: number, box?: { x: number; y: number; width: number; height: number }) {
  const img = new PNG({ width, height });
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = (y * width + x) * 4, dark = box && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height;
    img.data[i] = img.data[i + 1] = img.data[i + 2] = dark ? 0 : 255;
    img.data[i + 3] = 255;
  }
  return new Uint8Array(PNG.sync.write(img));
}

const BUTTON = 'export function Button({ label }: { label: string }) {\n  return <button className="px-4">{label}</button>;\n}\n';
const ANCHOR = 'ui/Button.tsx:2:10';
const views = [{ width: 1280, height: 200 }, { width: 390, height: 200 }];
const boards: Board[] = [
  { id: 'home', name: 'Home', module: 'boards/home.board.tsx', export: 'Home', viewports: views },
  { id: 'settings', name: 'Settings', module: 'boards/settings.board.tsx', export: 'Settings', viewports: views, states: { open: [{ click: 'button' }] } },
  { id: 'about', name: 'About', module: 'boards/about.board.tsx', export: 'About', viewports: views },
];

async function freeCodePort() {
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', () => r()));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  return port;
}
let app: Awaited<ReturnType<typeof createApplication>>, root: string;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-impact-test-')));
  app = await createApplication({ workspace: root, dev: false, port: await freeCodePort() });
});
afterEach(async () => { await app.close(); await rm(root, { recursive: true, force: true }); });

const fakeRuntime = (origin = 'http://127.0.0.1:49999') => ({ start: async () => ({ origin, bundle: 'b' }), status: () => ({ running: true, revision: 1 }), stop: async () => {}, forget: async () => {}, close: async () => {} }) as never;
type Compared = { baseline: ImpactBaseline; report?: ImpactReport };

// Home and Settings render the shared Button, About does not, and lab/Experiment.tsx imports it outside any board.
async function project() {
  const { file } = (await app.api('code/create', { name: 'Impact' })).body as { file: string };
  const dir = join(root, file);
  await mkdir(join(dir, 'lab'));
  const uses = (name: string) => `import { Button } from '../ui/Button.tsx';\nexport function ${name}() { return <main><Button label="Go" /></main>; }\n`;
  await writeFile(join(dir, 'ui/Button.tsx'), BUTTON);
  await writeFile(join(dir, 'boards/home.board.tsx'), uses('Home'));
  await writeFile(join(dir, 'boards/settings.board.tsx'), uses('Settings'));
  await writeFile(join(dir, 'boards/about.board.tsx'), 'export function About() { return <main><a href="#">Docs</a></main>; }\n');
  await writeFile(join(dir, 'system/button.preview.tsx'), uses('ButtonPreview'));
  await writeFile(join(dir, 'lab/Experiment.tsx'), uses('Experiment'));
  await writeFile(join(dir, 'chort.json'), JSON.stringify({
    version: 1, boards,
    system: { elements: [{ id: 'button', name: 'Button', module: 'system/button.preview.tsx', export: 'ButtonPreview', source: 'ui/Button.tsx' }] },
  }));
  return { file, dir };
}

it('compares a disk edit through the CLI and keeps the baseline after an incomplete replay', async () => {
  const { file, dir } = await project();
  const source = 'ui/Button.tsx';
  const cli = join(process.cwd(), 'bin/chort.mjs');
  const run = (...args: string[]) => promisify(execFile)(process.execPath, [cli, 'code', 'impact', ...args, '--json'], {
    cwd: dir, env: { ...process.env, CHORT_PORT: String(app.port) },
  });
  for (const invalid of [[], ['../Button.tsx'], [join(dir, source)], ['C:\\Button.tsx'], ['ui/../Button.tsx']]) {
    await expect(run(...invalid)).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('project-relative SOURCE') });
  }
  await expect(run(source, '--compare', '--baseline')).rejects.toThrow(/only one/);
  await expect(run(source, '--baseline', '--final')).rejects.toThrow(/Unexpected --final/);
  await expect(run(source)).rejects.toThrow(/Trust/);
  await app.api('code/trust', { file });
  const scope = JSON.parse((await run(source, '--file', file)).stdout);
  expect(scope).toMatchObject({ source, boards: ['home', 'settings'], coverage: 'partial', uncovered: ['lab/Experiment.tsx'], replays: 6 });
  expect(scope.baseline).toBeUndefined();
  expect((await app.api('code/status', { file })).body).toMatchObject({ running: false });

  // Run the real preview offline. Vite resolves its own dependencies from the parent workspace.
  await symlink(join(process.cwd(), 'node_modules'), join(root, 'node_modules'));
  for (const pkg of ['vite', 'react', 'react-dom', 'scheduler']) {
    await cp(join(process.cwd(), 'node_modules', pkg), join(dir, 'node_modules', pkg), { recursive: true });
  }
  await writeFile(join(dir, 'tokens.css'), '@media (max-width: 500px) { .settings .wide { width: 600px; } }');
  const settings = join(dir, 'boards/settings.board.tsx');
  await writeFile(settings, (await readFile(settings, 'utf8')).replace('<main>', '<main className="settings">'));
  await expect(run(source, '--compare')).rejects.toThrow(/Capture a baseline/);
  const { baseline } = JSON.parse((await run(source, '--baseline', '--file', dir)).stdout);
  expect(baseline).toMatchObject({ source, replays: 6, skipped: 0 });
  await expect(run('boards/about.board.tsx', '--compare')).rejects.toThrow(/baseline is for ui\/Button.tsx/);

  const manifest = join(dir, 'chort.json'), saved = await readFile(manifest, 'utf8');
  const missingState = JSON.parse(saved);
  delete missingState.boards[1].states;
  await writeFile(manifest, JSON.stringify(missingState));
  const failed = await run(source, '--compare').catch(error => error);
  expect(failed.code).toBe(1);
  const partial = JSON.parse(failed.stdout);
  expect(partial).toMatchObject({ ok: false, changed: 0, uncompared: 2, baseline });
  expect(partial.report.shots.slice(-2)).toMatchObject(views.map(viewport => ({
    viewport, status: 'uncompared', state: 'open', error: 'State is no longer declared',
  })));
  await writeFile(manifest, saved);
  await writeFile(join(dir, source), BUTTON.replace('px-4', 'wide'));
  const { stdout } = await run(source, '--compare');
  expect(stdout).not.toContain('data:image');
  const result = JSON.parse(stdout);
  expect(result).toMatchObject({ ok: true, changed: 2, uncompared: 0, baseline });
  expect(result.report.rev).not.toBe(baseline.rev);
  const shots = result.report.shots as (ImpactReport['shots'][number] & { status: string })[];
  expect(shots.every(s => !s.before && !s.after)).toBe(true);
  expect(shots.filter(s => s.status === 'changed').map(s => [s.boardId, s.viewport.width, s.state])).toEqual([
    ['settings', 390, undefined], ['settings', 390, 'open'],
  ]);
  expect(shots.filter(s => s.status === 'unchanged')).toHaveLength(4);
  expect(shots.some(s => s.boardId === 'about')).toBe(false);
}, 120000);

it('scopes a shared Button edit to its two consumers and exposes a mobile-only regression that undo clears', async () => {
  const { file, dir } = await project();

  const reviewed: { id: string; width: number; steps: number; format?: string; fullPage?: boolean }[] = [];
  let touchDuringRun = false;
  const service = createCode({
    files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: [],
    runtime: fakeRuntime(),
    reviewBoard: async (url, view, steps, format, _browser, _thumb, fullPage) => {
      const id = url.pathname.split('/').pop()!;
      reviewed.push({ id, width: view.width, steps: steps.length, format, fullPage });
      if (touchDuringRun) await writeFile(join(dir, 'ui/Extra.tsx'), 'export const extra = 1;\n');
      // The edited Button only breaks the narrow Settings screen.
      const edited = await readFile(join(dir, 'ui/Button.tsx'), 'utf8') !== BUTTON;
      const box = edited && id === 'settings' && view.width === 390 ? { x: 40, y: 60, width: 100, height: 30 } : undefined;
      return { errors: [], findings: [], bytes: png(view.width, 200, box), thumbnail: undefined, boardThumbnail: undefined };
    },
  });
  const call = <T,>(action: string, args: Record<string, unknown> = {}) => service.call(action, { file, ...args }) as Promise<T>;
  try {
    await expect(call('impact', { source: 'ui/Button.tsx' })).rejects.toThrow('Trust');
    await expect(call('compare', { source: 'ui/Button.tsx', baseline: true })).rejects.toThrow('Trust');
    await call('trust');

    expect(await call<EditScope>('impact', { source: 'ui/Button.tsx' })).toEqual({
      source: 'ui/Button.tsx', item: { id: 'button', kind: 'element', name: 'Button' },
      boards: ['home', 'settings'], uncovered: ['lab/Experiment.tsx'], coverage: 'partial', replays: 6, skipped: 0,
    });
    expect(await call<EditScope>('impact', { source: 'boards/about.board.tsx' })).toMatchObject({ boards: ['about'], uncovered: [], coverage: 'known', replays: 2 });
    await expect(call('impact', { source: '../outside.tsx' })).rejects.toThrow();
    await expect(call('impact', { source: 'ui/Missing.tsx' })).rejects.toThrow();
    await expect(call('compare')).rejects.toThrow('Capture a baseline');
    expect(reviewed).toEqual([]);

    const { baseline } = await call<Compared>('compare', { source: 'ui/Button.tsx', baseline: true });
    expect(baseline).toMatchObject({ source: 'ui/Button.tsx', replays: 6, skipped: 0 });
    // Declared widths and states of the two consumers, full page; the unrelated board is never rendered.
    expect(reviewed.map(r => `${r.id} ${r.width} ${r.steps}`).sort()).toEqual(['home 1280 0', 'home 390 0', 'settings 1280 0', 'settings 1280 1', 'settings 390 0', 'settings 390 1']);
    expect(reviewed.every(r => r.format === 'png' && r.fullPage === true)).toBe(true);
    expect((await call<EditScope>('impact', { source: 'boards/about.board.tsx' })).baseline).toEqual(baseline);

    reviewed.length = 0;
    await expect(call('compare', { source: 'boards/about.board.tsx' })).rejects.toThrow('Saved baseline is for ui/Button.tsx');
    expect(reviewed).toEqual([]);
    const clean = await call<Compared>('compare');
    expect(clean.report!.shots.map(s => s.diffPixels)).toEqual([0, 0, 0, 0, 0, 0]);

    const edit = await call<{ conflict: boolean; hash: string; revert: string }>('style', { source: ANCHOR, hash: digest(BUTTON), prop: 'padding-x', value: '24px' });
    expect(edit.conflict).toBe(false);
    reviewed.length = 0;
    const after = await call<Compared>('compare');
    expect(reviewed.some(r => r.id === 'about')).toBe(false);
    const changed = after.report!.shots.filter(s => s.diffPixels > 0);
    expect(changed.map(s => [s.boardId, s.viewport.width, s.state])).toEqual([['settings', 390, undefined], ['settings', 390, 'open']]);
    expect(changed[0]).toMatchObject({ diffPct: 3.8, diffPixels: 3000, region: { x: 40, y: 60, width: 100, height: 30 } });
    expect(after.report!.shots.filter(s => s.boardId === 'home' || s.viewport.width === 1280).every(s => s.diffPixels === 0 && !s.before && !s.error)).toBe(true);
    // Crops cover the changed region plus padding, at the same place in both renders.
    const [before, crop] = [changed[0].before!, changed[0].after!].map(url => PNG.sync.read(Buffer.from(url.replace('data:image/png;base64,', ''), 'base64')));
    expect([before.width, before.height, crop.width, crop.height]).toEqual([148, 78, 148, 78]);
    expect([before.data[(24 * 148 + 24) * 4], crop.data[(24 * 148 + 24) * 4], crop.data[0]]).toEqual([255, 0, 255]);

    // The guarded revert restores the original bytes and the comparison comes back clean.
    await expect(call('style', { source: ANCHOR, hash: 'stale', revert: edit.revert })).resolves.toEqual({ conflict: true });
    expect(await call('style', { source: ANCHOR, hash: edit.hash, revert: edit.revert })).toMatchObject({ conflict: false });
    expect(await readFile(join(dir, 'ui/Button.tsx'), 'utf8')).toBe(BUTTON);
    expect((await call<Compared>('compare')).report!.shots.every(s => s.diffPixels === 0)).toBe(true);

    // A project that moves while rendering leaves no baseline behind.
    touchDuringRun = true;
    await expect(call('compare', { source: 'ui/Button.tsx', baseline: true })).rejects.toThrow('Project changed during the baseline');
    touchDuringRun = false;
    expect((await call<EditScope>('impact', { source: 'ui/Button.tsx' })).baseline).toBeUndefined();
  } finally {
    await service.close();
  }
});

it('finds a wrap that only happens at the narrow width in real renders and leaves the other consumer clean', async () => {
  const { file, dir } = await project();
  const requested: string[] = [];
  // The edit drops nowrap from the Button: only the long Settings label on the narrow screen reflows.
  const pages = createHttpServer(async (req, res) => {
    const id = new URL(req.url!, 'http://127.0.0.1').pathname.split('/').pop()!;
    requested.push(id);
    const edited = await readFile(join(dir, 'ui/Button.tsx'), 'utf8') !== BUTTON;
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end(`<html data-chort-ready="true"><head><style>body{margin:0;font:16px/20px monospace}main{padding:24px}a{display:block;margin-bottom:16px}`
      + `button{display:block;max-width:100%;overflow:hidden;padding:8px 16px;font:inherit;${edited ? '' : 'white-space:nowrap;'}}</style></head>`
      + `<body><div id="root"><main><a href="#">Docs</a><button>${id === 'settings' ? 'Save notification preferences for this workspace' : 'Go'}</button><p>Footer</p></main></div></body></html>`);
  });
  await new Promise<void>(r => pages.listen(0, '127.0.0.1', () => r()));
  const service = createCode({
    files: app.files, state: app.state, template: join(process.cwd(), 'templates/code'), parents: [],
    runtime: fakeRuntime('http://127.0.0.1:' + (pages.address() as AddressInfo).port),
  });
  const call = <T,>(action: string, args: Record<string, unknown> = {}) => service.call(action, { file, ...args }) as Promise<T>;
  try {
    await call('trust');
    await call('compare', { source: 'ui/Button.tsx', baseline: true });
    expect((await call<Compared>('compare')).report!.shots.every(s => s.diffPixels === 0)).toBe(true);
    expect((await call<{ conflict: boolean }>('style', { source: ANCHOR, hash: digest(BUTTON), prop: 'padding-x', value: '24px' })).conflict).toBe(false);
    const { report } = await call<Compared>('compare');
    const changed = report!.shots.filter(s => s.diffPixels > 0 || s.error);
    expect(changed.map(s => [s.boardId, s.viewport.width, s.state, s.error])).toEqual([['settings', 390, undefined, undefined], ['settings', 390, 'open', undefined]]);
    // The link above the Button is outside the changed region; the crop starts at the Button.
    expect(changed[0].region!.y).toBeGreaterThanOrEqual(24 + 20 + 16);
    expect(changed[0].before).toMatch(/^data:image\/png;base64,/);
    expect(requested).not.toContain('about');
  } finally {
    await service.close();
    await new Promise(r => pages.close(r));
  }
}, 120000);

it('shows scope, unknown coverage and undo scope before an edit, then changed crops with a way to open each state', () => {
  const scope: EditScope = { source: 'ui/Button.tsx', boards: ['home', 'settings'], uncovered: ['lab/Experiment.tsx'], coverage: 'partial', replays: 6, skipped: 2 };
  const view = (extra: Partial<ImpactView>): ImpactView => ({
    scope, baseline: null, report: null, stale: false, busy: '', capture: () => {}, compare: () => {}, instances: 3, jumpShot: () => {}, ...extra,
  });
  const pick = { boardId: 'home', source: 'ui/Button.tsx:2:10', instanceHint: 0, rect: { x: 0, y: 0, width: 1, height: 1 }, styles: {}, tokens: {} };
  const render = (impact: ImpactView, withPick = true) => renderToStaticMarkup(createElement(ImpactSections, {
    impact, pick: withPick ? pick : null, boards, onJumpBoard: () => {}, canUndo: true, undo: () => {},
  }));

  const before = render(view({}));
  expect(before).toContain('ui/Button.tsx:2:10');
  expect(before).toContain('Affects 2 boards · 3 instances here');
  expect(before).toMatch(/Home[\s\S]*Settings/);
  expect(before).not.toContain('About');
  expect(before).toContain('Unknown coverage · 1 file outside boards');
  expect(before).toContain('lab/Experiment.tsx');
  expect(before).toContain('Undo covers Inspector edits across all boards');
  expect(before).toContain('Compare before and after');
  expect(before).toContain('Captures 6 renders');
  expect(before).toContain('2 renders skipped');
  expect(before).not.toContain('Before and after</h3>');
  // A file only one board renders gets no scope section.
  expect(render(view({ scope: { ...scope, boards: ['about'], uncovered: [], coverage: 'known' }, instances: 1 }))).toBe('');

  const baseline: ImpactBaseline = { source: 'ui/Button.tsx', rev: 'r1', at: '2026-12-15T00:00:00.000Z', replays: 6, skipped: 0 };
  const report: ImpactReport = { rev: 'r2', shots: [
    { boardId: 'home', viewport: views[0], diffPct: 0, diffPixels: 0 },
    { boardId: 'home', viewport: views[1], diffPct: 0, diffPixels: 0 },
    { boardId: 'settings', viewport: views[0], diffPct: 0, diffPixels: 0 },
    { boardId: 'settings', viewport: views[1], state: 'open', diffPct: 0, diffPixels: 12, region: { x: 1, y: 2, width: 3, height: 4 }, before: 'data:image/png;base64,AAAA', after: 'data:image/png;base64,BBBB' },
  ] };
  // The comparison stays visible without a selection, after jumping to another board.
  const after = render(view({ baseline, report, stale: true }), false);
  expect(after).not.toContain('Edit scope');
  expect(after).toMatch(/Home<\/span><span class="code-health-status is-pass"><i aria-hidden="true"><\/i>Unchanged/);
  expect(after).toContain('1 of 2 changed');
  expect(after).toContain('390 · open');
  expect(after).toContain('src="data:image/png;base64,AAAA" alt="Settings 390 open before"');
  expect(after).toContain('src="data:image/png;base64,BBBB" alt="Settings 390 open after"');
  expect(after).toContain('&lt;0.1% of pixels differ');
  expect(after).toContain('Open state');
  expect(after).toContain('Undo last edit');
  expect(after).toContain('Source changed. Compare again.');
  expect(after.match(/<article/g)).toHaveLength(1);
});

it('reports transitive uncovered importers as unknown coverage', async () => {
  const { fileConsumers } = await import('../src/core/code/graph.ts');
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-transitive-')));
  try {
    await mkdir(join(dir, 'src/ui'), { recursive: true });
    await mkdir(join(dir, 'src/components'), { recursive: true });
    await mkdir(join(dir, 'src/pages'), { recursive: true });
    await writeFile(join(dir, 'src/ui/Button.tsx'), 'export const Button = () => <button />;');
    await writeFile(join(dir, 'src/components/Card.tsx'), 'import { Button } from "../ui/Button"; export const Card = () => <Button />;');
    await writeFile(join(dir, 'src/pages/Home.tsx'), 'import { Card } from "../components/Card"; export default function Home() { return <Card />; }');
    await writeFile(join(dir, 'src/pages/Settings.tsx'), 'import { Card } from "../components/Card"; export default function Settings() { return <Card />; }');
    const manifest = { version: 1 as const, boards: [{ id: 'home', name: 'Home', module: 'src/pages/Home.tsx', export: 'default', viewports: [{ width: 1280, height: 800 }] }] };
    const res = await fileConsumers(dir, manifest, 'src/ui/Button.tsx');
    expect(res).toEqual({ boards: ['home'], uncovered: ['src/pages/Settings.tsx'] });
  } finally { await rm(dir, { recursive: true, force: true }); }
});
