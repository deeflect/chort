import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type ViteDevServer } from 'vite';
import { applyOperation } from '../src/core/doc/ops.ts';
import { emptyDoc } from '../src/core/doc/migrate.ts';
import { parseOperation } from '../src/core/doc/parse.ts';
import { validate } from '../src/core/doc/validate.ts';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { MAX_MOTIONS, motionLength, motionPresets, videoSeconds } from '../src/shared/motion.ts';
import { defaultLayer, SHADER_PRESETS } from '../src/shared/shader.ts';
import type { Actor, Doc, Motion } from '../src/shared/types.ts';

const human: Actor = { kind: 'human', id: 'h', name: 'H' };
const move = (effect: Motion['effect'], more: Partial<Motion> = {}): Motion => ({ effect, start: 1, duration: 2, ease: 'linear', ...more });

function board(): Doc {
  const doc = emptyDoc();
  doc.pages.p1 = { id: 'p1', name: 'Page', order: 'a', background: '#ffffff' };
  applyOperation(doc, parseOperation('insertNodes', { parent: 'p1', nodes: [{ type: 'frame', name: 'Board', styles: [['width', '400px'], ['height', '300px']], shader: defaultLayer('glass-ribbon'), children: [
    { type: 'text', name: 'Title', styles: [['opacity', '0.8'], ['translate', '10px 5px']], text: 'Hi' },
    { type: 'svg', name: 'Mark', styles: [['width', '100px'], ['height', '20px']], svg: '<svg viewBox="0 0 100 20"><path d="M0 10H100" stroke="#000"/></svg>' },
  ] }] }, human));
  return doc;
}
const idOf = (doc: Doc, name: string) => Object.values(doc.nodes).find(node => node.name === name)!.id;

describe('motion data', () => {
  it('stores, copies and clears moves, and keeps them when a layer is replaced', () => {
    const doc = board(), title = idOf(doc, 'Title'), root = idOf(doc, 'Board');
    const motion = [move('rise')];
    applyOperation(doc, parseOperation('setMotion', { ids: [title], motion }, human));
    validate(doc);
    expect(motionLength(doc, root)).toBe(3);
    const [copy] = applyOperation(doc, parseOperation('duplicateNodes', { ids: [title] }, human)).created;
    expect(doc.nodes[copy].motion).toEqual(motion);
    expect(doc.nodes[copy].motion).not.toBe(doc.nodes[title].motion);
    applyOperation(doc, parseOperation('replaceNodes', { target: title, nodes: [{ id: title, type: 'text', name: 'Title', styles: [], text: 'New' }] }, human));
    expect(doc.nodes[title]).toMatchObject({ text: 'New', motion });
    applyOperation(doc, parseOperation('setMotion', { ids: [title, copy], motion: null }, human));
    expect(doc.nodes[title].motion).toBeUndefined();
    expect(motionLength(doc, root)).toBe(0);
    expect(videoSeconds(doc, root)).toBe(5);
  });

  it('refuses moves a layer cannot play', () => {
    const doc = board(), title = idOf(doc, 'Title');
    const set = (motion: unknown) => applyOperation(doc, parseOperation('setMotion', { ids: [title], motion }, human));
    for (const bad of [[], [move('draw')], [move('control', { control: 'twist', from: 0 })], [move('fade', { from: 1 })], [move('fade', { start: 59, duration: 5 })], [move('fade', { duration: 0 })], [{ ...move('fade'), ease: 'bounce' }],
      Array.from({ length: MAX_MOTIONS + 1 }, () => move('fade')), [move('fade', { start: -0.1 })]]) expect(() => set(bad)).toThrow();
    expect(doc.nodes[title].motion).toBeUndefined();
    // On a layer that has a shader, so only the payload is wrong.
    const root = idOf(doc, 'Board'), control = (more: Partial<Motion>) => () => applyOperation(doc, parseOperation('setMotion', { ids: [root], motion: [move('control', { control: 'twist', from: 0, ...more })] }, human));
    expect(control({ control: 'bad name' })).toThrow();
    expect(control({ from: NaN })).toThrow();
    expect(control({})).not.toThrow();
  });

  it('drops only the moves a replaced layer can no longer play', () => {
    const doc = board(), mark = idOf(doc, 'Mark');
    applyOperation(doc, parseOperation('setMotion', { ids: [mark], motion: [move('draw'), move('fade')] }, human));
    applyOperation(doc, parseOperation('replaceNodes', { target: mark, nodes: [{ id: mark, type: 'frame', name: 'Mark', styles: [] }] }, human));
    validate(doc);
    expect(doc.nodes[mark]).toMatchObject({ type: 'frame', motion: [move('fade')] });
  });

  it('offers moves by layer, and only shader moves on a board', () => {
    const doc = board(), names = (name: string, top = false) => motionPresets(doc.nodes[idOf(doc, name)], top).map(item => item.control ?? item.effect);
    expect(names('Board', true)).toEqual(['twist', 'width', 'dispersion', 'hue']);
    expect(names('Mark')[0]).toBe('draw');
    expect(names('Title')).toEqual(['fade', 'rise', 'slide', 'grow', 'drift']);
  });

  it('stops counting a control move once its shader is gone', () => {
    const doc = board(), root = idOf(doc, 'Board');
    applyOperation(doc, parseOperation('setMotion', { ids: [root], motion: [move('control', { control: 'twist', from: 0 })] }, human));
    expect(motionLength(doc, root)).toBe(3);
    applyOperation(doc, parseOperation('setShader', { ids: [root], shader: null }, human));
    validate(doc);
    expect(motionLength(doc, root)).toBe(0);
  });
});

describe('motion on screen', () => {
  let vite: ViteDevServer, browser: Awaited<ReturnType<typeof launchBrowser>>, page: Awaited<ReturnType<typeof browser.newPage>>;
  beforeAll(async () => {
    vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
    await vite.listen();
    browser = await launchBrowser(undefined, process.platform === 'linux' ? ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []);
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(vite.httpServer!.address() as { port: number }).port}/worker.html`);
    await page.waitForFunction(() => !!window.chortWorker);
  }, 30_000);
  afterAll(async () => { await browser?.close(); await vite?.close(); });

  it('moves from the start value to the authored design and leaves nothing behind', async () => {
    const doc = board(), root = idOf(doc, 'Board'), title = idOf(doc, 'Title'), mark = idOf(doc, 'Mark');
    // The shader clock stands still, so only the move changes the picture.
    doc.nodes[root].shader = { ...defaultLayer('glass-ribbon'), speed: 0 };
    doc.nodes[root].motion = [move('control', { control: 'twist', from: 0 })];
    doc.nodes[title].motion = [move('rise')];
    doc.nodes[mark].motion = [move('draw')];
    const seen = await page.evaluate(async (doc, root, title, mark) => {
      window.chortWorker.mount(doc);
      const find = (id: string) => document.querySelector('[data-artboard-id]')!.shadowRoot!.querySelector<HTMLElement>(`[data-node-id="${id}"]`)!;
      const at = async (seconds: number | null) => {
        await window.chortWorker.setTime(seconds);
        window.chortWorker.drawShaders(1, root);
        const text = getComputedStyle(find(title)), line = getComputedStyle(find(mark).querySelector('path')!);
        return { opacity: +text.opacity, translate: text.translate, dash: line.strokeDasharray, inline: find(title).style.cssText, picture: (find(root).firstElementChild as HTMLCanvasElement).toDataURL() };
      };
      return { rest: await at(null), before: await at(0), middle: await at(2), after: await at(3.5), again: await at(null) };
    }, doc, root, title, mark);
    expect(seen.before).toMatchObject({ opacity: 0, translate: '10px 45px' });
    expect(seen.middle.opacity).toBeCloseTo(0.4, 2);
    expect(seen.middle.translate).toBe('10px 25px');
    expect(seen.middle.dash).not.toBe('none');
    expect(seen.before.picture).not.toBe(seen.rest.picture);
    expect(seen.middle.picture).not.toBe(seen.before.picture);
    expect(seen.after).toEqual(seen.rest);
    expect(seen.again).toEqual(seen.rest);
    expect(seen.middle.inline).toBe(seen.rest.inline);
  }, 30_000);

  it('fades stacked entrances once, with the earliest', async () => {
    const doc = board(), title = idOf(doc, 'Title');
    // Listed last on purpose: the start decides, not the order.
    doc.nodes[title].motion = [move('rise', { start: 2, duration: 1 }), move('fade', { start: 0, duration: 1 })];
    const seen = await page.evaluate(async (doc, title) => {
      window.chortWorker.mount(doc);
      const el = document.querySelector('[data-artboard-id]')!.shadowRoot!.querySelector(`[data-node-id="${title}"]`)!;
      const out: number[] = [];
      for (const at of [0, 0.5, 1.5, 2.5]) { await window.chortWorker.setTime(at); out.push(+getComputedStyle(el).opacity); }
      return out;
    }, doc, title);
    expect(seen[0]).toBe(0);
    expect(seen[1]).toBeCloseTo(0.4, 2);
    expect(seen.slice(2)).toEqual([0.8, 0.8]);
  });

  it('plays every effect on one board and leaves the other at rest', async () => {
    const doc = board(), root = idOf(doc, 'Board');
    const stack = { kind: 'stack' as const, layers: [{ ...defaultLayer('glass-ribbon'), speed: 0, enabled: false }, { ...defaultLayer('glass-ribbon'), speed: 0 }] };
    const parts = { fade: 'frame', rise: 'frame', slide: 'frame', grow: 'frame', drift: 'frame', hue: 'frame', draw: 'svg', control: 'frame' } as const;
    applyOperation(doc, parseOperation('insertNodes', { parent: root, nodes: Object.entries(parts).map(([name, type]) => ({ type, name, styles: [['width', '100px'], ['height', '20px']],
      ...(type === 'svg' ? { svg: '<svg viewBox="0 0 100 20"><path d="M0 10H100" stroke="#000"/></svg>' } : {}), ...(name === 'control' ? { shader: stack } : {}),
      motion: [name === 'control' ? move('control', { control: 'twist', from: 0, ease: 'in' }) : move(name as Motion['effect'])] })) }, human));
    const [other] = applyOperation(doc, parseOperation('duplicateNodes', { ids: [root] }, human)).created;
    const seen = await page.evaluate(async (doc, root, other) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      try {
        renderer.mount(doc);
        const look = (board: string) => Object.fromEntries(renderer.childNodes(board).slice(2).map((node: { id: string; name: string }) => {
          const el = renderer.element(node.id), { opacity, translate, scale, filter } = getComputedStyle(el), shader = renderer.shaders.entries.get(node.id)?.shader;
          return [node.name, { opacity: +opacity, translate, scale, filter, dash: parseFloat(getComputedStyle(el.querySelector('path') ?? el).strokeDashoffset), twist: shader?.layers.map((layer: { params?: { twist?: number } }) => layer.params?.twist) }];
        }));
        const rest = look(root), at: Record<string, ReturnType<typeof look>> = {};
        for (const seconds of [0, 2, 2.5, 4]) { renderer.setMotion(seconds, root); at[seconds] = look(root); }
        renderer.setMotion(2, root);
        const others = look(other);
        renderer.setMotion(null, root);
        return { rest, at, others, after: look(root) };
      } finally { renderer.dispose(); container.remove(); }
    }, doc, root, other);
    const [start, middle, late, end] = [seen.at[0], seen.at[2], seen.at[2.5], seen.at[4]];
    for (const name of ['fade', 'rise', 'slide', 'grow']) expect([start[name].opacity, middle[name].opacity, end[name].opacity]).toEqual([0, 0.5, 1]);
    expect([start.rise.translate, middle.rise.translate]).toEqual(['0px 40px', '0px 20px']);
    expect([start.slide.translate, middle.slide.translate]).toEqual(['-60px', '-30px']);
    expect([start.grow.scale, middle.grow.scale]).toEqual(['0.7', '0.85']);
    expect(middle.drift).toMatchObject({ opacity: 1, translate: '0px -14px' });
    expect([start.hue.filter, middle.hue.filter]).toEqual(['hue-rotate(120deg)', 'hue-rotate(60deg)']);
    expect(start.draw.dash).toBeCloseTo(101, 1);
    expect(middle.draw.dash).toBeCloseTo(50.5, 1);
    expect(late.draw.dash).toBeCloseTo(25.25, 1);
    // The enabled layer owns the control, and a slow start is well behind the even half.
    const authored = SHADER_PRESETS['glass-ribbon'].controls!.find(control => control.name === 'twist')!.default as number;
    expect(start.control.twist).toEqual([null, 0]);
    expect(middle.control.twist![0]).toBeNull();
    expect(middle.control.twist![1] / authored).toBeGreaterThan(0);
    expect(middle.control.twist![1] / authored).toBeLessThan(0.3);
    expect(late.control.twist![1] / authored).toBeGreaterThan(middle.control.twist![1] / authored);
    expect(seen.others).toEqual(seen.rest);
    expect(seen.after).toEqual(seen.rest);
  }, 30_000);

  it('puts a layer back to rest when it moves to another board while playing', async () => {
    const doc = board(), from = idOf(doc, 'Board');
    const [to] = applyOperation(doc, parseOperation('duplicateNodes', { ids: [from] }, human)).created;
    const shader = { ...defaultLayer('glass-ribbon'), speed: 0 };
    const [group] = applyOperation(doc, parseOperation('insertNodes', { parent: from, nodes: [{ type: 'frame', name: 'Group', styles: [], children: [
      { type: 'frame', name: 'Moving', styles: [['width', '100px'], ['height', '20px']], shader, motion: [move('rise'), move('control', { control: 'twist', from: 0 })] },
    ] }] }, human)).created;
    const moving = idOf(doc, 'Moving');
    const seen = await page.evaluate(async (doc, from, to, group, moving) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container);
      const look = () => { const el = renderer.element(moving), { opacity, translate } = getComputedStyle(el); return { opacity, translate, shader: renderer.shaders.entries.get(moving).shader, moving: el.getAnimations().length }; };
      try {
        renderer.mount(doc);
        const rest = look(), el = renderer.element(moving);
        renderer.setMotion(2, from);
        const playing = look();
        renderer.apply([{ op: 'replace', path: ['nodes', group, 'parent'], value: to }]);
        const adopted = look();
        renderer.setMotion(2.1, from);
        renderer.setMotion(null, from);
        return { rest, playing, adopted, stopped: look(), same: renderer.element(moving) === el };
      } finally { renderer.dispose(); container.remove(); }
    }, doc, from, to, group, moving);
    expect(seen.same).toBe(true);
    expect(seen.playing).toMatchObject({ opacity: '0.5', translate: '0px 20px' });
    expect(seen.playing.shader).not.toEqual(seen.rest.shader);
    expect(seen.adopted).toEqual(seen.rest);
    expect(seen.stopped).toEqual(seen.rest);
  });

  it('keeps a moving control through an edit, and follows a new shader or a removed move', async () => {
    const doc = board(), root = idOf(doc, 'Board');
    doc.nodes[root].shader = { ...defaultLayer('glass-ribbon'), speed: 0, params: { twist: 1 } };
    doc.nodes[root].motion = [move('control', { control: 'twist', from: 0 })];
    const seen = await page.evaluate(async (doc, root) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container), twist = () => renderer.shaders.entries.get(root).shader.params.twist;
      const set = (key: string, value: unknown) => { renderer.apply([{ op: 'replace', path: ['nodes', root, key], value }]); return twist(); };
      try {
        renderer.mount(doc);
        renderer.setMotion(2, root);
        const renamed = set('name', 'Renamed'), swapped = set('shader', { ...doc.nodes[root].shader, params: { twist: 0.5 } });
        const removed = set('motion', [{ effect: 'fade', start: 0, duration: 1, ease: 'linear' }]);
        renderer.setMotion(null, root);
        return { renamed, swapped, removed, stopped: twist() };
      } finally { renderer.dispose(); container.remove(); }
    }, doc, root);
    expect(seen).toEqual({ renamed: 0.5, swapped: 0.25, removed: 0.5, stopped: 0.5 });
  });

  it('does not draw a moving shader out of view until it comes back', async () => {
    const seen = await page.evaluate(async shader => {
      const { ShaderPainter } = await (new Function('return import("/render/shaders.ts")'))();
      const el = document.createElement('div'); el.style.cssText = 'position:fixed;left:0;top:-5000px;width:30px;height:30px'; document.body.append(el);
      const painter = new ShaderPainter(); painter.editor = true;
      const until = async (done: () => boolean) => { const deadline = performance.now() + 2000; while (!done() && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10)); return done(); };
      let draws = 0;
      const draw = painter.draw;
      painter.draw = function (...args: unknown[]) { draws++; return draw.apply(this, args); };
      try {
        painter.sync('s', el, shader);
        const away = await until(() => painter.offscreen.has(el));
        await until(() => draws >= 2); // sync() draw plus the initial ResizeObserver report
        draws = 0;
        painter.play('s', shader); painter.play('s', shader);
        const hidden = draws;
        el.style.top = '0px';
        const back = await until(() => draws > 0), once = draws;
        painter.play('s', shader);
        return { away, hidden, back, once, visible: draws - once };
      } finally { painter.destroy(); el.remove(); }
    }, { ...defaultLayer('glass-ribbon'), speed: 0 });
    expect(seen).toEqual({ away: true, hidden: 0, back: true, once: 1, visible: 1 });
  });

  it('draws a feedback shader once per video frame', async () => {
    const doc = board(), root = idOf(doc, 'Board');
    const [other] = applyOperation(doc, parseOperation('duplicateNodes', { ids: [root] }, human)).created;
    doc.nodes[other].motion = [move('hue')];
    const seen = await page.evaluate(async (doc, root, other) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const container = document.createElement('div'); document.body.append(container);
      const renderer = new Renderer(container), frames = () => renderer.shaders.entries.get(root).frameCount;
      try {
        renderer.mount(doc);
        const counts: number[] = [];
        for (const at of [0, 1 / 30, 2 / 30]) { renderer.setTime(at, root, false); renderer.drawShaders(1, root); counts.push(frames()); }
        const still = renderer.element(other).getAnimations().length;
        renderer.setTime(1); // the short form still draws by itself
        return { counts, still, alone: frames(), all: renderer.element(other).getAnimations().length };
      } finally { renderer.dispose(); container.remove(); }
    }, doc, root, other);
    // Without WebGL every draw is the fallback, which counts no frames.
    if (seen.alone) expect([seen.counts, seen.alone]).toEqual([[1, 2, 3], 4]);
    expect([seen.still, seen.all]).toEqual([0, 1]);
  });

  it('unloads videos when a detached renderer is cleared', async () => {
    const doc = board(), root = idOf(doc, 'Board');
    applyOperation(doc, parseOperation('insertNodes', { parent: root, nodes: [
      { type: 'video', name: 'Plain', styles: [], src: `assets/${'a'.repeat(64)}.mp4` }, { type: 'video', name: 'Shaded', styles: [], src: `assets/${'a'.repeat(64)}.mp4`, shader: defaultLayer('mesh') },
    ] }, human));
    const seen = await page.evaluate(async (doc, ids) => {
      const { Renderer } = await (new Function('return import("/render/apply.ts")'))();
      const renderer = new Renderer(document.createElement('div'));
      renderer.mount(doc);
      const videos: HTMLVideoElement[] = ids.map(id => renderer.element(id)).map((el: HTMLElement) => el instanceof HTMLVideoElement ? el : el.querySelector('video')!);
      const paused: number[] = [];
      videos.forEach((video, index) => { video.pause = () => { paused.push(index); }; });
      const before = videos.map(video => video.hasAttribute('src'));
      renderer.clear();
      renderer.dispose();
      return { before, after: videos.map(video => video.hasAttribute('src')), paused };
    }, doc, [idOf(doc, 'Plain'), idOf(doc, 'Shaded')]);
    expect(seen).toEqual({ before: [true, true], after: [false, false], paused: [0, 1] });
  });
});
