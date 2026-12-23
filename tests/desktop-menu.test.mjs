import { expect, it, vi } from 'vitest';
import { allowExternalOpen, allowFrameNavigate, menuTemplate, readMenuState, rendererOwnsShortcut } from '../electron/menu.mjs';

const selected = { mode: 'canvas', file: 'alpha.chort', available: ['fitSelection', 'duplicate', 'undo', 'rulers'], checked: ['rulers'] };
const workspace = { mode: 'workspace', active: 'alpha.chort', tabs: 2, text: false, modal: false, recent: [] };
const recent = [{ file: 'alpha.chort', name: 'Alpha', parent: null }];
const menus = (options = {}) => menuTemplate({ name: 'chort', mac: true, online: true, hasWindow: true, workspace, canvas: selected,
  recent, send: vi.fn(), webEdit: vi.fn(), checkForUpdates: vi.fn(), ...options });
const find = (menu, id) => menu.find(item => (item.id ?? item.label) === id) ?? menu.flatMap(item => item.submenu ?? []).find(item => (item.id ?? item.label) === id);

it('can reopen release notes from the app menu without a workspace', () => {
  const showNotes = vi.fn();
  find(menus({ workspace: null, showNotes }), 'What’s New').click();
  expect(showNotes).toHaveBeenCalledOnce();
});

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

it('allows Astro project routes and reloads inside /code-frame while keeping wrapper and board frames contained', () => {
  const desktopUrl = 'file:///Applications/chort.app/Contents/Resources/dist/desktop.html';
  const appOrigin = 'http://127.0.0.1:4117';
  const isAppPage = target => { try { return target.split('#')[0] === desktopUrl || new URL(target).origin === appOrigin; } catch { return false; } };
  const wrapper = { isWrapper: true, parentUrl: `${appOrigin}/` };
  const board = { isWrapper: false, parentUrl: `${appOrigin}/code-frame?file=Site.chort-code&url=http%3A%2F%2F127.0.0.1%3A54123%2F__board%2Fhome` };

  // Wrapper frames stay strictly limited to about:blank, app pages, and runner board endpoints.
  expect(allowFrameNavigate('about:blank', wrapper, isAppPage)).toBe(true);
  expect(allowFrameNavigate(`${appOrigin}/code-frame?file=Site.chort-code`, wrapper, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/__board/home?mountId=m1', wrapper, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/dashboard', wrapper, isAppPage)).toBe(false);
  expect(allowFrameNavigate('https://evil.com/', wrapper, isAppPage)).toBe(false);

  // Board frames inside /code-frame allow initial load, Astro 307 route redirects, and HMR reloads on loopback.
  expect(allowFrameNavigate('about:blank', board, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/__board/home?parent=http%3A%2F%2F127.0.0.1%3A4117&mountId=m1', board, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/?parent=http%3A%2F%2F127.0.0.1%3A4117&mountId=m1', board, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/jobs/42?tab=proof#top', board, isAppPage)).toBe(true);

  // Board frames block external hosts, non-http schemes, localhost/userinfo bypasses, and the main app origin.
  for (const blocked of [
    `${appOrigin}/`,
    `${appOrigin}/code-frame?file=Site.chort-code`,
    `${appOrigin}/api/assets/one.png`,
    desktopUrl,
    'https://evil.com/',
    'http://evil.com:54123/',
    'https://127.0.0.1:54123/',
    'http://localhost:54123/',
    'http://127.0.0.1/',
    'http://127.0.0.1:54123@evil.com/',
    'http://user:pass@127.0.0.1:54123/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'data:text/html,<h1>x</h1>',
  ]) expect(allowFrameNavigate(blocked, board, isAppPage)).toBe(false);

  // Level 3+ nested iframes inside a board (inCodeFrame: true) enforce the same loopback-only boundary.
  const nested = { isWrapper: false, parentUrl: 'http://127.0.0.1:54123/jobs/42', inCodeFrame: true };
  expect(allowFrameNavigate('about:blank', nested, isAppPage)).toBe(true);
  expect(allowFrameNavigate('http://127.0.0.1:54123/embed/widget', nested, isAppPage)).toBe(true);
  for (const blocked of [`${appOrigin}/`, `${appOrigin}/code-frame?file=Site.chort-code`, 'https://evil.com/', 'file:///etc/passwd']) {
    expect(allowFrameNavigate(blocked, nested, isAppPage)).toBe(false);
  }
});
