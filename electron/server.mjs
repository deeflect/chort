// Utility process: runs the bundled core and reports its URLs to the Electron main process.
import { start } from '../dist-core/core.mjs';

try {
  const app = await start({ workspace: process.env.CHORT_WORKSPACE ?? process.env.AIUI_WORKSPACE, root: process.env.CHORT_ROOT ?? process.env.AIUI_ROOT, production: true });
  console.log(`chort workspace ${app.workspace} on ${app.url}`);
  process.parentPort.on('message', ({ data }) => {
    if (data === 'close') void app.close().then(() => process.exit(0), error => { console.error(error); process.parentPort.postMessage({ type: 'close-error', message: error?.message ?? String(error) }); });
  });
  process.parentPort.postMessage({ url: app.url, mcpUrl: app.mcpUrl });
} catch (error) {
  console.error(error?.message ?? String(error));
  process.exit(1);
}
