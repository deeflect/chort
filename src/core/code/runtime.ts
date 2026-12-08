import { execFile, fork, type ChildProcess } from 'node:child_process';
import { access, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { searchDirs } from '../connect.ts';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { identity } from './manifest.ts';
import type { ApprovedBundle } from './runner.ts';
import { digest } from './source.ts';

type Session = { revision?:number; child?: ChildProcess; ready: Promise<string>; origin?: string; error: string | null; rootStamp: string; depsStamp?: string; toolRoot?: string; bundles: Map<string,ApprovedBundle> };
async function readDepsStamp(dir: string) {
  const parts = await Promise.all(['package.json', 'package-lock.json', 'node_modules/.package-lock.json'].map(async rel => {
    const s = await stat(join(dir, rel)).catch(() => null);
    return s?.isFile() ? `${rel}:${s.size}:${Math.trunc(s.mtimeMs)}` : '';
  }));
  return parts.join('|');
}
export function createRuntimes(parents: string[]) {
  const sessions = new Map<string,Session>();
  const installs = new Map<string,Promise<void>>();
  const run = promisify(execFile);
  const key = (dir: string) => digest(dir).slice(0,24);
  const runner = import.meta.url.endsWith('.ts') ? './runner.ts' : './code-runner.mjs';
  async function ensureInstalled(toolRoot: string) {
    const hasVite = () => access(join(toolRoot,'node_modules/vite/package.json')).then(() => true, () => false);
    if (await hasVite()) return;
    const inflight = installs.get(toolRoot);
    if (inflight) { await inflight; return; }
    const job = (async () => {
      const cacheDir = join(toolRoot, '.cache'), lockDir = join(cacheDir, 'npm-ci.lock');
      await mkdir(cacheDir, { recursive: true });
      const deadline = Date.now() + 120_000;
      let locked = false;
      while (!locked) {
        try { await mkdir(lockDir); locked = true; }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
          const info = await stat(lockDir).catch(() => null);
          if (info && Date.now() - info.mtimeMs > 180_000) { await rm(lockDir, { recursive: true, force: true }).catch(() => {}); continue; }
          if (Date.now() > deadline) throw Error('Timed out waiting for concurrent npm install');
          await new Promise(r => setTimeout(r, 250));
          if (await hasVite()) return;
        }
      }
      try {
        if (!await hasVite()) {
          await run('npm', ['ci','--include=dev','--ignore-scripts','--no-audit','--no-fund'], { cwd: toolRoot, timeout: 120000, env: { ...process.env, PATH: searchDirs(process.env,homedir()).join(delimiter) } });
        }
      } finally { await rm(lockDir, { recursive: true, force: true }).catch(() => {}); }
    })();
    installs.set(toolRoot, job);
    try { await job; } finally { if (installs.get(toolRoot) === job) installs.delete(toolRoot); }
  }
  async function launch(root: string, session: Session, dir: string, stamp: string) {
    if (await identity(root) !== session.rootStamp) throw Error('Trusted project directory was replaced');
    const version = await readFile(join(root,'node_modules/vite/package.json'),'utf8')
      .then(s => String(JSON.parse(s).version), () => '');
    // Linked checkouts supply their own React graph. A non-Vite app borrows the trusted bundle's tooling.
    const toolRoot = root === dir || version.startsWith('8.') ? root : dir;
    const toolStamp = toolRoot === root ? session.rootStamp : stamp;
    if (await identity(toolRoot) !== toolStamp) throw Error('Trusted tool directory was replaced');
    await ensureInstalled(toolRoot);
    session.toolRoot = toolRoot;
    session.depsStamp = await readDepsStamp(toolRoot);
    const child = fork(fileURLToPath(new URL(runner,import.meta.url)), [], {
      cwd: root, execArgv: runner.endsWith('.ts') ? ['--experimental-strip-types'] : [],
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore','ignore','pipe','ipc'],
    });
    session.child = child;
    let stderr = '';
    child.stderr?.on('data', b => { stderr = (stderr + b).slice(-2000); });
    return await new Promise<string>((resolve,reject) => {
      const timer = setTimeout(() => { child.kill(); reject(Error('Preview startup timed out')); },30000);
      child.on('message', (m: { revision?:number; origin?: string; error?: string | null; failed?: string }) => {
        if (m.origin && /^http:\/\/127\.0\.0\.1:\d+$/.test(m.origin)) { clearTimeout(timer); session.origin = m.origin; resolve(m.origin); }
        if (m.revision !== undefined) session.revision = m.revision;
        if ('error' in m) session.error = m.error ?? null;
        if (m.failed) { clearTimeout(timer); reject(Error(m.failed)); }
      });
      child.once('error', e => { clearTimeout(timer); reject(e); });
      child.once('exit', () => {
        clearTimeout(timer); reject(Error(stderr || 'Preview process exited'));
        if (sessions.get(root) === session) sessions.delete(root);
      });
      child.send({ root, rootStamp: session.rootStamp, toolRoot, toolStamp, parents, bundles: Object.fromEntries(session.bundles) });
    });
  }
  async function stop(root: string) {
    const s = sessions.get(root);
    if (!s) return;
    await s.ready.catch(() => {});
    const child = s.child;
    if (child?.pid && child.exitCode === null && child.signalCode === null) await new Promise<void>(resolve => {
      const kill = setTimeout(() => child.kill('SIGKILL'),3000);
      child.once('exit', () => { clearTimeout(kill); resolve(); }); child.kill();
    });
    if (sessions.get(root) === s) sessions.delete(root);
  }
  return {
    async start(root: string, dir: string, rootStamp: string, stamp: string) {
      const bundle = key(dir);
      let s = sessions.get(root);
      if (s) {
        const prev = s;
        const stale = prev.rootStamp !== rootStamp || (prev.toolRoot && prev.depsStamp !== undefined && await readDepsStamp(prev.toolRoot) !== prev.depsStamp);
        if (stale) {
          if (sessions.get(root) === prev) await stop(root);
          s = sessions.get(root);
        }
      }
      if (!s) {
        s = { ready: Promise.resolve(''), error: null, rootStamp, bundles: new Map([[bundle,{dir,stamp}]]) };
        sessions.set(root,s);
        s.ready = launch(root,s,dir,stamp);
      }
      try {
        const origin = await s.ready;
        if (s.bundles.get(bundle)?.stamp !== stamp) {
          const child = s.child!;
          await new Promise<void>((resolve,reject) => {
            const finish = (error?: Error) => {
              clearTimeout(timer); child.off('message',ack); child.off('exit',exit);
              if (error) reject(error); else resolve();
            };
            const ack = (m: { registered?: string }) => { if (m.registered === bundle) finish(); };
            const exit = () => finish(Error('Preview process exited'));
            const timer = setTimeout(() => finish(Error('Preview registration timed out')),5000);
            child.on('message',ack); child.once('exit',exit);
            child.send({ bundles: { [bundle]: {dir,stamp} } },error => { if (error) finish(error); });
          });
          s.bundles.set(bundle,{dir,stamp});
        }
        return { origin, bundle };
      } catch (e) { await stop(root); throw e; }
    },
    status(root: string) {
      const s = sessions.get(root);
      return { revision:s?.revision ?? 0, running: !!s?.origin, origin: s?.origin ?? null, error: s?.error ?? null };
    },
    origins: () => [...sessions.values()].flatMap(s => s.origin ? [s.origin] : []),
    async forget(dir: string) { for (const [root,s] of sessions) if ([...s.bundles.values()].some(b => b.dir === dir)) await stop(root); },
    stop, close: () => Promise.all([...sessions.keys()].map(stop)),
  };
}
