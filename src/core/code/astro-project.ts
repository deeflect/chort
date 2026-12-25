import { realpath } from 'node:fs/promises';
import postcss from 'postcss';
import { createRequire } from 'node:module';
import { join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AstroIntegration } from 'astro';
import type { Plugin as CssPlugin } from 'postcss';
import type { Connect, ViteDevServer } from 'vite';
import { attributeAstro } from './astro-preview.ts';
import { boardBridge } from './bridge.ts';
import { identity, localFile, readManifest } from './manifest.ts';
import type { ApprovedBundle } from './runner.ts';
import { attributeSource } from './source.ts';

type Project = {
  root: string; parents: string[]; bundles: Map<string, ApprovedBundle>;
  verifyRoot: () => Promise<void>;
  checkModule: (id: string) => Promise<void>;
  forceStates: CssPlugin;
  alias: (spec: string) => boolean;
  onOrigin: (origin: string | null) => void;
};

// Serialized into every page of the project server. Keep this function self-contained.
function projectBoot(bridge: (parent: string, mount: string) => void, parents: string[]) {
  const query = new URLSearchParams(location.search);
  const parent = query.get('parent') ?? parents[0], mount = query.get('mountId') ?? crypto.randomUUID();
  if (!parents.includes(parent) || !/^[\w-]{1,100}$/.test(mount)) return;
  const start = () => {
    bridge(parent, mount);
    // A capture waits for islands that hydrate on load. Visible, idle and media islands hydrate on their own terms.
    const settle = (tries: number) => {
      if (tries && document.querySelector('astro-island[ssr][client="load"]')) setTimeout(settle, 50, tries - 1);
      else document.documentElement.dataset.chortReady = 'true';
    };
    if (document.readyState === 'complete') settle(100); else addEventListener('load', () => settle(100));
    if (window.parent === window || !query.has('mountId')) return;
    // The frame around this page swaps in a fresh copy, so Vite must not reload this one: the unsettled promise holds it.
    const key = 'chort-scroll:' + mount;
    const watch = async () => {
      const [x, y] = JSON.parse(sessionStorage.getItem(key) ?? '[0,0]');
      sessionStorage.removeItem(key);
      if (x || y) scrollTo(x, y);
      const client = document.querySelector<HTMLScriptElement>('script[src*="@vite/client"]')?.src;
      if (!client) return;
      const { createHotContext } = await import(/* @vite-ignore */ client);
      createHotContext('/chort-reload').on('vite:beforeFullReload', () => {
        sessionStorage.setItem(key, JSON.stringify([scrollX, scrollY]));
        window.parent.postMessage({ type: 'reload', mountId: mount }, parent);
        return new Promise(() => {});
      });
    };
    if (document.readyState === 'loading') addEventListener('DOMContentLoaded', () => void watch()); else void watch();
  };
  // The bridge observes the body, and has to be in place before deferred page scripts run.
  if (document.body) start();
  else new MutationObserver((_, observer) => { if (document.body) { observer.disconnect(); start(); } }).observe(document.documentElement, { childList: true });
}

// The project's own Astro dev server: its config file, integrations, scripts and islands.
// Only a bundle with the separate project grant reaches a page through it.
export function createAstroProject(options: Project) {
  const { root, parents, bundles, verifyRoot, checkModule, forceStates, alias, onOrigin } = options;
  let active: Promise<{ stop: () => Promise<void> }> | undefined;
  let origin: string | undefined, base = '/', publicDir = join(root, 'public'), gen = 0;
  const routes = new Map<string, string>();
  const astroImport = async (name: string) => {
    const astroDir = await realpath(join(root, 'node_modules/astro'));
    if (!astroDir.startsWith(root + sep)) throw Error('Install astro inside the trusted project');
    // Nested installs keep Astro's own packages beside it, not at the project root.
    const file = await realpath(createRequire(join(astroDir, 'package.json')).resolve(name));
    if (!file.startsWith(root + sep)) throw Error('Install ' + name + ' inside the trusted project');
    return import(pathToFileURL(file).href);
  };

  const board: Connect.NextHandleFunction = async (req, res, next) => {
    try {
      await verifyRoot();
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const rawPath = decodeURIComponent(url.pathname);
      const basePrefix = base === '/' ? '' : base.replace(/\/+$/, '');
      const stripped = basePrefix && (rawPath === basePrefix || rawPath.startsWith(basePrefix + '/')) ? (rawPath.slice(basePrefix.length) || '/') : undefined;
      const checkPaths = stripped ? [rawPath, stripped] : [rawPath];
      let asset: string | undefined;
      for (const path of checkPaths) {
        const fsPath = path.slice(4);
        const fsTarget = path.startsWith('/@fs/') ? resolve(/^\/+[A-Za-z]:[\\/]/.test(fsPath) ? fsPath.replace(/^\/+/, '') : fsPath) : resolve(root, '.' + path);
        const actual = await realpath(fsTarget).catch(() => undefined);
        const pub = await realpath(join(publicDir, path)).catch(() => undefined);
        if (pub) asset = pub;
        if ([actual, pub].some(p => p && p !== root && !p.startsWith(root + sep))) { res.statusCode = 403; res.end('Outside trusted root'); return; }
      }
      res.setHeader('Content-Security-Policy', 'frame-ancestors ' + parents.join(' '));
      const parent = url.searchParams.get('parent'), mount = url.searchParams.get('mountId');
      if (parent !== null && !parents.includes(parent)) throw Error('Invalid editor origin');
      if (mount !== null && !/^[\w-]{1,100}$/.test(mount)) throw Error('Invalid mount');
      // Browsers ask for a favicon on their own. A site without one should not fail a capture.
      if (url.pathname === '/favicon.ico' && !asset) { res.statusCode = 204; res.end(); return; }
      const match = /^\/__(board|mount|element|element-mount|component|component-mount)\/([\w-]+)(?:\.js)?$/.exec(url.pathname);
      if (!match) {
        // The frame's own parameters stay in the browser. The project sees its real URL.
        if (parent !== null || mount !== null) {
          url.searchParams.delete('parent'); url.searchParams.delete('mountId');
          req.url = url.pathname + url.search;
        }
        next(); return;
      }
      const key = url.searchParams.get('bundle') ?? bundles.keys().next().value;
      const bundle = key ? bundles.get(key) : undefined;
      if (!bundle || await identity(bundle.dir) !== bundle.stamp) throw Error('Unknown or replaced bundle');
      if (bundle.astro !== 'project') throw Error('Astro project execution was not approved');
      const manifest = await readManifest(join(bundle.dir, 'chort.json'));
      const target = match[1] === 'board'
        ? manifest.boards.find(b => b.id === match[2])
        : match[1] === 'element'
          ? manifest.system?.elements?.find(e => e.id === match[2])
          : match[1] === 'component'
            ? manifest.system?.components?.find(c => c.id === match[2])
            : undefined;
      if (!target || !target.module.endsWith('.astro') || target.export !== 'default') throw Error('Project preview shows Astro pages only. Open React exports as their own project.');
      await localFile(root, target.module);
      const route = routes.get(target.module);
      if (route === undefined) throw Error(target.module + ' has no fixed route in this Astro project. Dynamic and redirected routes are not supported.');
      const frame = new URLSearchParams({ ...(parent !== null && { parent }), ...(mount !== null && { mountId: mount }) }).toString();
      res.statusCode = 307;
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Location', posix.join(base, route) + (frame && '?' + frame));
      res.end();
    } catch (error) { res.statusCode = 400; res.end((error as Error).message); }
  };

  async function open(runGen: number) {
    await verifyRoot();
    // A packaged app can hand down NODE_ENV=production, under which astro dev serves no pages.
    process.env.NODE_ENV = 'development';
    const { dev } = await astroImport('astro') as typeof import('astro');
    const { parse } = await astroImport('@astrojs/compiler-rs') as typeof import('@astrojs/compiler-rs');
    const local = (id: string) => {
      const file = id.split('?')[0];
      return id === file && file.startsWith(root + sep) && !file.includes('/node_modules/') ? file : undefined;
    };
    let viteServer: ViteDevServer | undefined;
    const integration: AstroIntegration = {
      name: 'chort-preview',
      hooks: {
        'astro:config:setup'({ updateConfig, injectScript }) {
          updateConfig({
            server: { host: '127.0.0.1', open: false }, devToolbar: { enabled: false },
            vite: {
              server: { cors: false, fs: { strict: true, allow: [root] } },
              plugins: [{
                name: 'chort-project', enforce: 'pre', load: checkModule,
                // Ahead of the Astro compiler and the framework JSX transforms, so every element keeps its source position.
                transform: { order: 'pre', async handler(code, id) {
                  const file = local(id);
                  if (file?.endsWith('.astro')) return attributeAstro(relative(root, file), code, parse, true);
                  if (file && /\.[jt]sx$/.test(file)) return attributeSource(relative(root, await localFile(root, relative(root, file))), code, alias);
                } },
              }, {
                // Normal-phase CSS transform preserves the project's own postcss.config.* instead of overriding vite.css.postcss.
                name: 'chort-force-states',
                async transform(code, id) {
                  if (id.includes('/node_modules/') || /[?&](?:raw|url)(?:$|&)/.test(id)) return;
                  if (!/\.(?:css|scss|sass|less|styl|stylus|pcss|postcss)(?:$|\?)|[?&]lang\.css(?:$|&)/.test(id)) return;
                  return (await postcss([forceStates]).process(code, { from: id })).css;
                },
              }],
            },
          });
          injectScript('head-inline', '(' + projectBoot.toString() + ')(' + boardBridge.toString() + ',' + JSON.stringify(parents) + ')');
        },
        'astro:config:done'({ config }) {
          base = config.base;
          publicDir = config.publicDir ? fileURLToPath(config.publicDir) : join(root, 'public');
        },
        'astro:routes:resolved'({ routes: resolved }) {
          routes.clear();
          for (const route of resolved) if (route.type === 'page' && route.pathname !== undefined) routes.set(route.entrypoint, route.generate({}));
        },
        'astro:server:setup'({ server }) { viteServer = server; server.middlewares.use(board); },
        async 'astro:server:start'({ address }) {
          // An integration that loads later can still change the host. Never hand out a server that left loopback.
          if (address.address !== '127.0.0.1') {
            origin = undefined;
            if (gen === runGen) onOrigin(null);
            await viteServer?.close().catch(() => {});
            throw Error('This Astro project moved its dev server off 127.0.0.1.');
          }
          if (gen !== runGen) {
            await viteServer?.close().catch(() => {});
            return;
          }
          origin = 'http://127.0.0.1:' + address.port;
          onOrigin(origin);
        },
      },
    };
    const server = await dev({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, open: false }, integrations: [integration] });
    if (gen !== runGen) { await server.stop(); return server; }
    if (server.address.address !== '127.0.0.1' || !origin) { await server.stop(); throw Error('This Astro project moved its dev server off 127.0.0.1.'); }
    return server;
  }
  return {
    async start() {
      const opening = active ??= open(++gen);
      await opening.catch(error => { if (active === opening) active = undefined; throw error; });
      if (!origin) throw Error('Astro project server stopped during startup.');
      return origin;
    },
    async stop() {
      const old = active;
      const hadOrigin = !!origin;
      gen++;
      active = undefined; origin = undefined;
      if (old) await old.then(server => server.stop(), () => {});
      if ((old || hadOrigin) && !active) onOrigin(null);
    },
  };
}
