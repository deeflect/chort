import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, posix, win32 } from 'node:path';

export type { Page };

const NAMES = ['Google Chrome', 'Google Chrome Beta', 'Chromium', 'Microsoft Edge', 'Brave Browser'];
export const CHROME_MISSING = 'Chrome not found. Install Google Chrome, or set CHORT_CHROME to a Chromium-based browser.';

export function chromeCandidates(env: Record<string, string | undefined> = process.env, home = homedir(), platform = process.platform): string[] {
  const configured = env.CHORT_CHROME ?? env.AIUI_CHROME;
  const own = configured ? [configured] : [];
  const windows = platform === 'win32';
  const pathDirs = (env.PATH ?? env.Path ?? '').split(windows ? ';' : ':').filter(Boolean);
  const pathNames = windows ? ['chrome.exe', 'msedge.exe', 'chromium.exe'] : ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge'];
  const joinPath = windows ? win32.join : posix.join;
  const fromPath = pathDirs.flatMap(dir => pathNames.map(name => joinPath(dir, name)));
  if (windows) {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((root): root is string => !!root);
    return [...own, ...roots.flatMap(root => [win32.join(root, 'Google/Chrome/Application/chrome.exe'), win32.join(root, 'Microsoft/Edge/Application/msedge.exe')]), ...fromPath];
  }
  if (platform === 'linux') return [...own, ...['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge', '/opt/google/chrome/chrome', '/snap/bin/chromium'], ...fromPath];
  if (platform !== 'darwin') return [...own, ...fromPath];
  const browserDir = join(home, '.agent-browser/browsers');
  const testing = existsSync(browserDir) ? readdirSync(browserDir)
    .filter(name => name.startsWith('chrome-'))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map(name => join(browserDir, name, 'Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing')) : [];
  return [...own, ...testing, ...NAMES.flatMap(name => ['/Applications', posix.join(home, 'Applications')].map(dir => `${dir}/${name}.app/Contents/MacOS/${name}`)), ...fromPath];
}
export const findChrome = (candidates: string[], exists: (path: string) => boolean) => candidates.find(exists);
// Stat only, never launches; info.get calls it per request.
export function chrome(): { found: boolean; name?: string } { const path = findChrome(chromeCandidates(), existsSync); return path ? { found: true, name: basename(path) } : { found: false }; }

export async function launchBrowser(executablePath = findChrome(chromeCandidates(), existsSync)): Promise<Browser> {
  if (!executablePath) throw Error(CHROME_MISSING);
  const linux = process.platform === 'linux'
    ? ['--disable-dev-shm-usage', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : [];
  return puppeteer.launch({ executablePath, headless: true, args: ['--no-first-run', '--no-default-browser-check', '--webrtc-ip-handling-policy=disable_non_proxied_udp', ...linux] });
}

// Vite may reload the worker page while cold dependency optimization finishes.
export async function gotoWorker(page: Page, url: string, options?: Parameters<Page['goto']>[1]) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await page.goto(url, options); }
    catch (error) {
      if (!(error instanceof Error) || !error.message.startsWith('net::ERR_ABORTED at ') || attempt === 2) throw error;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  throw Error('Worker navigation did not complete');
}

export async function createBrowser(url: string, executablePath?: string): Promise<{ browser: Browser; page: Page; close: () => Promise<void> }> {
  const browser = await launchBrowser(executablePath);
  try {
    const page = await browser.newPage();
    await page.goto(url, { waitUntil: 'networkidle0' });
    return { browser, page, close: () => browser.close() };
  } catch (error) { await browser.close(); throw error; }
}
