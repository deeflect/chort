// Sandboxed preload: the desktop pages (splash, stopped) and the app reach the main process only through these calls.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('chortDesktop', {
  capture: () => ipcRenderer.invoke('chort:capture'),
  restart: () => ipcRenderer.send('chort:restart'),
  crash: () => ipcRenderer.invoke('chort:crash'),
  report: input => ipcRenderer.invoke('chort:report', input),
  checkForUpdates: () => ipcRenderer.invoke('chort:check-for-updates'),
  serverInfo: () => ipcRenderer.invoke('chort:server-info'),
  menuState: state => ipcRenderer.send('chort:menu-state', state),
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
