import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setupUpdates } from '../electron/updates.mjs';

describe('macOS updates', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  function setup(response = 1, name = 'chort', isPackaged = true) {
    vi.useFakeTimers();
    vi.spyOn(process, 'platform', 'get').mockReturnValue('darwin');
    vi.spyOn(process, 'arch', 'get').mockReturnValue('arm64');
    const app = { isPackaged, getName: () => name, getVersion: () => '1.0.0' };
    const autoUpdater = Object.assign(new EventEmitter(), {
      setFeedURL: vi.fn(), checkForUpdates: vi.fn(), quitAndInstall: vi.fn(),
    });
    const dialog = { showMessageBox: vi.fn().mockResolvedValue({ response }) };
    const closeServer = vi.fn();
    const check = setupUpdates({ app, autoUpdater, dialog, closeServer });
    return { autoUpdater, dialog, closeServer, check };
  }

  it('uses the static feed and avoids overlapping checks', () => {
    const { autoUpdater, dialog, check } = setup();
    expect(autoUpdater.setFeedURL).toHaveBeenCalledWith({ url: 'https://github.com/deeflect/chort/releases/latest/download/mac-arm64.json', serverType: 'json' });
    check(); check();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit('update-not-available');
    expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: 'chort is up to date' }));
    vi.advanceTimersByTime(10 * 60_000);
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(2);
  });

  it('gives menu feedback when a background check is already running', () => {
    const { autoUpdater, dialog, check } = setup();
    vi.advanceTimersByTime(10_000);
    check();
    expect(autoUpdater.checkForUpdates).toHaveBeenCalledTimes(1);
    autoUpdater.emit('update-not-available');
    expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: 'chort is up to date' }));
  });

  it('waits for a successful save before installing, and allows Later', async () => {
    const { autoUpdater, closeServer } = setup(0);
    autoUpdater.emit('update-downloaded');
    await vi.waitFor(() => expect(closeServer).toHaveBeenCalledOnce());
    expect(autoUpdater.quitAndInstall).not.toHaveBeenCalled();
    closeServer.mock.calls[0][0]();
    expect(autoUpdater.quitAndInstall).toHaveBeenCalledOnce();

    const later = setup(1);
    later.autoUpdater.emit('update-downloaded');
    await vi.waitFor(() => expect(later.dialog.showMessageBox).toHaveBeenCalledOnce());
    expect(later.closeServer).not.toHaveBeenCalled();
  });

  it.each([['chort', false], ['chort Dev', true]])('disables updates for %s (packaged: %s)', (name, isPackaged) => {
    const { autoUpdater, dialog, check } = setup(0, name, isPackaged);
    vi.advanceTimersByTime(10 * 60_000);
    check(false);
    expect(autoUpdater.setFeedURL).not.toHaveBeenCalled();
    expect(autoUpdater.checkForUpdates).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    check(true);
    expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: 'Updates unavailable' }));
  });
});
