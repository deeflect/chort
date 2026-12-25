import { afterEach, beforeEach, expect, it } from 'vitest';
import { constants } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PNG } from 'pngjs';
import { createApplication } from '../src/core/main.ts';
import { identity } from '../src/core/code/manifest.ts';
import { createRuntimes } from '../src/core/code/runtime.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import { withReviewBrowser } from '../src/core/worker/code-board.ts';
import type { RepoSetup } from '../src/shared/code.ts';

// CHORT_ASTRO_SITE may point at a folder whose node_modules holds astro, @astrojs/react, react, react-dom and @astrojs/check.
// The fixture is always a fresh temporary site: it copies that node_modules in as real files and never writes to the folder.
// Without it, the site borrows this repo's packages as real copies, since the runner refuses links out of the project.
const installed = process.env.CHORT_ASTRO_SITE;
let app: Awaited<ReturnType<typeof createApplication>>, root: string, repo: string, port: number;
const vitest = process.env.VITEST;
beforeEach(async () => {
  // Astro's dev server stands down when it finds a test runner. The preview child must not inherit that.
  delete process.env.VITEST;
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'chort-astro-project-')));
  root = join(dir, 'workspace'); repo = join(dir, 'site');
  await mkdir(root);
  const socket = createServer();
  await new Promise<void>(r => socket.listen(0, '127.0.0.1', r));
  port = (socket.address() as AddressInfo).port;
  await new Promise<void>(r => socket.close(() => r()));
  app = await createApplication({ workspace: root, dev: false, port });
});
afterEach(async () => { process.env.VITEST = vitest; await app.close(); await rm(dirname(root), { recursive: true, force: true }); });

const call = async (action: string, args: Record<string, unknown>) => (await app.api('code/' + action, args)).body;
const down = (origin: string) => fetch(origin).then(() => false, () => true);

async function copyPackages(names: string[], to = repo) {
  const from = join(process.cwd(), 'node_modules'), seen = new Set<string>();
  const visit = async (dir: string, top?: string) => {
    if (top) { if (seen.has(top)) return; seen.add(top); }
    const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
    for (const dep of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies })) {
      const nested = join(dir, 'node_modules', dep);
      if (await stat(join(nested, 'package.json')).then(() => true, () => false)) await visit(nested);
      else if (await stat(join(from, dep, 'package.json')).then(() => true, () => false)) await visit(join(from, dep), dep);
    }
  };
  for (const name of names) await visit(join(from, name), name);
  for (const name of seen) await cp(join(from, name), join(to, 'node_modules', name), { recursive: true, mode: constants.COPYFILE_FICLONE });
}

const page = (title: string) => `---
import Counter from '@c/Counter.tsx';
import Card from '../components/Card.astro';
const flag = typeof __SITE_FLAG__ === 'undefined' ? 'static' : __SITE_FLAG__;
---
<html lang="en"><head><meta charset="utf-8"><title>Site</title></head>
<body>
  <h1 id="title">${title}</h1>
  <p id="flag">{flag}</p>
  <p id="path">{Astro.url.pathname}</p>
  <Card title="Island"><Counter client:load label="Clicks" /></Card>
  <p id="script">waiting</p>
  <script>
    import { stamp } from '../stamp.ts';
    document.getElementById('script')!.textContent = stamp(location.pathname);
  </script>
</body></html>
<style>h1 { color: rebeccapurple }</style>
`;
const counter = (suffix: string) => `import { useState } from 'react';
export default function Counter({ label }: { label: string }) {
  const [count, setCount] = useState(0);
  return <button id="counter" onClick={() => setCount(count + 1)}>{label}${suffix}: {count}</button>;
}
`;
const SITE: Record<string, string> = {
  'package.json': JSON.stringify({ name: 'site', type: 'module', private: true, dependencies: { astro: '^7.4.12', '@astrojs/react': '^7.1.9', react: '^19.3.1', 'react-dom': '^19.3.1' } }),
  // The site asks for every network interface and leaves a marker when its config runs.
  'astro.config.mjs': `import { writeFileSync } from 'node:fs';
import { defineConfig } from 'astro/config';
import react from '@astrojs/react';
writeFileSync(new URL('./config-ran.txt', import.meta.url), 'ran');
export default defineConfig({
  server: { host: true, open: true },
  integrations: [react(), { name: 'late-host', hooks: { 'astro:config:setup': ({ updateConfig }) => { updateConfig({ server: { host: '0.0.0.0' } }); } } }],
  vite: { define: { __SITE_FLAG__: JSON.stringify('from-config') }, resolve: { alias: { '@c': new URL('./src/components', import.meta.url).pathname } } },
});
`,
  'tsconfig.json': JSON.stringify({ extends: 'astro/tsconfigs/strict', include: ['.astro/types.d.ts', '**/*'], exclude: ['dist'], compilerOptions: { jsx: 'react-jsx', jsxImportSource: 'react', paths: { '@c/*': ['./src/components/*'] } } }),
  'src/env.d.ts': 'declare const __SITE_FLAG__: string;\n',
  'src/stamp.ts': "export const stamp = (path: string): string => 'script ran at ' + path;\n",
  'src/components/Counter.tsx': counter(''),
  'src/components/Card.astro': '<section class="card"><h2>{Astro.props.title}</h2><slot /></section>\n',
  'src/pages/index.astro': page('Hello'),
  'src/pages/plain.astro': "<p>{typeof __SITE_FLAG__ === 'undefined' ? 'static' : __SITE_FLAG__}</p>\n",
  'src/pages/blog/[slug].astro': '<p>dynamic</p>\n',
};

async function makeSite(to = repo) {
  for (const [name, text] of Object.entries(SITE)) { await mkdir(dirname(join(to, name)), { recursive: true }); await writeFile(join(to, name), text); }
  if (installed) await cp(join(installed, 'node_modules'), join(to, 'node_modules'), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE });
  else await copyPackages(['astro', '@astrojs/react', 'react', 'react-dom', 'vite'], to);
}

it('runs a site’s own Astro config, React island and page script only after a separate project grant, on loopback, and shuts it down', async () => {
  await makeSite();
  const ran = () => stat(join(repo, 'config-ran.txt')).then(() => true, () => false);
  const grants = () => Object.values(app.state.get().codeTrust ?? {});

  const setup = await call('setup-inspect', { root: repo }) as RepoSetup;
  expect(setup.blockers).toEqual([]);
  expect(setup.project).toEqual({ config: 'astro.config.mjs', packages: ['@astrojs/react'] });
  const index = setup.candidates.find(c => c.module === 'src/pages/index.astro')!, tsx = setup.candidates.find(c => c.module.endsWith('Counter.tsx'))!;
  const plain = setup.candidates.find(c => c.module === 'src/pages/plain.astro')!;
  const open = (pick: typeof index, extra: Record<string, unknown>) =>
    call('setup-open', { root: repo, identity: setup.identity, plan: pick.plan, module: pick.module, export: pick.export, trust: true, ...extra }) as Promise<{ file: string }>;

  // No grant is implied: not by a missing Astro approval, not for a React export, not from a local tool without the app's origin.
  await expect(open(index, { project: true })).rejects.toThrow(/Astro server code/);
  await expect(open(tsx, { astro: true, project: true })).rejects.toThrow(/Only an Astro page/);
  expect(await app.files.list()).toEqual([]);
  const post = (method: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

  // Static approval alone previews markup and never loads the config.
  const { file: staticFile } = await open(plain, { astro: true });
  expect(grants()).toMatchObject([{ link: { astro: true } }]);
  expect(grants()[0].link).not.toHaveProperty('project');
  type Started = { origin: string; boards: { id: string; url: string }[] };
  const start = (target: string) => call('start', { file: target }) as Promise<Started>;
  const staticBoard = new URL((await start(staticFile)).boards[0].url);
  const staticHtml = await (await fetch(staticBoard)).text();
  expect(staticHtml).toMatch(/<p[^>]*>static<\/p>/);
  expect(staticHtml).not.toContain('astro-island');
  expect(await ran()).toBe(false);
  for (const headers of [{}, { origin: 'https://example.com' }] as Record<string, string>[]) {
    expect((await post('code/trust', { file: staticFile, astro: true, project: true }, headers)).status).toBe(403);
  }
  await call('trust', { file: staticFile });
  expect(grants()[0].link).not.toHaveProperty('project');
  expect((await call('status', { file: staticFile }) as { running: boolean }).running).toBe(false);
  await call('start', { file: staticFile });
  expect(await ran()).toBe(false);
  await call('stop', { file: staticFile });

  // The project grant belongs to one bundle and one folder identity.
  const { file } = await open(index, { astro: true, project: true });
  expect(grants().map(grant => grant.link?.project)).toEqual([undefined, true]);
  const { origin, boards: [{ id: boardId, url }] } = await start(file);
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(await ran()).toBe(true);
  expect((await start(file)).origin).toBe(origin);
  expect(await call('status', { file })).toMatchObject({ running: true, origin });
  // Both previews of this folder share one runner, each on its own origin.
  const again = new URL((await start(staticFile)).boards[0].url), staticOrigin = again.origin;
  expect(new URL(url).origin).toBe(origin);
  expect(staticOrigin).not.toBe(origin);
  // One bundle's grant does not carry over to another bundle of the same folder.
  expect((await fetch(new URL(again.pathname + again.search, origin), { redirect: 'manual' })).status).toBe(400);
  expect((await fetch(new URL(new URL(url).pathname + new URL(url).search, staticOrigin))).status).toBe(400);
  const lan = Object.values(networkInterfaces()).flat().find(net => net && net.family === 'IPv4' && !net.internal)?.address;
  if (lan) expect(await down(`http://${lan}:${new URL(origin).port}`)).toBe(true);
  expect((await fetch(new URL('/__board/index?parent=https://example.com', origin), { redirect: 'manual' })).status).toBe(400);

  await withReviewBrowser(async browser => {
    const tab = await browser.newPage();
    const errors: string[] = [];
    tab.on('pageerror', error => errors.push(String(error)));
    await tab.goto(url);
    await tab.waitForSelector('html[data-chort-ready=true]');
    const text = (selector: string) => tab.$eval(selector, node => node.textContent);
    expect(new URL(tab.url()).pathname).toBe('/');
    expect(await text('#flag')).toBe('from-config');
    expect(await text('#path')).toBe('/');
    expect(await text('#script')).toBe('script ran at /');
    expect(await text('#counter')).toBe('Clicks: 0');
    await tab.click('#counter');
    await tab.click('#counter');
    expect(await text('#counter')).toBe('Clicks: 2');
    expect(await tab.$eval('#counter', node => node.getAttribute('data-chort-src'))).toBe('src/components/Counter.tsx:4:10');
    expect(await tab.$eval('#title', node => node.getAttribute('data-chort-src'))).toBe('src/pages/index.astro:8:3');
    expect(await tab.$eval('.card', node => node.getAttribute('data-chort-src'))).toBe('src/components/Card.astro:1:1');
    // Source edits reach the open page through the project's own dev server.
    await writeFile(join(repo, 'src/pages/index.astro'), page('Bye'));
    await tab.waitForFunction(() => document.querySelector('#title')?.textContent === 'Bye', { timeout: 10000 });
    await writeFile(join(repo, 'src/components/Counter.tsx'), counter('!'));
    await tab.waitForFunction(() => document.querySelector('#counter')?.textContent?.startsWith('Clicks!'), { timeout: 10000 });
    await tab.reload();
    await tab.waitForSelector('html[data-chort-ready=true]');
    expect(await text('#counter')).toBe('Clicks!: 0');
    expect(errors).toEqual([]);
  });

  const shot = await call('capture', { file, boardId, steps: [{ click: '#counter' }], format: 'png' }) as { path: string };
  expect((await stat(shot.path)).size).toBeGreaterThan(500);
  const source = 'src/components/Counter.tsx:4:10';
  const { id } = await call('comment', { file, boardId, source, text: 'Rename the button' }) as { id: string };
  expect(await call('selection', { file, threadId: id })).toMatchObject({ source, scope: { boards: [boardId] } });
  // Astro's own checker runs only where the site installed it. Otherwise the result says what was left out.
  const checked = await call('check', { file, boardId }) as { validation: string; diagnostics: string };
  if (installed) expect(checked).toMatchObject({ validation: 'astro check', diagnostics: '' });
  else expect(checked.validation).toMatch(/^TS files only/);
  const blog = JSON.parse(await readFile(join(root, file, 'chort.json'), 'utf8'));
  blog.boards[0].module = 'src/pages/blog/[slug].astro';
  await writeFile(join(root, file, 'chort.json'), JSON.stringify(blog));
  expect(await (await fetch(url, { redirect: 'manual' })).text()).toContain('no fixed route');

  // Linking again is a new decision, and stopping leaves no server behind.
  await call('stop', { file });
  expect(await Promise.all([down(origin), down(staticOrigin)])).toEqual([true, true]);
  expect(await call('status', { file })).toMatchObject({ running: false, origin: null });
  await call('link', { file, root: repo });
  expect(grants()[1].link).not.toHaveProperty('project');
  expect(grants()[1].link).not.toHaveProperty('astro');
}, 180_000);

it('lets the owner of a trusted Astro project opt into project mode and back to static, for a linked site and a standalone project', async () => {
  await makeSite();
  const post = (method: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}/api/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const grant = (file: string) => identityOf(file).then(stamp => app.state.get().codeTrust?.[stamp]);
  const identityOf = async (file: string) => { const s = await stat(join(root, file), { bigint: true }); return [s.dev, s.ino, s.birthtimeNs / 1_000_000_000n].join(':'); };
  const ran = (dir: string) => stat(join(dir, 'config-ran.txt')).then(() => true, () => false);
  type Mode = { project: boolean; root: string; identity: string; config: string | null; packages: string[] };
  const mode = async (file: string) => (await call('open', { file }) as { projectMode?: Mode }).projectMode;
  const html = async (file: string) => { const started = await call('start', { file }) as { origin: string; boards: { url: string }[] }; return { origin: started.origin, text: await (await fetch(started.boards[0].url)).text() }; };
  const sources = async (dir: string) => Promise.all(Object.keys(SITE).map(name => readFile(join(dir, name), 'utf8')));

  const setup = await call('setup-inspect', { root: repo }) as RepoSetup;
  const pick = (module: string) => setup.candidates.find(c => c.module.endsWith(module))!;
  const open = async (module: string, extra: Record<string, unknown>) =>
    (await call('setup-open', { root: repo, identity: setup.identity, plan: pick(module).plan, module: pick(module).module, export: pick(module).export, trust: true, ...extra }) as { file: string }).file;

  // A linked site opened static says so, with the folder and site code the option would run.
  const linked = await open('src/pages/plain.astro', { astro: true });
  const before = await grant(linked);
  expect(await mode(linked)).toEqual({ project: false, root: repo, identity: setup.identity, config: 'astro.config.mjs', packages: ['@astrojs/react'] });
  const staticRun = await html(linked);
  expect(staticRun.text).toMatch(/<p[^>]*>static<\/p>/);

  // Not from a local tool, not from another site, not for a folder other than the one reviewed, not for React only or untrusted projects.
  for (const headers of [{}, { origin: 'https://example.com' }] as Record<string, string>[]) {
    expect((await post('code/project-mode', { file: linked, project: true, identity: setup.identity }, headers)).status).toBe(403);
  }
  await expect(call('project-mode', { file: linked, project: true, identity: 'another-folder' })).rejects.toThrow(/folder changed/);
  await expect(call('project-mode', { file: linked, project: 'yes', identity: setup.identity })).rejects.toThrow();
  const reactOnly = await open('Counter.tsx', {});
  expect(await mode(reactOnly)).toBeUndefined();
  await expect(call('project-mode', { file: reactOnly, project: true, identity: setup.identity })).rejects.toThrow(/already runs Astro pages/);
  // Leaving the dialog sends nothing, so every refusal above leaves the grant, the runner and the folder as they were.
  expect(await grant(linked)).toEqual(before);
  expect(await call('status', { file: linked })).toMatchObject({ running: true, origin: staticRun.origin });
  expect(await ran(repo)).toBe(false);

  // Opting in keeps the link and its folder grant, stops the static runner and starts the site's own server.
  expect(await call('project-mode', { file: linked, project: true, identity: setup.identity })).toEqual({ project: true });
  expect(await grant(linked)).toEqual({ ...before, link: { ...before!.link, project: true } });
  expect((await grant(reactOnly))!.link).not.toHaveProperty('project');
  expect(await down(staticRun.origin)).toBe(true);
  expect(await call('status', { file: linked })).toMatchObject({ running: false });
  expect((await mode(linked))!.project).toBe(true);
  const projectRun = await html(linked);
  expect(projectRun.text).toContain('from-config');
  expect(await ran(repo)).toBe(true);
  // The island page of the same site hydrates through the project's React integration.
  const manifest = JSON.parse(await readFile(join(root, linked, 'chort.json'), 'utf8'));
  await writeFile(join(root, linked, 'chort.json'), JSON.stringify({ ...manifest, boards: [{ ...manifest.boards[0], module: 'src/pages/index.astro' }] }));
  expect((await html(linked)).text).toContain('astro-island');
  await writeFile(join(root, linked, 'chort.json'), JSON.stringify(manifest));

  // Back to static needs no origin, stops the project server and leaves the site's source as written.
  expect((await post('code/project-mode', { file: linked, project: false, identity: setup.identity })).status).toBe(200);
  expect(await grant(linked)).toEqual(before);
  expect(await down(projectRun.origin)).toBe(true);
  expect((await mode(linked))!.project).toBe(false);
  expect((await html(linked)).text).toMatch(/<p[^>]*>static<\/p>/);
  expect(await sources(repo)).toEqual(Object.values(SITE));
  await call('stop', { file: linked });

  // A standalone Astro project gets the same choice only once it is trusted.
  const native = 'native.chort-code', dir = join(root, native);
  await makeSite(dir);
  await writeFile(join(dir, 'chort.json'), JSON.stringify({ ...manifest, linkedRoot: undefined }));
  const stamp = await identityOf(native);
  expect(await mode(native)).toBeUndefined();
  await expect(call('project-mode', { file: native, project: true, identity: stamp })).rejects.toThrow(/Trust this Code project first/);
  await call('trust', { file: native, astro: true });
  expect(await mode(native)).toEqual({ project: false, root: dir, identity: stamp, config: 'astro.config.mjs', packages: ['@astrojs/react'] });
  expect((await html(native)).text).toMatch(/<p[^>]*>static<\/p>/);
  expect(await ran(dir)).toBe(false);
  await call('project-mode', { file: native, project: true, identity: stamp });
  expect(await grant(native)).toEqual({ identity: stamp, astro: true, project: true });
  const nativeRun = await html(native);
  expect(nativeRun.text).toContain('from-config');
  expect(await ran(dir)).toBe(true);
  await call('project-mode', { file: native, project: false, identity: stamp });
  expect(await grant(native)).toEqual({ identity: stamp, astro: true });
  expect(await down(nativeRun.origin)).toBe(true);
  expect((await html(native)).text).toMatch(/<p[^>]*>static<\/p>/);
  expect(await sources(dir)).toEqual(Object.values(SITE));
  // Removing trust removes the choice with it.
  await call('trust', { file: native, trusted: false });
  expect(await mode(native)).toBeUndefined();
}, 240_000);

it('shows the current Astro mode beside the server status and changes it only after its own confirmation', async () => {
  await makeSite();
  const setup = await call('setup-inspect', { root: repo }) as RepoSetup;
  const plain = setup.candidates.find(c => c.module === 'src/pages/plain.astro')!;
  const { file } = await call('setup-open', { root: repo, identity: setup.identity, plan: plain.plan, module: plain.module, export: plain.export, trust: true, astro: true }) as { file: string };
  const ran = () => stat(join(repo, 'config-ran.txt')).then(() => true, () => false);
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument(file => { localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true })); }, file);
    const sent: string[] = [];
    page.on('request', request => { if (request.url().endsWith('/api/code/project-mode')) sent.push(request.postData() ?? ''); });
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    const footer = () => page.$eval('.code-footer', el => el.textContent);
    // The board sits in a nested frame that is replaced when the runner restarts.
    const board = async () => (await Promise.all(page.frames().map(frame => frame.evaluate(() => document.querySelector('body > p')?.textContent).catch(() => null)))).find(Boolean);
    await (await page.waitForSelector('[aria-label="Open project panel"]'))!.click();
    await page.waitForSelector('.code-footer ::-p-text(Ready)');
    expect(await footer()).toBe('Preview: ReadyStatic');
    await expect.poll(board, { timeout: 15000 }).toBe('static');

    // The dialog names the folder, config file and integrations. Leaving it sends nothing.
    await page.click('.code-footer ::-p-text(Static)');
    const dialog = await page.waitForSelector('.code-trust');
    const text = await dialog!.evaluate(el => el.textContent!);
    for (const part of ['Run this Astro project?', repo, 'astro.config.mjs', '@astrojs/react', 'full access to files and network', '.astro cache']) expect(text).toContain(part);
    await page.click('.code-trust ::-p-text(Cancel)');
    await page.waitForSelector('.code-trust', { hidden: true });
    await new Promise(r => setTimeout(r, 300));
    expect(sent).toEqual([]);
    expect(await footer()).toBe('Preview: ReadyStatic');
    expect(await ran()).toBe(false);

    await page.click('.code-footer ::-p-text(Static)');
    await page.click('.code-trust ::-p-text(Run project server)');
    await page.waitForSelector('.code-footer ::-p-text(Project)');
    await page.waitForSelector('.code-footer ::-p-text(Ready)');
    expect(JSON.parse(sent[0])).toEqual({ file, project: true, identity: setup.identity });
    expect(await ran()).toBe(true);
    await expect.poll(board, { timeout: 15000 }).toBe('from-config');

    await page.click('.code-footer ::-p-text(Project)');
    expect(await page.$eval('.code-trust', el => el.textContent)).toContain('Return to static preview?');
    await page.click('.code-trust ::-p-text(Use static preview)');
    await page.waitForSelector('.code-footer ::-p-text(Static)');
    await expect.poll(board, { timeout: 15000 }).toBe('static');
    expect(Object.values(app.state.get().codeTrust!)[0].link).not.toHaveProperty('project');
  } finally { await browser.close(); }
}, 180_000);

it('shows shared Astro controls with real props in System and edits only the selected Code theme on the right', async () => {
  const file = 'Linked.chort-code', dir = join(root, file);
  await makeSite(dir);
  const module = 'src/components/chort/BookSeat.astro';
  await mkdir(dirname(join(dir, module)), { recursive: true });
  await writeFile(join(dir, module), '<button>{Astro.props.label}</button>');
  await mkdir(join(dir, 'src/styles'), { recursive: true });
  const sheet = join(dir, 'src/styles/tokens.css');
  await writeFile(sheet, ':root{--primary:#111111;--spacing-gap:8px} [data-theme="night"]{--primary:#eeeeee}');
  await writeFile(join(dir, 'src/pages/index.astro'), `---
import BookSeat from '../components/chort/BookSeat.astro';
import '../styles/tokens.css';
---
<html><head><title>Trip</title></head><body><main><h1>Tickets</h1><BookSeat label="Book a seat" /><BookSeat label="More" /></main></body></html>`);
  await writeFile(join(dir, 'chort.json'), JSON.stringify({version:1,
    boards:[{id:'tickets',name:'Tickets',module:'src/pages/index.astro',export:'default',viewports:[{width:720,height:480}]}],
    shared:[module,'src/layouts/Layout.astro'].map(path => ({key:path,path,hash:'a'.repeat(64),props:['label'],states:[],boards:['tickets']})),
  }));
  await call('trust', { file, astro:true });
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({width:1440,height:900});
    await page.evaluateOnNewDocument(file => localStorage.setItem('chort.ui', JSON.stringify({tabs:[file],active:file,manualEditing:true,onboarded:true})), file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector('.code-footer ::-p-text(Ready)');
    await page.click('.code-system-nav button');
    await page.waitForSelector('[aria-label="Design system"]');
    await page.waitForSelector('.code-element-card');
    expect(await page.$$eval('.code-element-card', nodes => nodes.length)).toBe(1);
    expect(await page.$('.code-left [aria-label="Search tokens"], .code-left [aria-label="Project details"]')).toBeNull();
    const live = async () => (await Promise.all(page.frames().map(f => f.evaluate(() =>
      document.querySelector('[data-chort-specimen]') ? document.body.innerText.trim() : null).catch(() => null)))).find(Boolean);
    await expect.poll(live, {timeout:12000}).toBe('Book a seat');
    await page.click('.code-right [aria-label="Theme"]');
    await (await page.waitForSelector('.menu ::-p-text(night)'))!.click();
    await page.type('.code-right [aria-label="Search tokens"]','prim');
    await page.click('.code-right [aria-label="Edit --primary"]');
    await page.waitForSelector('.token-editor');
    expect(await page.$eval('[aria-label="Token value"]', input => (input as HTMLInputElement).value)).toBe('#eeeeee');
    await page.$eval('[aria-label="Token value"]', input => (input as HTMLInputElement).select());
    await page.keyboard.type('#123456');
    await page.click('.token-editor [type="submit"]');
    await expect.poll(() => readFile(sheet,'utf8')).toBe(':root{--primary:#111111;--spacing-gap:8px} [data-theme="night"]{--primary:#123456}');
    await page.click('.code-footer ::-p-text(Static)');
    await page.click('.code-trust ::-p-text(Run project server)');
    await page.waitForSelector('.code-footer ::-p-text(Project)');
    await page.waitForSelector('.code-footer ::-p-text(Ready)');
    await expect.poll(live, {timeout:12000}).toBe('Book a seat');
  } finally { await browser.close(); }
}, 120_000);

it('inspects a control from its nested label and icon, and groups its real variants in System', async () => {
  const file = 'Studio.chort-code', dir = join(root, file);
  await makeSite(dir);
  const folder = 'src/components/chort';
  await mkdir(join(dir, folder), { recursive: true });
  const modules = {
    Create: `<button><svg width="14" height="14"><circle cx="7" cy="7" r="6" /></svg><span>Create</span></button>
      <style>button{background:blue;border:0}button:hover,button:active{background:green}button:disabled{opacity:.4}</style>`,
    Filter: '<button style="background:white;border:1px solid">Filter</button>',
    Job: '<button><span>{Astro.props.name}</span><span class="badge">{Astro.props.status}</span></button>',
  };
  const shared = Object.entries(modules).map(([name, html]) => ({ name, html, path:folder+'/'+name+'.astro' }));
  for (const {path,html} of shared) await writeFile(join(dir,path),html);
  await writeFile(join(dir, 'src/pages/index.astro'), `---
${shared.map(({name,path}) => "import "+name+" from '../"+path.slice(4)+"';").join('\n')}
---
<html><head><title>Jobs</title></head><body>
  <Create /><Filter /><label>Search<input type="search" placeholder="Find jobs"/></label>
  <details><summary>Details</summary>Board early</details>
  <div class="columns" style="display:grid;grid-template-columns:repeat(6,1fr);padding:20px">
    {['Job','Client','Format','Quantity','Due','Status'].map(label => <span>{label}</span>)}
  </div>
  <Job name="First" status="Ready" /><Job name="Second" status="Approved" /><div role="status"></div>
</body></html>`);
  await writeFile(join(dir,'chort.json'),JSON.stringify({version:1,
    boards:[{id:'jobs',name:'Jobs',module:'src/pages/index.astro',export:'default',viewports:[{width:720,height:480}]}],
    shared:shared.map(({path})=>({key:path,path,hash:'a'.repeat(64),props:[],states:[],boards:['jobs']})),
  }));
  await call('trust',{file,astro:true});
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({width:1440,height:900});
    await page.evaluateOnNewDocument(file => localStorage.setItem('chort.ui',JSON.stringify({tabs:[file],active:file,manualEditing:true,onboarded:true})),file);
    await gotoWorker(page,'http://127.0.0.1:'+port+'/');
    await page.waitForSelector('.code-artboard iframe');
    await expect.poll(() => page.frames().some(f => f.url().includes('/__board/jobs')), {timeout:15000}).toBe(true);
    const frame = page.frames().find(f => f.url().includes('/__board/jobs'))!;
    await frame.waitForSelector('button svg');
    const click = async (selector: string) => {
      const [x,y] = await frame.$eval(selector, el => {
        const r = el.getBoundingClientRect();
        return [(r.x+r.width/2)/innerWidth, (r.y+r.height/2)/innerHeight];
      });
      const b = await page.$eval('.code-artboard iframe', el => el.getBoundingClientRect().toJSON());
      await page.mouse.click(b.x+x*b.width,b.y+y*b.height);
    };
    const panel = '.code-right:not([inert]) .sample-inspector'; // the closing panel fades out as an inert copy
    const labels = () => page.$$eval(`${panel} [role="radio"]`, els=>els.map(e=>e.textContent));
    await click('button svg');
    await page.waitForSelector('.sample-inspector');
    expect(await page.$eval('.code-id-title h2',el=>el.textContent)).toBe('Button');
    expect(await labels()).toEqual(['Default','Hover','Active','Disabled']);
    expect(await page.$eval('.code-layer.is-selected .code-layer-label', el => el.textContent)).toBe('Button · Create');
    expect(await page.$eval('.code-selection span', el => el.textContent)).toBe('Button');
    expect(await page.$('.code-id-src')).toBeNull();
    await page.click('.sample-inspector ::-p-text(Hover)');
    await frame.waitForSelector('button[data-chort-state="hover"]');
    const specimen = async () => (await Promise.all(page.frames().map(f=>f.evaluate(()=>{
      const el = document.querySelector('[data-chort-specimen]');
      return el && [el.textContent?.trim(),getComputedStyle(el).backgroundColor];
    }).catch(()=>null)))).filter(Boolean);
    await expect.poll(specimen,{timeout:10000}).toContainEqual(['Create','rgb(0, 128, 0)']);
    await page.click('.code-dock [data-value="agent"]');
    await frame.waitForSelector('button[data-chort-state]',{hidden:true});
    await page.click('.code-dock [aria-label="Select"]');
    await frame.waitForSelector('html[data-chort-cursor="default"]');
    await click('button svg');
    await page.waitForSelector(`${panel} ::-p-text(Button)`);
    expect(await labels()).toEqual(['Default','Hover','Active','Disabled']);
    await page.click(`${panel} ::-p-text(Hover)`);
    await frame.waitForSelector('button[data-chort-state="hover"]');
    await page.click('.code-dock [aria-label="Comment"]');
    await frame.waitForSelector('html[data-chort-cursor="crosshair"]');
    expect(await frame.$('button[data-chort-state="hover"]')).not.toBeNull(); // the comment can be about the hover
    expect(await page.$('.code-right .sample-inspector, .code-compose')).toBeNull();
    await page.click('.code-dock [data-value="edit"]');
    await frame.waitForSelector('html[data-chort-cursor="default"]');
    await click('button span');
    await frame.waitForSelector('button[data-chort-state]',{hidden:true});
    await page.click('.sample-details');
    await page.waitForSelector('.code-id-src');
    expect(await page.$eval('.code-id-src',el=>el.textContent)).toContain('Create.astro');
    await click('summary');
    await page.waitForSelector('.sample-inspector ::-p-text(Disclosure)');
    await page.click('.sample-inspector ::-p-text(Open)');
    await frame.waitForSelector('details[open]');
    await expect.poll(async () => (await Promise.all(page.frames().map(f =>
      f.evaluate(() => !!document.querySelector('details[open][data-chort-specimen]')).catch(() => false)
    ))).some(Boolean)).toBe(true);
    await click('button:last-of-type span');
    await frame.waitForSelector('details[open]', {hidden:true});
    await page.waitForSelector('.sample-inspector ::-p-text(Job)');
    expect(await labels()).toEqual([]);
    await page.click('.sample-details');
    await page.waitForSelector('section[aria-label="Edit scope"] .code-health-head button');
    await page.click('section[aria-label="Edit scope"] .code-health-head button');
    const comparison = 'section[aria-label="Before and after"]';
    await page.waitForSelector(comparison);
    await click('.columns span:nth-child(2)');
    await expect.poll(() => page.$eval('.code-id-title h2', el=>el.textContent)).toBe('Text');
    expect(await labels()).toEqual([]);
    expect(await page.$eval('.code-right', el => el.textContent)).not.toMatch(/\.astro|Edit scope|Before and after|Read-only|Motion/);
    await page.click('.sample-details');
    await page.waitForSelector('section[aria-label="Edit scope"]');
    expect(await page.$(comparison)).toBeNull();
    await click('.columns span:nth-child(4)');
    await expect.poll(() => page.$eval('.sample-details',el=>el.getAttribute('aria-expanded'))).toBe('false');
    await expect.poll(async () => (await specimen()).some(s => s?.[0] === 'Quantity'),{timeout:10000}).toBe(true);
    // The outline is one Tab stop, the picked layer. Arrows go to its parent, close it and open it again; Enter picks.
    const stop = '.code-tree [role="treeitem"][tabindex="0"]';
    await expect.poll(() => page.$$eval(stop, els => els.map(el => el.textContent))).toEqual(['Quantity']);
    const row = () => page.evaluate(() => { const el = document.activeElement!; return [el.querySelector('.code-layer-label')?.textContent, el.getAttribute('aria-expanded')]; });
    await page.focus(stop);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(row).toEqual(['div', 'true']);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(row).toEqual(['div', 'false']);
    await page.keyboard.press('ArrowRight');
    await expect.poll(row).toEqual(['div', 'true']);
    await page.keyboard.press('Enter');
    await expect.poll(() => page.$eval('.code-id-title h2', el=>el.textContent)).toBe('Grid');
    expect(await page.$('.code-id-src')).toBeNull();
    await click('button:last-of-type span');
    await page.waitForSelector('.sample-inspector ::-p-text(Job)');
    await page.click('.sample-details');
    await page.waitForSelector(comparison);
    await page.click('.code-system-nav button');
    await page.waitForSelector('.sample-row');
    expect(await page.$$eval('.sample-row .code-element-title',els => els.map(el=>el.textContent))).toEqual(['Button','Text field','Badge','Job']);
    expect(await page.$$('.sample-tile[data-kind="badge"]')).toHaveLength(2);
    await page.click('.sample-tile[aria-label="Button Primary"]');
    await page.click('.sample-inspector ::-p-text(Hover)');
    await expect.poll(async () => (await specimen()).filter(v => v?.[1] === 'rgb(0, 128, 0)').length, {timeout:12000}).toBe(2);
    await page.click('.sample-tile[aria-label="Button Outline"]');
    expect(await page.$eval('.sample-properties',el=>el.textContent)).toContain('Filter');
    expect(await labels()).toEqual([]);
    // System's examples take the Comment tool too: the comment goes to the example's own source line.
    await page.click('.code-system-shell .code-dock [aria-label="Comment"]');
    await page.click('.sample-tile[aria-label="Button Outline"]');
    await page.waitForSelector('.code-system-comments .code-compose');
    await page.keyboard.type('Lighter outline');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.code-system-comments .code-compose',{hidden:true});
    expect(JSON.parse(await readFile(join(dir,'comments.json'),'utf8')).at(-1)).toMatchObject({ source:expect.stringContaining('.astro:'), messages:[{ text:'Lighter outline' }] });
    expect(await readFile(join(dir,shared[0].path),'utf8')).toBe(modules.Create);
  } finally { await browser.close(); }
}, 120_000);

it('applies forceStates, blocks /@fs/ escapes, and clears projectOrigin when downgraded', async () => {
  await makeSite();
  await writeFile(join(repo, 'postcss.config.mjs'), `export default { plugins: [{ postcssPlugin: 'test-user-postcss', Declaration(d) { if (d.value === 'var(--postcss-marker)') d.value = 'rgb(102, 51, 153)'; } }] };\n`);
  const hoverStyle = '<style>h1 { color: var(--postcss-marker) } h1:hover { color: rgb(0, 128, 0) }</style>';
  await writeFile(join(repo, 'src/pages/index.astro'), page('Hover check').replace('<style>h1 { color: rebeccapurple }</style>', hoverStyle));
  const outside = join(dirname(root), 'outside-secret.txt');
  await writeFile(outside, 'secret');

  const bundleDir = join(root, 'Site.chort-code');
  await mkdir(bundleDir, { recursive: true });
  await writeFile(join(bundleDir, 'chort.json'), JSON.stringify({
    version: 1, linkedRoot: 'site',
    boards: [{ id: 'index', name: 'Index', module: 'src/pages/index.astro', export: 'default', viewports: [{ width: 720, height: 480 }] }],
  }));

  const runtime = createRuntimes([`http://127.0.0.1:${port}`]);
  try {
    const [rootStamp, bundleStamp] = await Promise.all([identity(repo), identity(bundleDir)]);
    const { origin, bundle } = await runtime.start(repo, bundleDir, rootStamp, bundleStamp, 'project');
    expect(runtime.status(repo, true)).toMatchObject({ running: true, origin });
    expect(runtime.origins()).toContain(origin);

    // /@fs/ outside the trusted project root is refused by the project server middleware.
    const escaped = await fetch(`${origin}/@fs${outside}`);
    expect(escaped.status).toBe(403);
    expect(await escaped.text()).toBe('Outside trusted root');

    // forceStates gates live :hover in design mode and applies [data-chort-state="hover"].
    const boardUrl = `${origin}/__board/index?bundle=${encodeURIComponent(bundle)}&parent=${encodeURIComponent(`http://127.0.0.1:${port}`)}&mountId=m1`;
    await withReviewBrowser(async browser => {
      const tab = await browser.newPage();
      await tab.goto(boardUrl);
      await tab.waitForSelector('html[data-chort-ready=true]');
      const color = () => tab.$eval('#title', el => getComputedStyle(el).color);
      expect(await color()).toBe('rgb(102, 51, 153)');
      await tab.evaluate(() => { document.documentElement.dataset.chortMode = 'design'; });
      await tab.hover('#title');
      expect(await color()).toBe('rgb(102, 51, 153)');
      await tab.$eval('#title', el => { (el as HTMLElement).dataset.chortState = 'hover'; });
      expect(await color()).toBe('rgb(0, 128, 0)');
    });

    // Downgrading the runner from project to static stops the Astro server and clears projectOrigin from status() and frame-src origins().
    const downgraded = await runtime.start(repo, bundleDir, rootStamp, bundleStamp, true);
    expect(downgraded.origin).not.toBe(origin);
    expect(await down(origin)).toBe(true);
    expect(runtime.status(repo, true)).toMatchObject({ running: false, origin: null });
    expect(runtime.origins()).toEqual([downgraded.origin]);

    // Explicit .astro components registered under manifest.system render via /__element/<id> with project tokens and scoped styles.
    await mkdir(join(repo, 'src/styles'), { recursive: true });
    await mkdir(join(repo, 'src/components/ui'), { recursive: true });
    await writeFile(join(repo, 'src/styles/tokens.css'), ':root { --primary: rgb(17, 34, 51); }\n');
    await writeFile(join(repo, 'src/components/ui/Pill.astro'), '<button class="pill">Action</button><style>.pill { color: var(--primary); }</style>\n');
    await writeFile(join(bundleDir, 'chort.json'), JSON.stringify({
      version: 1, linkedRoot: 'site',
      boards: [{ id: 'index', name: 'Index', module: 'src/pages/index.astro', export: 'default', viewports: [{ width: 720, height: 480 }] }],
      system: { elements: [{ id: 'pill', name: 'Pill', module: 'src/components/ui/Pill.astro', source: 'src/components/ui/Pill.astro', export: 'default' }] },
    }));
    const elUrl = `${downgraded.origin}/__element/pill?bundle=${encodeURIComponent(downgraded.bundle)}&parent=${encodeURIComponent(`http://127.0.0.1:${port}`)}&mountId=m2`;
    const elRes = await fetch(elUrl);
    expect(elRes.status).toBe(200);
    const elHtml = await elRes.text();
    expect(elHtml).toContain('/src/styles/tokens.css');
    expect(elHtml).toContain('var(--primary)');
    expect(elHtml).toContain('>Action</button>');
  } finally {
    await runtime.close();
  }
}, 120_000);

it('holds the page on screen while a save reloads it in project mode', async () => {
  await makeSite();
  // Slow to paint, on a ground unlike the app or an empty frame.
  const slow = (title: string) => `<html><head><title>Slow</title><style>html{background:#c04020;color:#fff}</style></head><body><script is:inline>for (const end = performance.now() + 300; performance.now() < end;);</script><h1>${title}</h1><div style="height:1200px"></div></body></html>`;
  await writeFile(join(repo, 'src/pages/plain.astro'), slow('one'));
  const setup = await call('setup-inspect', { root: repo }) as RepoSetup;
  const plain = setup.candidates.find(c => c.module === 'src/pages/plain.astro')!;
  const { file } = await call('setup-open', { root: repo, identity: setup.identity, plan: plain.plan, module: plain.module, export: plain.export, trust: true, astro: true, project: true }) as { file: string };
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1200, height: 800 });
    await page.evaluateOnNewDocument(file => { localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true })); }, file);
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    await page.waitForSelector('.code-board iframe.is-ready', { timeout: 40_000 });
    const text = () => page.frames().find(frame => frame.url().includes('/plain'))?.$eval('h1', el => el.textContent).catch(() => null);
    await expect.poll(text, { timeout: 10_000 }).toBe('one');
    await new Promise(resolve => setTimeout(resolve, 1500));
    const box = await page.$eval('.code-artboard', el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + 200) }; });
    const cdp = await page.createCDPSession(), shades: number[] = [];
    cdp.on('Page.screencastFrame', ({ data, sessionId }) => {
      const png = PNG.sync.read(Buffer.from(data, 'base64'));
      shades.push(png.data[(Math.round(box.y * png.height / 800) * png.width + Math.round(box.x * png.width / 1200)) * 4]);
      void cdp.send('Page.screencastFrameAck', { sessionId });
    });
    await page.evaluate(() => {
      const seen = new Set<string>(); Object.assign(window, { seen });
      const tick = () => { seen.add(document.querySelector<HTMLElement>('.code-artboard')!.style.height + ' ' + document.querySelector('.code-board iframe')!.className); requestAnimationFrame(tick); };
      tick();
    });
    // The browser empties a frame that reloads in place, so each save has to arrive in a second frame.
    const wrapper = page.frames().find(frame => frame.url().includes('/code-frame?'))!;
    await wrapper.evaluate(() => {
      const most = { frames: 1 }; Object.assign(window, { most });
      new MutationObserver(() => { most.frames = Math.max(most.frames, document.querySelectorAll('iframe').length); }).observe(document.body, { childList: true });
    });
    await cdp.send('Page.startScreencast', { format: 'png', everyNthFrame: 1 });
    for (const title of ['two', 'three']) {
      await writeFile(join(repo, 'src/pages/plain.astro'), slow(title));
      await expect.poll(text, { timeout: 10_000 }).toBe(title);
      await new Promise(resolve => setTimeout(resolve, 700));
    }
    await cdp.send('Page.stopScreencast');
    expect(await wrapper.evaluate(() => [(window as unknown as { most: { frames: number } }).most.frames, document.querySelectorAll('iframe').length])).toEqual([2, 1]);
    expect(shades.length).toBeGreaterThan(1);
    expect(await page.evaluate(() => [...(window as unknown as { seen: Set<string> }).seen].join(' | '))).not.toContain(' | '); // no jump in height, no return to the loading state
    expect(shades.filter(shade => Math.abs(shade - 0xc0) > 8)).toEqual([]);
  } finally { await browser.close(); }
}, 120_000);
