import { expect, it } from 'vitest';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';

it('aligns dock and comment controls, keeps configs readable and opens blank drafts in comment mode', async () => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const address = socket.address();
  if (!address || typeof address === 'string') throw Error('Test port unavailable');
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const workspace = await mkdtemp(join(tmpdir(), 'chort-geometry-'));
  const app = await createApplication({ workspace, port: address.port, dev: false });
  const browser = await launchBrowser();
  try {
    const { file } = await app.files.create('Alignment');
    const { store } = await app.open.get(file);
    const author = { kind: 'human', id: 'local', name: 'You' } as const;
    const { created } = await store.commit(author, 'seed', {
      name: 'insertNodes', args: { parent: 'p1', nodes: [
        { type: 'frame', name: 'Landing page', styles: [['width', '840px'], ['height', '480px']] },
      ] },
    });
    for (let i = 0; i < 12; i++) {
      const offset = { x: 120 + 120 * (i % 4), y: 100 + 100 * Math.floor(i / 4) };
      await store.commit(author, 'pin-' + i, {
        name: 'addComment', args: { nodeId: created[0], offset, author, text: 'Check spacing', at: new Date().toISOString() },
      });
    }
    await app.agents.seen({ kind: 'agent', id: 'claude-code', name: 'Claude Code' });
    const page = await browser.newPage();
    const registrations: { id: string; profile?: string }[] = [];
    await page.setRequestInterception(true);
    page.on('request', request => {
      if (!request.url().endsWith('/api/agents.connect')) return void request.continue();
      registrations.push(JSON.parse(request.postData()!));
      const result = registrations.length === 1 ? { outcome: 'failed', message: 'Permission denied' } : { outcome: 'connected' };
      void request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result) });
    });
    page.setDefaultTimeout(8000);
    await page.setViewport({ width: 1200, height: 760, deviceScaleFactor: 2 });
    await page.evaluateOnNewDocument(() => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [], active: null, onboarded: true, starDismissed: true, layout: 'list' }));
      localStorage.setItem('chort.view', JSON.stringify({ rulers: true }));
    });
    await gotoWorker(page, `http://127.0.0.1:${app.port}/`);
    await page.waitForSelector('.sidebar-footer .row');
    await page.click('.sidebar-footer .row');
    await page.waitForSelector('.set-nav');
    await page.click('.set-nav ::-p-text(Agents)');
    await page.waitForSelector('.set-conn-head');
    const settle = () => page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await Promise.allSettled(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished));
    });
    await settle();
    const rows = await page.$$eval('.set-conn', list => list.map(row => ({
      height: row.querySelector('.set-conn-head')!.getBoundingClientRect().height,
      open: row.querySelector('.set-conn-head')!.getAttribute('aria-expanded'),
    })));
    const info = (await app.api('info.get', {})).body as { clients: unknown[]; apps: unknown[] };
    expect.soft(rows.length).toBe(info.clients.length + info.apps.length + 1);
    expect.soft(rows.every(row => row.height === 36 && row.open === 'false')).toBe(true);
    const first = '.set-conn:has(#set-conn-claude-code) ';
    expect(await page.$$eval(first + '.set-conn-head :is(.item-row-label, .set-conn-state)', parts =>
      parts.map(part => part.textContent))).toEqual(['Claude Code', 'Connected']);
    await page.click(first + '.set-conn-head');
    await settle();
    expect(registrations).toEqual([]);
    await page.setViewport({ width: 420, height: 540 });
    await settle();
    expect.soft(await page.$$eval('.set-conn-head .item-row-label', names =>
      names.filter(name => name.clientWidth < name.scrollWidth).map(name => name.textContent))).toEqual([]);
    await page.locator(first + '::-p-text(Install skill)').click();
    await page.waitForSelector(first + '.is-error');
    await page.locator(first + '::-p-text(Retry)').click();
    await page.waitForSelector(first + '.is-error', { hidden: true });
    await page.locator(first + '::-p-text(Code profile)').click();
    await page.locator(first + '::-p-text(Add Code profile)').click();
    await page.waitForSelector(first + '::-p-text(Code profile added)');
    await page.locator('.set-conn:has(#set-conn-antigravity) .set-conn-head').click();
    await page.locator('.set-conn:has(#set-conn-antigravity) .button-primary').click();
    await page.waitForSelector('.set-conn:has(#set-conn-antigravity) ::-p-text(Added)');
    expect(registrations).toEqual([{ id: 'claude-code' }, { id: 'claude-code' }, { id: 'claude-code', profile: 'code' }, { id: 'antigravity' }]);
    await page.focus('.set-nav [aria-label="Agents"]');
    await page.keyboard.press('ArrowDown');
    await page.waitForSelector('.set-body.is-shortcuts');
    await page.keyboard.press('ArrowUp');
    await page.waitForSelector('.set-body.is-agents');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe('Agents');
    await page.setViewport({ width: 1200, height: 760, deviceScaleFactor: 2 });
    await settle();
    await page.click('.set-conn:last-child .set-conn-head');
    await page.waitForSelector('.set-conn:last-child .set-reveal.is-open');
    await settle();
    await page.click('.set-conn:last-child ::-p-text(Manual setup)');
    await page.waitForSelector('.set-conn:last-child .set-reveal.is-open .set-reveal.is-open .set-command-text');
    await settle();
    expect.soft(await page.$$eval('.set-conn-head[aria-expanded="true"]', heads => heads.length)).toBe(1);
    expect.soft(await page.$eval('.set-conn:last-child .set-command', el => {
      const box = el.getBoundingClientRect(), view = el.closest('.set-body')!.getBoundingClientRect();
      return box.bottom <= view.bottom && box.top >= view.top;
    })).toBe(true);
    const sample = await page.$eval('.set-conn:last-child .set-command-text', async el => {
      await document.fonts.ready;
      return {
        config: JSON.parse(el.textContent ?? ''),
        code: getComputedStyle(el).fontFamily,
        heading: getComputedStyle(document.querySelector('.set-title')!).fontFamily,
        clipped: el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1,
      };
    });
    expect(sample.config).toEqual({ mcpServers: { chort: { type: 'http', url: `http://127.0.0.1:${app.port}/mcp` } } });
    expect.soft(sample.code).toContain('JetBrains Mono');
    expect.soft(sample.heading).toContain('Inter');
    expect.soft(sample.clipped).toBe(false);
    await page.keyboard.press('Escape');
    await page.waitForSelector('.set-window', { hidden: true });
    await page.click('.list-open');
    const mode = '[aria-label="Workspace mode"]';
    await page.waitForSelector(mode);
    const geometry = () => page.evaluate(async () => {
      await document.fonts.ready;
      const problems: string[] = [];
      const equal = (actual: number, expected: number, name: string) => {
        if (Math.abs(actual - expected) > 0.1) problems.push(`${name}: expected ${expected}, got ${actual}`);
      };
      const dock = document.querySelector('.dock')!;
      const rail = dock.getBoundingClientRect();
      equal(rail.height, 36, 'dock height');
      const buttons = dock.querySelectorAll<HTMLButtonElement>('.dock-button');
      if (buttons.length < 2) problems.push('missing dock tools');
      let expectedCenter = rail.left + 18;
      for (const button of buttons) {
        const target = button.getBoundingClientRect();
        const icon = button.querySelector('svg')!.getBoundingClientRect();
        const label = button.ariaLabel;
        equal(target.width, 28, label + ' target width');
        equal(target.height, 28, label + ' target height');
        equal(target.left + target.width / 2, expectedCenter, label + ' center');
        expectedCenter += 30;
        equal(target.top - rail.top, 4, label + ' top inset');
        equal(icon.width, 14, label + ' glyph width');
        equal(icon.height, 14, label + ' glyph height');
        equal(icon.left - target.left, 7, label + ' glyph inset');
        equal(icon.top - target.top, 7, label + ' glyph inset');
        const radius = getComputedStyle(button).borderTopLeftRadius;
        if (parseFloat(radius) < (radius.endsWith('%') ? 50 : 14)) problems.push(label + ' square button');
      }
      if (document.querySelector('[aria-label="Board mode"]')) problems.push('Board mode in Draft'); // Canvas / Interact is Code only
      for (const name of ['Workspace mode']) {
        const group = document.querySelector(`[aria-label="${name}"]`);
        const choices = group?.querySelectorAll('button');
        if (choices?.length !== 2) { problems.push(name + ' missing'); continue; }
        const [a, b] = Array.from(choices, el => el.getBoundingClientRect());
        for (const box of [a, b]) {
          equal(box.height, 28, name + ' height');
          equal(box.width, 64, name + ' width');
        }
        equal(b.left - a.right, 2, name + ' gap');
        equal(a.top, b.top, name + ' alignment');
        if (name === 'Workspace mode') {
          equal(rail.right - b.right, 4, 'dock end inset');
          for (const button of choices) {
            const range = document.createRange();
            range.selectNodeContents(button);
            const text = range.getBoundingClientRect();
            if (Math.abs(text.top + text.height / 2 - rail.top - rail.height / 2) > 0.5) problems.push(button.textContent + ' off centre');
          }
        }
      }
      return problems;
    });
    expect.soft(await geometry()).toEqual([]);
    const count = await page.waitForSelector('.review-comments .count-badge');
    expect.soft(await count!.evaluate(el => [el.textContent, getComputedStyle(el).fontSize, el.scrollWidth <= el.clientWidth]))
      .toEqual(['12', '12px', true]);
    await page.waitForSelector('.pin[data-thread]');
    await page.click('.pin[data-thread]');
    await page.waitForSelector('.pin-thread .reply-send');
    const thread = await page.$eval('.pin-thread', async el => {
      await Promise.allSettled(el.getAnimations().map(a => a.finished));
      const actions = Array.from(el.querySelectorAll('.pin-shell-head button, .reply-attach, .reply-send'), b => {
        const box = b.getBoundingClientRect();
        const glyph = b.querySelector('svg')!.getBoundingClientRect();
        return [box.width, box.height, glyph.x - box.x + glyph.width / 2, glyph.y - box.y + glyph.height / 2];
      });
      return {
        actions,
        type: ['.pin-shell-title', '.thread-author', '.thread-time'].map(s => getComputedStyle(el.querySelector(s)!).fontFamily),
      };
    });
    expect.soft(thread.actions).toEqual(Array(5).fill([28, 28, 14, 14]));
    for (const family of thread.type) expect.soft(family).toContain('Inter');
    await page.keyboard.press('Escape');
    await page.waitForSelector('.pin-thread', { hidden: true });
    await page.click(mode + ' [data-value="edit"]');
    await page.waitForSelector('.panel-right');
    expect(await page.$('.panel-right .agents')).toBeNull();
    await page.mouse.move(1, 1);
    await page.evaluate(async () => {
      const animations = document.querySelector('.dock')!.getAnimations({ subtree: true });
      await Promise.allSettled(animations.filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished));
    });
    expect.soft(await geometry()).toEqual([]);
    await page.click(mode + ' [data-value="agent"]');
    await page.click('button[aria-label="New file"]');
    await page.click('.menu ::-p-text(New draft)');
    await page.waitForSelector('.new-artboard-slot button'); // the slot alone may still be the loading skeleton
    await page.keyboard.press('c'); // the starter steps aside so an empty page still takes comments
    await page.waitForFunction(() => document.querySelector('.new-artboard-slot')?.textContent === 'Click to comment');
    await page.click('.viewport');
    await page.waitForSelector('.pin-shell textarea:focus');
    expect(await page.$('.new-artboard-slot')).toBeNull();
  } finally {
    await browser.close();
    await app.close();
    await rm(workspace, { recursive: true, force: true });
  }
}, 30000);
