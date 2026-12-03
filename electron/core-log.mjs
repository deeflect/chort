import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';

const limit = 512 * 1024;

export function createCoreLog(getDirectory) {
  let file;
  return message => {
    try {
      if (!file) {
        const dir = getDirectory();
        mkdirSync(dir, { recursive: true });
        file = join(dir, 'core.log');
      }
      const entry = `${new Date().toISOString()} ${message.length > 32_768 ? message.slice(0, 32_768) + '… [truncated]' : message}\n`;
      const size = statSync(file, { throwIfNoEntry: false })?.size ?? 0;
      if (size + Buffer.byteLength(entry) > limit) renameSync(file, file + '.1');
      appendFileSync(file, entry, { mode: 0o600 });
    } catch { /* Logging must never interrupt the core. */ }
  };
}
