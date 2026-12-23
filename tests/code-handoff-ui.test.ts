import { expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { NewNode } from '../src/shared/ops.ts';

it('hands off from Home: nothing is sent until one draft is picked, only that draft is implemented, and reopening creates nothing', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-handoff-ui-')));
  const probe = createServer();
  await new Promise<void>(r => probe.listen(0, '127.0.0.1', r));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(r => probe.close(() => r()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    const canvas = (await app.files.create('Settings')).file;
    const board = (name: string): NewNode => ({ type: 'frame', name, styles: [['width', '960px'], ['height', '600px']], children: [{ type: 'text', name: 'Title', styles: [], text: name }] });
    const {store} = await app.open.get(canvas);
    await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed',
      { name: 'insertNodes', args: { parent: 'p1', nodes: [board('SinglePage'.repeat(9)), board('Grouped sections'), board('Sidebar')] } });

    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 860 });
    // Each load starts on Home; the Review / Edit choice carries over.
    await page.evaluateOnNewDocument(() => { localStorage.setItem('chort.ui', JSON.stringify({ tabs: [], active: null, onboarded: true, manualEditing: JSON.parse(localStorage.getItem('chort.ui') ?? '{}').manualEditing === true })); });
    // The opened Code tab would install dependencies and start Vite; this test only follows the handoff.
    const requests: string[] = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      const api = /\/api\/(code\/[\w-]+)$/.exec(request.url())?.[1];
      if (api) requests.push(api);
      if (api === 'code/start') void request.respond({ status: 500, contentType: 'application/json', body: '{"error":"not started in this test"}' });
      else void request.continue();
    });
    const home = async () => { await gotoWorker(page, `http://127.0.0.1:${port}/`); await page.waitForSelector('.card:not(:has(.card-kind)) [aria-label="Settings options"]'); await new Promise(r => setTimeout(r, 150)); };
    const pick = async (scope: string, text: string) => (await page.waitForSelector(`${scope} ::-p-text(${text})`))!.click();
    // The draft and its new project share one card.
    const handoff = async (action: string) => { await page.click('.card:not(:has(.card-kind)) [aria-label="Settings options"]'); await pick('.menu', 'Code'); await pick('.menu', action); };
    const submit = '.dialog-foot .button-primary';
    const codeFiles = async () => (await app.files.list()).filter(f => f.kind === 'code').map(f => f.file);
    const manual = async (on: boolean) => { await page.evaluate(on => localStorage.setItem('chort.ui', JSON.stringify({ ...JSON.parse(localStorage.getItem('chort.ui') ?? '{}'), manualEditing: on })), on); await home(); };

    // Review keeps the Code actions in the file menu too.
    await home();
    await page.click('.card:not(:has(.card-kind)) [aria-label="Settings options"]');
    await page.waitForSelector('.menu');
    expect(await page.$$eval('.menu .menu-label', labels => labels.map(label => label.textContent))).toContain('Code');
    await page.keyboard.press('Escape');
    await manual(true);
    await handoff('Create from draft');
    await page.waitForSelector('.send-code-dialog ::-p-text(Choose a draft)');
    // Three drafts and none picked: no preview is requested and the write stays disabled.
    await new Promise(r => setTimeout(r, 500));
    expect(await page.$eval(submit, el => (el as HTMLButtonElement).disabled)).toBe(true);
    expect(requests.filter(api => api.startsWith('code/promote'))).toEqual([]);

    await page.click('.send-code-dialog [aria-label="Draft"]');
    await pick('.menu', 'SinglePage');
    await page.waitForSelector('.send-code-preview');
    await page.setViewport({ width: 420, height: 540 });
    expect(await page.$$eval('.send-code-body, .send-code-facts, .send-code-files, .send-code-body .segment', els =>
      els.filter(el => el.scrollWidth > el.clientWidth + 1 || (el.matches('.segment') && el.scrollHeight > el.clientHeight + 1)).map(el => el.className)
    )).toEqual([]);
    await page.setViewport({ width: 1280, height: 860 });
    await page.click('.send-code-dialog [aria-label="Draft"]');
    await pick('.menu', 'Grouped sections');
    await page.waitForSelector('.send-code-preview ::-p-text(src/pages/index.astro)');
    // Every Astro draft writes src/pages/index.astro; its reference folder names which draft the preview is for.
    await page.waitForSelector('.send-code-preview ::-p-text(.chort-port/grouped-sections/)');
    expect(await codeFiles()).toEqual([]);
    // Compact 480 px confirmation: no thumbnail, one destination, files behind one disclosure with real counts and paths.
    expect(await page.$eval('.send-code-dialog', el => [Math.round(el.getBoundingClientRect().width), !!el.querySelector('img'), el.querySelector('[aria-label="Project"]')?.textContent, el.querySelector('.handoff-files')?.hasAttribute('open')]))
      .toEqual([480, false, 'New project', false]);
    expect(await page.$eval('.handoff-files > summary', el => el.textContent)).toMatch(/^\d+ new filesView filesHide files$/);
    await page.click('.handoff-files > summary');
    await page.click('.handoff-group > summary');
    expect(await page.$eval('.handoff-group ul', el => el.getBoundingClientRect().height)).toBeGreaterThan(0);
    await page.click('[aria-label="Framework"]');
    await pick('.menu', 'React');
    await page.waitForSelector('.send-code-preview ::-p-text(boards/grouped-sections.board.tsx)');
    expect(await page.$eval('.send-code-preview', el => el.textContent)).toContain('boards/grouped-sections.board.tsx');
    expect(await codeFiles()).toEqual([]);
    await page.click(submit);
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('chort.ui') ?? '{}').active === 'Settings.chort-code');
    expect(await codeFiles()).toEqual(['Settings.chort-code']);
    expect((await app.files.info('Settings.chort-code')).draftFile).toBe(canvas);
    await page.waitForSelector('.project-tab[title="Settings"]');
    expect(await page.$('.project-tab .tab-views')).toBeNull();
    const nav = async () => page.$$eval('.project-nav button.project-link, .project-nav .page-button', rows =>
      rows.map(row => {
        const label = row.querySelector('.row-label')!;
        const box = row.getBoundingClientRect();
        return { label: label.textContent, y: box.top, x: label.getBoundingClientRect().left, height: box.height };
      }));
    await page.waitForSelector('.code-left .project-draft .page-button');
    const names = await nav();
    expect(names).toHaveLength(3);
    expect(names.at(-1)?.label).toBe('System');
    expect(names.every(row => row.height === 28 && row.x === 40)).toBe(true);
    await page.waitForSelector('button[aria-label="Dismiss error"]');
    const starts = requests.filter(api => api === 'code/start').length;
    await page.click('.code-left .project-draft .page-button');
    await page.waitForSelector('.panel-left .project-nav .page-button[aria-current="page"]');
    expect(await nav()).toEqual(names);
    expect(requests.filter(api => api === 'code/start')).toHaveLength(starts);
    await page.click('.panel-left .project-system');
    await page.waitForSelector('.code-left .project-system[aria-pressed="true"]');
    await page.waitForSelector('.code-index');
    expect(await nav()).toEqual(names);
    await page.click('.code-left .project-draft .page-button');
    await page.waitForSelector('.panel-left .project-flow');
    await page.click('.layer-name[title="Sidebar"]');
    await page.waitForSelector('[aria-label="Code actions"]');
    await page.click('button[aria-label="Code actions"]');
    await page.waitForSelector('.menu ::-p-text(Create from draft)');
    await page.keyboard.press('Escape');
    await page.click('.layer-name[title="Grouped sections"]');
    await page.click('button[aria-label="Code actions"]');
    const beforeOpen = requests.length;
    await pick('.menu', 'Open implementation');
    await page.waitForSelector('.code-left .project-flow[aria-pressed="true"]');
    expect(requests.slice(beforeOpen)).not.toContain('code/promote');
    expect(requests.slice(beforeOpen)).not.toContain('code/promote-preview');
    await page.click('.code-left .project-draft .page-button');
    await page.waitForSelector('.panel-left .project-flow');
    await page.click('.panel-left .project-flow');
    await page.waitForSelector('.code-left .project-flow[aria-pressed="true"]');
    expect(await page.$$eval('.tabstrip [role=tab]', els => els.length)).toBe(1);
    await page.click('.tab-home');
    expect(await page.$('.project-tab[title="Settings"]')).toBeTruthy();
    await page.click('.project-tab .tab-name');
    const boardOptions = '.code-board [aria-label="Grouped sections options"]';
    const project = join(root, 'Settings.chort-code');
    await page.waitForSelector(boardOptions);
    await page.click('[aria-label="Workspace mode"] [data-value="agent"]');
    // The project panel leaves as an inert fade (ui/motion.ts); no live one stays.
    expect(await page.$('.code-left:not([inert]), .code-right:not([inert])')).toBeNull();
    await page.locator('[aria-label="Open comments and checks"]').click();
    await page.waitForSelector('.code-right:not([inert])');
    expect(await page.$('.code-right [data-value="inspect"]')).toBeNull();
    expect(await page.$('.code-right [data-value="comments"][aria-selected="true"]')).toBeTruthy();
    const starter = await page.$eval('aside.code-right', el => el.textContent ?? '');
    expect(starter).toContain('Starter code');
    expect(starter).toContain('Grouped sections · rev ' + store.rev);
    expect(starter).not.toContain('Sidebar');
    expect(await page.$eval('body', el => el.textContent ?? '')).not.toMatch(/Copy agent|Copy task|Fix prompt|port prompt/i);
    expect(JSON.parse(await readFile(join(project, 'chort.json'), 'utf8')).boards.map((b: { id: string }) => b.id)).toEqual(['grouped-sections']);
    expect((await readdir(join(project, 'boards'))).sort()).toEqual(['grouped-sections.board.tsx', 'grouped-sections.css']);

    // Reopening goes straight to the linked project: no dialog, no write request, nothing new on disk.
    const manifest = await readFile(join(project, 'chort.json'), 'utf8'), packets = await readdir(join(project, '.chort-port'));
    await manual(true);
    requests.length = 0;
    await handoff('Open implementation');
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('chort.ui') ?? '{}').active === 'Settings.chort-code');
    expect(await page.$('.send-code-dialog')).toBeNull();
    expect(requests.filter(api => api.startsWith('code/promote'))).toEqual([]);
    expect(requests).toContain('code/handoff');
    expect(await codeFiles()).toEqual(['Settings.chort-code']);
    expect(await readFile(join(project, 'chort.json'), 'utf8')).toBe(manifest);
    expect(await readdir(join(project, '.chort-port'))).toEqual(packets);
    await page.locator('[aria-label="Workspace mode"] [data-value="agent"]').click();

    // Review from the reopened implementation. Looking creates no requests.
    const title = Object.values(store.snapshot().nodes).find(node => node.text === 'Grouped sections')!;
    await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'revise',
      { name: 'setText', args: { id: title.id, text: 'New settings' } });
    const comments = async () => (await app.api('code/comments', { file: 'Settings.chort-code' })).body;
    page.setDefaultTimeout(10000);
    await page.locator('button[aria-label="Dismiss error"]').click();
    await page.locator(boardOptions).click();
    await pick('.menu', 'Review draft changes');
    const change = '.code-review-list [role="checkbox"]';
    await page.waitForSelector(change);
    expect(await page.$eval(change, el => el.textContent)).toContain('New settings');
    expect(await comments()).toEqual([]);
    await page.click(change);
    await pick('.dialog-foot', 'Post comment');
    await page.waitForSelector('.code-review-list .checkbox-hint');
    expect(await comments()).toHaveLength(1);
    await pick('.dialog-foot', 'Replace reference');
    await pick('.dialog-foot', 'Confirm replace');
    await page.waitForSelector('.code-review-list', { hidden: true });
    await page.locator(boardOptions).click();
    await pick('.menu', 'Review draft changes');
    await page.waitForSelector('.dialog-body ::-p-text(No changes since the reference)');
    expect(await comments()).toHaveLength(1);
    await page.click('.dialog [aria-label="Close"]');
    await page.waitForSelector('.dialog', { hidden: true });
    // Add and rename a second page from Code, then return directly to it from a flow.
    await page.click('[aria-label="Workspace mode"] [data-value="edit"]');
    await page.waitForFunction(() => !document.querySelector('.panel.is-over') && !document.getAnimations().some(a => a.id === 'mode-motion'));
    await page.locator('.code-left:not([inert]) [aria-label="Add page"]').click();
    await page.waitForSelector('.panel-left input[aria-label="Page name"]');
    await page.keyboard.type('Components');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.panel-left .page-button[aria-current=page] ::-p-text(Components)');
    await page.click('.panel-left .project-flow');
    await page.waitForSelector('.code-left .project-draft ::-p-text(Components)');
    await pick('.code-left .project-draft', 'Components');
    await page.waitForSelector('.panel-left .page-button[aria-current=page] ::-p-text(Components)');
    expect(await nav()).toHaveLength(4);
    await page.click('[aria-label="Workspace mode"] [data-value="agent"]');
    await page.locator('.review-nav [aria-label="Pages"]').click();
    await pick('.menu', 'System');
    await page.waitForSelector('.code-editor .code-system-shell');
    await page.click('.project-tab .tab-close');
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('chort.ui')!).tabs)).toEqual([]);
    // An agent opens the implementation in the background. Home stays in front.
    app.events.emit('opened', { file: 'Settings.chort-code', by: 'codex' });
    await page.waitForSelector('.project-tab[title="Settings"]');
    expect(await page.$('.tab-home[aria-pressed="true"]')).toBeTruthy();
    const standalone = (await app.api('code/create', { name: 'Unlinked' })).body as { file: string };
    await page.setViewport({ width: 420, height: 540 });
    await page.waitForSelector('[aria-label="Unlinked options"]');
    const actor = app.agents.identify('codex');
    await app.agents.seen(actor);
    const turn = app.turns.begin({ actor, file: standalone.file, kind: 'check' });
    await page.waitForSelector('.tab:not(.project-tab)[title="Unlinked"]');
    await page.waitForFunction(() => document.querySelector('.tab[title="Unlinked"]')!.getBoundingClientRect().right <= innerWidth);
    app.turns.end(actor, standalone.file, turn.callId, undefined, { settle: true });
    app.events.emit('opened', { file: standalone.file, by: 'codex' });
    expect(await page.$$eval('.tabstrip [role=tab]', els => els.length)).toBe(2);
    expect(await page.$('.tab-home[aria-pressed="true"]')).toBeTruthy();
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
