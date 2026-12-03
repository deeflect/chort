import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createCoreLog } from '../electron/core-log.mjs';

it('timestamps entries, rotates across restarts and keeps one previous log', () => {
  const root = mkdtempSync(join(tmpdir(), 'chort-core-log-'));
  const dir = join(root, 'logs'), file = join(dir, 'core.log');
  try {
    createCoreLog(() => dir)('Starting core');
    expect(readFileSync(file, 'utf8')).toMatch(/^\S+Z Starting core\n$/);
    const full = Buffer.alloc(512 * 1024, 'x');
    writeFileSync(file, full);
    writeFileSync(file + '.1', 'previous rotation');
    const log = createCoreLog(() => dir);
    log('stderr: failure');
    log('Core exited with code 1');
    expect(readFileSync(file + '.1')).toEqual(full);
    expect(readFileSync(file, 'utf8')).toMatch(/^\S+Z stderr: failure\n\S+Z Core exited with code 1\n$/);
    expect(readdirSync(dir).sort()).toEqual(['core.log', 'core.log.1']);
    expect(() => createCoreLog(() => file)('unwritable')).not.toThrow();
  } finally { rmSync(root, { recursive: true, force: true }); }
});
