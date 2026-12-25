import { fork } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { identity } from '../src/core/code/manifest.ts';
import { digest } from '../src/core/code/source.ts';
import type { RunnerOptions } from '../src/core/code/runner.ts';
import { withReviewBrowser, reviewBoard } from '../src/core/worker/code-board.ts';

const index = `---
import Card from '../Card.astro';
import { greeting } from '../copy.ts';
import '../global.css';
const title: string = greeting.toUpperCase();
---
<html><head><title>Demo</title></head><body>
  <h1>{title}</h1>
  <Card text={Astro.url.pathname} />
  <script>throw Error('unexpected client script')</script>
</body></html>
<style>h1 { color: rebeccapurple }</style>`;

it('renders only approved static Astro boards with TS, source pins, CSS, screenshots and live updates', async () => {
  // Copy the installed Astro packages into the fixture. Vite itself comes from the tool root.
  const toolRoot = await realpath(process.cwd());
  const dir = await mkdtemp(join(toolRoot, '.astro-preview-'));
  const root = join(dir, 'project');
  const pages = join(root, 'src/pages');
  const parent = 'http://127.0.0.1:4117';
  const viewport = { width: 600, height: 400 };
  const board = (id: string, module = 'src/pages/' + id + '.astro') => ({ id, name: id, module, export: 'default', viewports: [viewport] });
  try {
    await mkdir(pages, { recursive: true });
    for (const name of ['astro/package.json', '@astrojs/vite-plugin-astro', '@astrojs/runtime', '@astrojs/compiler-rs', '@oslojs/encoding', 'clsx']) {
      await cp(join(toolRoot, 'node_modules', name), join(root, 'node_modules', name), { recursive: true });
    }
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(join(root, 'astro.config.mjs'), 'throw Error("unexpected config execution")');
    await writeFile(join(root, 'src/copy.ts'), 'export const greeting: string = "Hello"');
    await writeFile(join(root, 'src/global.css'), 'body { margin: 17px }');
    await writeFile(join(root, 'src/Card.astro'), '<strong>{Astro.props.text}</strong>');
    await writeFile(join(pages, 'index.astro'), index);
    await writeFile(join(pages, 'about.astro'), '<p>{Astro.url.pathname}</p>');
    await writeFile(join(pages, '[id].astro'), '<p>dynamic</p>');
    await writeFile(join(pages, 'escape.astro'), "---\nimport { secret } from '../../../outside.ts';\n---\n<p>{secret}</p>");
    await writeFile(join(dir, 'outside.ts'), 'export const secret = "outside"');
    await writeFile(join(dir, 'outside.css'), 'p { color: red }');
    await writeFile(join(root, 'src/import.css'), '@import "../../outside.css";');
    await writeFile(join(pages, 'css.astro'), "---\nimport '../import.css';\n---\n<p>Test</p>");
    await symlink(join(root, 'src/copy.ts'), join(root, 'src/linked.ts'));
    await writeFile(join(pages, 'linked.astro'), "---\nimport { greeting } from '../linked.ts';\n---\n<p>{greeting}</p>");
    await symlink(join(pages, 'index.astro'), join(pages, 'link.astro'));
    await writeFile(join(dir, 'chort.json'), JSON.stringify({ version: 1, boards: [
      board('index'), board('about'), board('link'), board('linked'), board('escape'), board('css'),
      board('dynamic', 'src/pages/[id].astro'), board('other', 'src/Card.astro'),
    ] }));
    const stamp = await identity(dir);
    const options: RunnerOptions = { root, rootStamp: await identity(root), toolRoot, toolStamp: await identity(toolRoot), packages: [],
      bundles: { denied: { dir, stamp }, approved: { dir, stamp, astro: true } }, parents: [parent] };
    const child = fork(new URL('../src/core/code/runner.ts', import.meta.url), [], {
      cwd: root, execArgv: ['--experimental-strip-types'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    try {
      child.send(options);
      const [started] = await once(child, 'message');
      expect(started).toHaveProperty('origin');
      const url = (path: string) => new URL(path, started.origin);
      const approved = (id: string) => url('/__board/' + id + '?bundle=approved&mountId=demo');
      for (const path of ['/__board/index?bundle=denied&astro=true', '/__mount/index.js?bundle=approved',
        '/__board/index?bundle=approved&parent=https://invalid.example']) {
        expect((await fetch(url(path))).status, path).toBe(400);
      }
      for (const id of ['link', 'linked', 'dynamic', 'other', 'escape', 'css']) expect((await fetch(approved(id))).status, id).toBe(400);
      const home = approved('index');
      home.searchParams.set('route', '/about');
      const response = await fetch(home);
      const html = await response.text();
      expect(response.status, html).toBe(200);
      expect(response.headers.get('content-security-policy')).toBe('frame-ancestors ' + parent);
      expect(html).toContain('data-chort-src="src/pages/index.astro:8:3"');
      expect(html).toContain('data-chort-src="src/Card.astro:1:1"');
      expect(html).toContain('>HELLO</h1>');
      expect(html).toContain('>/</strong>');
      expect(html).not.toContain('unexpected client script');
      expect(html).not.toContain(root);
      expect(await (await fetch(approved('about'))).text()).toContain('>/about</p>');
      await withReviewBrowser(async browser => {
        const shot = await reviewBoard(home, viewport, [], 'png', browser);
        expect(shot.errors).toEqual([]);
        expect(shot.bytes?.length).toBeGreaterThan(100);
        const page = await browser.newPage();
        // Hold the hot client so a change can land between the render and the socket subscription.
        let held: Promise<void> | undefined, release = () => {}, loads = 0;
        await page.setRequestInterception(true);
        page.on('request', request => {
          const go = () => void request.continue();
          if (held && new URL(request.url()).pathname === '/@vite/client') void held.then(go); else go();
        });
        page.on('load', () => loads++);
        await page.goto(home.href);
        await page.waitForSelector('html[data-chort-ready=true][data-chort-mode=interact]');
        expect(await page.evaluate(() => [getComputedStyle(document.body).margin, getComputedStyle(document.querySelector('h1')!).color]))
          .toEqual(['17px', 'rgb(102, 51, 153)']);
        held = new Promise(resolve => { release = resolve; });
        void page.reload().catch(() => {});
        await page.waitForSelector('html[data-chort-ready=true]');
        await writeFile(join(pages, 'index.astro'), index.replace('{title}', '{title}!'));
        await writeFile(join(root, 'src/copy.ts'), 'export const greeting: string = "Bye"');
        // The server has seen the change once a fresh render shows it. Only then may the held page subscribe.
        await vi.waitFor(async () => expect(await (await fetch(home)).text()).toContain('>BYE!</h1>'), { timeout: 8000, interval: 50 });
        held = undefined; release();
        await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'BYE!', { timeout: 8000 });
        // From here every save patches the page on screen: same elements, no navigation, and a broken save keeps the last good page.
        await page.evaluate(() => { Object.assign(window, { kept: document.querySelector('h1') }); });
        await writeFile(join(pages, 'index.astro'), index.replace('<h1', '<h1 {{'));
        await vi.waitFor(async () => expect((await fetch(home)).status).toBe(400), { timeout: 8000, interval: 50 });
        const loaded = loads;
        // Quick repeated edits to the page and its TS import settle on the current source, without a reload loop.
        let source = index;
        for (const [mark, word] of [['?', 'Ciao'], ['.', 'Hola'], ['!?', 'Salut']]) {
          source = index.replace('{title}', '{title}' + mark);
          await writeFile(join(pages, 'index.astro'), source);
          await writeFile(join(root, 'src/copy.ts'), 'export const greeting: string = "' + word + '"');
        }
        await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'SALUT!?', { timeout: 8000 });
        await page.waitForNetworkIdle({ idleTime: 500, timeout: 8000 });
        expect(await page.evaluate(() => document.querySelector('h1')!.dataset.chortHash)).toBe(digest(source));
        expect(await page.evaluate(() => (window as unknown as { kept: Element }).kept === document.querySelector('h1'))).toBe(true);
        expect(await page.evaluate(() => [getComputedStyle(document.body).margin, getComputedStyle(document.querySelector('h1')!).color]))
          .toEqual(['17px', 'rgb(102, 51, 153)']);
        expect(loads).toBe(loaded);
        // Renders that race a change still answer with a page that can subscribe. Each render opens a fresh graph
        // after the previous change, and the next change lands while it compiles.
        for (let i = 0; i < 12; i++) {
          await new Promise(resolve => setTimeout(resolve, 50));
          const rendered = fetch(home).then(async r => r.status + ' ' + (r.ok ? '' : await r.text()));
          await new Promise(resolve => setTimeout(resolve, i % 4 * 10));
          await writeFile(join(root, 'src/copy.ts'), 'export const greeting: string = "Salut' + ' '.repeat(i % 2) + '"');
          expect(await rendered).toBe('200 ');
        }
        const current = await reviewBoard(home, viewport, [], 'png', browser);
        expect(current.errors).toEqual([]);
        expect(Buffer.from(current.bytes!).equals(shot.bytes!)).toBe(false);
      });
      expect(await readFile(join(root, 'src/Card.astro'), 'utf8')).toBe('<strong>{Astro.props.text}</strong>');
      expect((await readdir(root)).sort()).toEqual(['astro.config.mjs', 'node_modules', 'package.json', 'src']);
    } finally {
      if (child.exitCode === null && child.signalCode === null) { child.kill(); await once(child, 'exit'); }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
}, 90_000);
