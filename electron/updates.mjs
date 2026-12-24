import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const release = JSON.parse(readFileSync(new URL('../src/shared/release.json', import.meta.url), 'utf8'));
// Feed notes. The update card shows the first line; chort 0.2.2 and older show all of it in an alert.
export const releaseNotes = [release.headline, ...release.items.map(text => '• ' + text)].join('\n\n');
const feed = 'https://github.com/deeflect/chort/releases/latest/download/mac-arm64.json';
export const MAX_PICTURE_BYTES = 1024 * 1024;

// The body, or null once it passes MAX_PICTURE_BYTES: content-length can be missing or wrong.
async function readCapped(response) {
  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    return bytes.length <= MAX_PICTURE_BYTES ? bytes : null;
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.byteLength;
    if (size > MAX_PICTURE_BYTES) { reader.cancel().catch(() => {}); return null; }
    chunks.push(value);
  }
}

// The release's picture as a data URL, or null: the card works without one.
async function loadPicture(version) {
  if (!version) return null;
  try {
    const signal = AbortSignal.timeout(5_000);
    let url = `https://github.com/deeflect/chort/releases/download/v${version}/update.jpg`, response;
    for (let hops = 0; ; hops++) {
      response = await fetch(url, { signal, redirect: 'manual' });
      if (response.status >= 300 && response.status < 400) {
        response.body?.cancel().catch(() => {});
        const next = response.headers.get('location');
        if (!next || hops >= 5) return null;
        const target = new URL(next, url);
        if (target.protocol !== 'https:') return null;
        url = target.href;
        continue;
      }
      break;
    }
    if (!response.ok || (response.url && !response.url.startsWith('https://')) || Number(response.headers.get('content-length')) > MAX_PICTURE_BYTES) {
      response.body?.cancel().catch(() => {});
      return null;
    }
    const bytes = await readCapped(response);
    const jpeg = bytes && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
    return jpeg ? `data:image/jpeg;base64,${bytes.toString('base64')}` : null;
  } catch { return null; }
}

// publish(state) reaches the window, which draws the card and the Settings row (UpdateState in src/web/desktop.d.ts).
export function setupUpdates({ app, autoUpdater, publish, showNotes, closeServer }) {
  const supported = app.isPackaged && app.getName() !== 'chort Dev' && process.platform === 'darwin' && process.arch === 'arm64';
  let state = { status: supported ? 'idle' : 'unsupported' };
  let downloaded = false;
  let started = false;
  let installing = false;
  let readySeq = 0;
  let initial, poll;
  const set = next => { state = next; publish(state); };
  const stop = () => { clearTimeout(initial); clearInterval(poll); };

  const workspaceReady = () => {
    if (!supported || started) return;
    started = true;
    const dir = app.getPath('userData'), marker = join(dir, 'last-version');
    const current = app.getVersion();
    try {
      const previous = existsSync(marker) ? readFileSync(marker, 'utf8').trim() : null;
      // Versions before 0.1.22 saved window bounds but no version marker.
      if (previous === current) return;
      const upgraded = previous ? current.localeCompare(previous, 'en', { numeric: true }) > 0 : existsSync(join(dir, 'window.json'));
      writeFileSync(`${marker}.tmp`, current);
      renameSync(`${marker}.tmp`, marker);
      if (upgraded) showNotes();
    } catch (error) { console.warn('Could not record chort version:', error.message); }
  };

  if (supported) {
    autoUpdater.on('update-not-available', () => set({ status: 'current' }));
    autoUpdater.on('update-downloaded', async (_event, notes, name) => {
      downloaded = true;
      stop();
      const seq = ++readySeq;
      const version = typeof name === 'string' && /^\d+\.\d+\.\d+$/.test(name) ? name : '';
      const headline = typeof notes === 'string' ? notes.trim().split('\n')[0].slice(0, 120) : '';
      // Ready at once; the picture follows if it arrives before a newer download.
      set({ status: 'ready', version, headline, picture: null });
      const picture = await loadPicture(version);
      if (picture && seq === readySeq) set({ status: 'ready', version, headline, picture });
    });
    autoUpdater.on('error', error => {
      console.error('chort update failed:', error);
      if (!downloaded) set({ status: 'error' });
    });
    autoUpdater.setFeedURL({ url: feed, serverType: 'json' });
  }

  const check = () => {
    if (!supported || downloaded || state.status === 'checking') return;
    set({ status: 'checking' });
    try { autoUpdater.checkForUpdates(); }
    catch (error) { autoUpdater.emit('error', error); }
  };
  // closeServer calls back only after a clean save, so a failed save can be retried; a second click cannot install twice.
  const install = () => {
    if (!downloaded) return;
    stop();
    closeServer(() => { if (installing) return; installing = true; autoUpdater.quitAndInstall(); });
  };
  if (supported) {
    initial = setTimeout(check, 10_000);
    poll = setInterval(check, 10 * 60_000);
  }
  return { check, install, stop, state: () => state, workspaceReady };
}
