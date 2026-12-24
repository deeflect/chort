// Sandboxed preload: the desktop pages (splash, stopped) and the app reach the main process only through these calls.
const { contextBridge, ipcRenderer } = require('electron');

let fullScreen = false;
const fullScreenListeners = new Set();
ipcRenderer.on('chort:fullscreen', (_event, value) => {
  fullScreen = !!value;
  for (const listener of fullScreenListeners) listener(fullScreen);
});

let updateState = null;
const updateListeners = new Set();
ipcRenderer.on('chort:update-state', (_event, value) => {
  updateState = value;
  for (const listener of updateListeners) listener(updateState);
});

contextBridge.exposeInMainWorld('chortDesktop', {
  capture: () => ipcRenderer.invoke('chort:capture'),
  restart: () => ipcRenderer.send('chort:restart'),
  crash: () => ipcRenderer.invoke('chort:crash'),
  report: input => ipcRenderer.invoke('chort:report', input),
  checkForUpdates: () => ipcRenderer.invoke('chort:check-for-updates'),
  installUpdate: () => ipcRenderer.invoke('chort:install-update'),
  onUpdateState: handler => {
    updateListeners.add(handler);
    if (updateState) handler(updateState);
    return () => updateListeners.delete(handler);
  },
  serverInfo: () => ipcRenderer.invoke('chort:server-info'),
  chooseFolder: () => ipcRenderer.invoke('chort:choose-folder'),
  menuState: state => ipcRenderer.send('chort:menu-state', state),
  onFullScreen: handler => {
    fullScreenListeners.add(handler);
    handler(fullScreen);
    return () => fullScreenListeners.delete(handler);
  },
  onMenuCommand: handler => {
    const receive = (_event, command, file) => handler(command, file);
    ipcRenderer.on('chort:menu-command', receive);
    return () => ipcRenderer.removeListener('chort:menu-command', receive);
  },
  onBeforeClose: handler => {
    const receive = async (_event, id) => { try { await handler(); } finally { ipcRenderer.send('chort:before-close-done', id); } };
    ipcRenderer.on('chort:before-close', receive);
    return () => ipcRenderer.removeListener('chort:before-close', receive);
  },
});
