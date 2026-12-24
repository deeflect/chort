import { useEffect, useMemo } from 'react';
import { projectTabs, visibleFiles } from './logic.ts';
import { client, closeTab, getUi, openTab, setUi, useClient, useUi } from './store.ts';
import { createFile } from './NewFile.tsx';
import { openSettings } from './ui/Settings.tsx';
import { openWhatsNew } from './ui/updates/UpdatesHost.tsx';
import { openReport } from './ui/report/ReportHost.tsx';
import { getTextEdit } from './editor/state.ts';

const NAVIGATION = new Set(['newFile', 'openFile', 'recent', 'workspace', 'closeTab', 'nextTab', 'previousTab']);
export const desktopNavigationBlocked = () => !!document.querySelector('[aria-modal="true"], .menu');

function focusedElement() {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  return field;
}

const EDITABLE = 'input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="submit"]), textarea, [contenteditable]:not([contenteditable="false"])';

export function commitActiveEdit() {
  if (!getUi().active) return;
  // Inspector fields commit on blur. Only blur editable inputs so tab/button focus is preserved.
  const field = focusedElement();
  if (field instanceof HTMLElement && field.closest(EDITABLE)) field.blur();
  getTextEdit()?.finish();
}

function menuFocus() {
  const field = focusedElement();
  return {
    text: !!field?.closest(EDITABLE),
    modal: !!field?.closest('[aria-modal="true"], [role="menu"]'),
  };
}

export function DesktopMenus({ search }: { search: () => void }) {
  const desktop = window.chortDesktop!;
  const { active, tabs } = useUi();
  const { connected, files } = useClient();
  const count = projectTabs(tabs, active, files).length;
  const recent = useMemo(() => visibleFiles(files, 'recents', '').slice(0, 10).map(({ file, name, parent }) => ({ file, name, parent })), [files]);

  useEffect(() => desktop.onMenuCommand((command, file) => {
    if (NAVIGATION.has(command) && desktopNavigationBlocked()) return;
    const current = getUi();
    switch (command) {
      case 'newFile': void createFile(commitActiveEdit); break;
      case 'openFile': commitActiveEdit(); setUi({ active: null, view: 'all' }); search(); break;
      case 'recent':
        commitActiveEdit();
        if (file && client.files.some(item => item.file === file && !item.archived)) openTab(file);
        else { setUi({ active: null }); client.setError(Error('This file is no longer in the workspace')); }
        break;
      case 'workspace': commitActiveEdit(); setUi({ active: null }); break;
      case 'closeTab': if (current.active) { commitActiveEdit(); closeTab(current.active); } break;
      case 'nextTab': case 'previousTab': {
        const { active } = current, tabs = projectTabs(current.tabs, active, client.files).map(tab => tab.file), index = active ? tabs.indexOf(active) : -1;
        const next = command === 'nextTab' ? (index + 1) % tabs.length : index < 0 ? tabs.length - 1 : (index - 1 + tabs.length) % tabs.length;
        if (tabs[next] && tabs[next] !== active) { commitActiveEdit(); setUi({ active: tabs[next] }); }
        break;
      }
      case 'about': openSettings('about'); break;
      case 'settings': openSettings(); break;
      case 'shortcuts': openSettings('shortcuts'); break;
      case 'connectAgent': openSettings('agents'); break;
      case 'report': void openReport(); break;
      case 'whatsNew': openWhatsNew(); break;
    }
  }), [desktop, search]);

  // On desktop Cmd+Q or Update Restart, commit active text/inspector edits before the core shuts down.
  useEffect(() => desktop.onBeforeClose?.(async () => {
    commitActiveEdit();
    await client.socket.flush();
  }), [desktop]);

  useEffect(() => {
    if (!connected) return;
    let state = menuFocus();
    const send = () => desktop.menuState({ mode: 'workspace', active, tabs: count, ...state, recent });
    const focus = () => {
      const next = menuFocus();
      if (next.text !== state.text || next.modal !== state.modal) { state = next; send(); }
    };
    const blur = () => queueMicrotask(focus);
    send();
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', blur);
    return () => {
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', blur);
    };
  }, [desktop, connected, active, count, recent]);
  return null;
}
