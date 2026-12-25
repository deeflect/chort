import { expect, test } from 'vitest';
import { createServer } from 'node:net';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { launchBrowser } from '../src/core/worker/browser.ts';
import { createApplication } from '../src/core/main.ts';

test.skipIf((process.env.CHORT_PRODUCTION_SMOKE ?? process.env.AIUI_PRODUCTION_SMOKE) !== '1')('built production pages and MCP screenshot work together', async () => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const workspace = await mkdtemp(join(tmpdir(), 'chort-production-'));
  const app = await createApplication({ workspace, port, dev: false });
  try {
    for (const path of ['/dev.html', '/worker.html']) {
      const response = await fetch(`http://127.0.0.1:${port}${path}`);
      expect(response.status).toBe(200);
      expect(await response.text()).toContain('/assets/');
    }
    const file = (await app.files.create('Production')).file;
    const entry = await app.open.get(file);
    const page = Object.keys(entry.store.snapshot().pages)[0];
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'setTokens', args: { set: { '--brand': '#334455' } } });
    const board = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), { name: 'insertNodes', args: { parent: page, nodes: [{ type: 'frame', name: 'Production board', styles: [['width', '120px'], ['height', '80px']] }] } })).created[0];
    const response = await fetch(`http://127.0.0.1:${port}/mcp/codex`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_screenshot', arguments: { fileId: file, nodeId: board, format: 'png' } } }) });
    expect(response.status).toBe(200);
    const raw = await response.text();
    const json = raw.startsWith('event:') ? raw.split('\n').find(line => line.startsWith('data:'))!.slice(5) : raw;
    const result = JSON.parse(json) as { result: { content: { type: string; data?: string }[] } };
    expect(result.result.content.map(block => block.type)).toEqual(['text', 'image']);
    expect(Buffer.from(result.result.content[1].data!, 'base64').subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

    const exported = await fetch(`http://127.0.0.1:${port}/mcp/codex?profile=core`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'export', arguments: { fileId: file, htmlBoard: board } } }),
    });
    const wire = await exported.text();
    const reply = JSON.parse(wire.startsWith('event:') ? wire.split('\n').find(line => line.startsWith('data:'))!.slice(5) : wire).result;
    expect(reply.isError, reply.content[0].text).not.toBe(true);
    const html = JSON.parse(reply.content[0].text.split('\n').slice(1).join('\n'));
    expect(html.mime).toBe('text/html');
    const content = await readFile(html.path, 'utf8');
    expect(content).toContain('width: 120px');
    expect(content).not.toMatch(/<script|data-chort|Production board/);

    const names = ['Settings · Option A: Single page', 'Settings · Option B: Grouped', 'Settings · Option C: Sidebar'];
    const ids = (await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), {
      name: 'insertNodes', args: { parent: page, nodes: names.map(name => ({ type: 'frame', name, styles: [['width', '320px'], ['height', '240px']] })) },
    })).created;
    await entry.store.commit({ kind: 'human', id: 'local', name: 'You' }, crypto.randomUUID(), {
      name: 'insertNodes', args: { parent: board, nodes: [
        { type: 'frame', name: 'Overwide', styles: [['width', '500px'], ['height', '12px'], ['background-color', '#ab1234'], ['flex-shrink', '0']] },
        { type: 'image', name: 'Lost photo', src: 'assets/missing.png', styles: [['width', '20px'], ['height', '20px']] },
      ] },
    });
    const author = { kind: 'human' as const, id: 'local', name: 'You' };
    for (const text of ['Adjust spacing', 'Keep button']) {
      await entry.store.commit(author, crypto.randomUUID(), { name: 'addComment', args: { nodeId: board, offset: { x: 1, y: 2 }, author, text, at: new Date().toISOString() } });
    }
    const initial = structuredClone(entry.store.snapshot());
    const browser = await launchBrowser();
    try {
      const firstRun = await browser.newPage();
      firstRun.setDefaultTimeout(5000);
      await firstRun.goto(`http://127.0.0.1:${port}/`);
      await firstRun.waitForSelector('.onb-next');
      await firstRun.click('.onb-next');
      await firstRun.waitForSelector('[aria-label="Step 2 of 3"]');
      await firstRun.click('.onb-next');
      await firstRun.waitForSelector('[aria-label="Step 3 of 3"]');
      const choices = await firstRun.$$eval('.onb-stage button', buttons => buttons.map(b => b.textContent));
      expect(choices).toEqual(expect.arrayContaining(['New draft', 'Open Astro or React project… Beta', 'New React project Beta']));
      await firstRun.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('.onb-stage button')].find(b => b.textContent!.startsWith('Open Astro or React project…'))!.click());
      await firstRun.waitForSelector('.repo-setup input[aria-label="Project folder"]');
      await firstRun.close();
      const tab = await browser.newPage();
      await tab.setViewport({ width: 1440, height: 900 });
      tab.setDefaultTimeout(8000);
      await tab.evaluateOnNewDocument(id => {
        if (!JSON.parse(localStorage.getItem('chort.ui') ?? '{}').tabs?.includes(id))
          localStorage.setItem('chort.ui', JSON.stringify({ tabs: [id], active: id, onboarded: true }));
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { document.body.dataset.clip = text; } } });
      }, file);
      await tab.goto(`http://127.0.0.1:${port}/`);
      const mode = '[aria-label="Workspace mode"]';
      const tools = '[aria-label="Review tools"]';
      const explore = 'section[aria-label="Explore layouts"], [aria-label="Number of new layouts"]';
      const draftButton = () => tab.$$eval('aside button', buttons => buttons.some(b => b.textContent === 'Draft comment'));
      await tab.waitForSelector(mode + ' [data-value="agent"][aria-checked="true"]');
      await tab.waitForSelector(tools + ' [aria-label="Comments, 2"]');
      expect(await tab.$('.panel-left, [aria-label="Inspector"], ' + explore)).toBeNull();
      await tab.click(tools + ' [aria-label="Comments, 2"]');
      await tab.type('input[aria-label="Search comments"]', 'spacing');
      await tab.waitForFunction(() => document.querySelectorAll('.threads > .thread').length === 1);
      expect(await tab.$('.comments-task')).toBeNull(); // the comments drawer has no Copy for agent
      await tab.click('button[aria-label="Close panel"]');
      await tab.click('button[aria-label="Pages"]');
      // The top-left menu lists only pages, even just one; no boards.
      expect(await tab.$$eval('[role="menu"] .menu-label', labels => labels.map(label => label.textContent))).toEqual([initial.pages[page].name]);
      await tab.keyboard.press('Escape');
      await tab.click(tools + ' [aria-label="Board tools"]');
      await tab.waitForSelector('button[aria-label="Board"]');
      expect(await tab.$(explore)).toBeNull();
      expect(await draftButton()).toBe(false);
      await tab.click('button[aria-label="Board"]');
      await tab.click('[role="menu"] ::-p-text(Production board)');
      await tab.waitForSelector('section[aria-label="Check"]');
      expect(await tab.$('section[aria-label="Agent context"]')).toBeNull();
      // Review's Board tools carry no Code actions and no connection setup.
      expect(await tab.$('section[aria-label="Code"], aside .agents')).toBeNull();
      // Review's right-click Code menu opens the Send-to-Code dialog without mutating the doc.
      await tab.evaluate(id => {
        window.dispatchEvent(new CustomEvent('chort:send-to-code', { detail: { ids: [id], intent: 'implement' } }));
        return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      }, board);
      await tab.waitForSelector('.send-code-dialog');
      await tab.keyboard.press('Escape');
      await tab.waitForFunction(() => !document.querySelector('.send-code-dialog'));
      expect(entry.store.snapshot()).toEqual(initial);
      await tab.click(mode + ' [data-value="edit"]');
      await tab.waitForSelector('.layer-name');
      await tab.reload();
      await tab.waitForSelector(mode + ' [data-value="edit"][aria-checked="true"]');
      await tab.waitForSelector(`.layer-name[title="${names[1]}"]`);
      // Edit reaches the Code actions from the layer menu; an unlinked board has only the one that applies.
      await tab.click('.layer-name[title="Production board"]', { button: 'right' });
      await tab.click('[role="menu"] ::-p-text(Code)');
      await tab.waitForSelector('[role="menu"][aria-label="Code"]');
      expect(await tab.$$eval('[role="menu"][aria-label="Code"] .menu-label', labels => labels.map(label => label.textContent))).toEqual(['Create from draft…']);
      await tab.keyboard.press('Escape');
      await tab.keyboard.press('Escape');
      const section = 'section[aria-label="Alternatives"]';
      await tab.click(`.layer-name[title="${names[1]}"]`);
      const keep = section + ' .ins-body button:last-child';
      await tab.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('Keep B, archive 2'), {}, keep);
      expect(await tab.$(explore)).toBeNull();
      expect(await draftButton()).toBe(false);
      await tab.click(keep);
      await tab.waitForFunction(selector => document.querySelector(selector)?.textContent?.includes('Only option left'), {}, keep);
      const doc = entry.store.snapshot();
      expect(doc.nodes[board].parent).toBe(page);
      expect(doc.nodes[ids[1]].parent).toBe(page);
      expect([ids[0], ids[2]].every(id => doc.pages[doc.nodes[id].parent]?.archive)).toBe(true);
      expect(await tab.$eval('.layer.is-selected .layer-name', el => el.textContent)).toBe(names[1]);
      const before = structuredClone(doc);
      await tab.click('.layer-name[title="Production board"]');
      const checks = 'section[aria-label="Check"]';
      await tab.click(checks + ' [role="checkbox"]');
      await tab.click(checks + ' .check-controls button:not([role="checkbox"])');
      await tab.waitForSelector(checks + ' :is([data-rule], [role="alert"], [role="status"])');
      const findings = await tab.$$eval(checks + ' [data-rule]', rows => rows.map(row => ({
        rule: row.getAttribute('data-rule'), label: (row as HTMLElement).innerText,
      })));
      expect(findings).toEqual(expect.arrayContaining([
        { rule: 'overflow', label: expect.stringContaining('Overwide') },
        { rule: 'missing-media', label: expect.stringContaining('Lost photo') },
        { rule: 'off-token', label: expect.stringContaining('Overwide') },
      ]));
      expect(findings.findIndex(row => row.rule === 'off-token')).toBeGreaterThan(findings.findIndex(row => row.rule === 'missing-media'));
      expect(findings.map(row => row.label).join(' ')).not.toContain('resize or wrap');
      expect(await tab.$eval(checks + ' [data-rule="off-token"]', node => node.getAttribute('title'))).toContain('#ab1234');
      expect(await tab.$(checks + ' [data-width="390"]')).not.toBeNull();
      await tab.click(checks + ' [data-rule="missing-media"]');
      await tab.waitForSelector('.layer.is-selected .layer-name[title="Lost photo"]');
      expect(entry.store.snapshot()).toEqual(before);

      await tab.evaluate(() => {
        const data = new DataTransfer();
        data.setData('text/html', '<div>Imported text<img src="data:image/png;base64,AAAA"></div>');
        document.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
      });
      await tab.waitForSelector('.comp-message-text');
      expect(await tab.$eval('.comp-message-text', el => el.textContent)).toMatch(/image|media/i);
      await tab.click(mode + ' [data-value="agent"]');
      await tab.waitForSelector(mode + ' [data-value="agent"][aria-checked="true"]');
      await tab.reload();
      await tab.waitForSelector(tools);
      expect(await tab.$('.panel-left, [aria-label="Inspector"]')).toBeNull();
    } finally { await browser.close(); }
  } finally { await app.close(); await rm(workspace, { recursive: true, force: true }); }
}, 30000);
