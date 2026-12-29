import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Plugin, ViteDevServer } from 'vite';
import type { Plugin as CssPlugin } from 'postcss';
import { matchesAlias, readAliases } from './graph.ts';
import { boardBridge } from './bridge.ts';
import { createAstroPreview } from './astro-preview.ts';
import { createAstroProject } from './astro-project.ts';
import { attributeSource, tokenFile } from './source.ts';
import { identity, localFile, readManifest } from './manifest.ts';
import type { LocalPackage } from '../../shared/code.ts';

// astro: true runs page frontmatter in the static preview. 'project' also runs the project's Astro config and integrations.
export type ApprovedBundle = { dir: string; stamp: string; astro?: boolean | 'project' };
export type RunnerOptions = { root: string; rootStamp: string; toolRoot: string; toolStamp: string; packages: LocalPackage[]; bundles: Record<string, ApprovedBundle>; parents: string[] };

export function createRunnerLifecycle(deps: {
  bundles: Map<string, ApprovedBundle>;
  project: { start: () => Promise<unknown>; stop: () => Promise<void> };
  getAstro: () => { clear: () => Promise<void> } | undefined;
  closeServer: () => Promise<void>;
  exit?: () => void;
  logError?: (...args: unknown[]) => void;
}) {
  let tail: Promise<void> = Promise.resolve();
  let stopping = false;
  let stopPromise: Promise<void> | undefined;
  const logError = deps.logError ?? console.error;
  const exit = deps.exit ?? (() => process.exit());
  const register = (entries: Record<string, ApprovedBundle>) => {
    if (stopping) return Promise.resolve();
    const prev = tail;
    let release!: () => void;
    tail = new Promise<void>(r => { release = r; });
    return (async () => {
      try {
        await prev;
        if (stopping) return;
        for (const [key, bundle] of Object.entries(entries)) deps.bundles.set(key, bundle);
        if ([...deps.bundles.values()].some(bundle => bundle.astro === 'project')) await deps.project.start();
        else await deps.project.stop();
      } finally {
        release();
      }
    })();
  };
  const stop = () => {
    if (stopPromise) return stopPromise;
    stopping = true;
    stopPromise = (async () => {
      try { await tail; } catch (err) { logError('chort runner register wait:', err); }
      try { await deps.project.stop(); } catch (err) { logError('chort runner project stop:', err); }
      try { await deps.getAstro()?.clear(); } catch (err) { logError('chort runner astro clear:', err); }
      try { await deps.closeServer(); } catch (err) { logError('chort runner server close:', err); }
      exit();
    })();
    return stopPromise;
  };
  return { register, stop };
}
const refreshPath = '/@react-refresh', REFRESHED = /\.[jt]sx?(?:\?.*)?$/;
// React Fast Refresh, built from the project's own Vite. Without it a saved board still updates, but starts over.
async function refreshPlugins(internal: typeof import('vite/internal') | undefined): Promise<Plugin[] | undefined> {
  if (!internal?.reactRefreshWrapperPlugin) return;
  const file = import.meta.url.endsWith('.ts') ? join(dirname(createRequire(import.meta.url).resolve('@vitejs/plugin-react')), 'refresh-runtime.js') : new URL('./refresh-runtime.js', import.meta.url);
  const runtime = await readFile(file, 'utf8');
  return [
    { name: 'chort-refresh-runtime', enforce: 'pre', resolveId: id => id === refreshPath ? id : undefined, load: id => id === refreshPath ? runtime : undefined },
    { name: 'chort-refresh', applyToEnvironment: env => env.config.consumer === 'client' && internal.reactRefreshWrapperPlugin({ cwd: process.cwd(), include: [REFRESHED], exclude: [/\/node_modules\//], jsxImportSource: 'react', reactRefreshHost: '' }) as Plugin },
  ];
}
async function run(options: RunnerOptions) {
  const { root, toolRoot, parents, packages } = options;
  const verifyRoot = async () => {
    if (await identity(root) !== options.rootStamp || toolRoot !== root && await identity(toolRoot) !== options.toolStamp) throw Error('Trusted project directory was replaced');
    for (const p of packages) if (await realpath(p.root).then(identity, () => '') !== p.identity) throw Error(p.root + ' was moved or replaced. Ask the user to approve it again in Open Astro or React project.');
  };
  await verifyRoot();
  const require = createRequire(join(root, 'package.json'));
  const projectImport = async (name: string, from = root) => {
    const file = await realpath(createRequire(join(from,'package.json')).resolve(name));
    if (!file.startsWith(from + sep)) throw Error('Install '+name+' inside the trusted project');
    return import(pathToFileURL(file).href);
  };
  const vite: typeof import('vite') = await projectImport('vite',toolRoot);
  const clientDir = await realpath(join(dirname(createRequire(join(toolRoot,'package.json')).resolve('vite/package.json')),'dist/client'));
  if (!clientDir.startsWith(toolRoot + sep)) throw Error('Install vite inside the trusted project');
  const roots = [root, ...packages.map(p => p.root)];
  const approved = (p: string) => p.startsWith(clientDir + sep) || roots.some(dir => p === dir || p.startsWith(dir + sep));
  if (!vite.version.startsWith('8.')) throw Error('Code Canvas requires Vite 8 in the trusted project');
  const entries = new Map<string,string>();
  const seenModules = new Set<string>();
  let hasTailwind = false;
  let astro: ReturnType<typeof createAstroPreview> | undefined;
  const bundles = new Map(Object.entries(options.bundles));
  const forceStates: CssPlugin = { postcssPlugin: 'chort-preview-states', OnceExit(sheet) {
    sheet.walkRules(rule => {
      if (rule.selector.includes('data-chort-state') || rule.selector.includes('data-chort-mode') || !/:(?:hover|active|focus-visible|disabled)\b/.test(rule.selector)) return;
      rule.selectors = rule.selectors.flatMap(sel => {
        if (!/:(?:hover|active|focus-visible|disabled)\b/.test(sel)) return [sel];
        const live = /:(?:hover|active|focus-visible)\b/.test(sel)
          ? (/^(?:html|:root)\b/.test(sel)
            ? sel.replace(/^(html|:root)\b/, '$1:not([data-chort-mode="design"])')
            : `:where(html:not([data-chort-mode="design"])) ${sel}`)
          : sel;
        const forced = sel.replace(/(?<!\\):(hover|active|focus-visible|disabled)\b/g, '[data-chort-state="$1"]');
        return [live, forced];
      });
    });
  } };
  async function checkModule(id: string) {
    await verifyRoot();
    const file = id.split('?')[0];
    if (!file.startsWith('/')) return;
    const actual = await realpath(file).catch(() => undefined);
    if (actual && !approved(actual)) throw Error('Module outside trusted root: ' + actual + '. If it is a local package, ask the user to approve it in Open Astro or React project.');
  }
  const invalidateCss = (target: ViteDevServer, reload: boolean) => {
    const map = target.moduleGraph?.fileToModulesMap;
    if (!map) return;
    for (const [file, mods] of map) {
      if (!file.endsWith('.css') || file.includes('/node_modules/')) continue;
      for (const mod of mods) {
        if (reload && target.reloadModule) void target.reloadModule(mod).catch(() => {});
        else target.moduleGraph.invalidateModule(mod);
      }
    }
  };
  const { aliases } = await readAliases(root);
  const preview: Plugin = {
    name: 'chort-preview', enforce: 'pre', apply: 'serve',
    async transform(code, id) {
      const file = id.split('?')[0];
      if (!file.startsWith(root + sep) || !/\.[jt]sx$/.test(file) || file.includes('/node_modules/')) return;
      return attributeSource(relative(root, await localFile(root, relative(root, file))), code, spec => aliases.some(a => a.prefix && matchesAlias(spec, a)));
    },
    load: checkModule,
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        // Static middleware can serve a symlink before a transform or load hook runs.
        try {
          await verifyRoot();
          const path = decodeURIComponent(url.pathname), fsPath = path.slice(4);
          const target = path.startsWith('/@fs/') ? resolve(/^\/+[A-Za-z]:[\\/]/.test(fsPath) ? fsPath.replace(/^\/+/, '') : fsPath) : resolve(root,'.'+path);
          const actual = await realpath(target).catch(() => undefined);
          const asset = await realpath(join(root,'public',path)).catch(() => undefined);
          if ([actual,asset].some(p => p && !approved(p))) throw Error();
        } catch { res.statusCode = 403; res.end('Outside trusted root'); return; }
        const match = /^\/__(board|mount|element|element-mount|component|component-mount)\/([\w-]+)(?:\.js)?$/.exec(url.pathname);
        if (!match) { next(); return; }
        try {
          const key = url.searchParams.get('bundle') ?? bundles.keys().next().value;
          const bundle = key && bundles.get(key);
          if (!bundle || await identity(bundle.dir) !== bundle.stamp) throw Error('Unknown or replaced bundle');
          const dir = bundle.dir;
          const manifest = await readManifest(join(dir, 'chort.json'));
          const isElement = match[1] === 'element' || match[1] === 'element-mount';
          const isComponent = match[1] === 'component' || match[1] === 'component-mount';
          const target = isElement
            ? manifest.system?.elements?.find(e => e.id === match[2])
            : isComponent
              ? manifest.system?.components?.find(c => c.id === match[2])
              : manifest.boards.find(b => b.id === match[2]);
          if (!target) throw Error(isElement ? 'Unknown element' : isComponent ? 'Unknown component' : 'Unknown board');
          await localFile(root, target.module).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw Error(`Missing ${isElement ? 'element' : isComponent ? 'component' : 'board'} module: ${target.module}`);
            throw error;
          });
          const parent = url.searchParams.get('parent') ?? parents[0];
          if (!parents.includes(parent)) throw Error('Invalid editor origin');
          const mount = url.searchParams.get('mountId') ?? crypto.randomUUID();
          if (!/^[\w-]{1,100}$/.test(mount)) throw Error('Invalid mount');
          res.setHeader('Cache-Control', 'no-store');
          if (target.module.endsWith('.astro')) {
            if (!bundle.astro) throw Error('Astro page execution was not approved');
            if (bundle.astro === 'project') throw Error('This project previews through its own Astro server');
            if (req.method !== 'GET' || !['board', 'element', 'component'].includes(match[1]) || target.export !== 'default') throw Error('Expected a static Astro board');
            astro ??= createAstroPreview({ root, vite, projectImport, verifyRoot, forceStates });
            res.setHeader('Content-Security-Policy', "frame-ancestors "+parents.join(' '));
            const shown = revision;
            const html = await astro.render(target.module, parent, mount, shown, match[1] as 'board' | 'element' | 'component', url.searchParams.get('reference') === '1')
              .catch(error => { report((error as Error).message.slice(0,4000)); throw error; }); // an open board keeps its last good page
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.setHeader('X-Chort-Revision', shown);
            res.end(html);
            return;
          }
          if (match[1] === 'board' || match[1] === 'element' || match[1] === 'component') {
            const params = new URLSearchParams({ bundle: key!, parent, mountId: mount });
            const mountPath = isElement ? '/__element-mount/' : isComponent ? '/__component-mount/' : '/__mount/';
            const stageCss = isElement && url.searchParams.get('reference') !== '1'
              ? '<style>html,body{margin:0;min-height:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100vh;width:100%;display:grid;grid-template-columns:minmax(0,1fr);place-items:safe center;padding:20px;box-sizing:border-box}#root>*{min-width:0;max-width:100%}#root:has(>[class*="min-h-dvh"]),#root:has(>[class*="min-h-screen"]){padding:0;display:block}</style>'
              : isComponent || isElement
                ? '<style>html,body{margin:0;min-height:100%;width:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100%;width:100%;box-sizing:border-box}</style>'
                : '';
            const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">' + stageCss + '</head><body><div id="root"></div></body></html>';
            // Vite tries to warm module scripts from disk. The mount endpoint exists only in middleware.
            const script = '<script type="module" src="' + mountPath + target.id + '.js?' + params.toString().replaceAll('&','&amp;') + '"></script>';
            res.setHeader('Content-Security-Policy', "frame-ancestors "+parents.join(' '));
            res.setHeader('Content-Type','text/html'); res.end((await server.transformIndexHtml(url.pathname, html)).replace('</body>', () => script + '</body>'));
          } else {
            // Bare imports go through Vite in a virtual module, never through the editor.
            res.setHeader('Content-Type','text/javascript');
            const spec = JSON.stringify;
            const module = spec('/'+target.module.split('/').map(encodeURIComponent).join('/'));
            const css = await tokenFile(root);
            const entry = 'virtual:chort-'+key+'-'+(isElement ? 'el-' : isComponent ? 'cmp-' : '')+target.id;
            const nextCode = [
              "import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';",
              css ? 'import ' + spec('/' + css.source) + ';' : '',
              'import * as initial from '+module+';',
              'const root=createRoot(document.getElementById("root")); let current=initial, key=0;',
              'const done=()=>import.meta.hot?.send("chort:mounted");',
              'function render(m){const Board=m?.['+spec(target.export)+']; if(!Board) throw Error("Board export missing");',
              'flushSync(()=>root.render(React.createElement(Board,{key}))); current=m; document.documentElement.dataset.chortReady="true"; done();}',
              // Fast Refresh patches a saved component in place. Only a replay starts the board over.
              'render(initial); addEventListener("chort-replay",()=>{key++;render(current);}); window.__registerBeforePerformReactRefresh?.(done);',
              'if(import.meta.hot) import.meta.hot.accept('+module+',m=>{if(m) render(m)});',
              'import.meta.hot?.on("vite:afterUpdate",()=>dispatchEvent(new Event("chort:updated")));',
            ].join('\n');
            if (entries.get(entry) !== nextCode) {
              entries.set(entry, nextCode);
              const existing = server.moduleGraph?.getModuleById?.('\0' + entry);
              if (existing) server.moduleGraph.invalidateModule(existing);
              // Tailwind scans modules for utility classes; only invalidate once per unseen module when Tailwind is active.
              if (hasTailwind && !seenModules.has(target.module)) invalidateCss(server, false);
            }
            seenModules.add(target.module);
            res.end('('+boardBridge.toString()+')('+spec(parent)+','+spec(mount)+');\n'+
              // The refresh runtime has to be in place before react-dom loads.
              (refresh ? 'const {injectIntoGlobalHook}=await import('+spec(refreshPath)+');injectIntoGlobalHook(window);window.$RefreshReg$=()=>{};window.$RefreshSig$=()=>type=>type;\n' : '')+
              // A board that first loads from a half-written file has no module to hot-update, so the next save reloads it.
              'import('+spec('/@id/'+entry)+').catch(async error=>{const {createHotContext}=await import("/@vite/client"),hot=createHotContext(location.pathname);'+
              'hot.on("chort:reload",()=>location.reload());hot.send("chort:mounted",{revision:'+revision+',failed:true});throw error;});');
          }
        } catch (error) { res.statusCode = 400; res.end((error as Error).message); }
      });
    },
    resolveId(id) { if (entries.has(id)) return '\0'+id; },
  };
  const mount: Plugin = { name: 'chort-mount', load(id) { return id.startsWith('\0virtual:chort-') ? entries.get(id.slice(1)) : undefined; } };
  let lastError: string | null = null;
  const report = (error: string | null) => { if (error !== lastError) { lastError = error; process.send?.({ error }); } };
  const logger = vite.createLogger('error');
  const logError = logger.error;
  logger.error = (message, opts) => {
    // A module that failed to compile also fails to load in the page: keep the error that says why.
    if (!lastError || !message.includes('Failed to fetch dynamically imported module')) report(message.slice(0,4000));
    logError(message,opts);
  };
  const plugins: Plugin[] = [preview, mount];
  const reactDeps = await realpath(join(root, 'node_modules/react/package.json'))
    .then(() => ['react','react/jsx-runtime','react-dom','react-dom/client'], () => []);
  try { require.resolve('@tailwindcss/vite'); plugins.push((await projectImport('@tailwindcss/vite')).default()); hasTailwind = true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error; }
  if (!hasTailwind) {
    const css = await tokenFile(root);
    if (css) hasTailwind = /@import\s+['"]tailwindcss['"]|@tailwind\b/.test(await readFile(css.path, 'utf8').catch(() => ''));
  }
  const refresh = await refreshPlugins(await projectImport('vite/internal',toolRoot).catch(() => undefined));
  if (refresh) plugins.push(...refresh);
  // Own cache: the project's dev server keeps node_modules/.vite, and two servers sharing it serve each other stale dependencies.
  const server: ViteDevServer = await vite.createServer({ root, configFile: false, envFile: false, appType: 'custom', customLogger: logger, cacheDir: 'node_modules/.vite-chort',
    plugins, ...(refresh && { oxc: { jsx: { refresh: true }, jsxRefreshInclude: REFRESHED, jsxRefreshExclude: /\/node_modules\// } }),
    publicDir: 'public', css: { postcss: { plugins: [forceStates] } },
    resolve: { tsconfigPaths: true, dedupe: ['react','react-dom'] }, optimizeDeps: { rolldownOptions: { plugins: [{ name: 'chort-approved-deps', load: checkModule }] }, include: reactDeps },
    server: { host: '127.0.0.1', port: 0, cors: false, open: false, fs: { strict: true, allow: [...roots,clientDir] }, hmr: { overlay: false } },
  });
  let revision = 0;
  if (packages.length) server.watcher.add(packages.map(p => p.root)); // Vite watches only its own root.
  server.watcher.on('all', (event, path) => {
    const base = roots.find(dir => path.startsWith(dir + sep));
    if (base && ['add','change','unlink'].includes(event) && /\.(?:css|[cm]?[jt]sx?|html|svg|json|astro)$/.test(path) &&
        !relative(base,path).split(sep).some(part => part.startsWith('.') || ['node_modules','dist','build','coverage'].includes(part))) {
      if (hasTailwind && /\.(?:[cm]?[jt]sx?|html|svg)$/.test(path)) invalidateCss(server, true);
      if (astro) void astro.clear().catch(error => report(String(error)));
      server.ws.send({ type: 'custom', event: 'chort:reload' }); // only static Astro pages and boards that failed to load listen
      process.send?.({ revision:++revision, path: relative(root,path).split(sep).join('/') });
    }
  });
  server.ws.on('chort:mounted', (data: { revision?: number; failed?: boolean } | undefined, client) => {
    if (!data?.failed) report(null);
    // These pages subscribe after they load, so they miss reloads sent in between.
    if (typeof data?.revision === 'number' && data.revision !== revision) client.send('chort:reload');
  });
  await server.listen();
  const project = createAstroProject({ root, parents, bundles, verifyRoot, checkModule, forceStates,
    alias: spec => aliases.some(a => a.prefix && matchesAlias(spec, a)),
    onOrigin: projectOrigin => process.send?.({ projectOrigin }) });
  // The project server starts only for a bundle that holds the project grant, and before that bundle is acknowledged.
  const { register, stop } = createRunnerLifecycle({
    bundles,
    project,
    getAstro: () => astro,
    closeServer: () => server.close(),
  });
  await register(options.bundles);
  process.on('message', (m: { bundles?: Record<string, ApprovedBundle> }) => {
    if (m.bundles) void register(m.bundles).then(
      () => { for (const key of Object.keys(m.bundles!)) process.send?.({ registered: key }); },
      error => { for (const key of Object.keys(m.bundles!)) process.send?.({ registered: key, refused: String(error) }); });
  });
  process.send?.({ origin: 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port });
  process.on('disconnect', () => { void stop(); });
  process.on('SIGTERM', () => { void stop(); });
}

const isEntrypoint = () => {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); }
  catch { return resolve(process.argv[1]) === fileURLToPath(import.meta.url); }
};
if (process.send && isEntrypoint()) process.once('message', (options: RunnerOptions) => { void run(options).catch(error => { process.send?.({ failed: String(error) }, () => process.exit(1)); }); });
