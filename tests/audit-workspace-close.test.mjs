import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeCore } from '../electron/close.mjs';

describe('desktop close waits for the core to save', () => {
  afterEach(() => { vi.useRealTimers(); });

  function setup(response = 0) {
    vi.useFakeTimers();
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    const dialog = { showMessageBox: vi.fn().mockResolvedValue({ response }) };
    const done = vi.fn();
    const closed = closeCore(child, { dialog, timeout: 5_000 }).then(result => { done(result); return result; });
    return { child, dialog, done, closed };
  }

  it('holds a save past five seconds without killing the core, then completes once on a clean exit', async () => {
    const { child, dialog, done, closed } = setup(0);
    expect(child.postMessage).toHaveBeenCalledWith('close');
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dialog.showMessageBox).toHaveBeenCalledWith(undefined, expect.objectContaining({ buttons: ['Keep Waiting', 'Quit Without Saving'] }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
    expect(child.kill).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    child.emit('exit', 0);
    child.emit('exit', 0);
    expect(await closed).toBe('closed');
    expect(done).toHaveBeenCalledOnce();
  });

  it('force-quits only when the person chooses to', async () => {
    const { child, closed } = setup(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(child.kill).toHaveBeenCalledOnce();
    expect(await closed).toBe('forced');
  });

  it('a failed save leaves the core running and does not continue the quit', async () => {
    const { child, dialog, closed } = setup(0);
    child.emit('message', { type: 'close-error', message: 'disk full' });
    expect(await closed).toBe('failed');
    expect(child.kill).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).toHaveBeenCalledWith(undefined, expect.objectContaining({ title: 'Could not save', detail: 'disk full' }));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(dialog.showMessageBox).toHaveBeenCalledOnce();
    // A later close retries against the same running core.
    const retry = closeCore(child, { dialog, timeout: 5_000 });
    child.emit('exit', 0);
    expect(await retry).toBe('closed');
  });

  it('a core that exits with an error does not count as saved', async () => {
    const { child, closed } = setup(0);
    child.emit('exit', 1);
    expect(await closed).toBe('crashed');
  });

  it('waits for beforeClose to commit editor drafts before asking the core to close', async () => {
    const child = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    const dialog = { showMessageBox: vi.fn().mockResolvedValue({ response: 0 }) };
    let finishFlush;
    const beforeClose = vi.fn(() => new Promise(resolve => { finishFlush = resolve; }));
    const closed = closeCore(child, { dialog, beforeClose, timeout: 5_000 });
    await Promise.resolve();
    expect(beforeClose).toHaveBeenCalledOnce();
    expect(child.postMessage).not.toHaveBeenCalled();
    finishFlush();
    await vi.waitFor(() => expect(child.postMessage).toHaveBeenCalledWith('close'));
    child.emit('exit', 0);
    expect(await closed).toBe('closed');

    // A failing beforeClose still proceeds to close the core.
    const child2 = Object.assign(new EventEmitter(), { postMessage: vi.fn(), kill: vi.fn() });
    const closed2 = closeCore(child2, { dialog, beforeClose: async () => { throw Error('window gone'); }, timeout: 5_000 });
    await vi.waitFor(() => expect(child2.postMessage).toHaveBeenCalledWith('close'));
    child2.emit('exit', 0);
    expect(await closed2).toBe('closed');
  });
});
