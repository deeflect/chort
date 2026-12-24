import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createServer as createViteServer, type ViteDevServer } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Operation } from '../src/shared/ops.ts';
import type { Actor, Doc } from '../src/shared/types.ts';
import { zOrder } from '../src/web/app/editor/logic.ts';
import { safeCssValue } from '../src/web/worker/normalize.ts';

const human: Actor = { kind: 'human', id: 'local', name: 'You' };

describe('maintain slice C pure logic', () => {
  it('Item 5: zOrder backward at index 0 moves before first unselected sibling instead of front', () => {
    expect(zOrder(['a', 'b', 'c'], ['a', 'c'], 'backward')).toEqual({ ids: ['a', 'c'], before: 'b' });
    expect(zOrder(['a', 'b', 'c', 'd'], ['a', 'd'], 'backward')).toEqual({ ids: ['a', 'd'], before: 'b' });
    expect(zOrder(['a', 'b', 'c'], ['a', 'b'], 'backward')).toBeNull();
    expect(zOrder(['a', 'b', 'c'], ['b'], 'backward')).toEqual({ ids: ['b'], before: 'a' });
  });

  it('Item 7: safeCssValue rejects image-set, image, src, paint, and percent-encoded traversal', () => {
    expect(safeCssValue('image-set("https://evil.test/a.png" 1x)')).toBe(false);
    expect(safeCssValue('-webkit-image-set("https://evil.test/a.png" 1x)')).toBe(false);
    expect(safeCssValue('image("https://evil.test/a.png")')).toBe(false);
    expect(safeCssValue('src("https://evil.test/a.png")')).toBe(false);
    expect(safeCssValue('paint(my-worklet)')).toBe(false);
    expect(safeCssValue('\\69 mage-set("https://evil.test/a.png" 1x)')).toBe(false);
    expect(safeCssValue('\\73 rc("https://evil.test/a.png")')).toBe(false);
    expect(safeCssValue('\\70 aint(my-worklet)')).toBe(false);
    expect(safeCssValue('url("assets/%2e%2e/secret")')).toBe(false);
    expect(safeCssValue('url("assets/%2E%2E/secret")')).toBe(false);
    expect(safeCssValue('url("assets/.%2e/secret")')).toBe(false);
    expect(safeCssValue('url("assets/%252e%252e/secret")')).toBe(false);
    expect(safeCssValue('url("assets/foo%5cbar.png")')).toBe(false);
    expect(safeCssValue('url("assets/%ZZ.png")')).toBe(false);
    // Legitimate values continue to pass.
    expect(safeCssValue('url("assets/hero.png")')).toBe(true);
    expect(safeCssValue('url("/assets/my%20photo.png")')).toBe(true);
    expect(safeCssValue('linear-gradient(#ff0000, #0000ff)')).toBe(true);
    expect(safeCssValue('var(--accent)')).toBe(true);
    expect(safeCssValue('url(#clip-1)', true)).toBe(true);
  });
});

describe('maintain slice C browser regressions', () => {
  let workspace: string;
  let vite: ViteDevServer;
  let vitePort: number;
  let app: Awaited<ReturnType<typeof createApplication>>;
  let browser: Awaited<ReturnType<typeof launchBrowser>>;
  let page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;

  async function freePort(): Promise<number> {
    const probe = createNetServer();
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
    const addr = probe.address();
    if (!addr || typeof addr === 'string') throw Error('Test port unavailable');
    await new Promise<void>(resolve => probe.close(() => resolve()));
    return addr.port;
  }

  async function addFile(name: string, textValue: string) {
    const { file } = await app.files.create(name);
    const { store } = await app.open.get(file);
    const first = Object.keys(store.snapshot().pages)[0];
    const commit = (operation: Operation) => store.commit(human, crypto.randomUUID(), operation);
    const { created: [board] } = await commit({
      name: 'insertNodes',
      args: {
        parent: first,
        nodes: [{ type: 'frame', name, styles: [['left', '30px'], ['top', '20px'], ['width', '300px'], ['height', '300px']] }],
      },
    });
    const { created: [t1, t2] } = await commit({
      name: 'insertNodes',
      args: {
        parent: board,
        nodes: [
          { type: 'text', name: 'First', text: textValue, styles: [['font-size', '20px']] },
          { type: 'text', name: 'Second', text: `${textValue} 2`, styles: [['font-size', '20px']] },
        ],
      },
    });
    return { file, store, board, first, t1, t2, commit };
  }

  async function openTabs(tabs: string[], active: string) {
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 900 });
    await page.evaluateOnNewDocument((tabs, active) => {
      if (!sessionStorage.getItem('maintain.seeded')) {
        localStorage.setItem('chort.ui', JSON.stringify({ tabs, active, manualEditing: true }));
        sessionStorage.setItem('maintain.seeded', '1');
      }
    }, tabs, active);
    await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
    await page.waitForSelector('.artboard-label');
  }

  beforeAll(async () => {
    workspace = await mkdtemp(join(tmpdir(), 'chort-maintain-editor-'));
    vite = await createViteServer({ server: { host: '127.0.0.1', port: 0 } });
    await vite.listen();
    vitePort = (vite.httpServer!.address() as { port: number }).port;
    app = await createApplication({ workspace, port: await freePort(), dev: true });
    browser = await launchBrowser(undefined, process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []);
  }, 30_000);

  afterEach(async () => {
    if (page && !page.isClosed()) await page.close().catch(() => {});
  });

  afterAll(async () => {
    await browser?.close();
    await app?.close();
    await vite?.close();
    if (workspace) await rm(workspace, { recursive: true, force: true });
  });

  it('Item 4 & Item 24: reorderPages guards self/missing target and boxExtra guards non-finite sizes', async () => {
    page = await browser.newPage();
    await gotoWorker(page, `http://127.0.0.1:${vitePort}/worker.html`);
    const result = await page.evaluate(async () => {
      const { reorderPages } = await (new Function('return import("/app/editor/LeftPanel.tsx")'))();
      const { boxExtra } = await (new Function('return import("/app/editor/state.ts")'))();
      return {
        selfDrop: reorderPages(['p1', 'p2', 'p3'], 'p1', 'p1'),
        missingTarget: reorderPages(['p1', 'p2', 'p3'], 'p1', 'nope'),
        noopNext: reorderPages(['p1', 'p2', 'p3'], 'p1', 'p2'),
        moveMiddle: reorderPages(['p1', 'p2', 'p3'], 'p1', 'p3'),
        moveEnd: reorderPages(['p1', 'p2', 'p3'], 'p1', undefined),
        moveBeforeArchive: reorderPages(['p1', 'p2', 'arch'], 'p1', 'arch'),
        borderBox: boxExtra('border-box', 120, 40, 'auto', 'auto'),
        contentNumeric: boxExtra('content-box', 120, 40, '100px', '30px'),
        contentAuto: boxExtra('content-box', 120, 40, 'auto', 'auto'),
        contentMixed: boxExtra('content-box', 120, 40, '100px', 'auto'),
      };
    });
    expect(result).toEqual({
      selfDrop: null,
      missingTarget: null,
      noopNext: null,
      moveMiddle: ['p2', 'p1', 'p3'],
      moveEnd: ['p2', 'p3', 'p1'],
      moveBeforeArchive: ['p2', 'p1', 'arch'],
      borderBox: [0, 0],
      contentNumeric: [20, 10],
      contentAuto: [0, 0],
      contentMixed: [20, 0],
    });
  }, 20_000);

  it('Item 19: token/theme updates refresh themed CSS vars before shaders draw and avoid double redraws', async () => {
    const store = createStore({ file: 'theme-shader.chort', doc: emptyDoc() });
    await store.commit(human, 't', { name: 'addPage', args: { name: 'Page' } });
    const pageId = Object.keys(store.snapshot().pages)[0];
    await store.commit(human, 't', { name: 'setTokens', args: { set: { '--accent': '#ff0000' }, themes: { dark: { '--accent': '#112233' } } } });
    const [board] = (await store.commit(human, 't', {
      name: 'insertNodes',
      args: { parent: pageId, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '200px'], ['height', '200px']] }] },
    })).created;
    const [themedParent] = (await store.commit(human, 't', {
      name: 'insertNodes',
      args: { parent: board, nodes: [{ type: 'frame', name: 'Themed', styles: [['width', '120px'], ['height', '120px']] }] },
    })).created;
    await store.commit(human, 't', { name: 'setTheme', args: { ids: [themedParent], theme: 'dark' } });
    const [childShader] = (await store.commit(human, 't', {
      name: 'insertNodes',
      args: {
        parent: themedParent,
        nodes: [{ type: 'frame', name: 'Glow', styles: [['width', '80px'], ['height', '80px']], shader: { kind: 'mesh', colors: ['var(--accent)', '#000000'], speed: 0, scale: 1 } }],
      },
    })).created;
    const doc1: Doc = store.snapshot();
    const themePatch1 = (await store.commit(human, 't', { name: 'setTokens', args: { themes: { dark: { '--accent': '#00ff00' } } } })).patches;

    // Also prepare a doc where the themed node itself is the only shader node.
    const store2 = createStore({ file: 'self-themed-shader.chort', doc: emptyDoc() });
    await store2.commit(human, 't', { name: 'addPage', args: { name: 'Page' } });
    const pageId2 = Object.keys(store2.snapshot().pages)[0];
    await store2.commit(human, 't', { name: 'setTokens', args: { set: { '--accent': '#ff0000' }, themes: { dark: { '--accent': '#112233' } } } });
    const [board2] = (await store2.commit(human, 't', {
      name: 'insertNodes',
      args: { parent: pageId2, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '200px'], ['height', '200px']] }] },
    })).created;
    const [selfShader] = (await store2.commit(human, 't', {
      name: 'insertNodes',
      args: {
        parent: board2,
        nodes: [{ type: 'frame', name: 'SelfGlow', styles: [['width', '80px'], ['height', '80px']], shader: { kind: 'mesh', colors: ['var(--accent)', '#000000'], speed: 0, scale: 1 } }],
      },
    })).created;
    await store2.commit(human, 't', { name: 'setTheme', args: { ids: [selfShader], theme: 'dark' } });
    const doc2: Doc = store2.snapshot();
    const themePatch2 = (await store2.commit(human, 't', { name: 'setTokens', args: { themes: { dark: { '--accent': '#0000ff' } } } })).patches;

    page = await browser.newPage();
    await gotoWorker(page, `http://127.0.0.1:${vitePort}/worker.html`);
    const result = await page.evaluate(async ({ doc1, themePatch1, childShader, doc2, themePatch2, selfShader }) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const runCase = (doc: Doc, patches: unknown[], targetId: string) => {
        const container = document.createElement('div');
        document.body.append(container);
        const renderer = new Renderer(container);
        try {
          renderer.mount(doc);
          const seen: string[] = [];
          const shaders = (renderer as any).shaders;
          const origDraw = shaders.draw;
          shaders.draw = function (id: string, ...rest: unknown[]) {
            if (id === targetId) {
              const el = renderer.element(targetId)!;
              seen.push(getComputedStyle(el).getPropertyValue('--accent').trim());
            }
            return origDraw.call(this, id, ...rest);
          };
          renderer.apply(patches);
          return seen;
        } finally {
          renderer.dispose();
          container.remove();
        }
      };
      return {
        childDraws: runCase(doc1, themePatch1, childShader),
        selfDraws: runCase(doc2, themePatch2, selfShader),
      };
    }, { doc1, themePatch1, childShader, doc2, themePatch2, selfShader });

    expect(result.childDraws).toEqual(['#00ff00']);
    expect(result.selfDraws).toEqual(['#0000ff']);
  }, 20_000);

  it('Item 3: text edit commits to originating file on TabBar switch and unmount, never wrong file', async () => {
    const a = await addFile('File A', 'Original A');
    const b = await addFile('File B', 'Original B');
    expect(a.t1).toBe(b.t1);
    await openTabs([a.file, b.file], a.file);

    // Expand board, select First, enter text edit, type new content, then click Tab B in TabBar.
    await page.click('.layer.is-artboard .layer-chevron');
    await page.click('.layer-name[title="First"]');
    await page.focus('.viewport');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.shadowRoot?.activeElement?.matches('[contenteditable="true"]'));
    await page.keyboard.type('Edited in A');
    await page.click('.tab[title="File B"]');
    await page.waitForSelector('.artboard-label[title="File B"]');

    await expect.poll(() => a.store.snapshot().nodes[a.t1].text).toBe('Edited in A');
    expect(b.store.snapshot().nodes[b.t1].text).toBe('Original B');

    // Switch back to File A (board stays expanded because First is selected), edit Second, then click Home in TabBar.
    await page.click('.tab[title="File A"]');
    await page.waitForSelector('.artboard-label[title="File A"]');
    if (!(await page.$('.layer-name[title="Second"]'))) await page.click('.layer.is-artboard .layer-chevron');
    await page.click('.layer-name[title="Second"]');
    await page.focus('.viewport');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.shadowRoot?.activeElement?.matches('[contenteditable="true"]'));
    await page.keyboard.type('Flushed on Home');
    await page.click('.tab-home');
    await page.waitForSelector('.tab-home.is-active');

    await expect.poll(() => a.store.snapshot().nodes[a.t2].text).toBe('Flushed on Home');
    expect(b.store.snapshot().nodes[b.t2].text).toBe('Original B 2');

    // Also test programmatic tab switch (bypassing TabBar) so Canvas unmount/file-change flush + owner file capture are verified.
    await page.click('.tab[title="File A"]');
    await page.waitForSelector('.artboard-label[title="File A"]');
    if (!(await page.$('.layer-name[title="First"]'))) await page.click('.layer.is-artboard .layer-chevron');
    await page.click('.layer-name[title="First"]');
    await page.focus('.viewport');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.activeElement?.shadowRoot?.activeElement?.matches('[contenteditable="true"]'));
    await page.keyboard.type('Flushed on Unmount');
    await page.evaluate(async (targetFile: string) => {
      const { setUi } = await (new Function('return import("/app/store.ts")'))();
      setUi({ active: targetFile });
    }, b.file);
    await page.waitForSelector('.artboard-label[title="File B"]');

    await expect.poll(() => a.store.snapshot().nodes[a.t1].text).toBe('Flushed on Unmount');
    expect(b.store.snapshot().nodes[b.t1].text).toBe('Original B');
  }, 25_000);

  it('Item 25: layer drag cleans up window listeners on unmount and does not move wrong file', async () => {
    const a = await addFile('Layers A', 'Alpha');
    const b = await addFile('Layers B', 'Beta');
    expect(a.t1).toBe(b.t1);
    expect(a.t2).toBe(b.t2);
    await openTabs([a.file, b.file], a.file);

    await page.click('.layer.is-artboard .layer-chevron');
    await page.waitForSelector('.layer-name[title="First"]');
    await page.waitForSelector('.layer-name[title="Second"]');

    const rows = await page.evaluate(() => {
      let added = 0, removed = 0;
      const origAdd = window.addEventListener.bind(window);
      const origRemove = window.removeEventListener.bind(window);
      (window as any).__layerDragCounts = () => ({ added, removed });
      window.addEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
        if (type === 'pointermove' || type === 'pointerup' || type === 'pointercancel') added++;
        return origAdd(type, listener, options);
      } as typeof window.addEventListener;
      window.removeEventListener = function (type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
        if (type === 'pointermove' || type === 'pointerup' || type === 'pointercancel') removed++;
        return origRemove(type, listener, options);
      } as typeof window.removeEventListener;
      const first = document.querySelector('.layer-name[title="First"]')!.closest('.layer')!.getBoundingClientRect();
      const second = document.querySelector('.layer-name[title="Second"]')!.closest('.layer')!.getBoundingClientRect();
      return {
        x1: first.left + first.width / 2,
        y1: first.top + first.height / 2,
        x2: second.left + second.width / 2,
        y2: second.top + second.height * 0.85,
      };
    });

    // Start dragging First over Second in File A.
    await page.mouse.move(rows.x1, rows.y1);
    await page.mouse.down();
    await page.mouse.move(rows.x2, rows.y2, { steps: 4 });

    // Switch active tab to File B mid-drag (unmounting File A's Layers while pointer is still down).
    await page.evaluate(async (targetFile: string) => {
      const { setUi } = await (new Function('return import("/app/store.ts")'))();
      setUi({ active: targetFile });
    }, b.file);
    await page.waitForSelector('.artboard-label[title="Layers B"]');

    // Listeners from the drag must have been removed on unmount before pointerup.
    const countsBeforeUp = await page.evaluate(() => (window as any).__layerDragCounts());
    expect(countsBeforeUp.added).toBeGreaterThanOrEqual(3);
    expect(countsBeforeUp.removed).toBeGreaterThanOrEqual(3);

    // Release mouse on File B — must NOT reorder either File A or File B.
    await page.mouse.up();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 250)));

    const orderOf = (doc: Doc, parent: string) => Object.values(doc.nodes)
      .filter(n => n.parent === parent)
      .sort((x, y) => x.order < y.order ? -1 : 1)
      .map(n => n.id);
    expect(orderOf(a.store.snapshot(), a.board)).toEqual([a.t1, a.t2]);
    expect(orderOf(b.store.snapshot(), b.board)).toEqual([b.t1, b.t2]);
  }, 25_000);
});
