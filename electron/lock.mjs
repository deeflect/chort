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
  const recover = `${gate}.recover`;
  const ownerFile = `${gate}/owner`;
  const recoverOwner = `${recover}/owner`;
  const token = `${pid}:${crypto.randomUUID()}`;
  const isIgnorable = err => err?.code === 'ENOENT';
  let acquired = false;
  let gateIno = 0;
  for (let attempt = 0; attempt < 600; attempt++) {
    try {
      mkdirSync(gate);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      let gateStat;
      try { gateStat = statSync(gate); } catch (e) { if (!isIgnorable(e)) throw e; }
      if (gateStat && Date.now() - gateStat.mtimeMs > GATE_STALE_MS) {
        let recovered = false;
        let recOwned = false;
        let recIno = 0;
        try {
          mkdirSync(recover);
          try {
            recIno = statSync(recover).ino;
            writeFileSync(recoverOwner, token, { flag: 'wx' });
            recOwned = true;
          } catch (ownerErr) {
            if (ownerErr?.code !== 'EEXIST' && ownerErr?.code !== 'ENOENT') {
              try { if (!recIno || statSync(recover).ino === recIno) rmSync(recover, { recursive: true, force: true }); } catch {}
              throw ownerErr;
            }
          }
          if (recOwned) {
            try {
              const latest = statSync(gate);
              if (Date.now() - latest.mtimeMs > GATE_STALE_MS && (!gateStat.ino || latest.ino === gateStat.ino)) {
                rmSync(gate, { recursive: true, force: true });
                recovered = true;
              }
            } catch (e) { if (!isIgnorable(e)) throw e; }
            finally {
              try {
                if (readFileSync(recoverOwner, 'utf8') === token && (!recIno || statSync(recover).ino === recIno)) {
                  rmSync(recover, { recursive: true, force: true });
                }
              } catch {}
            }
          }
        } catch (recoverError) {
          if (recoverError?.code === 'EEXIST') {
            try {
              const recStat = statSync(recover);
              if (Date.now() - recStat.mtimeMs > GATE_STALE_MS) {
                rmSync(recover, { recursive: true, force: true });
              }
            } catch (e) { if (!isIgnorable(e)) throw e; }
          } else if (!isIgnorable(recoverError)) {
            throw recoverError;
          }
        }
        if (recovered) continue;
      }
      if (attempt < 599) pause(10);
      continue;
    }
    try {
      gateIno = statSync(gate).ino;
      writeFileSync(ownerFile, token, { flag: 'wx' });
    } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOENT') {
        if (attempt < 599) pause(10);
        continue;
      }
      try { if (!gateIno || statSync(gate).ino === gateIno) rmSync(gate, { recursive: true, force: true }); } catch {}
      throw error;
    }
    acquired = true;
    break;
  }
  if (!acquired) throw new Error(`Could not claim ${lock}`);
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
    try { rmSync(temp, { force: true }); } catch {}
    try {
      if (readFileSync(ownerFile, 'utf8') === token && (!gateIno || statSync(gate).ino === gateIno)) {
        rmSync(gate, { recursive: true, force: true });
      }
    } catch {}
  }
}

export function releaseWorkspaceLock(lock, pid) {
  try { if (readFileSync(lock, 'utf8').startsWith(`${pid}\n`)) rmSync(lock, { force: true }); } catch {}
}
