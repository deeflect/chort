// A5.3 Home (board 03): the sidebar's shared columns, the list geometry, the rail and one real keyboard and pointer pass; Review / Edit in the dock.
// SHOTS=<dir> also writes screenshots for a side-by-side with the board.
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

type Page = Awaited<ReturnType<Awaited<ReturnType<typeof launchBrowser>>['newPage']>>;
const OUT = process.env.SHOTS;
const shot = async (page: Page, name: string, clip?: { x: number; y: number; width: number; height: number }) => { if (OUT) await page.screenshot({ path: `${OUT}/${name}.png`, clip }); };
let app: Awaited<ReturnType<typeof createApplication>>;
let workspace: string;
let browser: Awaited<ReturnType<typeof launchBrowser>>;

beforeAll(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'chort-home-'));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as { port: number }).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  app = await createApplication({ workspace, port });
  // Include a client on machines without any installed coding tools.
  await app.agents.seen({ kind: 'agent', id: 'codex', name: 'Codex' });
  for (const name of ['Chort 0.2.0 · Review UX', 'Fancy Mold · All You Can Eat', 'A very long file name that keeps going well past the column so it has to truncate']) await app.files.create(name);
  browser = await launchBrowser();
}, 60_000);
afterAll(async () => {
  await browser?.close();
  await app?.close();
  if (workspace) await rm(workspace, { recursive: true, force: true });
});

const open = async (width: number, height: number, ui: object, { reduced = false, ready = '.home-main' } = {}) => {
  const page = await browser.newPage();
  await page.setViewport({ width, height });
  if (reduced) await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.evaluateOnNewDocument(state => localStorage.setItem('chort.ui', JSON.stringify(state)), { onboarded: true, starDismissed: true, tabs: [], ...ui });
  await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
  await page.waitForSelector(ready);
  await page.evaluate(() => document.fonts.ready);
  return page;
};

it('puts sidebar icons on 24, labels on 40 and trailing targets on 214, and answers keys and the pointer', async () => {
  const page = await open(1200, 760, { layout: 'list', view: 'recents' });
  await page.waitForSelector('.list-row');
  await page.waitForSelector('.agent-row');
  await shot(page, 'home-1200');
  const geometry = await page.evaluate(() => {
    const centre = (el: Element | null) => { if (!el) return null; const r = el.getBoundingClientRect(); return Math.round((r.left + r.width / 2) * 10) / 10; };
    const left = (el: Element | null) => el ? Math.round(el.getBoundingClientRect().left) : null;
    const rows = [...document.querySelectorAll('.sidebar .row, .agent-row')];
    const box = (selector: string) => { const r = document.querySelector(selector)!.getBoundingClientRect(); return [r.left, r.top, r.height]; };
    const type = (selector: string) => { const st = getComputedStyle(document.querySelector(selector)!); return `${st.fontFamily.split(',')[0].replace(/"/g, '')} ${st.fontSize}/${st.lineHeight} ${st.fontVariantNumeric}`; };
    const long = [...document.querySelectorAll('.list-row .item-name')].find(el => el.textContent!.startsWith('A very long'))!;
    return {
      icons: [...new Set([centre(document.querySelector('.workspace .icon-slot')), centre(document.querySelector('.sidebar-search .icon-slot')), ...rows.map(row => centre(row.querySelector('.icon-slot')))])],
      labels: [...new Set([left(document.querySelector('.workspace-name')), left(document.querySelector('.sidebar-search input')), ...rows.map(row => left(row.querySelector('.row-label, .agent-name')))])],
      trailing: [...new Set([...document.querySelectorAll('.sidebar .sidebar-action, .agent-state')].map(centre))],
      rows: [...new Set(rows.map(row => row.getBoundingClientRect().height))],
      tops: ['.workspace', '.sidebar-search', '.sidebar-rows', '.folders', '.agents'].map(s => Math.round(document.querySelector(s)!.getBoundingClientRect().top)),
      header: box('.home-header'), list: box('.list-row'),
      type: ['.list-edited', '.sidebar-title', '.sidebar-search-keys'].map(type),
      truncated: long.scrollWidth > long.clientWidth,
    };
  });
  if (OUT) console.log(JSON.stringify(geometry));
  expect(geometry).toEqual({
    icons: [24], labels: [40], trailing: [214], rows: [28, 32], tops: [48, 88, 128, 224, 272], header: [272, 60, 36], list: [272, 148, 48],
    type: ['Inter Variable 12px/16px tabular-nums', 'Inter Variable 12px/16px normal', 'Inter Variable 12px/16px tabular-nums'], truncated: true,
  });

  // Keyboard: focus All files and press Enter; the ring shows and the row takes the selection. Pointer: back to Recents.
  const selected = '.sidebar-rows .row.is-selected';
  const outline = () => page.$eval(selected, row => getComputedStyle(row).boxShadow);
  const resting = await outline();
  await page.hover(selected);
  await expect.poll(outline, { timeout: 1500 }).not.toEqual(resting);
  const agent = '.agent-open';
  await page.hover(agent);
  await page.click(agent);
  await page.waitForSelector('.menu');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.menu', { hidden: true });
  await page.hover('.sidebar-rows .row:nth-child(2)');
  await shot(page, 'home-hover', { x: 0, y: 40, width: 240, height: 200 });
  await page.focus('.sidebar-rows .row:nth-child(2)');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('.home-title')?.textContent === 'All files');
  expect(await page.$eval('.sidebar-rows .row:nth-child(2)', el => [el.classList.contains('is-selected'), getComputedStyle(el).outlineStyle, el.getAttribute('aria-current')])).toEqual([true, 'solid', 'page']);
  await shot(page, 'home-all-files-focus');
  await page.click('.sidebar-rows .row:nth-child(1)');
  await page.waitForFunction(() => document.querySelector('.home-title')?.textContent === 'Recents');
  // Grid and back by arrow key on the layout switch.
  await page.focus('.home-layout [data-value="list"]');
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector('.card-grid');
  await shot(page, 'home-grid');
  await page.keyboard.press('ArrowRight');
  await page.waitForSelector('.file-list');
  await page.close();

  // Under 1024 the rail keeps every square on the same 24px column; reduced motion changes nothing here.
  const narrow = await open(900, 700, { layout: 'list' }, { reduced: true });
  await narrow.waitForSelector('.rail-agent');
  expect(new Set(await narrow.$$eval('.rail .row-compact, .rail .workspace-tile, .rail-agent', els => els.map(el => { const r = el.getBoundingClientRect(); return r.left + r.width / 2; })))).toEqual(new Set([24]));
  await shot(narrow, 'home-rail-900-reduced');
  await narrow.close();
}, 60_000);

it('creates new drafts in the open folder and says what an empty list is', async () => {
  await app.files.create(); // a top-level Untitled, so the folder needs another name
  const page = await open(1200, 760, { layout: 'list', view: 'all' });
  const title = () => page.$eval('.home-empty .empty-state-title', el => el.textContent);
  await page.click('[aria-label="New folder"]');
  await page.type('[aria-label="Folder name"]', 'Launch');
  await page.keyboard.press('Enter');
  await expect.poll(title).toBe('Folder is empty');
  await shot(page, 'home-empty-folder');
  await page.reload(); // an empty folder is still there
  await page.waitForFunction(() => [...document.querySelectorAll('.folders button')].some(el => el.textContent?.includes('Launch')));
  await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.folders button')].find(el => el.textContent?.includes('Launch'))!.click());
  await expect.poll(title).toBe('Folder is empty');
  await page.click('.home-empty .button-chip'); // New draft
  await expect.poll(async () => (await app.files.list()).flatMap(f => f.parent ? [[f.parent, f.name]] : [])).toEqual([['Launch', 'Untitled 2']]);
  await page.waitForSelector('.dock');
  await page.click('.tab-home');
  await page.type('[aria-label="Search files"]', 'zzz');
  await expect.poll(title).toBe('No matches');
  await page.close();
}, 60_000);

it('shows Review / Edit as 64 x 28 segments in the Draft dock and keeps the arrow keys', async () => {
  const { file } = await app.files.create('Dock check');
  const page = await open(1200, 760, { manualEditing: true, tabs: [file], active: file }, { ready: '.dock' });
  const mode = '.dock [aria-label="Workspace mode"]';
  expect(await page.$$eval(`${mode} button`, buttons => buttons.map(b => { const r = b.getBoundingClientRect(); return `${b.textContent}:${b.dataset.value}:${b.getAttribute('aria-checked')}:${r.width}x${r.height}`; })))
    .toEqual(['Review:agent:false:64x28', 'Edit:edit:true:64x28']);
  const clip = async () => { const box = (await (await page.$('.dock'))!.boundingBox())!; return { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 }; };
  await shot(page, 'dock-agent-manual', await clip());
  await page.focus(`${mode} [data-value="edit"]`);
  await page.keyboard.press('ArrowLeft');
  await page.waitForSelector(`${mode} [data-value="agent"][aria-checked="true"]:focus`);
  await shot(page, 'dock-agent-focus', await clip());
  await page.close();
}, 60_000);

it('says what a file action did, undoes an archive and explains an archived file', async () => {
  await app.files.create('Message check');
  const page = await open(1200, 760, { layout: 'list', view: 'all' });
  const status = () => page.$eval('.home-message-slot[role="status"]', el => el.querySelector('.home-message:not([inert]) .home-message-text')?.textContent ?? '');
  const archived = async () => (await app.files.list()).find(file => file.name === 'Message check')!.archived;
  await page.waitForSelector('[aria-label="Message check options"]');
  expect(await status()).toBe('');
  await page.click('[aria-label="Message check options"]');
  await page.click('.menu ::-p-text(Move to archive)');
  await expect.poll(status).toBe('Archived “Message check”');
  expect(await archived()).toBe(true);
  await page.click('.sidebar-rows .row:nth-child(3)');
  await page.click('.list-open[aria-label="Message check"]');
  await expect.poll(status).toBe('Restore “Message check” to open it');
  await page.click('.home-message-action');
  await expect.poll(status).toBe('Restored “Message check”');
  expect(await archived()).toBe(false);
  await page.click('.sidebar-rows .row:nth-child(2)');
  await page.click('[aria-label="Message check options"]');
  await page.click('.menu ::-p-text(Move to archive)');
  await expect.poll(status).toBe('Archived “Message check”');
  await page.click('.home-message:not([inert]) .home-message-action'); // Undo
  await expect.poll(archived).toBe(false);
  await page.close();
}, 60_000);

it('makes one file from repeated clicks, names it apart from drafts and Code, and clears a search', async () => {
  const page = await open(1200, 760, { layout: 'list', view: 'all' });
  const names = async () => (await app.files.list()).map(file => file.name);
  const before = await names();
  await page.click('.home-actions .button-primary');
  await page.waitForSelector('.menu');
  await page.evaluate(() => { const row = [...document.querySelectorAll<HTMLElement>('.menu-row')].find(item => item.textContent!.startsWith('New React project'))!; row.click(); row.click(); row.click(); });
  await page.waitForSelector('.tab');
  await page.$eval('.tab-home', home => (home as HTMLElement).click()); // the new project's trust dialog covers the bar
  await page.waitForSelector('.list-kind');
  const made = (await names()).filter(name => !before.includes(name));
  expect(made).toHaveLength(1);
  // The Code row's name starts where the drafts' names do.
  expect(new Set(await page.$$eval('.list-row .item-name', items => items.map(item => Math.round(item.getBoundingClientRect().left)))).size).toBe(1);
  await page.type('[aria-label="Search files"]', 'zzz');
  await page.click('[aria-label="Clear search"]');
  expect(await page.$eval('[aria-label="Search files"]', input => [(input as HTMLInputElement).value, input === document.activeElement])).toEqual(['', true]);
  await page.close();
}, 60_000);

it('goes back a step in onboarding and keeps focus in the step', async () => {
  const page = await open(900, 600, { onboarded: false }, { ready: '.onb-next' });
  const heading = () => page.$eval('.onb-copy h1', el => el.textContent);
  expect(await page.$('.onb-back')).toBeNull();
  await page.click('.onb-next');
  await expect.poll(heading).toBe('Bring your agent');
  await page.click('.onb-back');
  await expect.poll(heading).toBe('Your agents can design now');
  expect(await page.evaluate(() => !!document.activeElement?.closest('.onb-stage'))).toBe(true);
  await page.close();
}, 60_000);

it('gives file tabs room for their names, then shrinks them before the bar scrolls', async () => {
  const tabs = (await Promise.all(Array.from({ length: 12 }, (_, n) => app.files.create(`Tab ${n}`)))).map(info => info.file);
  const widths = (page: Page) => page.$$eval('.tab', items => [...new Set(items.map(item => Math.round(item.getBoundingClientRect().width)))]);
  const wide = await open(1440, 900, { tabs: tabs.slice(0, 2) }, { ready: '.tab' });
  expect(await widths(wide)).toEqual([240]);
  await wide.close();
  const narrow = await open(900, 600, { tabs }, { ready: '.tab-scroll-btn.is-right' });
  expect(await widths(narrow)).toEqual([160]);
  await narrow.close();
}, 60_000);
