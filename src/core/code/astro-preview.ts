import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import MagicString from 'magic-string';
import type { Plugin as CssPlugin } from 'postcss';
import type { Plugin } from 'vite';
import { boardBridge } from './bridge.ts';
import { digest } from './source.ts';

type Parse = typeof import('@astrojs/compiler-rs').parse;
type Preview = {
  root: string;
  vite: typeof import('vite');
  projectImport: (name: string) => Promise<unknown>;
  verifyRoot: () => Promise<void>;
  forceStates: CssPlugin;
};

export function attributeAstro(file: string, code: string, parse: Parse, scripts = false) {
  const output = new MagicString(code), hash = digest(code);
  let line = 1, lineStart = 0;
  function visit(node: unknown, inExpr = false) {
    if (!node || typeof node !== 'object') return;
    const { type, openingElement, start, end } = node as {
      type: string; start: number; end: number;
      openingElement?: { name: { type: string; name: string; end: number } };
    };
    const tag = openingElement?.name;
    if (type === 'JSXElement' && tag?.type === 'JSXIdentifier' && /^[a-z]/.test(tag.name)) {
      // The static preview serves markup only. Do not request Astro's hoisted client modules from the React server.
      if (tag.name === 'script') { if (!scripts) { if (inExpr) output.overwrite(start, end, 'null'); else output.remove(start, end); } return; }
      if (!/^(?:html|head|meta|link|title|style|slot|base)$/.test(tag.name)) {
        for (let i = code.indexOf('\n', lineStart); i >= 0 && i < start; i = code.indexOf('\n', lineStart)) {
          lineStart = i + 1; line++;
        }
        const source = file + ':' + line + ':' + (start - lineStart + 1);
        output.appendLeft(tag.end, ' data-chort-src={' + JSON.stringify(source) + '} data-chort-hash="' + hash + '"');
      }
    }
    const nextInExpr = type === 'JSXElement' || type === 'JSXFragment' ? false : inExpr || type === 'JSXExpressionContainer';
    for (const child of Object.values(node)) visit(child, nextInExpr);
  }
  visit(parse(code).ast.body);
  return output.toString();
}

// One middleware-only module graph per trusted runner. Re-render for every request
// so a new mount, state or viewport never reuses another frame's HTML.
export function createAstroPreview(options: Preview) {
  const { root, verifyRoot } = options;
  let active: ReturnType<typeof openGraph> | undefined;
  async function render(file: string, parent: string, mount: string, revision: number) {
    if (!/^src\/pages\/(?:[\w-]+\/)*[\w-]+\.astro$/.test(file)) throw Error('Expected a static Astro page');
    await checkFile(join(root, file));
    await checkFile(join(root, 'node_modules/astro/package.json'));
    const route = '/' + file.slice('src/pages/'.length, -'.astro'.length).replace(/(^|\/)index$/, '');
    const graph = active ??= openGraph(options, checkFile);
    const server = await graph.catch(error => { if (active === graph) active = undefined; throw error; });
    let rendered: string;
    try {
      const page = await server.ssrLoadModule('/' + file);
      const runtimeSpec = await resolveAstroPkg(root, '@astrojs/runtime').catch(() => '@astrojs/runtime');
      const runtime = await server.ssrLoadModule(runtimeSpec);
      rendered = await runtime.renderToString(page.default, { request: new Request(new URL(route, 'http://127.0.0.1')) });
    } catch (error) {
      // A change closed this graph mid-render. An error page would never subscribe to later reloads.
      if (active === graph) throw error;
      return render(file, parent, mount, revision);
    }
    const html = rendered.replace(/ data-vite-dev-id="[^"]*"/g, '')
      .replace(/<head\b[^>]*>|<html\b[^>]*>(?!\s*<head\b)|^<!DOCTYPE html>(?!\s*<html\b)/i, '$&<link rel="icon" href="data:,">');
    const script = '<script>(' + boardBridge.toString() + ')(' + JSON.stringify(parent) + ',' + JSON.stringify(mount) +
      ');document.documentElement.dataset.chortReady="true";</script>' +
      '<script type="module">import {createHotContext} from "/@vite/client";' +
      'const hot=createHotContext(location.pathname);hot.on("chort:astro-reload",()=>location.reload());hot.send("chort:mounted",{revision:' + revision + '});</script>';
    return /<\/body>/i.test(html) ? html.replace(/<\/body>/i, () => script + '</body>') : html + script;
  }
  async function checkFile(path: string) {
    await verifyRoot();
    if (!path.startsWith(root + sep)) throw Error('Astro module outside project or symlink');
    const real = await realpath(path);
    const inNodeModules = path.startsWith(join(root, 'node_modules') + sep);
    // Allow pnpm-style symlinks inside node_modules/ as long as their realpath stays inside root; reject all other symlinks.
    if (inNodeModules ? !real.startsWith(root + sep) : real !== path) throw Error('Astro module outside project or symlink');
  }
  async function clear() {
    const old = active;
    active = undefined;
    if (old) await old.then(server => server.close(), () => {});
  }
  return { render, clear };
}

async function resolveAstroPkg(root: string, name: string) {
  const astroDir = await realpath(join(root, 'node_modules/astro'));
  if (!astroDir.startsWith(root + sep)) throw Error('Install astro inside the trusted project');
  const file = await realpath(createRequire(join(astroDir, 'package.json')).resolve(name));
  if (!file.startsWith(root + sep)) throw Error('Install ' + name + ' inside the trusted project');
  return file;
}

async function openGraph({ root, vite, projectImport, forceStates }: Preview, checkFile: (path: string) => Promise<void>) {
  const astroImport = async (name: string) => {
    try { return await import(pathToFileURL(await resolveAstroPkg(root, name)).href); }
    catch { return projectImport(name); }
  };
  const { default: astro } = await astroImport('@astrojs/vite-plugin-astro') as typeof import('@astrojs/vite-plugin-astro');
  const { parse } = await astroImport('@astrojs/compiler-rs') as typeof import('@astrojs/compiler-rs');
  const guard: Plugin = {
    name: 'chort-astro', enforce: 'pre',
    async load(id) {
      const path = id.split('?')[0];
      if (isAbsolute(path)) await checkFile(path);
    },
    transform(code, id) {
      if (id.endsWith('.astro') && id.startsWith(root + sep) && !id.includes('/node_modules/')) {
        return attributeAstro(relative(root, id), code, parse);
      }
    },
  };
  // PostCSS inlines @imports without going through Vite's module load hook.
  const guardCss: CssPlugin = { postcssPlugin: 'chort-astro-imports', async OnceExit(_sheet, { result }) {
    for (const msg of result.messages) if (msg.type === 'dependency') await checkFile(msg.file);
  } };
  return vite.createServer({
    root, configFile: false, envDir: false, appType: 'custom', logLevel: 'silent', plugins: [guard, astro()],
    server: { middlewareMode: true, ws: false, hmr: false, watch: null, fs: { strict: true, allow: [root] } },
    css: { postcss: { plugins: [guardCss, forceStates] } }, resolve: { preserveSymlinks: true, tsconfigPaths: true },
    ssr: { noExternal: true }, optimizeDeps: { noDiscovery: true, include: [] },
  });
}
