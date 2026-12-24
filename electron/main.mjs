// Electron shell: runs the core in a utility process and shows its local page in one window.
import { app, autoUpdater, BrowserWindow, Menu, dialog, ipcMain, shell, utilityProcess } from 'electron';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir, release } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setupUpdates } from './updates.mjs';
import { allowExternalOpen, allowFrameNavigate, isCodeFrame, menuTemplate, readMenuState, rendererOwnsShortcut } from './menu.mjs';
import { acquireWorkspaceLock, releaseWorkspaceLock } from './lock.mjs';
import { closeCore } from './close.mjs';
import { createCoreLog } from './core-log.mjs';

const here = fileURLToPath(new URL('.', import.meta.url));
// `npm run app:dev` runs as "chort Dev": its own profile and window, the same files and agent port as chort.
if (!app.isPackaged) { app.setName('chort Dev'); app.setPath('userData', join(app.getPath('appData'), 'chort Dev')); }
const root = app.isPackaged ? process.resourcesPath : join(here, '..');
const workspace = (process.env.CHORT_WORKSPACE ?? process.env.AIUI_WORKSPACE) || join(app.getPath('documents'), 'chort');
const stateFile = () => join(app.getPath('userData'), 'window.json');
const telemetryConfigFile = () => process.env.CHORT_TELEMETRY_CONFIG || join(app.getPath('userData'), 'telemetry.json');
// Launch splash (#splash) and crash screen (#stopped), built by Vite next to the app page.
const desktopPage = join(root, 'dist', 'desktop.html');
const desktopUrl = pathToFileURL(desktopPage).href;

const DEFAULT_PORT = 4117;
const CLOSE_TIMEOUT_MS = 5_000;

let server = null;
let url = null;
let boundPort = null;
let win = null;
let quitting = false;
let updates = null;
let stderrTail = [];
let workspaceMenu = null, canvasMenu = null, recent = [], stoppedMenu = false;
let pendingMenuCommands = [];
let menuSnapshot = '';
const closing = new WeakSet();
const coreLog = createCoreLog(() => app.getPath('logs'));

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => show());
  app.on('window-all-closed', () => {}); // macOS: keep the app and the server running
  app.on('activate', () => show());
  app.on('before-quit', event => { if (server) { event.preventDefault(); closeServer(() => app.quit()); } });
  app.whenReady().then(() => {
    app.setAboutPanelOptions({
      applicationName: 'chort',
      applicationVersion: app.getVersion(),
      credits: 'Made by Dee · deeflect.com\nAgents draw. You direct',
      copyright: 'Copyright © 2026 Dee · AGPL-3.0',
    });
    mkdirSync(workspace, { recursive: true });
    if (!claimWorkspace()) return;
    ipcHandlers();
    startServer();
    show();
    refreshMenu();
    updates = setupUpdates({ app, autoUpdater, publish: sendUpdateState, showNotes: () => sendMenuCommand('whatsNew'), closeServer: done => closeServer(done, 'update') });
    app.on('will-quit', () => updates.stop());
  }).catch(error => { dialog.showErrorBox('chort could not start', error.message); app.exit(1); });
}

// chort and chort Dev share the workspace; two servers on the same files would overwrite each other's saves.
function claimWorkspace() {
  const lock = join(workspace, '.chort-open');
  const held = acquireWorkspaceLock(lock, process.pid, app.getName());
  if (held) {
    // A reused PID can keep a dead app's lock looking live, so the person may take it over.
    const choice = dialog.showMessageBoxSync({ type: 'warning', message: `${held.name} is already open`, detail: `Quit ${held.name} first; both use the files in ${workspace}. Open anyway only if ${held.name} is not running.`, buttons: ['Quit', 'Open anyway'], defaultId: 0, cancelId: 0 });
    if (choice !== 1) { app.exit(0); return false; }
    acquireWorkspaceLock(lock, process.pid, app.getName(), { force: true });
  }
  app.on('will-quit', () => releaseWorkspaceLock(lock, process.pid));
  return true;
}

// Gives the open editor a brief window to commit any active text/inspector edit before the core shuts down.
function flushWindow() {
  if (!win || win.isDestroyed() || !workspaceMenu) return;
  const id = String(Date.now()) + '-' + Math.random().toString(36).slice(2);
  const target = win.webContents;
  return new Promise(resolve => {
    const finish = () => { clearTimeout(timer); ipcMain.off('chort:before-close-done', done); target.off('destroyed', finish); resolve(); };
    const done = (event, token) => { if (event.sender === target && event.senderFrame === target.mainFrame && token === id) finish(); };
    const timer = setTimeout(finish, 2_000);
    ipcMain.on('chort:before-close-done', done);
    target.once('destroyed', finish);
    try { target.send('chort:before-close', id); } catch { finish(); }
  });
}

// Both a normal quit and an update wait for the core to save and exit cleanly before closing the app.
function closeServer(done, reason = 'quit') {
  if (!server) { done(); return; }
  if (quitting) return;
  quitting = true;
  coreLog(`Shutdown requested (${reason})`);
  const child = server;
  let exitCode;
  const onExit = code => { exitCode = code; };
  child.once('exit', onExit);
  void closeCore(child, { dialog, show, beforeClose: flushWindow, timeout: CLOSE_TIMEOUT_MS }).then(result => {
    child.off('exit', onExit);
    if (result !== 'failed') {
      closing.add(child);
      if (server === child) server = null;
      url = null;
      boundPort = null;
    }
    quitting = false;
    if (result === 'closed' || result === 'forced') done();
    else if (result === 'crashed') { showStopped(exitCode); show(); }
  });
}

// The window shows #splash until the server reports its URL, and #stopped if it exits on its own (also before it was ever ready).
function startServer() {
  coreLog(`Starting core for chort ${app.getVersion()}`);
  stderrTail = [];
  boundPort = null;
  const telemetryFlag = (process.env.CHORT_TELEMETRY ?? '').trim();
  const child = server = utilityProcess.fork(join(here, 'server.mjs'), [], {
    env: {
      ...process.env,
      CHORT_WORKSPACE: workspace,
      CHORT_ROOT: root,
      CHORT_DESKTOP_LOCKED: '1',
      CHORT_TELEMETRY_MODE: 'desktop',
      CHORT_TELEMETRY_CONFIG: telemetryConfigFile(),
      ...(app.isPackaged ? { CHORT_TELEMETRY_PACKAGED: '1' } : (telemetryFlag !== '1' && !process.env.CHORT_TELEMETRY_URL ? { CHORT_TELEMETRY: '0' } : {})),
      ...app.isPackaged && { CHORT_CHROME: join(root, 'chromium', 'Chromium.app', 'Contents', 'MacOS', 'Chromium') },
      NODE_ENV: 'production',
    },
    stdio: 'pipe', serviceName: 'chort server',
  });
  child.stdout.on('data', chunk => process.stdout.write(chunk));
  child.stderr.on('data', chunk => process.stderr.write(chunk));
  createInterface({ input: child.stderr, crlfDelay: Infinity }).on('line', line => {
    coreLog(`stderr: ${line}`);
    if (line.trim()) stderrTail.push(line.trim());
    stderrTail.splice(0, stderrTail.length - 40);
  });
  child.once('error', (type, location) => coreLog(`Core crash: ${type} at ${location}`));
  child.once('message', message => {
    url = message.url;
    try { boundPort = Number(new URL(message.url).port) || DEFAULT_PORT; } catch { boundPort = null; }
    if (boundPort && boundPort !== DEFAULT_PORT) console.warn(`chort port ${DEFAULT_PORT} is in use; running on ${boundPort}`);
    if (win) page(); else show();
  });
  child.once('exit', code => {
    coreLog(`Core exited with code ${code} (${quitting || closing.has(child) ? 'shutdown requested' : 'unexpected exit'})`);
    if (server === child) server = null;
    if (!quitting && !closing.has(child)) showStopped(code);
  });
}

function sendCrashTelemetry(code) {
  const flag = (process.env.CHORT_TELEMETRY ?? '').trim().toLowerCase();
  const dnt = (process.env.DO_NOT_TRACK ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off' || flag === 'no' || dnt === '1' || dnt === 'true') return;
  const endpoint = process.env.CHORT_TELEMETRY_URL || 'https://chort.design/api/telemetry';
  if (!app.isPackaged && !process.env.CHORT_TELEMETRY_URL && flag !== '1') return;
  const cfgPath = telemetryConfigFile();
  let cfg;
  try {
    const dirStat = lstatSync(dirname(cfgPath));
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;
    const st = lstatSync(cfgPath);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 4096) return;
    cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
  } catch { return; }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!cfg || cfg.enabled !== true || cfg.decided !== true || typeof cfg.installId !== 'string' || !uuid.test(cfg.installId)) return;
  const raw = system();
  const osMajor = /^macOS\s+(\d{1,2})\b/i.exec(raw.os)?.[1];
  const coarseSys = {
    version: /^\d{1,3}\.\d{1,3}\.\d{1,3}(?:-[a-z0-9.]{1,16})?$/.test(raw.version) ? raw.version : '0.0.0',
    commit: /^(?:[0-9a-f]{7,12}|unknown)$/.test(raw.commit) ? raw.commit : 'unknown',
    os: osMajor ? `macOS ${osMajor}` : process.platform === 'linux' ? 'Linux' : 'other',
    arch: process.arch === 'arm64' || process.arch === 'x64' ? process.arch : 'other',
  };
  const exitCode = typeof code === 'number' && Number.isSafeInteger(code) ? Math.min(65535, Math.max(-255, code)) : -1;
  // Never send stderr automatically — only the numeric exit code; logs stay strictly in user-approved bug reports.
  void fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(2_000),
    body: JSON.stringify({
      batchId: crypto.randomUUID(),
      installId: cfg.installId.toLowerCase(),
      sessionId: crypto.randomUUID(),
      system: coarseSys,
      events: [{
        event: 'desktop_core_crash',
        ts: Date.now(),
        props: { exit_code: exitCode },
      }],
    }),
  }).catch(() => {});
}

function showStopped(code) {
  // A killed or crashed server may write nothing, so the exit code is the one line the Details card always has.
  stderrTail.push(`Server exited with code ${code}`);
  sendCrashTelemetry(code);
  url = null;
  boundPort = null;
  refreshMenu();
  if (win) page();
}

function page() {
  resetMenu();
  if (url) void win.loadURL(url);
  else void win.loadFile(desktopPage, { hash: server ? 'splash' : 'stopped' });
}

const appPage = target => { try { return target.split('#')[0] === desktopUrl || (!!url && new URL(target).origin === new URL(url).origin); } catch { return false; } };
const redact = text => text.split(homedir()).join('~');

function system() {
  const run = (command, args, cwd) => { try { return execFileSync(command, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim(); } catch { return ''; } };
  let pkg = {};
  try { pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')); } catch {}
  const commit = (existsSync(join(root, '.git')) && run('git', ['rev-parse', '--short', 'HEAD'], root)) || (typeof pkg.commit === 'string' && pkg.commit) || 'unknown';
  const name = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' }[process.platform] ?? process.platform;
  return { version: app.getVersion(), commit, os: `${name} ${(process.platform === 'darwin' && run('sw_vers', ['-productVersion'])) || release()}`, arch: process.arch };
}

// Same checks and payload as src/shared/report.ts + src/core/report.ts, so a report works while the server is down; the crash log rides along.
async function report(raw) {
  const value = raw && typeof raw === 'object' ? raw : {};
  const text = typeof value.text === 'string' ? value.text.trim() : '';
  if (!text || text.length > 5000) throw Error('Describe the bug in 1 to 5000 characters');
  const optional = (key, max, ok) => {
    const item = typeof value[key] === 'string' ? value[key].trim() : value[key];
    if (item === undefined || item === null || item === '') return undefined;
    if (typeof item !== 'string' || item.length > max || !ok(item)) throw Error(`Invalid ${key}`);
    return item;
  };
  const email = optional('email', 200, item => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(item));
  const screenshot = optional('screenshot', 4 * 1024 * 1024, item => /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(item));
  const crash = optional('crash', 20_000, () => true) ?? (redact(stderrTail.join('\n')).slice(-20_000) || undefined);
  let clientError;
  try {
    const response = await fetch(process.env.CHORT_REPORT_URL ?? 'https://chort.design/api/report', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(15_000),
      body: JSON.stringify({ text, email, system: system(), crash, screenshot }),
    });
    if (response.ok) {
      const ref = (await response.json()).ref;
      if (typeof ref === 'string') return { ref };
    } else if (response.status === 429) {
      clientError = 'Too many reports. Try again in a minute.';
    } else if (response.status === 413) {
      clientError = 'Report is too large.';
    } else if (response.status === 400) {
      const body = await response.json().catch(() => null);
      const msg = typeof body?.error === 'string' ? body.error.trim() : '';
      clientError = msg && msg.length <= 200 ? msg : 'Invalid bug report.';
    }
  } catch {}
  throw Error(clientError ?? "Couldn't reach chort.design");
}

// Only our window's main frame, on the desktop page or the app origin, may call in.
function ipcHandlers() {
  const trusted = event => !!win && event.sender === win.webContents && event.senderFrame === win.webContents.mainFrame && appPage(event.senderFrame.url);
  const handle = (channel, fn) => ipcMain.handle(channel, (event, ...args) => { if (!trusted(event)) throw Error('Forbidden'); return fn(...args); });
  handle('chort:capture', async () => (await win.webContents.capturePage()).toDataURL());
  handle('chort:crash', () => ({ log: redact(stderrTail.join('\n')).slice(-20_000), system: system() }));
  handle('chort:report', report);
  handle('chort:check-for-updates', () => { updates?.check(); });
  handle('chort:install-update', () => { updates?.install(); });
  handle('chort:server-info', () => ({ port: boundPort, defaultPort: DEFAULT_PORT, url }));
  handle('chort:choose-folder', async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory'] })).filePaths[0] ?? null);
  ipcMain.on('chort:menu-state', (event, value) => {
    if (!trusted(event)) return;
    const state = readMenuState(value), sender = event.senderFrame.url;
    if (state?.mode === 'stopped') {
      if (sender !== `${desktopUrl}#stopped`) return;
      stoppedMenu = true;
      flushMenuCommands();
      return;
    }
    if (!state || !url || sender !== new URL(url).href) return;
    if (state.mode === 'workspace') {
      updates?.workspaceReady();
      workspaceMenu = state;
      recent = state.recent;
      flushMenuCommands();
    } else canvasMenu = state;
    refreshMenu();
  });
  ipcMain.on('chort:restart', event => { if (!trusted(event) || server) return; startServer(); page(); });
}

function readBounds() {
  try { const { x, y, width, height } = JSON.parse(readFileSync(stateFile(), 'utf8')); return Number.isFinite(width + height) ? { x, y, width, height } : {}; }
  catch { return {}; }
}

function show() {
  if (win) { if (win.isMinimized()) win.restore(); win.focus(); return win; }
  win = new BrowserWindow({
    width: 1440, height: 900, ...readBounds(), minWidth: 900, minHeight: 600, show: false,
    backgroundColor: '#0A0A0A', titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 14, y: 14 }, // 12px lights centred in the 40px tab bar, 14px in like the tab bar's edge
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: join(here, 'preload.cjs') },
  });
  // Besides web links, only the two MCP install links Settings → Agents builds (src/core/agents.ts apps).
  const external = target => { if (/^(https?|mailto):|^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?|^vscode:mcp\/install\?/.test(target)) void shell.openExternal(target); };
  win.webContents.setWindowOpenHandler(({ url: target, referrer }) => {
    if (allowExternalOpen(target, referrer?.url, appPage, win.webContents.getURL())) external(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', event => { if (!appPage(event.url)) { event.preventDefault(); external(event.url); } });
  const guardFrame = details => {
    if (details.isMainFrame) return;
    const main = win.webContents.mainFrame;
    const parent = details.frame?.parent;
    let inCodeFrame = false;
    for (let frame = parent; frame && frame !== main; frame = frame.parent) {
      if (appPage(frame.url ?? '') && isCodeFrame(frame.url ?? '')) { inCodeFrame = true; break; }
    }
    if (!allowFrameNavigate(details.url, { isWrapper: parent === main, parentUrl: parent?.url ?? '', inCodeFrame }, appPage)) details.preventDefault();
  };
  win.webContents.on('will-frame-navigate', guardFrame);
  win.webContents.on('will-redirect', guardFrame);
  win.webContents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => { if (isMainFrame && !isSameDocument) resetMenu(); });
  win.webContents.on('render-process-gone', resetMenu);
  win.webContents.on('before-input-event', (_, input) => {
    win.webContents.setIgnoreMenuShortcuts(rendererOwnsShortcut(input, process.platform === 'darwin', !!workspaceMenu?.text));
  });
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} chort-desktop`);
  const sendFullScreen = () => win?.webContents.send('chort:fullscreen', win.isFullScreen());
  win.on('enter-full-screen', sendFullScreen);
  win.on('leave-full-screen', sendFullScreen);
  win.webContents.on('did-finish-load', sendFullScreen);
  win.webContents.on('did-finish-load', () => { if (updates) sendUpdateState(updates.state()); });
  win.once('ready-to-show', () => win?.show());
  win.on('close', () => { try { writeFileSync(stateFile(), JSON.stringify(win.getNormalBounds())); } catch {} });
  win.on('closed', () => { win = null; pendingMenuCommands = []; resetMenu(); });
  if (process.env.CHORT_CAPTURE) win.webContents.on('did-finish-load', function loaded() {
    if (!url || !win.webContents.getURL().startsWith(url)) return; // skip the splash
    win.webContents.off('did-finish-load', loaded);
    setTimeout(async () => writeFileSync(process.env.CHORT_CAPTURE, (await win.webContents.capturePage()).toPNG()), 3000);
  });
  page();
  return win;
}

// The picture can arrive while the window closes.
const sendUpdateState = state => {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
  try { win.webContents.send('chort:update-state', state); } catch {}
};

function resetMenu() {
  workspaceMenu = canvasMenu = null;
  stoppedMenu = false;
  refreshMenu();
}

function flushMenuCommands() {
  if (!win || !(workspaceMenu || stoppedMenu)) return;
  const commands = pendingMenuCommands;
  pendingMenuCommands = [];
  for (const [id, file] of commands) {
    if (workspaceMenu || id === 'report') win.webContents.send('chort:menu-command', id, file);
  }
}

function sendMenuCommand(id, file) {
  if (id === 'about' && !url) { app.showAboutPanel(); return; }
  if (id === 'githubIssues') { void shell.openExternal('https://github.com/deeflect/chort/issues'); return; }
  if (id === 'starGithub') { void shell.openExternal('https://github.com/deeflect/chort'); return; }
  if (['about', 'newFile', 'openFile', 'recent', 'workspace', 'settings', 'shortcuts', 'connectAgent', 'report', 'whatsNew'].includes(id)) {
    show();
    pendingMenuCommands.push([id, file]);
    flushMenuCommands();
  } else if (win && workspaceMenu) win.webContents.send('chort:menu-command', id, file);
}

function refreshMenu() {
  const state = { name: app.name, mac: process.platform === 'darwin', online: !!url, hasWindow: !!win, workspace: workspaceMenu, canvas: canvasMenu, recent };
  const snapshot = JSON.stringify(state);
  if (snapshot === menuSnapshot) return;
  menuSnapshot = snapshot;
  Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({
    ...state, send: sendMenuCommand, webEdit: id => win?.webContents[id](), checkForUpdates: () => { updates?.check(); sendMenuCommand('settings'); }, showNotes: () => sendMenuCommand('whatsNew'),
  })));
}
