import { expect, it, vi } from 'vitest';
import { allowExternalOpen, menuTemplate, readMenuState, rendererOwnsShortcut } from '../electron/menu.mjs';

const selected = { mode: 'canvas', file: 'alpha.chort', available: ['fitSelection', 'duplicate', 'undo', 'rulers'], checked: ['rulers'] };
const workspace = { mode: 'workspace', active: 'alpha.chort', tabs: 2, text: false, modal: false, recent: [] };
const recent = [{ file: 'alpha.chort', name: 'Alpha', parent: null }];
const menus = (options = {}) => menuTemplate({ name: 'chort', mac: true, online: true, hasWindow: true, workspace, canvas: selected,
  recent, send: vi.fn(), webEdit: vi.fn(), checkForUpdates: vi.fn(), ...options });
const find = (menu, id) => menu.find(item => (item.id ?? item.label) === id) ?? menu.flatMap(item => item.submenu ?? []).find(item => (item.id ?? item.label) === id);

it('opens workspace actions and cached recent files with the window closed', () => {
  const send = vi.fn();
  const menu = menus({ send, hasWindow: false, workspace: null, canvas: null });
  expect(find(menu, 'newFile').enabled).toBe(true);
  expect(find(menu, 'openFile').enabled).toBe(true);
  expect(find(menu, 'workspace').enabled).toBe(true);
  expect(find(menu, 'closeTab').enabled).toBe(false);
  expect(find(menu, 'fitSelection').enabled).toBe(false);
  find(menu, 'Open Recent').submenu[0].click();
  expect(send).toHaveBeenCalledWith('recent', 'alpha.chort');
  const about = find(menu, 'about');
  expect(about.label).toBe('About chort');
  expect(about.enabled).toBe(true);
  about.click();
  expect(send).toHaveBeenLastCalledWith('about');
});

it('uses the current document selection and checks, with modal and text focus guards', () => {
  const send = vi.fn(), webEdit = vi.fn();
  const active = menus({ send, webEdit });
  expect(find(active, 'fitSelection').enabled).toBe(true);
  expect(find(active, 'rulers')).toMatchObject({ type: 'checkbox', checked: true, enabled: true });
  expect(find(active, 'guides')).toMatchObject({ type: 'checkbox', checked: false, enabled: false });
  find(active, 'undo').click();
  expect(send).toHaveBeenCalledExactlyOnceWith('undo');
  expect(webEdit).not.toHaveBeenCalled();
  expect(find(menus({ workspace: { ...workspace, active: 'bravo.chort' } }), 'fitSelection').enabled).toBe(false);
  const modal = menus({ workspace: { ...workspace, text: true, modal: true }, send, webEdit });
  for (const item of ['duplicate', 'closeTab', 'Open Recent', 'openFile', 'nextTab']) expect(find(modal, item).enabled).toBe(false);
  find(modal, 'undo').click();
  expect(webEdit).toHaveBeenCalledExactlyOnceWith('undo');
});

it('preserves typing, IME and web editor keys while giving desktop-only commands to Electron', () => {
  const key = (code, modifiers, text = false) => rendererOwnsShortcut({ code, ...modifiers }, true, text);
  expect(key('KeyR', { shift: true })).toBe(true);
  expect(key('BracketLeft', {})).toBe(true);
  expect(key('KeyZ', { meta: true })).toBe(true);
  expect(key('KeyA', { meta: true })).toBe(true);
  expect(key('KeyA', { meta: true }, true)).toBe(false);
  expect(key('KeyZ', { meta: true }, true)).toBe(false);
  expect(key('KeyZ', { meta: true, shift: true }, true)).toBe(false);
  expect(key('KeyW', { meta: true }, true)).toBe(true);
  expect(key('KeyW', { meta: true })).toBe(true);
  expect(key('Equal', { meta: true, shift: true })).toBe(true);
  expect(key('KeyO', { meta: true, isComposing: true })).toBe(true);
  expect(key('KeyO', { meta: true })).toBe(false);
  expect(key('Tab', { control: true })).toBe(false);
  expect(key('KeyW', { meta: true, shift: true })).toBe(false);
});

it('bounds and allowlists incoming state', () => {
  expect(readMenuState({ ...workspace, recent: [...recent, { file: 'bad', name: [] }] })).toEqual({ ...workspace, recent });
  expect(readMenuState({ ...selected, available: ['duplicate', 'quit'], checked: ['rulers', 'duplicate'] })).toEqual({ ...selected, available: ['duplicate'] });
  expect(readMenuState({ ...workspace, tabs: -1 })).toBeNull();
});

it('allows external window.open only from non-code-frame app pages with a non-empty referrer', () => {
  const desktopUrl = 'file:///Applications/chort.app/Contents/Resources/dist/desktop.html';
  const appOrigin = 'http://127.0.0.1:4117';
  const isAppPage = target => { try { return target.split('#')[0] === desktopUrl || new URL(target).origin === appOrigin; } catch { return false; } };

  expect(allowExternalOpen('https://chort.design', 'http://127.0.0.1:4117/', isAppPage)).toBe(true);
  expect(allowExternalOpen('https://chort.design', 'http://127.0.0.1:54123/__board/home', isAppPage)).toBe(false);
  expect(allowExternalOpen('https://chort.design', '', isAppPage)).toBe(false);
  expect(allowExternalOpen('https://chort.design', undefined, isAppPage, 'http://127.0.0.1:4117/')).toBe(false);
  expect(allowExternalOpen('https://github.com/deeflect/chort/issues/new', '', isAppPage, `${desktopUrl}#stopped`)).toBe(true);
  expect(allowExternalOpen('https://chort.design', 'http://127.0.0.1:4117/code-frame?file=App.chort-code', isAppPage)).toBe(false);
  expect(allowExternalOpen('http://127.0.0.1:4117/api/assets/one.png', 'http://127.0.0.1:4117/', isAppPage)).toBe(false);
});
