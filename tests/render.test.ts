import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createWorkerManager } from '../src/core/worker/bridge.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { createStore } from '../src/core/doc/store.ts';
import type { Actor, Doc } from '../src/shared/types.ts';

let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  browser = await launchBrowser(undefined, process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []);
  page = await browser.newPage();
  await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
  await page.waitForFunction(() => !!window.chortWorker);
}, 30000);
afterAll(async () => { await page?.close(); await browser?.close(); await vite?.close(); });

const human: Actor = { kind: 'human', id: 'local', name: 'You' };

describe('renderer patches', () => {
  it('keeps existing elements on insert and moves them on reparent and reorder', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 't', { name: 'addPage', args: { name: 'Page' } });
    const pageId = Object.keys(store.snapshot().pages)[0];
    const [board] = (await store.commit(human, 't', { name: 'insertNodes', args: { parent: pageId, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '200px'], ['height', '200px']] }] } })).created;
    const [b, c] = (await store.commit(human, 't', { name: 'insertNodes', args: { parent: board, nodes: [{ type: 'frame', name: 'B', styles: [] }, { type: 'frame', name: 'C', styles: [] }] } })).created;
    const [x, y] = (await store.commit(human, 't', { name: 'insertNodes', args: { parent: b, nodes: [{ type: 'text', name: 'X', styles: [], text: 'x' }, { type: 'text', name: 'Y', styles: [], text: 'y' }] } })).created;
    const doc: Doc = store.snapshot();
    const insert = await store.commit(human, 't', { name: 'insertNodes', args: { parent: c, nodes: [{ type: 'text', name: 'Z', styles: [], text: 'z' }] } });
    expect(insert.patches.some(patch => patch.path.length === 1 && patch.path[0] === 'nextId')).toBe(true);
    const [z] = insert.created;
    const reparent = (await store.commit(human, 't', { name: 'moveNodes', args: { ids: [x], parent: c, before: z } })).patches;
    const reorder = (await store.commit(human, 't', { name: 'moveNodes', args: { ids: [z], parent: c, before: x } })).patches;
    const expected = (id: string) => Object.values(store.snapshot().nodes).filter(node => node.parent === id).sort((p, q) => p.order < q.order ? -1 : 1).map(node => node.id);

    const result = await page.evaluate(async ({ doc, insert, reparent, reorder, ids }) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      try {
        renderer.mount(doc);
        const kids = (id: string) => Array.from(renderer.element(id)!.children).map(el => (el as HTMLElement).dataset.nodeId);
        const before = { board: renderer.element(ids.board), x: renderer.element(ids.x) };
        renderer.apply(insert);
        const inserted = { board: renderer.element(ids.board) === before.board && before.board.isConnected, x: renderer.element(ids.x) === before.x && before.x.isConnected, z: !!renderer.element(ids.z)?.isConnected };
        renderer.apply(reparent);
        const moved = renderer.element(ids.x) === before.x && before.x.isConnected;
        const afterReparent = { b: kids(ids.b), c: kids(ids.c) };
        renderer.apply(reorder);
        return { inserted, moved, afterReparent, afterReorder: kids(ids.c) };
      } finally { renderer.clear(); container.remove(); }
    }, { doc, insert: insert.patches, reparent, reorder, ids: { board, b, c, x, z } });

    expect(result.inserted).toEqual({ board: true, x: true, z: true });
    expect(result.moved).toBe(true);
    expect(result.afterReparent).toEqual({ b: [y], c: [x, z] });
    expect(result.afterReorder).toEqual(expected(c));
    expect(result.afterReorder).toEqual([z, x]);
  });

  it('falls back per shader kind and clears the failure on mount', async () => {
    const result = await page.evaluate(async () => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const proto = WebGL2RenderingContext.prototype;
      const { shaderSource, getShaderParameter } = proto;
      const sources = new WeakMap<WebGLShader, string>();
      proto.shaderSource = function (shader, source) { sources.set(shader, source); return shaderSource.call(this, shader, source); };
      proto.getShaderParameter = function (shader, name) { return sources.get(shader)?.includes('mat2 r = mat2') ? false : getShaderParameter.call(this, shader, name); }; // breaks only `dots`
      const warn = console.warn; console.warn = () => {};
      const painter = new ShaderPainter(); painter.editor = true;
      const els = ['mesh', 'dots'].map(() => { const el = document.createElement('div'); el.style.cssText = 'width:30px;height:30px'; document.body.append(el); return el; });
      try {
        painter.sync('m', els[0], { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 });
        painter.sync('d', els[1], { kind: 'dots', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const state = { gl: !!painter.gl, failed: painter.failed, broken: [...painter.broken], running: painter.frame !== 0 };
        const lose = painter.gl?.getExtension('WEBGL_lose_context');
        painter.clear();
        const cleared = painter.broken.size === 0 && !painter.failed;
        if (!lose) return { ...state, cleared };
        // Lost, then a remount clears `failed`: the loop must not keep requesting frames until the context is restored.
        const frames = () => new Promise(resolve => setTimeout(resolve, 150));
        lose.loseContext();
        await frames();
        painter.clear();
        const raf = window.requestAnimationFrame;
        let requested = 0;
        window.requestAnimationFrame = callback => { requested++; return raf.call(window, callback); };
        try {
          painter.sync('m', els[0], { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 });
          await frames();
          const lost = { requested, failed: painter.failed };
          lose.restoreContext();
          await frames();
          return { ...state, cleared, lost, restored: { drawing: requested > 0, gl: !!painter.gl && !painter.gl.isContextLost(), failed: painter.failed } };
        } finally { window.requestAnimationFrame = raf; }
      } finally { painter.clear(); els.forEach(el => el.remove()); proto.shaderSource = shaderSource; proto.getShaderParameter = getShaderParameter; console.warn = warn; }
    });
    console.info(`per-kind shader failure ${result.gl ? 'tested' : 'untested: no WebGL in this browser'}`);
    if (result.gl) expect(result).toEqual({ gl: true, failed: false, broken: ['dots'], running: true, cleared: true, lost: { requested: 0, failed: true }, restored: { drawing: true, gl: true, failed: false } });
    else expect(result.cleared).toBe(true);
  });

  it('caps the capture backing store and only animates shaders in view', async () => {
    const result = await page.evaluate(async () => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const shader = { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 };
      const make = (css: string) => { const el = document.createElement('div'); el.style.cssText = css; document.body.append(el); return el; };
      const frame = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const wide = make('width:6000px;height:60px'), near = make('position:fixed;left:0;top:0;width:30px;height:30px'), far = make('position:fixed;left:0;top:-5000px;width:30px;height:30px');
      const capture = new ShaderPainter(), editor = new ShaderPainter(); editor.editor = true;
      try {
        capture.sync('w', wide, shader);
        capture.drawAll(2);
        const gl = document.createElement('canvas').getContext('webgl');
        const cap = Math.min(8192, gl?.getParameter(gl.MAX_RENDERBUFFER_SIZE) || 8192);
        const box = [capture.entries.get('w').canvas.width, capture.entries.get('w').canvas.height];

        const counts: Record<string, number> = { n: 0, f: 0 };
        const draw = editor.draw;
        editor.draw = function (id: string) { counts[id]++; return draw.call(this, id); };
        editor.sync('n', near, shader);
        editor.sync('f', far, shader);
        await frame(); await new Promise(resolve => setTimeout(resolve, 100));
        const settled = { ...counts };
        await new Promise(resolve => setTimeout(resolve, 100));
        const offscreen = { n: counts.n - settled.n, f: counts.f - settled.f };
        far.style.top = '40px';
        const deadline = performance.now() + 1000;
        while (counts.f === settled.f && performance.now() < deadline) await frame();
        const back = counts.f - settled.f;
        far.style.top = '-5000px';
        await frame(); await frame();
        const before = counts.f;
        editor.drawAll();
        return { cap, box, offscreen, back, drawAll: counts.f - before };
      } finally { capture.clear(); editor.clear(); [wide, near, far].forEach(el => el.remove()); }
    });
    expect(result.box).toEqual([result.cap, Math.round(120 * result.cap / 12000)]);
    expect(result.offscreen.n).toBeGreaterThan(0);
    expect(result.offscreen.f).toBe(0);
    expect(result.back).toBeGreaterThan(0);
    expect(result.drawAll).toBe(1);
  });

  it.each([
    { property: 'left', styles: [['left', '-50%'], ['width', '800px']] },
    { property: 'width', styles: [['left', '0px'], ['width', '600%'], ['min-width', '800px']] },
  ])('moves a board beside percentage geometry on the editor canvas ($property)', async ({ property, styles }) => {
    const store = createStore({ file: 'placement.chort', doc: emptyDoc() });
    await store.commit(human, 'seed', { name: 'addPage', args: { name: 'Destination' } });
    await store.commit(human, 'seed', { name: 'addPage', args: { name: 'Source' } });
    const [target, source] = Object.keys(store.snapshot().pages);
    const [existing] = (await store.commit(human, 'seed', { name: 'insertNodes', args: { parent: target, nodes: [
      { type: 'frame', name: 'Existing', styles: [...styles as [string, string][], ['height', '400px']] },
    ] } })).created;
    const [incoming] = (await store.commit(human, 'seed', { name: 'insertNodes', args: { parent: source, nodes: [
      { type: 'frame', name: 'Incoming', styles: [['width', '300px'], ['height', '400px']] },
    ] } })).created;
    const workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`, launch: (async () => browser) as never });
    const stage = workers.open('placement.chort', store.snapshot());
    store.setStage(stage);
    try {
      const normal = (await stage.measure([existing]))[existing]!;
      if (property === 'left') expect(normal.x).toBeLessThan(0);
      else expect(normal.width).toBeGreaterThan(4800);
      await store.commit(human, 'move', { name: 'moveToPage', args: { ids: [incoming], page: target } });
      expect((await stage.measure([existing]))[existing]).toEqual(normal);
      const editorBoxes = await page.evaluate(async (doc, ids) => {
        const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
        const { default: css } = await (new Function('return import("/app/editor/Editor.css?inline")'))();
        const style = document.createElement('style'); style.textContent = css; document.head.append(style);
        const canvas = document.createElement('div'); canvas.className = 'editor-canvas'; document.body.append(canvas);
        const editor = new Renderer(canvas);
        try {
          editor.mount(doc, { editor: true });
          return ids.map(id => {
            const { x, y, width, height } = editor.element(id).getBoundingClientRect();
            return { x, y, width, height };
          });
        } finally { editor.clear(); canvas.remove(); style.remove(); }
      }, store.snapshot(), [existing, incoming]);
      expect(editorBoxes).toEqual([{ x: 0, y: 0, width: 800, height: 400 }, { x: 900, y: 0, width: 300, height: 400 }]);
    } finally { await stage.close(); }
  }, 30000);

  it('a capture reports the shader kinds it drew as the fallback, only for the captured node', async () => {
    const shader = (kind: string) => ({ kind, colors: ['#000000', '#ffffff'], speed: 0, scale: 1 });
    const doc = { schema: 2, nextId: 9, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
      a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '100px'], ['height', '100px']] },
      m: { id: 'm', type: 'frame', name: 'Mesh', parent: 'a', order: 'a', styles: [['width', '50px'], ['height', '50px']], shader: shader('mesh') },
      t: { id: 't', type: 'text', name: 'T', parent: 'm', order: 'a', styles: [], text: 'x' },
      b: { id: 'b', type: 'frame', name: 'B', parent: 'p', order: 'b', styles: [['width', '100px'], ['height', '100px']], shader: shader('dots') },
    } } as unknown as Doc;
    const workers = createWorkerManager({ baseUrl: `http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}`, launch: (async () => browser) as never });
    const stage = workers.open('shader.chort', doc);
    try {
      expect((await stage.capture('a', 'png')).bytes.length).toBeGreaterThan(0);
      const worker = (await browser.pages()).find(item => item !== page && item.url().endsWith('/worker.html'))!;
      const gl = await worker.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
      if (gl) expect((await stage.capture('a', 'png')).fallback).toBeUndefined();
      // A lost context makes every shader draw the gradient, like a page with no WebGL.
      await worker.evaluate(() => { WebGL2RenderingContext.prototype.isContextLost = () => true; });
      expect((await stage.capture('a', 'png')).fallback).toEqual(['mesh']);
      expect((await stage.capture('t', 'png')).fallback).toEqual(['mesh']);
      expect((await stage.capture('b', 'webp')).fallback).toEqual(['dots']);
    } finally { await stage.close(); }
  }, 30000);

  it('updates CSS vars on token-only patches without remounting DOM nodes', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 3, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: { '--accent': '#ff0000' }, tokenMeta: {}, comments: {}, nodes: {
        a: { id: 'a', type: 'frame', name: 'A', parent: 'p', order: 'a', styles: [['width', '40px'], ['height', '40px'], ['background-color', 'var(--accent)']] },
      } };
      try {
        renderer.mount(doc as any, { editor: true });
        const host = renderer.hosts.get('a');
        const el = renderer.element('a')!;
        const initial = getComputedStyle(el).backgroundColor;
        renderer.apply([{ op: 'replace', path: ['tokens', '--accent'], value: '#008000' }]);
        const single = { sameHost: renderer.hosts.get('a') === host, sameEl: renderer.element('a') === el, color: getComputedStyle(el).backgroundColor };
        renderer.apply([{ op: 'replace', path: ['tokens'], value: { '--accent': '#0000ff' } }]);
        const full = { sameHost: renderer.hosts.get('a') === host, sameEl: renderer.element('a') === el, color: getComputedStyle(el).backgroundColor };
        return { initial, single, full };
      } finally { renderer.clear(); container.remove(); }
    });
    expect(result).toEqual({
      initial: 'rgb(255, 0, 0)',
      single: { sameHost: true, sameEl: true, color: 'rgb(0, 128, 0)' },
      full: { sameHost: true, sameEl: true, color: 'rgb(0, 0, 255)' },
    });
  });

  it('removes the old child DOM node when a nested frame moves onto the page as a top-level artboard, and lifts named <span style> into node.styles', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const { normalize } = await (new Function('return import("/worker/normalize.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 5, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {}, nodes: {
        board: { id: 'board', type: 'frame', name: 'Board', parent: 'p', order: 'a', styles: [['width', '400px'], ['height', '200px']] },
        list: { id: 'list', type: 'frame', name: 'List', parent: 'board', order: 'a', styles: [['display', 'flex']] },
        card: { id: 'card', type: 'frame', name: 'Card', parent: 'list', order: 'a', styles: [['width', '120px'], ['height', '60px']] },
        other: { id: 'other', type: 'frame', name: 'Other', parent: 'list', order: 'b', styles: [['width', '120px'], ['height', '60px']] },
      } };
      try {
        renderer.mount(doc as any, { editor: false });
        renderer.apply([
          { op: 'replace', path: ['nodes', 'card', 'parent'], value: 'p' },
          { op: 'replace', path: ['nodes', 'card', 'order'], value: 'b' },
        ]);
        const listKids = Array.from(renderer.element('list')!.children).map(el => (el as HTMLElement).dataset.nodeId);
        const cardHasHost = renderer.hosts.has('card') && renderer.hosts.get('card')!.isConnected;
        const cardElConnected = !!renderer.element('card')?.isConnected;
        const normalized = normalize('\n<span layer-name="Fare Subtitle" style="font-size: 13px; color: #555">Ages 6–18</span>', { parent: 'board', mode: 'insert-children' });
        return { listKids, cardHasHost, cardElConnected, normalized: normalized.nodes };
      } finally { renderer.clear(); container.remove(); }
    });
    expect(result.listKids).toEqual(['other']);
    expect(result.cardHasHost).toBe(true);
    expect(result.cardElConnected).toBe(true);
    expect(result.normalized[0]).toMatchObject({
      type: 'text',
      name: 'Fare Subtitle',
      text: 'Ages 6–18',
      styles: expect.arrayContaining([['font-size', '13px'], ['color', '#555']]),
    });
  });

  it('cleans up visibilitychange listener and WebGL state on ShaderPainter.destroy()', async () => {
    const result = await page.evaluate(async () => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const added: EventListenerOrEventListenerObject[] = [];
      const removed: EventListenerOrEventListenerObject[] = [];
      const origAdd = document.addEventListener.bind(document);
      const origRemove = document.removeEventListener.bind(document);
      document.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: any) => {
        if (type === 'visibilitychange') added.push(listener);
        return origAdd(type, listener, options);
      }) as typeof document.addEventListener;
      document.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: any) => {
        if (type === 'visibilitychange') removed.push(listener);
        return origRemove(type, listener, options);
      }) as typeof document.removeEventListener;
      const el = document.createElement('div');
      el.style.cssText = 'width:30px;height:30px';
      document.body.append(el);
      const painter = new ShaderPainter(); painter.editor = true;
      try {
        painter.sync('a', el, { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 1, scale: 1 });
        painter.destroy();
        document.dispatchEvent(new Event('visibilitychange'));
        return {
          addedCount: added.length,
          removedCount: removed.length,
          sameHandler: added.length === 1 && removed[0] === added[0],
          entries: painter.entries.size,
          frame: painter.frame,
          gl: painter.gl,
          contextCanvas: painter.contextCanvas,
        };
      } finally {
        painter.destroy();
        el.remove();
        document.addEventListener = origAdd;
        document.removeEventListener = origRemove;
      }
    });
    expect(result).toEqual({ addedCount: 1, removedCount: 1, sameHandler: true, entries: 0, frame: 0, gl: null, contextCanvas: null });
  });

  it('mounts only the active page on setPage, keeps fit-content content-visibility auto, and sets media attrs', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = {
        schema: 2, nextId: 10,
        pages: { p1: { id: 'p1', name: 'P1', order: 'a', background: '#fff' }, p2: { id: 'p2', name: 'P2', order: 'b', background: '#fff' } },
        dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
        nodes: {
          a1: { id: 'a1', type: 'frame', name: 'A1', parent: 'p1', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
          img: { id: 'img', type: 'image', name: 'Img', parent: 'a1', order: 'a', styles: [['width', '20px'], ['height', '20px']], src: 'assets/a.png' },
          vid: { id: 'vid', type: 'video', name: 'Vid', parent: 'a1', order: 'b', styles: [['width', '20px'], ['height', '20px']], src: 'assets/a.mp4' },
          a2: { id: 'a2', type: 'frame', name: 'A2', parent: 'p2', order: 'a', styles: [['width', '320px'], ['height', 'fit-content']] },
          t2: { id: 't2', type: 'text', name: 'T2', parent: 'a2', order: 'a', styles: [['height', '42px']], text: 'Hello' },
        },
      };
      try {
        renderer.setPage('p1');
        renderer.mount(doc as any, { editor: true });
        const onP1 = {
          hosts: [...renderer.hosts.keys()],
          hasA2: !!renderer.element('a2'),
          decoding: (renderer.element('img') as HTMLImageElement).decoding,
          preload: (renderer.element('vid') as HTMLVideoElement).preload,
        };
        renderer.setPage('p2');
        const host2 = renderer.hosts.get('a2')!;
        const onP2 = {
          hosts: [...renderer.hosts.keys()],
          hasA1: !!renderer.element('a1'),
          hasT2: !!renderer.element('t2')?.isConnected,
          cv: host2.style.contentVisibility,
          cis: host2.style.containIntrinsicSize,
          height: renderer.element('a2')!.offsetHeight,
        };
        renderer.setPage('p1');
        renderer.setPage('p2');
        const rememberedCis = renderer.hosts.get('a2')!.style.containIntrinsicSize;
        renderer.setPage(null);
        const all = [...renderer.hosts.keys()].sort();
        return { onP1, onP2, rememberedCis, all };
      } finally { renderer.clear(); container.remove(); }
    });
    expect(result.onP1).toEqual({ hosts: ['a1'], hasA2: false, decoding: 'async', preload: 'metadata' });
    expect(result.onP2).toEqual({ hosts: ['a2'], hasA1: false, hasT2: true, cv: 'auto', cis: 'auto 320px auto 900px', height: 42 });
    expect(result.rememberedCis).toBe('auto 320px auto 42px');
    expect(result.all).toEqual(['a1', 'a2']);
  });

  it('keeps absolute fit-content artboards sized, visible, and hit-testable under content-visibility: auto', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div');
      container.style.cssText = 'position:fixed;left:0;top:0;width:800px;height:600px';
      document.body.append(container);
      const renderer = new Renderer(container);
      const doc = {
        schema: 2, nextId: 10,
        pages: { p1: { id: 'p1', name: 'P1', order: 'a', background: '#fff' }, p2: { id: 'p2', name: 'P2', order: 'b', background: '#fff' } },
        dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
        nodes: {
          a1: { id: 'a1', type: 'frame', name: 'A1', parent: 'p1', order: 'a', styles: [['width', '200px'], ['height', '100px']] },
          a2: { id: 'a2', type: 'frame', name: 'A2', parent: 'p2', order: 'a', styles: [['position', 'absolute'], ['left', '0px'], ['top', '0px'], ['width', '320px'], ['height', 'fit-content'], ['padding-top', '16px'], ['padding-bottom', '16px'], ['box-sizing', 'border-box'], ['background-color', '#224466']] },
          t2: { id: 't2', type: 'text', name: 'T2', parent: 'a2', order: 'a', styles: [['height', '42px'], ['background-color', '#ff0000']], text: 'Hello' },
        },
      };
      try {
        renderer.setPage('p2');
        renderer.mount(doc as any, { editor: true });
        const host = renderer.hosts.get('a2')!;
        const el = renderer.element('a2')!;
        const child = renderer.element('t2')!;
        const initialCis = host.style.containIntrinsicSize;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const hostHeight = host.offsetHeight;
        const hostRectHeight = Math.round(host.getBoundingClientRect().height);
        const childRect = child.getBoundingClientRect();
        const cx = childRect.left + childRect.width / 2, cy = childRect.top + childRect.height / 2;
        const docHit = document.elementsFromPoint(cx, cy).includes(host);
        const shadowHit = host.shadowRoot!.elementsFromPoint(cx, cy).includes(child);
        const elPos = el.style.position;
        const cv = host.style.contentVisibility;
        renderer.setPage('p1');
        renderer.setPage('p2');
        const rememberedCis = renderer.hosts.get('a2')!.style.containIntrinsicSize;
        return { cv, initialCis, hostHeight, hostRectHeight, elPos, docHit, shadowHit, rememberedCis };
      } finally { renderer.clear(); container.remove(); }
    });
    expect(result).toEqual({
      cv: 'auto',
      initialCis: 'auto 320px auto 900px',
      hostHeight: 74,
      hostRectHeight: 74,
      elPos: 'relative',
      docHit: true,
      shadowHit: true,
      rememberedCis: 'auto 320px auto 74px',
    });
  });

  it('sizes the artboard host to el border-box so content-box padding is never clipped', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div');
      container.style.cssText = 'position:fixed;left:0;top:0;width:900px;height:700px';
      document.body.append(container);
      const renderer = new Renderer(container);
      const doc = {
        schema: 2, nextId: 4,
        pages: { p1: { id: 'p1', name: 'P1', order: 'a', background: '#0A0A0A' } },
        dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
        nodes: {
          a1: { id: 'a1', type: 'frame', name: 'Padded', parent: 'p1', order: 'a', styles: [['width', '640px'], ['height', '440px'], ['padding', '40px'], ['background-color', '#0B0D14']] },
        },
      };
      try {
        renderer.setPage('p1');
        renderer.mount(doc as any, { editor: true });
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const host = renderer.hosts.get('a1')!, el = renderer.element('a1')!;
        return { hostW: host.offsetWidth, hostH: host.offsetHeight, elW: el.offsetWidth, elH: el.offsetHeight, cv: host.style.contentVisibility };
      } finally { renderer.clear(); container.remove(); }
    });
    expect(result).toEqual({ hostW: 720, hostH: 520, elW: 720, elH: 520, cv: 'auto' });
  });

  it('pauses the glyph rAF loop when settled in idle or hidden and resumes on state or visibility change', async () => {
    await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
    let result: { idleQueued: number; workingQueued: number; stillWorking: number; hiddenQueued: number; resumedQueued: number; settledIdleQueued: number };
    try {
    result = await page.evaluate(async () => {
      const { default: G } = await (new Function('return import("/app/ui/glyph/engine.ts")'))();
      const origRaf = window.requestAnimationFrame;
      const origCancel = window.cancelAnimationFrame;
      let nextId = 1;
      const queued = new Map<number, FrameRequestCallback>();
      window.requestAnimationFrame = cb => { const id = nextId++; queued.set(id, cb); return id; };
      window.cancelAnimationFrame = id => { queued.delete(id); };
      const origClock = G.clock;
      let now = 1000;
      G.clock = () => now;
      const host = document.createElement('div');
      document.body.append(host);
      let handle: { set(state: string): void; remove(): void } | null = null;
      const runFrame = (dtMs: number) => {
        now += dtMs;
        const batch = [...queued.entries()];
        queued.clear();
        for (const [, cb] of batch) cb(now);
      };
      try {
        const mounted = handle = G.mount(host, { state: 'idle', size: 24, fit: true });
        const idleQueued = queued.size;
        mounted.set('working');
        const workingQueued = queued.size;
        runFrame(16);
        const stillWorking = queued.size;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
        const hiddenQueued = queued.size;
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
        const resumedQueued = queued.size;
        mounted.set('idle');
        for (let i = 0; i < 40 && queued.size > 0; i++) runFrame(50);
        const settledIdleQueued = queued.size;
        return { idleQueued, workingQueued, stillWorking, hiddenQueued, resumedQueued, settledIdleQueued };
      } finally {
        delete (document as any).hidden;
        handle?.remove();
        host.remove();
        G.clock = origClock;
        window.requestAnimationFrame = origRaf;
        window.cancelAnimationFrame = origCancel;
      }
    });
    } finally {
      await page.emulateMediaFeatures([]);
    }
    expect(result).toEqual({ idleQueued: 0, workingQueued: 1, stillWorking: 1, hiddenQueued: 0, resumedQueued: 1, settledIdleQueued: 0 });
  });
});

describe('render and check performance paths', () => {
  it('scoped check returns exactly the full check filtered to the requested nodes', async () => {
    const node = (id: string, parent: string, order: string, styles: [string, string][], extra: object = {}) => ({ id, type: 'frame', name: id, parent, order, styles, ...extra });
    const text = (id: string, parent: string, order: string, styles: [string, string][]) => node(id, parent, order, styles, { type: 'text', text: id });
    const cell = (id: string, parent: string, order: string) => node(id, parent, order, [['width', '40px'], ['height', '20px'], ['flex-shrink', '0']]);
    const doc = {
      schema: 2, nextId: 100, pages: { p: { id: 'p', name: 'Page', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
      nodes: {
        board: node('board', 'p', 'a', [['width', '400px'], ['height', '300px'], ['background', '#ffffff'], ['display', 'flex'], ['flex-direction', 'column']]),
        tiny: text('tiny', 'board', 'a', [['font-size', '10px'], ['color', '#000000']]),
        pale: text('pale', 'board', 'b', [['font-size', '16px'], ['color', '#cccccc']]),
        wide: text('wide', 'board', 'c', [['font-size', '16px'], ['white-space', 'nowrap'], ['width', '30px'], ['overflow', 'visible'], ['color', '#000000']]),
        fine: text('fine', 'board', 'd', [['font-size', '16px'], ['color', '#000000']]),
        ...Object.fromEntries([0, 1, 2].flatMap(row => {
          const id = `row${row}`;
          return [[id, node(id, 'board', `e${row}`, [['display', 'flex'], ['padding-left', row === 2 ? '3px' : '0px']])], [`${id}a`, cell(`${id}a`, id, 'a')], [`${id}b`, cell(`${id}b`, id, 'b')]];
        })),
      },
    };
    const result = await page.evaluate(async ({ doc }) => {
      window.chortWorker.mount(doc as never);
      const full = window.chortWorker.check('board').issues;
      const key = (issues: { nodeId: string; rule: string; message: string }[]) => issues.map(issue => `${issue.nodeId}|${issue.rule}|${issue.message}`);
      const scoped = (ids: string[]) => key(window.chortWorker.check('board', undefined, undefined, ids).issues);
      const cases = [['tiny'], ['pale'], ['wide'], ['fine'], ['row2a', 'row2b'], ['row0a'], ['tiny', 'row2a', 'board'], ['missing']];
      return { rules: [...new Set(full.map(issue => issue.rule))], cases: cases.map(ids => ({ ids, scoped: scoped(ids), expected: key(full.filter(issue => ids.includes(issue.nodeId))) })), all: key(window.chortWorker.check('board').issues).length === key(full).length };
    }, { doc });
    expect(result.rules).toEqual(expect.arrayContaining(['tiny-text', 'contrast', 'lanes']));
    for (const entry of result.cases) expect(entry.scoped, entry.ids.join()).toEqual(entry.expected);
    expect(result.cases.some(entry => entry.expected.length > 0)).toBe(true);
    expect(result.all).toBe(true);
  });

  it('reconciles only touched parents and fresh subtrees yet matches a fresh mount', async () => {
    const store = createStore({ file: 'test.chort', doc: emptyDoc() });
    await store.commit(human, 't', { name: 'addPage', args: { name: 'Page' } });
    const pageId = Object.keys(store.snapshot().pages)[0];
    const frame = (name: string, children: object[] = []) => ({ type: 'frame', name, styles: [], children });
    const [board] = (await store.commit(human, 't', { name: 'insertNodes', args: { parent: pageId, nodes: [{ type: 'frame', name: 'Board', styles: [['width', '300px'], ['height', '300px']], children: [
      frame('A', [frame('a1', [frame('a1x')]), frame('a2')]), frame('B', [frame('b1'), { type: 'text', name: 'T', styles: [], text: 't' }]), frame('C', [frame('c1')])] }] } } as never)).created;
    const doc: Doc = store.snapshot();
    const named = (name: string) => Object.values(doc.nodes).find(node => node.name === name)!.id;
    const ids = Object.fromEntries(['A', 'B', 'C', 'a1', 'a1x', 'a2', 'b1', 'T', 'c1'].map(name => [name, named(name)]));
    const patches = async (op: object) => (await store.commit(human, 't', op as never)).patches;
    const style = await patches({ name: 'setStyles', args: { ids: [ids.A], set: [['background', 'red']] } });
    const reorder = await patches({ name: 'moveNodes', args: { ids: [ids.B], parent: board, before: ids.A } });
    const reparent = await patches({ name: 'moveNodes', args: { ids: [ids.a1], parent: ids.C } });
    const nested = await patches({ name: 'insertNodes', args: { parent: ids.c1, nodes: [frame('n1', [frame('n2')])] } });
    // Type change: the text node becomes a frame that gains a child in the same apply.
    const retype = [
      { op: 'replace', path: ['nodes', ids.T], value: { id: ids.T, type: 'frame', name: 'T', parent: ids.B, order: doc.nodes[ids.T].order, styles: [] } },
      { op: 'add', path: ['nodes', 'tc'], value: { id: 'tc', type: 'frame', name: 'tc', parent: ids.T, order: 'a', styles: [] } },
    ];
    const result = await page.evaluate(async ({ doc, board, ids, steps }) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const spare = document.createElement('div'); document.body.append(spare);
      const renderer = new Renderer(container), fresh = new Renderer(spare);
      const sig = (el: HTMLElement): unknown => [el.dataset.nodeId, el.tagName, el.style.cssText, Array.from(el.children).filter(child => (child as HTMLElement).dataset.nodeId).map(child => sig(child as HTMLElement))];
      const calls: string[] = [];
      const reconcile = renderer.reconcile.bind(renderer);
      renderer.reconcile = (id: string) => { calls.push(id); reconcile(id); };
      try {
        renderer.mount(doc);
        const a1x = renderer.element(ids.a1x), a1 = renderer.element(ids.a1);
        const out: { step: string; calls: string[]; same: boolean }[] = [];
        for (const [step, patches] of Object.entries(steps) as [string, never][]) {
          calls.length = 0;
          renderer.apply(patches);
          fresh.mount(renderer.doc);
          out.push({ step, calls: [...calls], same: JSON.stringify(sig(renderer.element(board)!)) === JSON.stringify(sig(fresh.element(board)!)) });
        }
        return { out, kept: renderer.element(ids.a1) === a1 && renderer.element(ids.a1x) === a1x && a1!.isConnected, retyped: renderer.element(ids.T)?.tagName, retypedKids: Array.from(renderer.element(ids.T)!.children).map(el => (el as HTMLElement).dataset.nodeId) };
      } finally { renderer.clear(); fresh.clear(); container.remove(); spare.remove(); }
    }, { doc, board, ids, steps: { style, reorder, reparent, retype, nested } });
    for (const step of result.out) expect(step.same, step.step).toBe(true);
    const calls = Object.fromEntries(result.out.map(step => [step.step, step.calls]));
    const untouched = (step: string, ...names: string[]) => { for (const name of names) expect(calls[step], `${step} must not reconcile ${name}`).not.toContain(ids[name]); };
    untouched('style', 'a1', 'a1x', 'a2', 'b1', 'c1');
    untouched('reorder', 'a1', 'a1x', 'a2', 'b1', 'c1');
    untouched('reparent', 'a1x', 'a2', 'b1');
    untouched('nested', 'a2', 'b1', 'A');
    expect(result.kept).toBe(true);
    expect(result.retyped).toBe('DIV');
    expect(result.retypedKids).toEqual(['tc']);
  });

  it('keeps the shader context across Renderer.clear() and releases it on dispose()', async () => {
    const result = await page.evaluate(async () => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const doc = { schema: 2, nextId: 5, pages: { p: { id: 'p', name: 'P', order: 'a', background: '#fff' } }, dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
        nodes: { b: { id: 'b', type: 'frame', name: 'b', parent: 'p', order: 'a', styles: [['width', '40px'], ['height', '40px']], shader: { kind: 'mesh', colors: ['#000000', '#ffffff'], speed: 0, scale: 1 } } } };
      try {
        renderer.mount(doc);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const painter = renderer.shaders;
        const gl = painter.gl;
        if (!gl) return { gl: false };
        const program = painter.programs.size;
        renderer.clear();
        const afterClear = { sameGl: painter.gl === gl, programs: painter.programs.size === program, entries: painter.entries.size };
        renderer.mount(doc);
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const remounted = painter.gl === gl;
        renderer.dispose();
        return { gl: true, program, afterClear, remounted, afterDispose: { gl: painter.gl, programs: painter.programs.size, entries: painter.entries.size } };
      } finally { renderer.clear(); container.remove(); }
    });
    console.info(`shader context reuse ${result.gl ? 'tested' : 'untested: no WebGL in this browser'}`);
    if (result.gl) expect(result).toEqual({ gl: true, program: 1, afterClear: { sameGl: true, programs: true, entries: 0 }, remounted: true, afterDispose: { gl: null, programs: 0, entries: 0 } });
  });

  it('preserves named inline spans inside block divs and rejects out-of-range CSS hex escapes safely', async () => {
    const result = await page.evaluate(async () => {
      const { normalize, safeCssValue } = await (new Function('return import("/worker/normalize.ts")'))();
      const parsed = normalize('<div layer-name="Row"><span layer-name="Badge">NEW</span><span layer-name="Label">Pro</span></div>', { mode: 'insert-children' });
      return {
        rootType: parsed.nodes[0]?.type,
        childNames: parsed.nodes[0]?.children?.map((c: { name: string }) => c.name),
        badEscape: safeCssValue('\\ffffff'),
      };
    });
    expect(result).toEqual({ rootType: 'frame', childNames: ['Badge', 'Label'], badEscape: false });
  });

  it('tracks usesMouse, unlistens pointer on clear/drop, batches pointer layout reads before draw, and keeps LRU programs + clean Renderer.kids', async () => {
    const result = await page.evaluate(async () => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();

      let activeMoveListeners = 0;
      const origAdd = window.addEventListener.bind(window);
      const origRemove = window.removeEventListener.bind(window);
      window.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => {
        if (type === 'pointermove') activeMoveListeners++;
        return origAdd(type, listener, options);
      }) as typeof window.addEventListener;
      window.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => {
        if (type === 'pointermove') activeMoveListeners--;
        return origRemove(type, listener, options);
      }) as typeof window.removeEventListener;

      const makeBox = (left: number) => {
        const el = document.createElement('div');
        el.style.cssText = `position:fixed;left:${left}px;top:0;width:40px;height:40px`;
        document.body.append(el);
        return el;
      };
      const elStatic = makeBox(0), elMouseA = makeBox(0), elMouseB = makeBox(0);
      const painter = new ShaderPainter();
      painter.editor = true;
      try {
        // Non-interactive static shader must not attach window pointermove listener.
        painter.sync('s', elStatic, { kind: 'ascii', colors: ['#000000', '#ffffff'], speed: 0, scale: 1 });
        const listenersForStatic = activeMoveListeners;

        const interactive = {
          kind: 'custom' as const,
          colors: ['#000000', '#ffffff'],
          speed: 0,
          scale: 1,
          passes: [{ fragment: 'vec4 shade(vec2 uv, vec2 q) { return vec4(u_mouse.xy, 0.0, 1.0); }' }],
        };
        painter.sync('a', elMouseA, interactive);
        painter.sync('b', elMouseB, interactive);
        const listenersForInteractive = activeMoveListeners;

        // Verify updatePointer skips static non-mouse entries and batches all getBoundingClientRect() reads before any draw().
        const events: string[] = [];
        const origRectA = elMouseA.getBoundingClientRect.bind(elMouseA);
        const origRectB = elMouseB.getBoundingClientRect.bind(elMouseB);
        const origRectS = elStatic.getBoundingClientRect.bind(elStatic);
        elStatic.getBoundingClientRect = () => { events.push('rect:s'); return origRectS(); };
        elMouseA.getBoundingClientRect = () => { events.push('rect:a'); return origRectA(); };
        elMouseB.getBoundingClientRect = () => { events.push('rect:b'); return origRectB(); };
        const origDraw = painter.draw.bind(painter);
        painter.draw = (id: string, measure?: boolean, dt?: number) => {
          events.push(`draw:${id}`);
          return origDraw(id, measure, dt);
        };

        painter.updatePointer(20, 10, false, false);
        const batchedEvents = [...events];
        painter.draw = origDraw;

        painter.drop('a');
        painter.drop('b');
        const listenersAfterDropMouse = activeMoveListeners;
        painter.sync('a', elMouseA, interactive);
        const listenersReattached = activeMoveListeners;
        painter.clear();
        const listenersAfterClear = activeMoveListeners;

        // Verify LRU program cache (MAX_PROGRAMS = 128): touching shader 0 keeps it alive when shader 128 is compiled.
        const glOk = !!document.createElement('canvas').getContext('webgl2');
        let lruKeptZero = true, lruEvictedOne = true;
        if (glOk) {
          const makeCustom = (i: number) => ({
            kind: 'custom' as const,
            colors: ['#000000', '#ffffff'],
            speed: 0,
            scale: 1,
            passes: [{ fragment: `vec4 shade(vec2 uv, vec2 q) { return vec4(${(i / 256).toFixed(5)}, uv.x, uv.y, 1.0); }` }],
          });
          for (let i = 0; i < 128; i++) painter.compile(makeCustom(i));
          const keysBefore = [...painter.programs.keys()];
          const key0 = keysBefore[0], key1 = keysBefore[1];
          // Touch shader 0 via compile() AND via render/program() so it moves to MRU.
          painter.sync('lru', elMouseA, makeCustom(0));
          painter.compile(makeCustom(128));
          lruKeptZero = painter.programs.has(key0);
          lruEvictedOne = !painter.programs.has(key1);
        }

        // Verify Renderer.kids deletes entries when nodes and pages are removed.
        const container = document.createElement('div');
        document.body.append(container);
        const renderer = new Renderer(container);
        const doc = {
          schema: 2, nextId: 10,
          pages: {
            p1: { id: 'p1', name: 'P1', order: 'a', background: '#fff' },
            p2: { id: 'p2', name: 'P2', order: 'b', background: '#fff' },
          },
          dividers: {}, tokens: {}, tokenMeta: {}, comments: {},
          nodes: {
            b1: { id: 'b1', type: 'frame', name: 'B1', parent: 'p1', order: 'a', styles: [['width', '100px'], ['height', '100px']] },
            c1: { id: 'c1', type: 'frame', name: 'C1', parent: 'b1', order: 'a', styles: [] },
            leaf: { id: 'leaf', type: 'text', name: 'L', parent: 'c1', order: 'a', styles: [], text: 'hi' },
            b2: { id: 'b2', type: 'frame', name: 'B2', parent: 'p2', order: 'a', styles: [['width', '100px'], ['height', '100px']] },
          },
        };
        renderer.mount(doc);
        const kidsBefore = [...renderer.kids.keys()].sort();
        renderer.apply([
          { op: 'remove', path: ['nodes', 'leaf'] },
          { op: 'remove', path: ['nodes', 'c1'] },
          { op: 'remove', path: ['nodes', 'b2'] },
          { op: 'remove', path: ['pages', 'p2'] },
        ]);
        const kidsAfter = [...renderer.kids.keys()].sort();
        renderer.dispose();
        container.remove();

        return {
          listenersForStatic,
          listenersForInteractive,
          batchedEvents,
          listenersAfterDropMouse,
          listenersReattached,
          listenersAfterClear,
          lruKeptZero,
          lruEvictedOne,
          kidsBefore,
          kidsAfter,
        };
      } finally {
        window.addEventListener = origAdd;
        window.removeEventListener = origRemove;
        painter.destroy();
        elStatic.remove();
        elMouseA.remove();
        elMouseB.remove();
      }
    });

    expect(result.listenersForStatic).toBe(0);
    expect(result.listenersForInteractive).toBe(1);
    expect(result.batchedEvents).toEqual(['rect:a', 'rect:b', 'draw:a', 'draw:b']);
    expect(result.listenersAfterDropMouse).toBe(0);
    expect(result.listenersReattached).toBe(1);
    expect(result.listenersAfterClear).toBe(0);
    expect(result.lruKeptZero).toBe(true);
    expect(result.lruEvictedOne).toBe(true);
    expect(result.kidsBefore).toEqual(['b1', 'c1', 'p1', 'p2']);
    expect(result.kidsAfter).toEqual(['b1', 'p1']);
  });
});
