const feed = 'https://github.com/deeflect/chort/releases/latest/download/mac-arm64.json';

export function setupUpdates({ app, autoUpdater, dialog, closeServer }) {
  const supported = app.isPackaged && app.getName() !== 'chort Dev' && process.platform === 'darwin' && process.arch === 'arm64';
  let checking = false;
  let downloaded = false;
  let manual = false;
  let prompting = false;

  const message = (title, detail) => void dialog.showMessageBox({ type: 'info', title, message: title, detail, buttons: ['OK'] });
  const offerRestart = async () => {
    if (prompting) return;
    prompting = true;
    try {
      const { response } = await dialog.showMessageBox({
        type: 'info', title: 'Update ready', message: 'A new version of chort is ready.',
        detail: 'Restart now to install it, or install it the next time you open chort.',
        buttons: ['Restart', 'Later'], defaultId: 0, cancelId: 1,
      });
      if (response === 0) closeServer(() => autoUpdater.quitAndInstall());
    } finally { prompting = false; }
  };

  if (supported) {
    autoUpdater.on('update-not-available', () => {
      checking = false;
      if (manual) message('chort is up to date', `Version ${app.getVersion()} is the latest available.`);
      manual = false;
    });
    autoUpdater.on('update-downloaded', () => {
      checking = false;
      downloaded = true;
      manual = false;
      void offerRestart();
    });
    autoUpdater.on('error', error => {
      checking = false;
      console.error('chort update failed:', error);
      if (manual) message('Could not check for updates', error.message);
      manual = false;
    });
    autoUpdater.setFeedURL({ url: feed, serverType: 'json' });
  }

  const check = (asked = true) => {
    if (!supported) { if (asked) message('Updates unavailable', 'Automatic updates require the installed Apple silicon app.'); return; }
    if (downloaded) { if (asked) void offerRestart(); return; }
    if (checking) { if (asked) manual = true; return; }
    manual = asked;
    checking = true;
    try { autoUpdater.checkForUpdates(); }
    catch (error) { autoUpdater.emit('error', error); }
  };
  if (supported) {
    setTimeout(() => check(false), 10_000);
    setInterval(() => check(false), 10 * 60_000);
  }
  return check;
}
