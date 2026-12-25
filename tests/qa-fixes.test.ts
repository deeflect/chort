import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import { z } from 'zod';
import type { Browser, Page } from 'puppeteer-core';
import { createApplication } from '../src/core/main.ts';
import { gotoWorker, launchBrowser } from '../src/core/worker/browser.ts';
import type { Doc, Style } from '../src/shared/types.ts';
import { plainError } from '../src/shared/plain-error.ts';

let root: string, port: number, app: Awaited<ReturnType<typeof createApplication>>, browser: Browser, page: Page, file: string;
const human = { kind: 'human' as const, id: 'local', name: 'You' };
const ids: Record<string, string> = {};
const doc = async () => (await app.open.get(file)).store.snapshot() as Doc;
async function add(parent: string, name: string, styles: Style[], extra: object = {}) {
  const commit = await (await app.open.get(file)).store.commit(human, crypto.randomUUID(), { name: 'insertNodes', args: { parent, nodes: [{ name, type: 'frame', styles, ...extra }] } } as never);
  return ids[name] = commit.created[0];
}
const board = (left: number, top: number, color: string): Style[] => [['position', 'absolute'], ['left', `${left}px`], ['top', `${top}px`], ['width', '300px'], ['height', '200px'], ['background-color', color]];

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'chort-qa-')));
  const probe = createServer();
  await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve));
  port = (probe.address() as AddressInfo).port;
  await new Promise<void>(resolve => probe.close(() => resolve()));
  await mkdir(join(root, 'Broken.chort')); await writeFile(join(root, 'Broken.chort/doc.json'), '{broken');
  app = await createApplication({ workspace: root, port, dev: false });
  file = ((await app.api('files.create', { name: 'Checks' })).body as { file: string }).file;
  const first = Object.keys((await doc()).pages)[0];
  await add(first, 'left', board(-580, 0, '#ff0000')); await add(first, 'above', board(400, -900, '#ff0000')); await add(first, 'clear', board(800, 0, 'rgba(0, 0, 0, 0)'));
  await add(first, 'main', board(0, 0, '#ffffff'));
  await add(ids.main, 'box', [['position', 'absolute'], ['left', '20px'], ['top', '20px'], ['width', '100px'], ['height', '60px'], ['border', '10px solid #000000'], ['box-sizing', 'content-box']]);
  browser = await launchBrowser(); page = await browser.newPage();
  page.setDefaultTimeout(20_000);
  await page.setViewport({ width: 1440, height: 900 });
  await page.evaluateOnNewDocument(file => { localStorage.setItem('chort.ui', JSON.stringify({ tabs: [file], active: file, onboarded: true, manualEditing: true })); }, file);
  await gotoWorker(page, `http://127.0.0.1:${port}/`);
  await page.waitForSelector('.layers [role="treeitem"], .layers button');
}, 60_000);
afterAll(async () => { await browser?.close(); await app?.close(); if (root) await rm(root, { recursive: true, force: true }); });

it('exports boards left of or above the canvas origin, and keeps a clear board clear', async () => {
  const pixel = async (name: string) => { const png = PNG.sync.read(Buffer.from((await app.api('export', { file, nodeId: ids[name], format: 'png', scale: 1 })).body as Uint8Array)); return [png.width, ...png.data.subarray(png.data.length / 2, png.data.length / 2 + 4)]; };
  for (const name of ['left', 'above']) expect(await pixel(name), name).toEqual([300, 255, 0, 0, 255]);
  expect(await pixel('clear')).toEqual([300, 0, 0, 0, 0]);
}, 40_000);

it('lists a damaged file instead of hiding it', async () => {
  const files = (await app.api('files.list', {})).body as { files?: { file: string; damaged?: boolean }[] } | { file: string; damaged?: boolean }[];
  const list = Array.isArray(files) ? files : files.files!;
  expect(list.find(item => item.file === 'Broken.chort')).toMatchObject({ damaged: true, name: 'Broken' });
});

const mcp = async (method: string, params: object, session?: string) => {
  const reply = await fetch(`http://127.0.0.1:${port}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(session ? { 'mcp-session-id': session } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  return { session: reply.headers.get('mcp-session-id') ?? undefined, text: await reply.text() };
};

it('names two agents on the base URL, and lets you see and stop the second', async () => {
  const start = async (name: string) => (await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name, version: '1' } })).session!;
  const claude = await start('Claude Code'), codex = await start('Codex');
  const style = (session: string, id: string) => mcp('tools/call', { name: 'update_styles', arguments: { fileId: file, updates: [{ nodeIds: [id], styles: { opacity: '0.9' } }] } }, session);
  const replies = await Promise.all([style(claude, ids.box), style(codex, ids.left)]);
  expect(app.turns.running(file).map(turn => turn.actor.name).sort(), replies.map(reply => reply.text.slice(0, 300)).join('\n')).toEqual(['Claude Code', 'Codex']);
  await page.waitForSelector('.panel-footer [aria-label="1 more agent at work"]');
  await page.click('.panel-footer [aria-label="1 more agent at work"]');
  await page.waitForSelector('.menu');
  const rows = await page.$$eval('.menu [role^="menuitem"]', items => items.map(item => item.textContent));
  expect(rows).toHaveLength(2);
  expect(rows[1]).toMatch(/^Stop (Claude Code|Codex)$/);
  await page.keyboard.press('Escape');
}, 40_000);

const pick = (name: string) => page.evaluate(name => [...document.querySelectorAll<HTMLElement>('.layers [role="treeitem"]')].find(item => item.textContent?.trim() === name)!.click(), name);

it('pastes a copied layer into the board you picked', async () => {
  await page.evaluate(() => document.querySelector<HTMLElement>('.layers [aria-expanded="false"] .layer-chevron')?.click());
  await page.waitForFunction(() => [...document.querySelectorAll('.layers [role="treeitem"]')].some(item => item.textContent?.trim() === 'box'));
  await pick('box');
  await page.evaluate(() => { const data = (window as never as { clip: DataTransfer }).clip = new DataTransfer(); document.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true })); });
  await pick('above');
  await page.evaluate(() => document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: (window as never as { clip: DataTransfer }).clip, bubbles: true, cancelable: true })));
  await expect.poll(async () => Object.values((await doc()).nodes).filter(node => node.name === 'box').map(node => node.parent).sort(), { timeout: 4000 }).toEqual([ids.main, ids.above].sort());
});

it('shows all four digits of a board size', async () => {
  await (await app.open.get(file)).store.commit(human, crypto.randomUUID(), { name: 'setStyles', args: { updates: [{ id: ids.main, set: [['width', '1440px'], ['height', '1024px']] }] } } as never);
  await pick('main');
  await page.waitForFunction(() => [...document.querySelectorAll<HTMLInputElement>('.has-chevron input')].some(input => input.value === '1440'));
  expect(await page.$$eval('.has-chevron input', inputs => inputs.map(input => [(input as HTMLInputElement).value, input.scrollWidth <= input.clientWidth]))).toEqual([['1440', true], ['1024', true]]);
});

it('keeps keyboard focus near a control that goes away', async () => {
  await page.focus('.tab .tab-close');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.activeElement !== document.body && !document.querySelector('.tab-close'));
  await page.waitForSelector('.item-kebab');
  await page.focus('.item-kebab');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.menu');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForSelector('.item-rename');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('.item-rename') && document.activeElement !== document.body, { timeout: 3000 });
});

it('says what went wrong without paths or codes', () => {
  expect(plainError(Object.assign(Error("ENAMETOOLONG: name too long, lstat '/Users/a/b'"), { code: 'ENAMETOOLONG' }))).toBe('That name is too long. Try a shorter one.');
  expect(plainError(z.string().max(100_000).safeParse('a'.repeat(100_001)).error)).toBe('That text is too long. The limit is 100,000 characters.');
  expect(plainError(Error('Layer is locked'))).toBe('Layer is locked');
});
