// Workspace lock shared by the CLI core and the desktop shell: one atomic claim, so two processes never own the same files.
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';

export function parseWorkspaceLock(raw) {
  const [rawPid, rawName] = raw.split('\n');
  const pid = Number(rawPid?.trim());
  if (!Number.isInteger(pid) || pid <= 0) return null;
  return { pid, name: rawName?.trim() || 'chort' };
}

const alive = pid => { try { process.kill(pid, 0); return true; } catch (error) { return error?.code === 'EPERM'; } };
const pause = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const GATE_STALE_MS = 5_000;

// Returns null once `lock` holds `pid`, or the live holder that keeps it; `force` takes it from a live holder too.
export function acquireWorkspaceLock(lock, pid, name, { force = false } = {}) {
  // mkdir() is atomic on every filesystem (including exFAT) and serializes both fresh claims and stale-lock recovery.
  const gate = `${lock}.claim`;
  for (let attempt = 0; attempt < 600; attempt++) {
    try { mkdirSync(gate); break; }
    catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      try { if (Date.now() - statSync(gate).mtimeMs > GATE_STALE_MS) { rmSync(gate, { recursive: true, force: true }); continue; } } catch {}
      if (attempt === 599) throw new Error(`Could not claim ${lock}`);
      pause(10);
    }
  }
  const temp = `${lock}.${pid}.${crypto.randomUUID()}.tmp`;
  try {
    try {
      const held = parseWorkspaceLock(readFileSync(lock, 'utf8'));
      if (!force && held && held.pid !== pid && alive(held.pid)) return held;
    } catch (error) { if (error?.code !== 'ENOENT') throw error; }
    writeFileSync(temp, `${pid}\n${name}`);
    renameSync(temp, lock);
    return null;
  } finally {
    rmSync(temp, { force: true });
    rmSync(gate, { recursive: true, force: true });
  }
}

export function releaseWorkspaceLock(lock, pid) {
  try { if (readFileSync(lock, 'utf8').startsWith(`${pid}\n`)) rmSync(lock, { force: true }); } catch {}
}
