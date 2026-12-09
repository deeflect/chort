import { expect, test } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Each child claims the workspace lock through the CLI entry on every "go" line and answers "acquired" or "held".
const child = `
import { createInterface } from 'node:readline';
const { claimWorkspaceLock } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/core/main.ts')).href)});
let release;
console.log('ready');
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'go') { try { release = claimWorkspaceLock(process.argv[1]); console.log('acquired'); } catch (error) { console.log(/already using/.test(error.message) ? 'held' : 'error ' + error.message); } }
  if (line === 'release') { release?.(); release = undefined; console.log('released'); }
  if (line === 'exit') process.exit(0);
}
`;

function launch(workspace: string) {
  const proc = spawn(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', child, workspace], { env: { ...process.env, VITEST: '' } });
  const lines: string[] = [], waiters: (() => void)[] = [];
  let buffer = '';
  proc.stdout.on('data', chunk => { buffer += chunk; const parts = buffer.split('\n'); buffer = parts.pop()!; lines.push(...parts); waiters.splice(0).forEach(fn => fn()); });
  const next = () => new Promise<string>(resolve => { const take = () => lines.length ? resolve(lines.shift()!) : waiters.push(take); take(); });
  return { proc, next, send: (line: string) => proc.stdin.write(`${line}\n`) };
}
const exited = (proc: ChildProcessWithoutNullStreams) => new Promise(resolve => proc.exitCode !== null ? resolve(proc.exitCode) : proc.once('exit', resolve));

test('two processes racing for one workspace: exactly one acquires, and the other can once the owner exits', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-audit-lock-'));
  const a = launch(workspace), b = launch(workspace);
  try {
    expect([await a.next(), await b.next()]).toEqual(['ready', 'ready']);
    let owner = a, other = b;
    for (let round = 0; round < 5; round++) {
      a.send('go'); b.send('go');
      const answers = [await a.next(), await b.next()];
      expect([...answers].sort()).toEqual(['acquired', 'held']);
      [owner, other] = answers[0] === 'acquired' ? [a, b] : [b, a];
      if (round < 4) { owner.send('release'); expect(await owner.next()).toBe('released'); }
    }
    owner.send('exit'); await exited(owner.proc);
    other.send('go');
    expect(await other.next()).toBe('acquired');
    other.send('release'); expect(await other.next()).toBe('released');
    expect((await readdir(workspace)).filter(name => name.startsWith('.chort-open'))).toEqual([]);
  } finally {
    for (const p of [a, b]) { if (p.proc.exitCode === null) { p.send('exit'); await exited(p.proc); } }
    await rm(workspace, { recursive: true, force: true });
  }
}, 30_000);

test('three processes racing over a stale lock: exactly one acquires and leaves no leftover gate files', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'chort-audit-lock3-'));
  const procs = [launch(workspace), launch(workspace), launch(workspace)];
  try {
    expect(await Promise.all(procs.map(p => p.next()))).toEqual(['ready', 'ready', 'ready']);
    for (let round = 0; round < 3; round++) {
      await writeFile(join(workspace, '.chort-open'), '999999\nstale');
      procs.forEach(p => p.send('go'));
      const answers = await Promise.all(procs.map(p => p.next()));
      expect([...answers].sort()).toEqual(['acquired', 'held', 'held']);
      const owner = procs[answers.indexOf('acquired')];
      owner.send('release');
      expect(await owner.next()).toBe('released');
    }
    expect((await readdir(workspace)).filter(name => name.startsWith('.chort-open'))).toEqual([]);
  } finally {
    for (const p of procs) { if (p.proc.exitCode === null) { p.send('exit'); await exited(p.proc); } }
    await rm(workspace, { recursive: true, force: true });
  }
}, 30_000);

test('force takes over a lock whose holder still looks alive', async () => {
  const { acquireWorkspaceLock, releaseWorkspaceLock } = await import('../electron/lock.mjs');
  const workspace = await mkdtemp(join(tmpdir(), 'chort-audit-lock-force-'));
  const lock = join(workspace, '.chort-open');
  try {
    await writeFile(lock, `${process.ppid}\nchort Dev`);
    expect(acquireWorkspaceLock(lock, process.pid, 'chort')).toEqual({ pid: process.ppid, name: 'chort Dev' });
    expect(acquireWorkspaceLock(lock, process.pid, 'chort', { force: true })).toBeNull();
    expect(await readFile(lock, 'utf8')).toBe(`${process.pid}\nchort`);
    releaseWorkspaceLock(lock, process.pid);
    expect(await readdir(workspace)).toEqual([]);
  } finally { await rm(workspace, { recursive: true, force: true }); }
});
