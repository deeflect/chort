import { afterAll, expect, test, vi } from 'vitest';
import { createServer } from 'node:net';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHROME_MISSING, chromeCandidates, findChrome, launchBrowser } from '../src/core/worker/browser.ts';

// Keep the fallback scan off the real default port a running chort may hold.
vi.mock('../src/shared/config.ts', async original => ({ ...await original<object>(), DEFAULT_PORT: 4170 }));
const { start, createApplication, shutdownHandler, parseWorkspaceLock, claimWorkspaceLock } = await import('../src/core/main.ts');
const workspace = await mkdtemp(join(tmpdir(), 'chort-start-'));
afterAll(() => rm(workspace, { recursive: true, force: true }));

test('chrome discovery: override first, then names in order across both Applications folders', () => {
  const list = chromeCandidates({ CHORT_CHROME: '/custom/chrome' }, '/Users/me', 'darwin');
  expect(list.slice(0, 3)).toEqual(['/custom/chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Users/me/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']);
  expect(list.at(-1)).toBe('/Users/me/Applications/Brave Browser.app/Contents/MacOS/Brave Browser');
  expect(chromeCandidates({}, '/Users/me', 'darwin')[0]).toBe('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
  expect(findChrome(list, path => path === '/custom/chrome' || path.includes('Edge'))).toBe('/custom/chrome');
  expect(findChrome(list, path => path.includes('Chromium') || path.includes('Edge'))).toBe('/Applications/Chromium.app/Contents/MacOS/Chromium');
  expect(findChrome(list, () => false)).toBeUndefined();
  expect(chromeCandidates({ AIUI_CHROME: '/old/chrome' }, '/Users/me', 'darwin')[0]).toBe('/old/chrome');
  expect(chromeCandidates({ CHORT_CHROME: '/new/chrome', AIUI_CHROME: '/old/chrome' }, '/Users/me', 'darwin')[0]).toBe('/new/chrome');
});

test('chrome discovery prefers the newest installed Chrome for Testing', async () => {
  const binary = 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
  for (const version of ['9.0', '10.0']) {
    const path = join(workspace, '.agent-browser/browsers', `chrome-${version}`, binary);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, '');
  }
  const newest = join(workspace, '.agent-browser/browsers/chrome-10.0', binary);
  const list = chromeCandidates({ CHORT_CHROME: '/custom/chrome' }, workspace, 'darwin');
  expect(list.slice(0, 2)).toEqual(['/custom/chrome', newest]);
  expect(findChrome(list, existsSync)).toBe(newest);
});

test('chrome discovery covers Linux installs and PATH after the override', () => {
  const list = chromeCandidates({ CHORT_CHROME: '/custom/chrome', PATH: '/custom/bin:/usr/local/bin' }, '/home/me', 'linux');
  expect(list[0]).toBe('/custom/chrome');
  expect(list).toContain('/usr/bin/google-chrome');
  expect(list).toContain('/opt/google/chrome/chrome');
  expect(list).toContain('/snap/bin/chromium');
  expect(list).toContain('/custom/bin/chromium');
  expect(findChrome(list, path => path === '/custom/bin/chromium')).toBe('/custom/bin/chromium');
});

test('chrome discovery uses Windows paths for Program Files, Local AppData, and PATH', () => {
  const list = chromeCandidates({ CHORT_CHROME: 'C:\\override\\chrome.exe', ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', Path: 'C:\\Tools;D:\\Browsers' }, 'C:\\Users\\me', 'win32');
  expect(list[0]).toBe('C:\\override\\chrome.exe');
  expect(list).toContain('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
  expect(list).toContain('C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
  expect(list).toContain('C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe');
  expect(list).toContain('D:\\Browsers\\msedge.exe');
});

test('no browser fails with the plain message', async () => {
  await expect(launchBrowser('')).rejects.toThrow(CHROME_MISSING);
});

test('CLI shutdown keeps running after save failure and accepts a later retry', async () => {
  const attempts: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const close = vi.fn(() => new Promise<void>((resolve, reject) => attempts.push({ resolve, reject })));
  const exit = vi.fn();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const signal = shutdownHandler(close, exit);
    signal(); signal();
    expect(close).toHaveBeenCalledTimes(1);
    attempts[0].reject(Error('External edit conflicts with an unsaved commit'));
    await vi.waitFor(() => expect(log).toHaveBeenCalledWith(expect.stringContaining('server remains open'), expect.any(Error)));
    expect(exit).not.toHaveBeenCalled();
    signal(); signal();
    expect(close).toHaveBeenCalledTimes(2);
    attempts[1].resolve();
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0));
  } finally { log.mockRestore(); }
});

test('without an explicit port start takes the next free one; an explicit taken port rejects', async () => {
  const blocker = createServer();
  await new Promise<void>(resolve => blocker.listen(4170, '127.0.0.1', resolve));
  try {
    const app = await start({ workspace, production: true });
    try {
      expect(app.port).toBe(4171);
      expect(app.defaultPort).toBe(4170);
      expect(app.mcpUrl).toBe('http://127.0.0.1:4171/mcp');
      const response = await fetch(`${app.url}/api/info.get`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const info = await response.json() as { version: string; port: number; defaultPort: number; mcpUrl: string; browser: { found: boolean; name?: string } };
      expect(info.version).toBe(JSON.parse(await readFile('package.json', 'utf8')).version);
      expect(info.port).toBe(4171);
      expect(info.defaultPort).toBe(4170);
      expect(info.mcpUrl).toBe(app.mcpUrl);
      expect(typeof info.browser.found).toBe('boolean');
    } finally { await app.close(); }
    await expect(start({ workspace, port: 4170, production: true })).rejects.toThrow('chort port 4170 is already in use');
  } finally { await new Promise(resolve => blocker.close(resolve)); }
});

test('failed shutdown keeps the server and unsaved document available for retry', async () => {
  const holder = createServer();
  await new Promise<void>(resolve => holder.listen(0, '127.0.0.1', resolve));
  const port = (holder.address() as { port: number }).port;
  await new Promise<void>(resolve => holder.close(() => resolve()));
  const app = await createApplication({ workspace, port, dev: false });
  const file = (await app.files.create('Close conflict')).file;
  const entry = await app.open.get(file);
  const path = join(app.files.path(file), 'doc.json');
  const original = await readFile(path, 'utf8');
  entry.disk.schedule({ ...entry.store.snapshot(), nextId: entry.store.snapshot().nextId + 1 });
  await writeFile(path, original.replace('"nextId":', '"external": true, "nextId":'));
  try {
    await expect(app.close()).rejects.toThrow('External edit conflicts');
    expect(app.open.list()).toContain(file);
    expect((await fetch(`http://127.0.0.1:${port}/api/files.unsaved`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ file }) })).status).toBe(200);
  } finally { await writeFile(path, original); await app.close(); }
});

test('workspace lock ignores empty, zero, and negative PIDs without self-lockout and rejects live holders', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'chort-lock-'));
  const lock = join(dir, '.chort-open');
  try {
    expect(parseWorkspaceLock('')).toBeNull();
    expect(parseWorkspaceLock('0')).toBeNull();
    expect(parseWorkspaceLock('0\nchort')).toBeNull();
    expect(parseWorkspaceLock('-1\nchort')).toBeNull();
    expect(parseWorkspaceLock('not-a-pid')).toBeNull();
    expect(parseWorkspaceLock('42\nchort Dev')).toEqual({ pid: 42, name: 'chort Dev' });

    const killSpy = vi.spyOn(process, 'kill');
    try {
      for (const bad of ['', '0', '0\nchort', '-1\nchort']) {
        await writeFile(lock, bad);
        const release = claimWorkspaceLock(dir);
        expect(killSpy).not.toHaveBeenCalled();
        expect(await readFile(lock, 'utf8')).toBe(`${process.pid}\nchort CLI`);
        release();
        expect(existsSync(lock)).toBe(false);
      }
    } finally { killSpy.mockRestore(); }

    // Live holder (our own process PID tested against a different candidate PID) is rejected.
    await writeFile(lock, `${process.pid}\nchort`);
    expect(() => claimWorkspaceLock(dir, { pid: process.pid + 1 })).toThrow(/already using/);
    await rm(lock, { force: true });

    // CLI start acquires and releases .chort-open, and respects CHORT_SKIP_LOCK / CHORT_DESKTOP_LOCKED.
    const app = await start({ workspace: dir, production: true, lock: true });
    expect(existsSync(lock)).toBe(true);
    await app.close();
    expect(existsSync(lock)).toBe(false);

    await writeFile(lock, `${process.pid}\nchort`);
    for (const key of ['CHORT_SKIP_LOCK', 'CHORT_DESKTOP_LOCKED'] as const) {
      const prev = process.env[key];
      process.env[key] = '1';
      try {
        const skipped = await start({ workspace: dir, production: true, lock: true });
        await skipped.close();
        expect(await readFile(lock, 'utf8')).toBe(`${process.pid}\nchort`);
      } finally {
        if (prev === undefined) delete process.env[key];
        else process.env[key] = prev;
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
