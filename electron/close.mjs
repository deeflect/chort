// Asks the core to save and exit. Resolves 'closed' after a clean exit, 'forced' only when the person chose to quit without saving,
// 'failed' when the save failed and the core stays open, or 'crashed' when it exited with an error.
export function closeCore(child, options) {
  if (options.beforeClose) return Promise.resolve().then(options.beforeClose).catch(() => {}).then(() => closeCore(child, { ...options, beforeClose: undefined }));
  const { dialog, show = () => undefined, timeout = 5_000 } = options;
  return new Promise(resolve => {
    let settled = false;
    let timer;
    const settle = result => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.off('message', failed);
      child.off('exit', exited);
      resolve(result);
    };
    const exited = code => settle(code === 0 ? 'closed' : 'crashed');
    const failed = message => {
      if (settled || message?.type !== 'close-error') return;
      settle('failed');
      void dialog.showMessageBox(show(), { type: 'error', title: 'Could not save', message: 'chort stayed open so your changes remain available.', detail: message.message });
    };
    const wait = () => {
      timer = setTimeout(async () => {
        if (settled) return;
        const { response } = await dialog.showMessageBox(show(), {
          type: 'warning', title: 'chort is still saving', message: 'Your latest changes have not finished saving.',
          detail: 'Keep waiting for the save to finish, or quit now and lose the changes that are not saved yet.',
          buttons: ['Keep Waiting', 'Quit Without Saving'], defaultId: 0, cancelId: 0,
        });
        if (settled) return;
        if (response === 1) { try { child.kill(); } catch {} settle('forced'); }
        else wait();
      }, timeout);
    };
    child.on('message', failed);
    child.once('exit', exited);
    wait();
    try { child.postMessage('close'); }
    catch { settle('closed'); } // the core is already gone, so there is nothing left to save
  });
}
