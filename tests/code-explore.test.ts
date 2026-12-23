import { expect, it } from 'vitest';
import { mkdtemp, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { CodeMethods, HandoffContext } from '../src/shared/code.ts';

async function sources(dir: string): Promise<Record<string, number>> {
  const files: Record<string, number> = {};
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name === 'node_modules' || item.name === '.cache') continue;
    const path = join(dir, item.name);
    if (item.isDirectory()) Object.assign(files, await sources(path));
    else files[path] = (await stat(path)).mtimeMs;
  }
  return files;
}

it('explores a mobile screen in a declared state without changing the project or other drafts', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'chort-explore-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  const port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  const app = await createApplication({ workspace: root, port, dev: false });
  const browser = await launchBrowser();
  try {
    await app.api('code/create', { name: 'Another' });
    const { file } = (await app.api('code/create', { name: 'Product' })).body as { file: string };
    const dir = join(root, file);
    const path = join(dir, 'chort.json');
    const manifest = JSON.parse(await readFile(path, 'utf8'));
    const boardId = 'settings';
    await writeFile(join(dir, 'boards/settings.board.tsx'), `
      import { useState } from 'react';
      export function Settings() {
        const [saved, setSaved] = useState(false);
        return <main style={{ height: saved ? 1200 : '100vh' }}>
          <button onClick={() => setSaved(true)}>{saved ? 'Saved' : 'Save draft'}</button>
          <p>{window.innerWidth + ' by ' + window.innerHeight}</p>
        </main>;
      }
    `);
    manifest.boards.push({ id: boardId, name: 'Settings', group: manifest.boards[0].group, module: 'boards/settings.board.tsx', export: 'Settings',
      viewports: [{ width: 960, height: 640 }, { width: 390, height: 844 }], states: { saved: [{ click: 'button' }] } });
    await writeFile(path, JSON.stringify(manifest));
    const before = await sources(dir);
    const capture = async (args: Record<string, unknown>) =>
      (await app.api('code/to-canvas', { file, boardId, ...args })).body as CodeMethods['code/to-canvas']['result'];
    await expect(capture({})).rejects.toThrow('Trust');
    await app.api('code/trust', { file });
    const targetFile = (await app.files.create('Ideas')).file;
    const { store } = await app.open.get(targetFile);
    await store.commit({ kind: 'human', id: 'local', name: 'You' }, 'seed', { name: 'insertNodes', args: {
      parent: 'p1', nodes: [{ type: 'frame', name: 'Keep', styles: [['width', '700px'], ['height', '400px']] }],
    } });
    const original = Object.values(store.snapshot().nodes)[0];
    await expect(capture({ targetFile, state: 'missing' })).rejects.toThrow('Unknown board state');
    await expect(capture({ targetFile, width: 1 })).rejects.toThrow();
    expect(Object.values(store.snapshot().nodes)).toEqual([original]);

    const page = await browser.newPage();
    page.setDefaultTimeout(15_000);
    await page.setViewport({ width: 2500, height: 1200 });
    await page.evaluateOnNewDocument(file => {
      localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: true }));
    }, file);
    const requests: string[] = [];
    page.on('request', req => { if (req.url().includes('/api/code/')) requests.push(new URL(req.url()).pathname); });
    await gotoWorker(page, `http://127.0.0.1:${port}/`);
    const pick = async (label: string) => (await page.waitForSelector(`.menu ::-p-text(${label})`))!.click();
    const screen = '.code-board[aria-label="Settings"]';
    await page.waitForSelector(`${screen} iframe`);
    const play = '[aria-label="Interact (Play)"]';
    expect(await page.$eval(play, el => el.getAttribute('aria-pressed'))).toBe('false');
    // At rest a board shows only its name and size; everything else is in its options menu.
    const more = `${screen} [aria-label="Settings options"]`;
    expect(await page.$eval(`${screen} header`, el => el.textContent)).toMatch(/^Settings\d+ × \d+$/);
    expect(await page.$eval(more, el => getComputedStyle(el).opacity)).toBe('0');
    const option = async (label: string) => { await page.hover(`${screen} header`); await page.click(more); await pick(label); };
    await option('390 × 844');
    await option('Explore as draft…');
    const dialog = await page.waitForSelector('[role="dialog"][aria-label="Explore as draft"]');
    const text = await dialog!.evaluate(el => el.textContent);
    expect(text).toContain('390 × 844');
    expect(text).toContain('What you clicked');
    expect(text).toContain('Default');
    expect(text).toContain('New draft');
    await page.click('[aria-label="Screen state"]');
    await pick('saved');
    await page.click('[aria-label="Destination"]');
    await pick('Ideas');
    expect(requests).not.toContain('/api/code/to-canvas');
    await page.click('.dialog-foot .button-primary');
    const selected = '.layer.is-artboard.is-selected';
    await page.waitForSelector(selected);
    // A captured Code screen is now a Draft, even when it still looks like a running app.
    expect(await page.$(play)).toBeNull();
    expect(await page.$('[aria-label="Workspace mode"] [data-value="edit"][aria-checked="true"]')).toBeTruthy();
    expect(await page.$eval(selected, el => el.textContent)).toContain('Settings');
    expect(requests.filter(path => path === '/api/code/to-canvas')).toHaveLength(1);
    const nodes = store.snapshot().nodes;
    const draft = Object.values(nodes).find(node => node.parent === 'p1' && node.name === 'Settings')!;
    expect(Object.fromEntries(draft.styles)).toMatchObject({ width: '390px', height: '844px' });
    expect(parseFloat(Object.fromEntries(draft.styles).left)).toBeGreaterThan(700);
    expect(Object.values(nodes).map(node => node.text?.trim())).toEqual(expect.arrayContaining(['Saved', '390 by 844']));
    expect(nodes[original.id]).toEqual(original);
    await page.click(selected, { button: 'right' });
    await pick('Code');
    await pick('Comment on existing screen');
    await page.waitForSelector('.send-code-preview');
    expect(await page.$eval('.send-code-dialog', el => [el.querySelector('.dialog-title')?.textContent, el.querySelector('.dialog-foot .button-primary')?.textContent, !!el.querySelector('[aria-label="Handoff"]')]))
      .toEqual(['Comment on existing screen', 'Post comment', false]);
    expect(await page.$eval('[aria-label="Project"]', el => el.textContent)).toBe('Product');
    expect(await page.$eval('[aria-label="Screen"]', el => el.textContent)).toBe('Settings');
    expect(requests).not.toContain('/api/code/promote');
    expect(requests).not.toContain('/api/code/trust');
    expect((await app.api('code/comments', { file })).body).toEqual([]);

    const created = await capture({});
    expect(created.file).not.toBe(targetFile);
    const fresh = (await app.open.get(created.file)).store.snapshot().nodes;
    expect(Object.fromEntries(fresh[created.nodeIds[0]].styles).width).toBe('960px');
    expect(Object.values(fresh).some(node => node.text?.trim() === 'Save draft')).toBe(true);
    expect(await sources(dir)).toEqual(before);

    // The explicit post is visible to an MCP client without passing a task through the clipboard.
    await page.click('.dialog-foot .button-primary');
    await page.waitForSelector('.send-code-dialog', { hidden: true });
    const response = await fetch(`http://127.0.0.1:${port}/mcp/codex?profile=code`, {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_comments', arguments: { file, boardId } } }),
    });
    const wire = await response.text();
    const { result } = JSON.parse(wire.match(/^data: (.+)$/m)?.[1] ?? wire);
    expect(result.isError).toBeFalsy();
    expect(JSON.parse(result.content[0].text)).toMatchObject([{
      boardId, status: 'open', messages: [{ text: expect.stringMatching(/^Draft reference.+Ideas\.chort.+\.chort-port\/.+\/PORT\.md$/s) }],
    }]);
    expect(await sources(join(dir, 'boards'))).toEqual(Object.fromEntries(Object.entries(before).filter(([key]) => key.startsWith(join(dir, 'boards') + '/'))));

    manifest.boards.pop();
    await writeFile(path, JSON.stringify(manifest));
    const context = (await app.api('code/handoff', { sourceFile: targetFile })).body as HandoffContext;
    expect(context.drafts.find(item => item.nodeId === draft.id)?.returnTo).toBeUndefined();
  } finally { await browser.close(); await app.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
