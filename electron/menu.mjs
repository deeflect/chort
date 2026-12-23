const separator = { type: 'separator' };

// The last column marks shortcuts already handled by the web app. Each pair identifies a
// physical key, so Shift+1 (or ⇧R in text) reaches Chromium even on non-US keyboards.
const fileItems = [
  ['newFile', 'New File', 'CmdOrCtrl+N'],
  ['openFile', 'Find File…', 'CmdOrCtrl+O'],
  ['workspace', 'Show Workspace'],
  ['closeTab', 'Close Tab', 'CmdOrCtrl+W', 'KeyW'],
  ['importUrl', 'Import from URL…'],
  ['exportSelection', 'Export Selection…', 'CmdOrCtrl+Shift+E', 'KeyE'],
];
const editItems = [
  ['undo', 'Undo', 'CmdOrCtrl+Z', 'KeyZ'],
  ['redo', 'Redo', 'CmdOrCtrl+Shift+Z', 'KeyZ'],
  ['selectAll', 'Select All', 'CmdOrCtrl+A', 'KeyA'],
];
const viewItems = [
  ['fit', 'Zoom to Fit', 'Shift+1', 'Digit1'],
  ['fitSelection', 'Zoom to Selection', 'Shift+2', 'Digit2'],
  ['actualSize', 'Actual Size', 'CmdOrCtrl+0', 'Digit0'],
  ['zoomIn', 'Zoom In', 'CmdOrCtrl+=', 'Equal'],
  ['zoomOut', 'Zoom Out', 'CmdOrCtrl+-', 'Minus'],
];
const checks = [
  ['rulers', 'Rulers', 'Shift+R', 'KeyR'],
  ['guides', 'Guides'],
  ['layoutGrids', 'Layout Grids', 'Shift+G', 'KeyG'],
  ['comments', 'Comments', 'Shift+C', 'KeyC'],
  ['hideUi', 'Hide UI', 'CmdOrCtrl+\\', 'Backslash'],
  ['pixelGrid', 'Pixel Grid'],
  ['snap', 'Snap to Pixel'],
];
const layerItems = [
  ['rename', 'Rename', 'F2', 'F2'],
  ['duplicate', 'Duplicate', 'CmdOrCtrl+D', 'KeyD'],
  ['group', 'Group', 'CmdOrCtrl+G', 'KeyG'],
  ['ungroup', 'Ungroup', 'CmdOrCtrl+Shift+G', 'KeyG'],
  ['flex', 'Wrap in Flex', 'Shift+A', 'KeyA'],
];
const stackingItems = [
  ['front', 'Bring to Front', ']', 'BracketRight'],
  ['back', 'Send to Back', '[', 'BracketLeft'],
  ['forward', 'Move Forward', 'CmdOrCtrl+]', 'BracketRight'],
  ['backward', 'Move Backward', 'CmdOrCtrl+[', 'BracketLeft'],
];
const tabItems = [
  ['nextTab', 'Next Tab', 'Control+Tab'],
  ['previousTab', 'Previous Tab', 'Control+Shift+Tab'],
];
const helpItems = [
  ['shortcuts', 'Keyboard Shortcuts'],
  ['connectAgent', 'Connect an Agent…'],
  ['report', 'Report a Bug…'],
  ['githubIssues', 'GitHub Issues'],
  ['starGithub', 'Star chort on GitHub'],
];
const settings = ['settings', 'Settings…', 'CmdOrCtrl+,', 'Comma'];
const canvasCommands = new Set([...fileItems.slice(4), ...editItems, ...viewItems, ...checks, ...layerItems, ...stackingItems].map(([id]) => id));
const checkedCommands = new Set(checks.map(([id]) => id));
const editShortcuts = new Set(editItems.map(([, , accelerator, code]) => `${code}:${accelerator.includes('CmdOrCtrl') ? 'C' : ''}${accelerator.includes('Shift+') ? 'S' : ''}`));
const rendererShortcuts = new Set([settings, ...fileItems, ...editItems, ...viewItems, ...checks, ...layerItems, ...stackingItems, ...helpItems]
  .filter(([, , , code]) => code)
  .map(([, , accelerator, code]) => `${code}:${accelerator.includes('CmdOrCtrl') ? 'C' : ''}${accelerator.includes('Shift+') ? 'S' : ''}`));
rendererShortcuts.add('Equal:CS'); // ⌘+ uses the shifted equals key on US keyboards.

export function rendererOwnsShortcut(input, mac = process.platform === 'darwin', text = false) {
  if (input.isComposing || !input.meta && !input.control) return true;
  if (input.alt || (mac ? input.control : input.meta)) return false;
  const key = `${input.code}:C${input.shift ? 'S' : ''}`;
  // On macOS, native text fields rely on the Edit menu for ⌘A / ⌘Z / ⇧⌘Z.
  if (mac && text && editShortcuts.has(key)) return false;
  return rendererShortcuts.has(key);
}

const BOARD_FRAME = /^http:\/\/127\.0\.0\.1:\d+\/__(?:board|element|component)\/[\w-]+(?:\?.*)?$/;

function isLoopbackHttp(target) {
  try {
    const parsed = new URL(target);
    return parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1' && /^\d+$/.test(parsed.port) && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function isCodeFrame(target) {
  try { return new URL(target).pathname === '/code-frame'; } catch { return false; }
}

export function allowExternalOpen(target, referrerUrl, isAppPage, mainUrl = '') {
  if (isAppPage(target)) return false;
  if (referrerUrl) return isAppPage(referrerUrl) && !isCodeFrame(referrerUrl);
  // Local file:// desktop pages (e.g. crash screen) send no referrer and host no untrusted code iframes.
  return !!mainUrl && mainUrl.startsWith('file:') && isAppPage(mainUrl);
}

export function allowFrameNavigate(target, { isWrapper = false, parentUrl = '', inCodeFrame = false }, isAppPage) {
  const isBoard = inCodeFrame || (isAppPage(parentUrl) && isCodeFrame(parentUrl));
  if (!isWrapper && !isBoard) return true;
  if (target === 'about:blank') return true;
  if (isWrapper) return isAppPage(target) || (isLoopbackHttp(target) && BOARD_FRAME.test(target));
  // Code boards and nested iframes inside /code-frame follow Astro project routes and HMR reloads on their loopback server, never the app origin or external hosts.
  return isLoopbackHttp(target) && !isAppPage(target);
}

// Only bounded display data crosses IPC. Recent IDs are echoed to the renderer, never opened as disk paths.
export function readMenuState(value) {
  const name = item => typeof item === 'string' && item.length > 0 && item.length <= 500;
  if (value?.mode === 'stopped') return { mode: 'stopped' };
  if (value?.mode === 'workspace' && (value.active === null || name(value.active)) && Number.isSafeInteger(value.tabs) && value.tabs >= 0 && typeof value.text === 'boolean' && typeof value.modal === 'boolean' && Array.isArray(value.recent)) {
    const recent = value.recent.slice(0, 10).filter(item => name(item?.file) && name(item.name) && (item.parent === null || name(item.parent)))
      .map(({ file, name, parent }) => ({ file, name, parent }));
    return { mode: 'workspace', active: value.active, tabs: value.tabs, text: value.text, modal: value.modal, recent };
  }
  if (value?.mode === 'canvas' && name(value.file) && Array.isArray(value.available) && Array.isArray(value.checked)) {
    const available = value.available.slice(0, canvasCommands.size).filter(id => canvasCommands.has(id));
    const checked = value.checked.slice(0, checkedCommands.size).filter(id => checkedCommands.has(id));
    return { mode: 'canvas', file: value.file, available, checked };
  }
  return null;
}

export function menuTemplate({ name, mac, online, hasWindow, workspace, canvas, recent, send, webEdit, checkForUpdates, showNotes }) {
  const available = new Set(!workspace?.modal && workspace?.active === canvas?.file ? canvas?.available : undefined);
  if (workspace?.text) for (const [id] of [...fileItems.slice(4), ...layerItems, ...stackingItems]) available.delete(id);
  const checked = new Set(workspace?.active === canvas?.file ? canvas?.checked : undefined);
  const item = ([id, label, accelerator, code], options = {}) => ({
    id, label, accelerator, ...(code && !mac && { registerAccelerator: false }),
    enabled: available.has(id), click: () => send(id), ...options,
  });
  const edit = ([id, label, accelerator, code]) => item([id, label, accelerator, code], {
    enabled: !!workspace?.text || (id === 'selectAll' && hasWindow && !available.has(id)) || available.has(id),
    click: () => { if (workspace?.text || !available.has(id)) webEdit(id); else send(id); },
  });
  const navigation = !workspace?.modal;
  const openRecent = {
    label: 'Open Recent', enabled: navigation && online && recent.length > 0,
    submenu: recent.map(({ file, name, parent }) => ({
      label: recent.some(other => other.file !== file && other.name === name) ? `${name} — ${parent ?? 'Workspace'}` : name,
      click: () => send('recent', file),
    })),
  };
  const layerStack = stackingItems.map(row => item(row));
  const canCycle = navigation && !!workspace && workspace.tabs > Number(!!workspace.active);
  return [
    { label: name, submenu: [
      item(['about', `About ${name}`], { enabled: true }), separator, item(settings, { enabled: online }),
      { label: 'What’s New', click: showNotes },
      { label: 'Check for Updates…', click: checkForUpdates }, separator,
      { role: 'hide' }, { role: 'hideOthers' }, separator, { role: 'quit' },
    ] },
    { label: 'File', submenu: [
      ...fileItems.slice(0, 2).map(row => item(row, { enabled: navigation && online })),
      openRecent, item(fileItems[2], { enabled: navigation }), separator,
      item(fileItems[3], { enabled: navigation && !!workspace?.active }), separator,
      ...fileItems.slice(4).map(row => item(row)),
    ] },
    { label: 'Edit', submenu: [
      ...editItems.slice(0, 2).map(edit), separator,
      { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, edit(editItems[2]),
    ] },
    { label: 'View', submenu: [
      ...viewItems.slice(0, 3).map(row => item(row)), separator, ...viewItems.slice(3).map(row => item(row)), separator,
      ...checks.map(row => item(row, { type: 'checkbox', checked: checked.has(row[0]) })), separator,
      { role: 'togglefullscreen' },
      { label: 'Developer', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }] },
    ] },
    { label: 'Layer', submenu: [...layerItems.map(row => item(row)), separator,
      { label: 'Stacking Order', enabled: layerStack.some(row => row.enabled), submenu: layerStack },
    ] },
    { role: 'window', submenu: [
      { role: 'minimize' }, { role: 'zoom' }, { role: 'front' }, { role: 'close', label: 'Close Window', accelerator: 'CmdOrCtrl+Shift+W' },
      separator, ...tabItems.map(row => item(row, { enabled: canCycle })),
    ] },
    { role: 'help', submenu: helpItems.map(row => item(row, { enabled: ['report', 'githubIssues', 'starGithub'].includes(row[0]) || online })) },
  ];
}
