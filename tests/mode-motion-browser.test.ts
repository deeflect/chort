import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

// Review / Edit and Canvas / Interact move chrome instead of cutting it, in Draft and Code. Each check records what every
// frame painted while a switch plays (rAF samples), so it sees the in-between, not only where things land.
type Frame = Record<string, number>;
const human = { kind: 'human' as const, id: 'local', name: 'You' };
let root: string, app: Awaited<ReturnType<typeof createApplication>>, browser: Awaited<ReturnType<typeof launchBrowser>>;
let draft: string, code: string;

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-motion-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace: root, port, dev: false });
  ({ file: draft } = await app.files.create('Motion'));
  const { store } = await app.open.get(draft);
  const first = Object.keys(store.snapshot().pages)[0];
  await store.commit(human, crypto.randomUUID(), { name: 'updatePage', args: { id: first, background: '#212533' } });
  await store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent: first, nodes: [{ type: 'frame', name: 'Alpha', styles: [['width', '320px'], ['height', '240px']] }] } });
  ({ file: code } = (await app.api('code/create', { name: 'Motion code' })).body as { file: string });
  await writeFile(join(root, code, 'boards/welcome.board.tsx'), 'export function Welcome() { return <main style={{ height: 400, background: "#fff" }}>Welcome</main>; }\n');
  await app.api('code/trust', { file: code });
  browser = await launchBrowser();
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await app?.close();
  await rm(root, { recursive: true, force: true });
});

async function open(file: string, manualEditing: boolean, width = 1440, reduce = false) {
  const page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.setViewport({ width, height: 900 });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }]);
  await page.evaluateOnNewDocument((file, manualEditing) => {
    localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing }));
  }, file, manualEditing);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  return page;
}

const play = '.code-dock [aria-label="Interact (Play)"]';

// Samples every painted frame for `ms` while `act` runs: the pill thumb's slide, the tools rail's width and edges, the switch,
// one board (canvas continuity) and how many mode animations are running.
async function record(page: Page, rail: string, boardSel: string, act: () => Promise<unknown>, pill = '[aria-label="Workspace mode"]', ms = 450): Promise<Frame[]> {
  await page.evaluate((rail, boardSel, pill, ms) => {
    const frames: Record<string, number>[] = [];
    (window as any).frames_ = frames;
    const start = performance.now();
    const tick = () => {
      const dock = document.querySelector(rail), mode = document.querySelector(pill);
      const board = document.querySelector(boardSel)?.getBoundingClientRect();
      const box = dock?.getBoundingClientRect(), sw = mode?.getBoundingClientRect();
      frames.push({
        t: performance.now() - start,
        thumb: mode ? parseFloat(getComputedStyle(mode, '::before').translate) : NaN,
        width: box?.width ?? NaN, left: box?.left ?? NaN, right: box?.right ?? NaN,
        switchLeft: sw?.left ?? NaN, switchRight: sw?.right ?? NaN,
        boardX: board?.x ?? NaN, boardY: board?.y ?? NaN, boardW: board?.width ?? NaN,
        zoom: parseFloat(document.querySelector('.code-zoom .control-rail-value')?.textContent ?? ''),
        running: document.getAnimations().filter(animation => animation.id === 'mode-motion').length,
      });
      if (performance.now() - start < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, rail, boardSel, pill, ms);
  await act();
  await new Promise(resolve => setTimeout(resolve, ms + 100));
  return page.evaluate(() => (window as any).frames_);
}

// A value that moved from `from` to `to` passed through at least one frame strictly between them and never stepped past
// more than `share` of the whole way in one frame.
function glides(frames: Frame[], key: string, from: number, to: number, share = process.env.CI ? 0.92 : 0.75) {
  const values = frames.map(frame => frame[key]).filter(Number.isFinite);
  const span = Math.abs(to - from);
  expect(span).toBeGreaterThan(4);
  expect(values.at(-1)).toBeCloseTo(to, 0);
  expect(values.some(value => Math.min(from, to) + 1 < value && value < Math.max(from, to) - 1), `${key} ${values.join(',')}`).toBe(true);
  const steps = values.slice(1).map((value, i) => Math.abs(value - values[i]));
  expect(Math.max(...steps), `${key} ${values.join(',')}`).toBeLessThan(span * share);
}
const still = (frames: Frame[], key: string) => {
  const values = frames.map(frame => frame[key]).filter(Number.isFinite);
  expect(values.length).toBeGreaterThan(3);
  expect(Math.max(...values) - Math.min(...values), `${key} ${values.join(',')}`).toBeLessThan(1);
};
// Samples every painted frame for `ms` while `act` runs: how many `selector` matches there are, the most opaque one's opacity,
// how many are live (not inert), and whether every leaving copy is inert, hidden from assistive tech, unfocused, out of layout
// and passes pointer hits through to what is under it.
async function fades(page: Page, selector: string, act: () => Promise<unknown>, ms = 450): Promise<Frame[]> {
  await page.evaluate((selector, ms) => {
    const frames: Record<string, number>[] = [];
    (window as any).fades_ = frames;
    const start = performance.now();
    const tick = () => {
      const els = [...document.querySelectorAll(selector)];
      const leaving = els.filter(el => el.closest('[inert]'));
      frames.push({
        t: performance.now() - start,
        count: els.length,
        live: els.length - leaving.length,
        opacity: Math.max(0, ...els.map(el => +getComputedStyle(el).opacity)),
        safe: +leaving.every(el => {
          const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return el.closest('[inert]')!.getAttribute('aria-hidden') === 'true' && !el.contains(document.activeElement) && !(hit && el.contains(hit))
            && getComputedStyle(el).position === 'absolute';
        }),
      });
      if (performance.now() - start < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, selector, ms);
  await act();
  await new Promise(resolve => setTimeout(resolve, ms + 100));
  return page.evaluate(() => (window as any).fades_);
}
// A panel or pill that leaves fades out over several frames where it was, never live once it starts leaving, and is gone.
function fadesOut(frames: Frame[]) {
  const all = frames.map(frame => `${frame.count}/${frame.live}@${frame.opacity.toFixed(2)}`).join(' ');
  expect(frames[0], all).toMatchObject({ count: 1, live: 1, opacity: 1 });
  const leaving = frames.filter(frame => frame.count && !frame.live);
  expect(leaving.filter(frame => frame.opacity > 0.05 && frame.opacity < 0.95).length, all).toBeGreaterThanOrEqual(2);
  expect(frames.every(frame => frame.safe), all).toBe(true);
  const steps = frames.slice(1).map((frame, i) => frames[i].opacity - frame.opacity);
  expect(Math.max(...steps), all).toBeLessThan(0.75);
  expect(frames.at(-1), all).toMatchObject({ count: 0 });
}
const focusRing = (page: Page) => page.evaluate(() => document.activeElement?.matches(':focus-visible') ?? false);
const pillLook = (page: Page, selector: string) => page.$eval(selector, el => {
  const active = el.querySelector('[aria-checked="true"]')!, style = getComputedStyle(active);
  return { shadow: style.boxShadow, fill: style.backgroundColor, thumb: getComputedStyle(el, '::before').backgroundColor, display: getComputedStyle(el, '::before').display,
    sizes: [...el.querySelectorAll('button')].map(button => `${button.getBoundingClientRect().width}x${button.getBoundingClientRect().height}`) };
});

it('slides Draft Review / Edit, eases the tools rail and holds the canvas still, by click and by key', async () => {
  const page = await open(draft, true);
  try {
    await page.waitForSelector('.artboard-label[title="Alpha"]');
    expect(await page.$('.dock .control-rail-divider')).toBeNull();
    expect(await pillLook(page, '.dock [aria-label="Workspace mode"]')).toMatchObject({ shadow: 'none', fill: 'rgba(0, 0, 0, 0)', display: 'block', sizes: ['64x28', '64x28'] });
    const manual = await page.$eval('.dock', el => el.getBoundingClientRect().width);
    let frames = await record(page, '.dock', '.artboard-label[title="Alpha"]', () => page.click('.dock [data-value="agent"]'));
    const agent = frames.at(-1)!.width;
    glides(frames, 'thumb', 66, 0);
    glides(frames, 'width', manual, agent);
    still(frames, 'boardX');
    still(frames, 'boardY');
    // The switch rides the rail's end in every frame, never outside it.
    expect(frames.every(frame => frame.switchRight <= frame.right + 0.5 && frame.switchLeft >= frame.left - 0.5)).toBe(true);
    expect(frames.at(-1)!.running).toBe(0);
    expect(await page.$('.panel-left')).toBeNull();
    // A mouse pick leaves no ring, even once a key is pressed.
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.querySelectorAll(':focus-visible').length)).toBe(0);

    // Keyboard: the ring shows on the moved-to option and the same glide plays back.
    await page.focus('.dock [data-value="agent"]');
    frames = await record(page, '.dock', '.artboard-label[title="Alpha"]', () => page.keyboard.press('ArrowRight'));
    glides(frames, 'thumb', 0, 66);
    glides(frames, 'width', agent, manual);
    still(frames, 'boardX');
    expect(await page.$eval('.dock [data-value="edit"]', el => el === document.activeElement && el.matches(':focus-visible') && getComputedStyle(el).outlineStyle)).toBe('solid');
    await page.waitForSelector('.editor > .panel-left');

    // A reversal mid-glide turns back from where the thumb and rail are, with no jump and nothing left running.
    frames = await record(page, '.dock', '.artboard-label[title="Alpha"]', async () => {
      await page.click('.dock [data-value="agent"]');
      await new Promise(resolve => setTimeout(resolve, 60));
      await page.click('.dock [data-value="edit"]');
    });
    const thumbs = frames.map(frame => frame.thumb);
    expect(Math.min(...thumbs)).toBeGreaterThan(0.5);
    expect(Math.max(...thumbs.slice(1).map((value, i) => Math.abs(value - thumbs[i])))).toBeLessThan(50);
    expect(frames.at(-1)).toMatchObject({ thumb: 66, width: manual, running: 0 });
    still(frames, 'boardX');
  } finally { await page.close(); }
}, 60_000);

it('keeps the narrow Draft dock inside the canvas through the glide and fades instead of sliding under reduced motion', async () => {
  let page = await open(draft, true, 420);
  try {
    await page.waitForSelector('.dock');
    const frames = await record(page, '.dock', '.artboard-label', () => page.click('.dock [data-value="agent"]'));
    const area = await page.$eval('.canvas-area', el => el.getBoundingClientRect().toJSON());
    expect(frames.every(frame => frame.left >= area.left - 0.5 && frame.right <= area.right + 0.5)).toBe(true);
    expect(await page.$eval('.dock', el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await pillLook(page, '.dock [aria-label="Workspace mode"]')).toMatchObject({ sizes: ['64x28', '64x28'] });
  } finally { await page.close(); }
  page = await open(draft, true, 1440, true);
  try {
    await page.waitForSelector('.artboard-label[title="Alpha"]');
    const frames = await record(page, '.dock', '.artboard-label[title="Alpha"]', () => page.click('.dock [data-value="agent"]'));
    // No travel: the rail and thumb land at once, the chosen segment carries the raised fill itself, and only fades run.
    expect(new Set(frames.map(frame => frame.width))).toEqual(new Set([frames[0].width, frames.at(-1)!.width]));
    expect(await pillLook(page, '.dock [aria-label="Workspace mode"]')).toMatchObject({ shadow: 'none', display: 'none' });
    expect((await pillLook(page, '.dock [aria-label="Workspace mode"]')).fill).not.toBe('rgba(0, 0, 0, 0)');
    still(frames, 'boardX');
  } finally { await page.close(); }
}, 60_000);

it('glides Code Review / Edit and holds the boards still while the project panel docks', async () => {
  const page = await open(code, false, 1600);
  try {
    await page.waitForSelector('.code-board iframe');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await page.$('.code-dock .control-rail-divider')).toBeNull();
    const agent = await page.$eval('.code-dock', el => el.getBoundingClientRect().width);
    const frames = await record(page, '.code-dock', '.code-board', () => page.click('.code-dock [data-value="edit"]'));
    glides(frames, 'thumb', 0, 66);
    expect(frames.every(frame => Math.abs(frame.width - agent) < 0.5)).toBe(true);
    still(frames, 'boardX');
    expect(await page.$('.code-left')).not.toBeNull();
    expect(await focusRing(page)).toBe(false);
    expect(await pillLook(page, '.code-dock [aria-label="Workspace mode"]')).toMatchObject({ shadow: 'none', sizes: ['64x28', '64x28'] });
    // Leaving Interact by mouse or by Esc leaves no ring on the switch.
    await page.click(play);
    await page.waitForSelector('.code-playback');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.code-playback', { hidden: true });
    await page.waitForSelector(`${play}[aria-pressed="false"]`);
    expect(await focusRing(page)).toBe(false);
    // A clicked tool keeps no focus either, so the next key rings nothing.
    await page.click('.code-dock [aria-label="Hand"]');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => document.querySelectorAll(':focus-visible').length)).toBe(0);
  } finally { await page.close(); }
}, 60_000);

// Samples every painted frame for `ms` while `act` runs, for each named selector: its painted left and right edges (the first
// match), how many match, how many are live, the most opaque one, and whether every leaving copy is safe (as in `fades`).
// `clip` is the canvas next to the panels: how far left and right it paints (its box, widened by a negative clip-path inset
// while overflow is visible), so a check can see the strip between a sliding panel and the canvas.
async function track(page: Page, items: Record<string, string>, clip: string, act: () => Promise<unknown>, ms = 450): Promise<Frame[]> {
  await page.evaluate((items, clip, ms) => {
    const frames: Record<string, number>[] = [];
    (window as any).track_ = frames;
    const start = performance.now();
    const tick = () => {
      const frame: Record<string, number> = { t: performance.now() - start };
      for (const [name, selector] of Object.entries(items)) {
        const els = [...document.querySelectorAll(selector)], r = els[0]?.getBoundingClientRect();
        const leaving = els.filter(el => el.closest('[inert]'));
        Object.assign(frame, {
          [name + 'X']: r?.left ?? NaN, [name + 'Right']: r?.right ?? NaN,
          [name + 'Count']: els.length, [name + 'Live']: els.length - leaving.length,
          [name + 'Opacity']: Math.max(0, ...els.map(el => +getComputedStyle(el).opacity)),
          [name + 'Safe']: +leaving.every(el => {
            const b = el.getBoundingClientRect(), x = Math.min(Math.max(b.x + b.width / 2, 1), innerWidth - 1), hit = document.elementFromPoint(x, b.y + b.height / 2);
            return el.closest('[inert]')!.getAttribute('aria-hidden') === 'true' && !el.contains(document.activeElement) && !(hit && el.contains(hit));
          }),
        });
      }
      frame.overflow = document.body.scrollWidth - innerWidth;
      const area = document.querySelector(clip);
      if (area) {
        const box = area.getBoundingClientRect(), style = getComputedStyle(area);
        const v = style.overflowX === 'visible' && style.clipPath.startsWith('inset(') ? style.clipPath.slice(6, -1).split(' ').map(parseFloat) : [0];
        const right = v[1] ?? v[0], left = v[3] ?? right;
        Object.assign(frame, { paintLeft: box.left + left, paintRight: box.right - right });
      }
      frames.push(frame);
      if (performance.now() - start < ms) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, items, clip, ms);
  await act();
  await new Promise(resolve => setTimeout(resolve, ms + 100));
  const frames: Frame[] = await page.evaluate(() => (window as any).track_);
  expect(Math.max(...frames.map(frame => frame.overflow))).toBeLessThanOrEqual(0);
  return frames;
}
const trail = (frames: Frame[], name: string) => frames.map(frame => `${frame[name + 'Count']}/${frame[name + 'Live']}@${frame[name + 'X']?.toFixed(1)}`).join(' ');
// Painted X positions while present, in order, must head from `from` to `to` one way only (never back, never past), pass
// through at least two frames clearly between them and never step more than `share` of the way in one frame.
function travels(xs: number[], from: number, to: number, label: string, share = process.env.CI ? 0.92 : 0.75) {
  const span = to - from, sign = Math.sign(span);
  expect(Math.abs(span), label).toBeGreaterThan(40);
  expect(xs.filter(x => Math.min(from, to) + 2 < x && x < Math.max(from, to) - 2).length, label).toBeGreaterThanOrEqual(2);
  const steps = xs.slice(1).map((x, i) => (x - xs[i]) * sign);
  expect(Math.min(...steps), label).toBeGreaterThan(-0.5);
  expect(Math.max(...steps), label).toBeLessThan(Math.abs(span) * share);
  expect(xs.every(x => (x - from) * sign > -0.5 && (to - x) * sign > -0.5), label).toBe(true);
}
// A panel or pill that leaves holds still while live, then slides from `from` toward `to` (its own edge), inert, safe and
// at full opacity, and is gone.
function leaves(frames: Frame[], name: string, from: number, to: number) {
  const label = `${name} ${trail(frames, name)}`;
  expect(frames[0][name + 'Count'], label).toBe(1);
  expect(frames[0][name + 'X'], label).toBeCloseTo(from, 0);
  expect(frames.filter(frame => frame[name + 'Live']).every(frame => Math.abs(frame[name + 'X'] - from) < 0.5), label).toBe(true);
  const out = frames.filter(frame => frame[name + 'Count'] && !frame[name + 'Live']);
  travels([from, ...out.map(frame => frame[name + 'X'])], from, to, label);
  expect(out.every(frame => frame[name + 'Opacity'] > 0.99), label).toBe(true);
  expect(frames.every(frame => frame[name + 'Safe'] && frame[name + 'Count'] <= 1), label).toBe(true);
  expect(frames.at(-1)![name + 'Count'], label).toBe(0);
}
// A panel or pill that comes in is live from its first frame and slides from `from` (its own edge) to where it rests, at
// full opacity, with no copy beside it.
function enters(frames: Frame[], name: string, from: number, to: number) {
  const label = `${name} ${trail(frames, name)}`;
  const shown = frames.filter(frame => frame[name + 'Count']);
  expect(frames[0][name + 'Count'], label).toBe(0);
  expect(shown.every(frame => frame[name + 'Count'] === 1 && frame[name + 'Live'] === 1 && frame[name + 'Opacity'] > 0.99), label).toBe(true);
  travels(shown.map(frame => frame[name + 'X']), from, to, label);
  // The first painted frame is still near the edge.
  expect(Math.abs(shown[0][name + 'X'] - from), label).toBeLessThan(Math.abs(to - from) / 2);
  expect(shown.at(-1)![name + 'X'], label).toBeCloseTo(to, 0);
}
// While a panel slides in beside the canvas, the canvas paints right up to the panel's moving edge: no bare strip where
// boards were cut, and no board painted over the panel.
function meets(frames: Frame[], name: string, side: 'left' | 'right') {
  const shown = frames.filter(frame => frame[name + 'Count']);
  const gaps = shown.map(frame => side === 'left' ? frame.paintLeft - frame[name + 'Right'] : frame[name + 'X'] - frame.paintRight);
  expect(Math.max(...gaps.map(Math.abs)), gaps.map(gap => gap.toFixed(1)).join(',')).toBeLessThan(1.5);
}
const settle = () => new Promise(resolve => setTimeout(resolve, 300));

it('slides the Draft panels out toward their own edges on Edit to Review and back in from them, holding the boards', async () => {
  const page = await open(draft, true);
  try {
    await page.waitForSelector('.artboard-label[title="Alpha"]');
    await page.waitForSelector('.editor > .panel-left');
    await settle();
    // The exposed strip outside the docked canvas needs the same page background during the slide.
    expect(await page.$eval('.editor', el => getComputedStyle(el).backgroundColor)).toBe('rgb(33, 37, 51)');
    const view = 1440, left = await page.$eval('.panel-left', el => el.getBoundingClientRect().width), right = await page.$eval('.panel-right', el => el.getBoundingClientRect().width);
    const items = { left: '.panel-left', right: '.panel-right', board: '.artboard-label[title="Alpha"]' };
    let frames = await track(page, items, '.canvas-area', () => page.click('.dock [data-value="agent"]'));
    leaves(frames, 'left', 0, -left);
    leaves(frames, 'right', view - right, view);
    still(frames, 'boardX');
    await settle();
    frames = await track(page, items, '.canvas-area', () => page.click('.dock [data-value="edit"]'));
    enters(frames, 'left', -left, 0);
    enters(frames, 'right', view, view - right);
    meets(frames, 'left', 'left');
    meets(frames, 'right', 'right');
    still(frames, 'boardX');
    await settle();

    // Reversal mid-slide: the leaving panels turn back from where they are painted, never reach their edges, never jump, never
    // leave a second copy, and end live where they rest.
    frames = await track(page, items, '.canvas-area', async () => {
      await page.click('.dock [data-value="agent"]');
      await new Promise(resolve => setTimeout(resolve, 60));
      await page.click('.dock [data-value="edit"]');
    });
    for (const [name, rest, edge, width] of [['left', 0, -left, left], ['right', view - right, view, right]] as const) {
      const label = `${name} ${trail(frames, name)}`, xs = frames.filter(frame => frame[name + 'Count']).map(frame => frame[name + 'X']);
      expect(frames.some(frame => frame[name + 'Count'] && !frame[name + 'Live']), label).toBe(true);
      expect(frames.every(frame => frame[name + 'Count'] === 1 && frame[name + 'Safe']), label).toBe(true);
      expect(Math.min(...xs.map(x => Math.abs(x - edge))), label).toBeGreaterThan(2);
      expect(xs.some(x => Math.abs(x - rest) > 2), label).toBe(true);
      expect(Math.max(...xs.slice(1).map((x, i) => Math.abs(x - xs[i]))), label).toBeLessThan(width * (process.env.CI ? 0.92 : 0.5));
      expect(frames.at(-1), label).toMatchObject({ [name + 'Count']: 1, [name + 'Live']: 1 });
      expect(frames.at(-1)![name + 'X'], label).toBeCloseTo(rest, 0);
    }
    still(frames, 'boardX');
    await settle();

    // And the other way: Review to Edit turned back mid-slide leaves from where the panel is painted.
    await page.click('.dock [data-value="agent"]');
    await settle();
    frames = await track(page, items, '.canvas-area', async () => {
      await page.click('.dock [data-value="edit"]');
      await new Promise(resolve => setTimeout(resolve, 60));
      await page.click('.dock [data-value="agent"]');
    });
    const xs = frames.filter(frame => frame.leftCount).map(frame => frame.leftX), label = trail(frames, 'left');
    expect(Math.max(...xs), label).toBeLessThan(-2);
    expect(Math.max(...xs.slice(1).map((x, i) => Math.abs(x - xs[i]))), label).toBeLessThan(left * (process.env.CI ? 0.92 : 0.5));
    expect(frames.every(frame => frame.leftCount <= 1 && frame.leftSafe), label).toBe(true);
    expect(frames.at(-1)!.leftCount, label).toBe(0);
  } finally { await page.close(); }
}, 60_000);

it('slides the Draft left panel and its chip from the left edge when collapsed and expanded, and only fades under reduced motion', async () => {
  let page = await open(draft, true);
  try {
    await page.waitForSelector('.editor > .panel-left');
    await settle();
    const left = await page.$eval('.panel-left', el => el.getBoundingClientRect().width);
    const items = { left: '.panel-left', chip: '.file-chip', board: '.artboard-label[title="Alpha"]' };
    let frames = await track(page, items, '.canvas-area', () => page.click('.panel-left [aria-label="Collapse panel"]'));
    leaves(frames, 'left', 0, -left);
    still(frames, 'boardX');
    const chip = await page.$eval('.file-chip', el => el.getBoundingClientRect().toJSON());
    enters(frames, 'chip', -chip.width, chip.left);
    await settle();
    frames = await track(page, items, '.canvas-area', () => page.click('.file-chip [aria-label="Expand panel"]'));
    leaves(frames, 'chip', chip.left, -chip.width);
    enters(frames, 'left', -left, 0);
    meets(frames, 'left', 'left');
    still(frames, 'boardX');
  } finally { await page.close(); }

  // Reduced motion: no travel at all, the panels fade where they are.
  page = await open(draft, true, 1440, true);
  try {
    await page.waitForSelector('.editor > .panel-left');
    await settle();
    let frames = await track(page, { left: '.panel-left', right: '.panel-right' }, '.canvas-area', () => page.click('.dock [data-value="agent"]'));
    for (const name of ['left', 'right']) {
      const label = `${name} ${trail(frames, name)}`, xs = frames.filter(frame => frame[name + 'Count']).map(frame => frame[name + 'X']);
      expect(Math.max(...xs) - Math.min(...xs), label).toBeLessThan(0.5);
      expect(frames.filter(frame => frame[name + 'Count'] && !frame[name + 'Live'] && frame[name + 'Opacity'] < 0.95).length, label).toBeGreaterThanOrEqual(2);
      expect(frames.every(frame => frame[name + 'Safe']), label).toBe(true);
    }
    await settle();
    frames = await track(page, { left: '.panel-left' }, '.canvas-area', () => page.click('.dock [data-value="edit"]'));
    const xs = frames.filter(frame => frame.leftCount).map(frame => frame.leftX);
    expect(Math.max(...xs) - Math.min(...xs), trail(frames, 'left')).toBeLessThan(0.5);
  } finally { await page.close(); }
}, 60_000);

it('slides the Code panels and their open buttons from their own edges, with the boards held on mode switches', async () => {
  let page = await open(code, true, 1600);
  try {
    await page.waitForSelector('.code-board iframe');
    await page.waitForSelector('.code-left');
    await settle();
    const left = await page.$eval('.code-left', el => el.getBoundingClientRect().width);
    const items = { left: '.code-left', open: '.code-open-left', board: '.code-board' };
    let frames = await track(page, items, '.code-canvas', () => page.click('.code-dock [data-value="agent"]'));
    leaves(frames, 'left', 0, -left);
    still(frames, 'boardX');
    await settle();
    frames = await track(page, items, '.code-canvas', () => page.click('.code-dock [data-value="edit"]'));
    enters(frames, 'left', -left, 0);
    meets(frames, 'left', 'left');
    still(frames, 'boardX');
    await settle();
    // Reversal mid-slide turns back from where it is painted.
    frames = await track(page, items, '.code-canvas', async () => {
      await page.click('.code-dock [data-value="agent"]');
      await new Promise(resolve => setTimeout(resolve, 60));
      await page.click('.code-dock [data-value="edit"]');
    });
    const xs = frames.filter(frame => frame.leftCount).map(frame => frame.leftX), label = trail(frames, 'left');
    expect(frames.some(frame => frame.leftCount && !frame.leftLive), label).toBe(true);
    expect(frames.every(frame => frame.leftCount === 1 && frame.leftSafe), label).toBe(true);
    expect(Math.min(...xs), label).toBeGreaterThan(-left + 2);
    expect(Math.max(...xs.slice(1).map((x, i) => Math.abs(x - xs[i]))), label).toBeLessThan(left * 0.5);
    expect(frames.at(-1)).toMatchObject({ leftCount: 1, leftLive: 1, leftX: 0 });
    await settle();
    // The close and open buttons: the panel and the open pill each travel to and from the left edge.
    frames = await track(page, items, '.code-canvas', () => page.click('.code-left [aria-label="Close project panel"]'));
    leaves(frames, 'left', 0, -left);
    still(frames, 'boardX');
    const pill = await page.$eval('.code-open-left', el => el.getBoundingClientRect().toJSON());
    enters(frames, 'open', -pill.width, pill.left);
    await settle();
    frames = await track(page, items, '.code-canvas', () => page.click('.code-open-left button'));
    leaves(frames, 'open', pill.left, -pill.width);
    enters(frames, 'left', -left, 0);
    meets(frames, 'left', 'left');
    still(frames, 'boardX');
  } finally { await page.close(); }

  // Narrow: the inspector opens over the canvas from the right edge and closes back to it, as does its pill.
  page = await open(code, true, 900);
  try {
    await page.waitForSelector('.code-open-right');
    await settle();
    const items = { right: '.code-right', open: '.code-open-right' };
    const pill = await page.$eval('.code-open-right', el => el.getBoundingClientRect().toJSON());
    let frames = await track(page, items, '.code-canvas', () => page.click('.code-open-right button'));
    const right = await page.$eval('.code-right', el => el.getBoundingClientRect().width);
    enters(frames, 'right', 900, 900 - right);
    leaves(frames, 'open', pill.left, 900);
    await settle();
    frames = await track(page, items, '.code-canvas', () => page.click('.code-right [aria-label="Close inspector"]'));
    leaves(frames, 'right', 900 - right, 900);
    enters(frames, 'open', 900, pill.left);
  } finally { await page.close(); }

  // Reduced motion: no travel.
  page = await open(code, true, 1600, true);
  try {
    await page.waitForSelector('.code-left');
    await settle();
    const frames = await track(page, { left: '.code-left' }, '.code-canvas', () => page.click('.code-dock [data-value="agent"]'));
    const xs = frames.filter(frame => frame.leftCount).map(frame => frame.leftX);
    expect(Math.max(...xs) - Math.min(...xs), trail(frames, 'left')).toBeLessThan(0.5);
  } finally { await page.close(); }
}, 90_000);

it('fades the Draft history pill out on Edit to Review, never live', async () => {
  const page = await open(draft, true);
  try {
    await page.waitForSelector('.editor > .panel-left');
    fadesOut(await fades(page, '.history-pill', () => page.click('.dock [data-value="agent"]')));
  } finally { await page.close(); }
}, 60_000);

it('fades the Code history out on Edit to Review and playback out of Interact', async () => {
  const page = await open(code, true, 1600);
  try {
    await page.waitForSelector('.code-board iframe');
    await page.waitForSelector('.code-left');
    await new Promise(resolve => setTimeout(resolve, 300));
    fadesOut(await fades(page, '.code-history', () => page.click('.code-dock [data-value="agent"]')));
    await page.click(play);
    await page.waitForSelector('.code-playback');
    await new Promise(resolve => setTimeout(resolve, 300));
    fadesOut(await fades(page, '.code-playback', () => page.click(play)));
    expect(await focusRing(page)).toBe(false);
  } finally { await page.close(); }
}, 60_000);

// Zooms the Code canvas out well below the 35% Interact floor.
async function overview(page: Page) {
  for (let i = 0; i < 8 && await page.$eval('.code-zoom .control-rail-value', el => parseFloat(el.textContent!)) >= 30; i++) await page.click('.code-zoom [aria-label="Zoom out"]');
  await new Promise(resolve => setTimeout(resolve, 250));
  return page.$eval('.code-zoom .control-rail-value', el => parseFloat(el.textContent!));
}

it('eases Code Interact from the overview to 35% around the board under the centre, stops on reversal, lands at once when reduced', async () => {
  let page = await open(code, false, 1600);
  try {
    await page.waitForSelector('.code-board iframe');
    await new Promise(resolve => setTimeout(resolve, 300));
    const from = await overview(page);
    const w0 = await page.$eval('.code-board', el => el.getBoundingClientRect().width);
    const center = await page.$eval('.code-canvas', el => { const r = el.getBoundingClientRect(); return r.x + r.width / 2; });
    let frames = await record(page, '.code-dock', '.code-board', () => page.click(play));
    glides(frames, 'boardW', w0, frames.at(-1)!.boardW, 0.5);
    glides(frames, 'zoom', from, 35);
    // The board point under the canvas centre stays under it in every frame.
    const anchor = frames.map(frame => (center - frame.boardX) / frame.boardW);
    expect(Math.max(...anchor) - Math.min(...anchor), anchor.join(',')).toBeLessThan(0.01);
    expect(frames.at(-1)!.running).toBe(0);

    // Leaving Interact mid-ease stops the zoom where it is: no write after.
    await page.click(play);
    const back = await overview(page);
    frames = await record(page, '.code-dock', '.code-board', async () => {
      await page.click(play);
      // Reversed on the first intermediate frame: a fixed wait can land after the ease has rounded to 35%.
      await page.waitForFunction((from, play) => {
        if (parseFloat(document.querySelector('.code-zoom .control-rail-value')!.textContent!) <= from) return false;
        document.querySelector<HTMLElement>(play)!.click();
        return true;
      }, {}, back, play);
    });
    const end = frames.at(-1)!;
    expect(end.zoom, frames.map(frame => frame.zoom).join(',')).toBeGreaterThan(back);
    expect(end.zoom, frames.map(frame => frame.zoom).join(',')).toBeLessThan(35);
    still(frames.filter(frame => frame.t > 250), 'boardW');
    await new Promise(resolve => setTimeout(resolve, 300));
    expect(await page.$eval('.code-zoom .control-rail-value', el => parseFloat(el.textContent!))).toBe(end.zoom);

    // The user's wheel wins as soon as the first intermediate zoom frame is visible.
    const start = await overview(page);
    frames = await record(page, '.code-dock', '.code-board', async () => {
      await page.click(play);
      const interrupted = await page.waitForFunction(from => {
        const zoom = parseFloat(document.querySelector('.code-zoom .control-rail-value')!.textContent!);
        if (zoom <= from) return false;
        const canvas = document.querySelector('.code-canvas')!;
        const box = canvas.getBoundingClientRect();
        canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true,
          deltaY: 50, clientX: box.x + box.width / 2, clientY: box.y + box.height / 2 }));
        return zoom;
      }, {}, start);
      expect(await interrupted.jsonValue()).toBeLessThan(35);
    });
    expect(frames.at(-1)!.zoom).toBeLessThan(start);
    still(frames.filter(frame => frame.t > 250), 'boardW');
  } finally { await page.close(); }

  page = await open(code, false, 1600, true);
  try {
    await page.waitForSelector('.code-board iframe');
    await new Promise(resolve => setTimeout(resolve, 300));
    const from = await overview(page);
    const frames = await record(page, '.code-dock', '.code-board', () => page.click(play));
    expect(new Set(frames.map(frame => frame.zoom))).toEqual(new Set([from, 35]));
  } finally { await page.close(); }
}, 90_000);
