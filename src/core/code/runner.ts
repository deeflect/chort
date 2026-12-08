import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { realpath, stat } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Plugin, ViteDevServer } from 'vite';
import type { Plugin as CssPlugin } from 'postcss';
import { boardBridge } from './bridge.ts';
import { attributeSource } from './source.ts';
import { identity, localFile, readManifest } from './manifest.ts';

export type ApprovedBundle = { dir: string; stamp: string };
export type RunnerOptions = { root: string; rootStamp: string; toolRoot: string; toolStamp: string; bundles: Record<string, ApprovedBundle>; parents: string[] };
async function run(options: RunnerOptions) {
  const { root, toolRoot, parents } = options;
  const verifyRoot = async () => {
    if (await identity(root) !== options.rootStamp || toolRoot !== root && await identity(toolRoot) !== options.toolStamp) throw Error('Trusted project directory was replaced');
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
  const approved = (p: string) => p === root || p.startsWith(root + sep) || p.startsWith(clientDir + sep);
  if (!vite.version.startsWith('8.')) throw Error('Code Canvas requires Vite 8 in the trusted project');
  const entries = new Map<string,string>();
  const bundles = new Map(Object.entries(options.bundles));
  process.on('message', (m: { bundles?: Record<string, ApprovedBundle> }) => {
    if (m.bundles) for (const [key, bundle] of Object.entries(m.bundles)) {
      bundles.set(key,bundle); process.send?.({ registered: key });
    }
  });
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
    if (actual && !approved(actual)) throw Error('Module outside trusted root');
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
  const preview: Plugin = {
    name: 'chort-preview', enforce: 'pre', apply: 'serve',
    async transform(code, id) {
      const file = id.split('?')[0];
      if (!file.startsWith(root + sep) || !/\.[jt]sx$/.test(file) || file.includes('/node_modules/')) return;
      return attributeSource(relative(root, await localFile(root, relative(root, file))), code);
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
          await localFile(root, target.module);
          const parent = url.searchParams.get('parent') ?? parents[0];
          if (!parents.includes(parent)) throw Error('Invalid editor origin');
          const mount = url.searchParams.get('mountId') ?? crypto.randomUUID();
          if (!/^[\w-]{1,100}$/.test(mount)) throw Error('Invalid mount');
          res.setHeader('Cache-Control', 'no-store');
          if (match[1] === 'board' || match[1] === 'element' || match[1] === 'component') {
            const params = new URLSearchParams({ bundle: key!, parent, mountId: mount });
            const mountPath = isElement ? '/__element-mount/' : isComponent ? '/__component-mount/' : '/__mount/';
            const stageCss = isElement
              ? '<style>html,body{margin:0;min-height:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100vh;width:100%;display:grid;grid-template-columns:minmax(0,1fr);place-items:safe center;padding:20px;box-sizing:border-box}#root>*{min-width:0;max-width:100%}#root:has(>[class*="min-h-dvh"]),#root:has(>[class*="min-h-screen"]){padding:0;display:block}</style>'
              : isComponent
                ? '<style>html,body{margin:0;min-height:100%;width:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100%;width:100%;box-sizing:border-box}</style>'
                : '';
            const html = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">' + stageCss + '</head><body><div id="root"></div><script type="module" src="' + mountPath + target.id + '.js?' + params.toString().replaceAll('&','&amp;') + '"></script></body></html>';
            res.setHeader('Content-Security-Policy', "frame-ancestors "+parents.join(' '));
            res.setHeader('Content-Type','text/html'); res.end(await server.transformIndexHtml(url.pathname, html));
          } else {
            // Bare imports go through Vite in a virtual module, never through the editor.
            res.setHeader('Content-Type','text/javascript');
            const spec = JSON.stringify;
            const module = spec('/'+target.module.split('/').map(encodeURIComponent).join('/'));
            const css = await stat(join(root,'tokens.css')).then(s => s.isFile(), () => false);
            const entry = 'virtual:chort-'+key+'-'+(isElement ? 'el-' : isComponent ? 'cmp-' : '')+target.id;
            const nextCode = [
              "import React from 'react'; import {createRoot} from 'react-dom/client'; import {flushSync} from 'react-dom';",
              css ? 'import "/tokens.css";' : '',
              'import * as initial from '+module+';',
              'const root=createRoot(document.getElementById("root")); let current=initial, key=0;',
              'function render(m){const Board=m?.['+spec(target.export)+']; if(!Board) throw Error("Board export missing");',
              'flushSync(()=>root.render(React.createElement(Board,{key:++key}))); current=m; document.documentElement.dataset.chortReady="true"; import.meta.hot?.send("chort:mounted");}',
              'render(initial); addEventListener("chort-replay",()=>render(current));',
              'if(import.meta.hot) import.meta.hot.accept('+module+',m=>{if(m) render(m)});',
            ].join('\n');
            if (entries.get(entry) !== nextCode) {
              entries.set(entry, nextCode);
              const existing = server.moduleGraph?.getModuleById?.('\0' + entry);
              if (existing) server.moduleGraph.invalidateModule(existing);
            }
            invalidateCss(server, false);
            res.end('('+boardBridge.toString()+')('+spec(parent)+','+spec(mount)+');\nimport('+spec('/@id/'+entry)+');');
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
  logger.error = (message, opts) => { report(message.slice(0,4000)); logError(message,opts); };
  const plugins: Plugin[] = [preview, mount];
  try { require.resolve('@tailwindcss/vite'); plugins.push((await projectImport('@tailwindcss/vite')).default()); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'MODULE_NOT_FOUND') throw error; }
  const server: ViteDevServer = await vite.createServer({ root, configFile: false, envFile: false, appType: 'custom', customLogger: logger,
    plugins,
    publicDir: 'public', css: { postcss: { plugins: [forceStates] } },
    resolve: { tsconfigPaths: true, dedupe: ['react','react-dom'] }, optimizeDeps: { rolldownOptions: { plugins: [{ name: 'chort-approved-deps', load: checkModule }] }, include: ['react','react/jsx-runtime','react-dom','react-dom/client'] },
    server: { host: '127.0.0.1', port: 0, cors: false, open: false, fs: { strict: true, allow: [root,clientDir] }, hmr: { overlay: false } },
  });
  let revision = 0;
  server.watcher.on('all', (event, path) => {
    if (['add','change','unlink'].includes(event) && /\.(?:css|[cm]?[jt]sx?|html|svg|json)$/.test(path) &&
        !relative(root,path).split(sep).some(part => part.startsWith('.') || ['node_modules','dist','build','coverage'].includes(part))) {
      if (/\.(?:[cm]?[jt]sx?|html|svg)$/.test(path)) invalidateCss(server, true);
      process.send?.({ revision:++revision });
    }
  });
  server.ws.on('chort:mounted', () => report(null));
  await server.listen();
  process.send?.({ origin: 'http://127.0.0.1:' + (server.httpServer!.address() as AddressInfo).port });
  const stop = async () => { await server.close(); process.exit(); };
  process.on('disconnect', stop); process.on('SIGTERM', stop);
}

if (process.send) process.once('message', (options: RunnerOptions) => { void run(options).catch(error => { process.send?.({ failed: String(error) }, () => process.exit(1)); }); });
