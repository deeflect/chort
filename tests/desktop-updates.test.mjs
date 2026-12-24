import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_PICTURE_BYTES, release, releaseNotes, setupUpdates } from '../electron/updates.mjs';
import { stageUpdatePicture } from '../tools/make-mac-update.mjs';

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const cancelled = vi.fn();

describe('macOS updates', () => {
  let dir;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  function setup({ name = 'chort', isPackaged = true, picture = () => Promise.reject(Error('Offline')) } = {}) {
    vi.useFakeTimers();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    vi.spyOn(process, 'arch', 'get').mockReturnValue('arm64');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetch = vi.fn(picture);
    vi.stubGlobal('fetch', fetch);
    dir ??= mkdtempSync(join(tmpdir(), 'chort-updates-'));
    const app = { isPackaged, getName: () => name, getVersion: () => release.version, getPath: () => dir };
    const autoUpdater = Object.assign(new EventEmitter(), {
      setFeedURL: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn(),
    });
    const publish = vi.fn(), showNotes = vi.fn(), closeServer = vi.fn();
    return { autoUpdater, publish, showNotes, closeServer, fetch, ...setupUpdates({ app, autoUpdater, publish, showNotes, closeServer }) };
  }

  it('bundles the same release shown by the update feed, the app and the site', async () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.build.files).toContain('src/shared/release.json');
    expect(release.version).toBe(pkg.version);
    expect(releaseNotes.split('\n')[0]).toBe(release.headline);
    for (const item of release.items) expect(releaseNotes).toContain(item);
    // What the card and the dialog have room for.
    expect(release.headline.length).toBeLessThanOrEqual(40);
    expect(release.highlights.length).toBeLessThanOrEqual(3);
    // The object's keys, however it is formatted.
    const icons = /const HIGHLIGHT_ICONS\b[^=]*=\s*\{([^}]*)\}/.exec(readFileSync('src/web/app/ui/updates/WhatsNew.tsx', 'utf8'))[1];
    const keys = [...icons.matchAll(/(\w+)\s*:/g)].map(match => match[1]);
    expect(keys.length).toBeGreaterThan(0);
    for (const { icon } of release.highlights) expect(keys).toContain(icon);
  });

  it('publishes a downloaded update at once, then its picture, and keeps it', async () => {
    const { autoUpdater, publish, check, state, fetch } = setup({ picture: async () => new Response(JPEG) });
    autoUpdater.emit('update-downloaded', {}, 'New board exports\n\n• More', '1.2.3');
    expect(publish).toHaveBeenLastCalledWith({ status: 'ready', version: '1.2.3', headline: 'New board exports', picture: null });
    await vi.waitFor(() => expect(publish).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls[0][0]).toBe('https://github.com/deeflect/chort/releases/download/v1.2.3/update.jpg');
    const ready = { status: 'ready', version: '1.2.3', headline: 'New board exports', picture: `data:image/jpeg;base64,${JPEG.toString('base64')}` };
    expect(state()).toEqual(ready);
    check();
    autoUpdater.emit('error', Error('Late'));
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(state()).toEqual(ready);
  });

  it('keeps the newer download when an older picture arrives late', async () => {
    let late;
    const { autoUpdater, state, publish } = setup({ picture: url => url.includes('v1.0.0') ? new Promise(resolve => { late = resolve; }) : Promise.resolve(new Response(JPEG)) });
    autoUpdater.emit('update-downloaded', {}, 'One', '1.0.0');
    autoUpdater.emit('update-downloaded', {}, 'Two', '2.0.0');
    await vi.waitFor(() => expect(state().picture).toBeTruthy());
    late(new Response(JPEG));
    vi.useRealTimers(); // let the late picture be read
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(state()).toMatchObject({ version: '2.0.0', headline: 'Two' });
    expect(publish.mock.calls.map(([next]) => next.version)).toEqual(['1.0.0', '2.0.0', '2.0.0']);
  });

  // A body that never ends: reading it whole would hang; cancel says the reader stopped.
  const endless = cancel => new ReadableStream({ pull: controller => controller.enqueue(new Uint8Array(64 * 1024).fill(0xff)), cancel });
  it.each([
    ['offline', () => Promise.reject(Error('Offline'))],
    ['missing', async () => new Response(JPEG, { status: 404 })],
    ['not a JPEG', async () => new Response('<html>')],
    ['too large', async () => new Response(Buffer.concat([JPEG, Buffer.alloc(MAX_PICTURE_BYTES)]))],
    ['streamed past the limit without a length', async () => new Response(endless(cancelled))],
    ['too large by its header', async () => new Response(endless(cancelled), { headers: { 'content-length': String(MAX_PICTURE_BYTES + 1) } })],
    ['redirected off https', async () => Object.defineProperty(new Response(endless(cancelled)), 'url', { value: 'http://example.com/update.jpg' })],
    ['302 redirected to http before following', async () => new Response(endless(cancelled), { status: 302, headers: { location: 'http://example.com/update.jpg' } })],
  ])('offers the update without a picture when it is %s', async (reason, picture) => {
    cancelled.mockClear();
    const { autoUpdater, state, publish } = setup({ picture });
    autoUpdater.emit('update-downloaded', {}, 'Notes', '1.2.3');
    await vi.waitFor(() => expect(state()).toEqual({ status: 'ready', version: '1.2.3', headline: 'Notes', picture: null }));
    if (/limit|header|https/.test(reason)) await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
    expect(publish).toHaveBeenCalledOnce();
  });

  it('keeps only the first line of long notes, up to 120 characters', () => {
    const { autoUpdater, state } = setup();
    autoUpdater.emit('update-downloaded', {}, `  ${'a'.repeat(130)}\n\n• More`, '1.2.3');
    expect(state().headline).toBe('a'.repeat(120));
  });

  it('never puts an unexpected version in the picture address', async () => {
    const { autoUpdater, state, fetch } = setup();
    autoUpdater.emit('update-downloaded', {}, undefined, '../../evil');
    await vi.waitFor(() => expect(state()).toEqual({ status: 'ready', version: '', headline: '', picture: null }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['legacy', 'older'])('shows the notes only once after a %s upgrade', kind => {
    const first = setup();
    if (kind === 'legacy') writeFileSync(join(dir, 'window.json'), '{}');
    else writeFileSync(join(dir, 'last-version'), '0.1.9');
    first.workspaceReady(); first.workspaceReady();
    expect(first.showNotes).toHaveBeenCalledOnce();
    const next = setup();
    next.workspaceReady();
    expect(next.showNotes).not.toHaveBeenCalled();
  });

  it('keeps a new install quiet', () => {
    const fresh = setup();
    fresh.workspaceReady();
    expect(fresh.showNotes).not.toHaveBeenCalled();
    expect(readFileSync(join(dir, 'last-version'), 'utf8')).toBe(release.version);
  });

  it('uses the static feed, avoids overlapping checks and reports each result', () => {
    const { autoUpdater, check, state } = setup();
    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({ url: 'https://github.com/deeflect/chort/releases/latest/download/mac-arm64.json', serverType: 'json' });
    check(); check();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    expect(state()).toEqual({ status: 'checking' });
    autoUpdater.emit('update-not-available');
    expect(state()).toEqual({ status: 'current' });
    vi.advanceTimersByTime(10 * 60_000);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
    autoUpdater.emit('error', Error('Offline'));
    expect(state()).toEqual({ status: 'error' });
  });

  it('checks 10 seconds after launch and reports a check that throws', () => {
    const { autoUpdater, state } = setup();
    autoUpdater.checkForUpdates.mockImplementation(() => { throw Error('Bad feed'); });
    vi.advanceTimersByTime(9_999);
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledOnce();
    expect(state()).toEqual({ status: 'error' });
  });

  it('stops checking once stopped or downloaded', () => {
    const stopped = setup();
    expect(vi.getTimerCount()).toBe(2);
    stopped.stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(30 * 60_000);
    expect(stopped.autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    const ready = setup();
    ready.autoUpdater.emit('update-downloaded', {}, 'Notes', '');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('installs only a downloaded update, after a successful save', () => {
    const { autoUpdater, closeServer, install } = setup();
    install();
    expect(closeServer).not.toHaveBeenCalled();
    autoUpdater.emit('update-downloaded', {}, 'Notes', '1.2.3');
    install();
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    closeServer.mock.calls[0][0]();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it('installs once when Restart is clicked twice', () => {
    const { autoUpdater, closeServer, install } = setup();
    autoUpdater.emit('update-downloaded', {}, 'Notes', '1.2.3');
    install(); install();
    for (const [done] of closeServer.mock.calls) done();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();
  });

  it.each([['chort', false], ['chort Dev', true]])('disables updates for %s (packaged: %s)', (name, isPackaged) => {
    const { autoUpdater, check, state } = setup({ name, isPackaged });
    vi.advanceTimersByTime(10 * 60_000);
    check();
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(state()).toEqual({ status: 'unsupported' });
  });
});

describe('release update assets', () => {
  let dir;
  afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = undefined; });

  it('stages only this release’s picture, and only a small JPEG', () => {
    dir = mkdtempSync(join(tmpdir(), 'chort-update-assets-'));
    const output = join(dir, 'out'), picture = join(dir, 'art.jpg');
    mkdirSync(output);
    writeFileSync(join(output, 'update.jpg'), JPEG);
    expect(stageUpdatePicture(join(dir, 'missing.jpg'), output)).toBe(false);
    expect(existsSync(join(output, 'update.jpg'))).toBe(false); // last release's picture is not uploaded again
    writeFileSync(picture, JPEG);
    expect(stageUpdatePicture(picture, output)).toBe(true);
    expect(readFileSync(join(output, 'update.jpg'))).toEqual(JPEG);
    writeFileSync(picture, '<html>');
    expect(() => stageUpdatePicture(picture, output)).toThrow('not a JPEG');
    writeFileSync(picture, Buffer.concat([JPEG, Buffer.alloc(MAX_PICTURE_BYTES)]));
    expect(() => stageUpdatePicture(picture, output)).toThrow('over');
    expect(existsSync(join(output, 'update.jpg'))).toBe(false);
  });
});

describe('desktop bridge', () => {
  const channels = (file, pattern) => [...new Set([...readFileSync(file, 'utf8').matchAll(pattern)].map(match => match[1]))].sort();

  it('pairs every channel the preload uses with the main process', () => {
    expect(channels('electron/preload.cjs', /ipcRenderer\.(?:invoke|send)\('(chort:[\w-]+)'/g)).toEqual(channels('electron/main.mjs', /(?:handle|ipcMain\.on)\('(chort:[\w-]+)'/g));
    expect(channels('electron/preload.cjs', /ipcRenderer\.on\('(chort:[\w-]+)'/g)).toEqual(channels('electron/main.mjs', /\.send\('(chort:[\w-]+)'/g));
  });

  it('replays the last update state to a new listener and stops after unsubscribe', () => {
    const ipcRenderer = Object.assign(new EventEmitter(), { invoke: vi.fn(), send: vi.fn() });
    let bridge;
    const electron = { ipcRenderer, contextBridge: { exposeInMainWorld: (_name, api) => { bridge = api; } } };
    new Function('require', readFileSync('electron/preload.cjs', 'utf8'))(() => electron);
    const early = vi.fn();
    bridge.onUpdateState(early);
    expect(early).not.toHaveBeenCalled(); // nothing to replay yet
    ipcRenderer.emit('chort:update-state', {}, { status: 'checking' });
    expect(early).toHaveBeenCalledWith({ status: 'checking' });
    const late = vi.fn();
    const off = bridge.onUpdateState(late);
    expect(late).toHaveBeenCalledWith({ status: 'checking' });
    off();
    ipcRenderer.emit('chort:update-state', {}, { status: 'current' });
    expect(late).toHaveBeenCalledOnce();
    expect(early).toHaveBeenLastCalledWith({ status: 'current' });
    bridge.installUpdate();
    expect(ipcRenderer.invoke).toHaveBeenCalledWith('chort:install-update');
  });
});
