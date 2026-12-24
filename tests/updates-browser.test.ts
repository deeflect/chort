// Update messages (chort board "Update messages"): the card in each view, What's new and the Settings row, driven by a stand-in for the desktop bridge.
// SHOTS=<dir> also writes screenshots for a side-by-side with the boards.
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
const OUT = process.env.SHOTS;
const shot = async (page: Page, name: string) => { if (OUT) { await new Promise(resolve => setTimeout(resolve, 500)); await page.screenshot({ path: `${OUT}/${name}.png` }); } };
let app: Awaited<ReturnType<typeof createApplication>>;
let workspace: string;
let file: string;
let code: string;
let picture: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-updates-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace, port });
  file = (await app.files.create('Launch')).file;
  ({ file: code } = (await app.api('code/create', { name: 'Launch code' })).body as { file: string });
  await app.api('code/trust', { file: code });
  picture = `data:image/jpeg;base64,${(await readFile('src/web/app/ui/updates/art/vinyl-toy.jpg')).toString('base64')}`;
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

const open = async (active: string | null, state: object | null, width = 1280) => {
  const page = await browser.newPage();
  await page.setViewport({ width, height: 710, deviceScaleFactor: 2 });
  await page.evaluateOnNewDocument((ui, first) => {
    localStorage.setItem('chort.ui', JSON.stringify(ui));
    const test = window as unknown as { calls: string[]; push(state: object): void; command(id: string): void };
    test.calls = [];
    const listeners = new Set<(state: object) => void>(), commands = new Set<(id: string) => void>();
    test.command = id => commands.forEach(handler => handler(id));
    let current: object | null = first;
    test.push = next => { current = next; listeners.forEach(listener => listener(next)); };
    Object.assign(window, { chortDesktop: {
      menuState() {}, onFullScreen: () => () => {}, onBeforeClose: () => () => {},
      onMenuCommand: (handler: (id: string) => void) => { commands.add(handler); return () => commands.delete(handler); },
      checkForUpdates: async () => { test.calls.push('check'); },
      installUpdate: async () => { test.calls.push('install'); },
      onUpdateState: (handler: (state: object) => void) => { listeners.add(handler); if (current) handler(current); return () => listeners.delete(handler); },
    } });
  }, { onboarded: true, starDismissed: true, tabs: active ? [active] : [], active, manualEditing: true }, state);
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForSelector(active === code ? '.code-bottom' : active ? '.canvas-tools' : '.home-main');
  await page.evaluate(() => document.fonts.ready);
  return page;
};
const ready = () => ({ status: 'ready', version: '9.9.9', headline: '25 shaders for fills, photos and video', picture });
const click = (page: Page, selector: string, text: string) => page.$$eval(`${selector} button`, (all, label) => (all.find(b => b.textContent === label) as HTMLElement).click(), text);
const calls = (page: Page) => page.evaluate(() => (window as unknown as { calls: string[] }).calls);
const box = (page: Page, selector: string) => page.$eval(selector, el => { const { left, top, right, bottom, width } = el.getBoundingClientRect(); return { left, top, right, bottom, width }; });

it.each([1280, 900])('shows the card above the canvas tools at %d wide, restarts from it and stays away after Later', async width => {
  const page = await open(file, ready(), width);
  await page.waitForSelector('.update-card');
  expect(await page.$eval('.update-card', el => el.contains(document.activeElement))).toBe(false);
  await shot(page, `card-editor-${width}`);
  const card = await box(page, '.update-card'), tools = await box(page, '.canvas-tools-row');
  expect(card.bottom).toBeLessThanOrEqual(tools.top);
  expect(card.width).toBe(280);
  await click(page, '.update-card', 'Restart to update');
  expect(await calls(page)).toEqual(['install']);
  await click(page, '.update-card', 'Later');
  await page.waitForFunction(() => !document.querySelector('.update-card'));
  await page.evaluate(() => (document.querySelector('.tab-home') as HTMLElement).click());
  await page.waitForSelector('.home-main');
  expect(await page.$('.update-card')).toBeNull();
  await page.close();
});

// Both Code panels leave a 760 canvas, where the bottom pills may take two rows.
it('keeps the card above the Code pills with both panels open', async () => {
  const page = await open(code, ready());
  await page.waitForSelector('.code-left');
  await page.waitForSelector('.code-right');
  await page.waitForSelector('.update-card');
  await shot(page, 'card-code');
  expect((await box(page, '.code-canvas')).width).toBeLessThanOrEqual(780);
  // A wider bar (a live pill, a long status) no longer fits one row there.
  await page.addStyleTag({ content: '.code-dock { min-width: 560px; }' });
  const card = await box(page, '.update-card'), bar = await box(page, '.code-bottom');
  expect(bar.bottom - bar.top).toBeGreaterThan(72);
  expect(card.bottom).toBeLessThanOrEqual(bar.top);
  await click(page, '.update-card', 'Restart to update');
  expect(await calls(page)).toEqual(['install']);
  await page.close();
});

it('shows a newer update after Later, and drops a picture that does not decode', async () => {
  const page = await open(null, ready());
  await page.waitForSelector('.update-picture');
  await click(page, '.update-card', 'Later');
  await page.waitForFunction(() => !document.querySelector('.update-card'));
  await page.evaluate(next => (window as unknown as { push(state: object): void }).push(next), { ...ready(), version: '10.0.0', picture: picture.slice(0, 200) });
  await page.waitForSelector('.update-card');
  await page.waitForFunction(() => !document.querySelector('.update-picture'));
  expect(await page.$eval('.update-title', el => el.textContent)).toBe('chort 10.0.0 is ready');
  await page.close();
});

it('shows no card or Settings update until the app reports a state', async () => {
  const page = await open(null, null);
  await page.evaluate(() => (window as unknown as { command(id: string): void }).command('settings'));
  await page.waitForSelector('.set-update');
  expect(await page.$('.update-card')).toBeNull();
  await page.evaluate(next => (window as unknown as { push(state: object): void }).push(next), ready());
  await page.waitForFunction(() => [...document.querySelectorAll('[aria-label="Updates"] .set-line button')].at(-1)?.textContent === 'Restart to update');
  await click(page, '[aria-label="Updates"] .set-line', 'Restart to update');
  expect(await calls(page)).toEqual(['install']);
  await page.close();
});

it('shows the card on Home, with or without a picture', async () => {
  const page = await open(null, ready());
  await page.waitForSelector('.update-picture');
  await shot(page, 'card-home');
  await page.evaluate(() => (window as unknown as { push(state: object): void }).push({ status: 'ready', version: '', headline: '', picture: null }));
  await page.waitForFunction(() => !document.querySelector('.update-picture'));
  expect(await page.$eval('.update-title', el => el.textContent)).toBe('An update is ready');
  await shot(page, 'card-home-plain');
  await page.close();
});

it('opens What’s new from the menu (with shaders when art matches the release), and Done closes it', async () => {
  const [{ default: release }, { RELEASE_ART_VERSION }] = await Promise.all([
    import('../src/shared/release.json'),
    import('../src/web/app/ui/updates/ReleaseArt.tsx'),
  ]);
  const page = await open(file, { status: 'current' });
  await page.evaluate(() => (window as unknown as { command(id: string): void }).command('whatsNew'));
  await page.waitForSelector('.whats-new', { timeout: 5_000 });
  if (release.version === RELEASE_ART_VERSION) {
    expect(await page.$$eval('.whats-new-panel', panels => panels.map(panel => getComputedStyle(panel).objectFit))).toEqual(Array(4).fill('cover')); // or the photo is squashed
    await page.waitForFunction(() => document.querySelectorAll('.whats-new-panel canvas').length === 4, { timeout: 5_000 });
    await page.waitForFunction(() => [...document.querySelectorAll<HTMLImageElement>('.whats-new-panel img')].every(img => img.complete && img.naturalWidth), { timeout: 5_000 });
    // Each panel paints, and no two shaders paint the same picture.
    await page.waitForFunction(() => new Set([...document.querySelectorAll<HTMLCanvasElement>('.whats-new-panel canvas')].map(canvas => canvas.toDataURL())).size === 4, { polling: 250, timeout: 10_000 });
  } else {
    expect(await page.$$eval('.whats-new-panel', panels => panels.length)).toBe(0);
    expect(await page.$eval('.whats-new', el => el.textContent)).toContain(release.headline);
  }
  await shot(page, 'whats-new');
  await click(page, '.whats-new', 'Done');
  await page.waitForFunction(() => !document.querySelector('.whats-new:not([inert] *)'), { timeout: 5_000 });
  await page.close();
});

it('reports every state of a manual check on the Settings row', async () => {
  const page = await open(null, { status: 'idle' });
  await page.evaluate(() => (window as unknown as { command(id: string): void }).command('settings'));
  await page.waitForSelector('.set-update');
  await page.click('.set-update');
  expect(await calls(page)).toEqual(['check']);
  for (const [state, description, button] of [
    [{ status: 'checking' }, null, 'Checking'],
    [{ status: 'current' }, 'Up to date', 'Check for updates'],
    [{ status: 'error' }, 'Couldn’t check for updates', 'Try again'],
    [{ status: 'unsupported' }, 'Updates need the installed Apple silicon app', 'What’s new'],
    [ready(), '9.9.9 is ready', 'Restart to update'],
  ] as const) {
    await page.evaluate(next => (window as unknown as { push(state: object): void }).push(next), state);
    await page.waitForFunction((text, label) => {
      const row = document.querySelector('[aria-label="Updates"] .set-line')!;
      return (row.querySelector('.set-description')?.textContent ?? null) === text && [...row.querySelectorAll('button')].at(-1)!.textContent === label;
    }, { timeout: 5_000 }, description, button);
    await shot(page, `settings-${state.status}`);
  }
  await page.close();
});

it('draws What’s new art only for the release it was made for', async () => {
  const { RELEASE_ART_VERSION } = await import('../src/web/app/ui/updates/ReleaseArt.tsx');
  const draw = async (version: string) => {
    vi.resetModules();
    vi.doMock('../src/shared/release.json', () => ({ default: { version } }));
    const [{ createElement }, { renderToString }, { ReleaseArt }] = await Promise.all([import('react'), import('react-dom/server'), import('../src/web/app/ui/updates/ReleaseArt.tsx')]);
    return renderToString(createElement(ReleaseArt));
  };
  try {
    expect(await draw(RELEASE_ART_VERSION)).toContain('whats-new-art');
    expect(await draw('0.0.0')).toBe('');
  } finally { vi.doUnmock('../src/shared/release.json'); }
});
