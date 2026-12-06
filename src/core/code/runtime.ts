import { execFile, fork, type ChildProcess } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { homedir } from 'node:os';
import { searchDirs } from '../connect.ts';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { identity } from './manifest.ts';
import type { ApprovedBundle } from './runner.ts';
import { digest } from './source.ts';

type Session = { revision?:number; child?: ChildProcess; ready: Promise<string>; origin?: string; error: string | null; rootStamp: string; bundles: Map<string,ApprovedBundle> };
export function createRuntimes(parents: string[]) {
  const sessions = new Map<string,Session>();
  const run = promisify(execFile);
  const key = (dir: string) => digest(dir).slice(0,24);
  const runner = import.meta.url.endsWith('.ts') ? './runner.ts' : './code-runner.mjs';
  async function launch(root: string, session: Session, dir: string, stamp: string) {
    if (await identity(root) !== session.rootStamp) throw Error('Trusted project directory was replaced');
    const version = await readFile(join(root,'node_modules/vite/package.json'),'utf8')
      .then(s => String(JSON.parse(s).version), () => '');
    // Linked checkouts supply their own React graph. A non-Vite app borrows the trusted bundle's tooling.
    const toolRoot = root === dir || version.startsWith('8.') ? root : dir;
    const toolStamp = toolRoot === root ? session.rootStamp : stamp;
    if (await identity(toolRoot) !== toolStamp) throw Error('Trusted tool directory was replaced');
    if (!await access(join(toolRoot,'node_modules/vite/package.json')).then(() => true, () => false)) {
      await run('npm', ['ci','--include=dev','--ignore-scripts','--no-audit','--no-fund'], { cwd: toolRoot, timeout: 120000, env: { ...process.env, PATH: searchDirs(process.env,homedir()).join(delimiter) } });
    }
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
      if (s && s.rootStamp !== rootStamp) { await stop(root); s = undefined; }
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
