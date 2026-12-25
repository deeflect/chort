import { readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import MagicString from 'magic-string';
import type { Plugin as CssPlugin } from 'postcss';
import type { Plugin } from 'vite';
import { boardBridge } from './bridge.ts';
import { digest, tokenFile } from './source.ts';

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

// Serialized into the static page. A save patches the page on screen, so nothing goes blank while the new one loads.
// Keep this function self-contained.
function refreshPage(hot: { on: (event: string, fn: () => void) => void; send: (event: string, data: object) => void }, first: number) {
  const own = (node: Node) => node.nodeName === 'SCRIPT' || node instanceof Element && node.hasAttribute('data-chort-bridge');
  const isSheet = (node: Node): node is HTMLLinkElement => node instanceof HTMLLinkElement && node.relList.contains('stylesheet');
  const patch = (from: Element, to: Element) => {
    for (const { name } of [...from.attributes]) if (!to.hasAttribute(name) && !name.startsWith('data-chort-')) from.removeAttribute(name);
    for (const { name, value } of to.attributes) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
    const skip = (node: Node) => own(node) || isSheet(node);
    const old = [...from.childNodes].filter(node => !skip(node)), next = [...to.childNodes].filter(node => !skip(node));
    const end = old.at(-1)?.nextSibling ?? from.firstChild;
    next.forEach((node, i) => {
      const was = old[i];
      if (!was) from.insertBefore(document.importNode(node, true), old.length ? end : null);
      else if (was.nodeName !== node.nodeName) was.replaceWith(document.importNode(node, true));
      else if (was instanceof Element) patch(was, node as Element);
      else if (was.nodeValue !== node.nodeValue) was.nodeValue = node.nodeValue;
    });
    for (const node of old.slice(next.length)) node.remove();
  };
  let running = false, again = false;
  const refresh = async () => {
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        const response = await fetch(location.href).catch(() => null);
        if (!response?.ok) continue; // half-written source: keep the last good page until the next save
        const page = new DOMParser().parseFromString(await response.text(), 'text/html');
        // New stylesheets load beside the old ones, which leave only once their replacements are in.
        const before = [...document.querySelectorAll('link')].filter(isSheet), loading: Promise<unknown>[] = [];
        for (const link of [...page.querySelectorAll('link')].filter(node => node.relList.contains('stylesheet'))) {
          const fresh = document.importNode(link), url = new URL(link.getAttribute('href') ?? '', location.href);
          url.searchParams.set('t', String(Date.now())); fresh.href = url.href;
          loading.push(new Promise(done => { fresh.onload = fresh.onerror = done; }));
          document.head.append(fresh);
        }
        await Promise.all(loading);
        patch(document.head, page.head); patch(document.body, page.body);
        for (const link of before) link.remove();
        hot.send('chort:mounted', { revision: Number(response.headers.get('X-Chort-Revision')) });
      } while (again);
    } finally { running = false; }
  };
  hot.on('chort:reload', () => { void refresh(); });
  hot.send('chort:mounted', { revision: first });
}

// One middleware-only module graph per trusted runner. Re-render for every request
// so a new mount, state or viewport never reuses another frame's HTML.
export function createAstroPreview(options: Preview) {
  const { root, verifyRoot } = options;
  let active: ReturnType<typeof openGraph> | undefined;
  async function render(file: string, parent: string, mount: string, revision: number, kind: 'board' | 'element' | 'component' = 'board', reference = false) {
    const allowed = kind === 'board'
      ? /^src\/pages\/(?:[\w-]+\/)*[\w-]+\.astro$/
      : /^src\/(?:pages|components|system)\/(?:[\w-]+\/)*[\w-]+\.astro$/;
    if (!allowed.test(file)) throw Error(kind === 'board' ? 'Expected a static Astro page' : 'Expected a static Astro page or component');
    await checkFile(join(root, file));
    await checkFile(join(root, 'node_modules/astro/package.json'));
    const route = file.startsWith('src/pages/')
      ? '/' + file.slice('src/pages/'.length, -'.astro'.length).replace(/(^|\/)index$/, '')
      : '/';
    const graph = active ??= openGraph(options, checkFile);
    const server = await graph.catch(error => { if (active === graph) active = undefined; throw error; });
    let rendered: string;
    const styleLinks: string[] = [];
    try {
      const page = await server.ssrLoadModule('/' + file);
      const runtimeSpec = await resolveAstroPkg(root, '@astrojs/runtime').catch(() => '@astrojs/runtime');
      const runtime = await server.ssrLoadModule(runtimeSpec);
      rendered = await runtime.renderToString(page.default, { request: new Request(new URL(route, 'http://127.0.0.1')) });
      if (kind !== 'board' && !/<html\b/i.test(rendered)) {
        // Component fragments render without an <html> shell; attach project stylesheets so tokens and base rules apply.
        const cssSet = new Set<string>();
        const token = await tokenFile(root);
        if (token) cssSet.add('/' + token.source);
        for (const entry of (await readdir(join(root, 'src/styles')).catch(() => [])).sort()) {
          if (entry.endsWith('.css')) cssSet.add('/src/styles/' + entry);
        }
        styleLinks.push(...cssSet);
      }
    } catch (error) {
      // A change closed this graph mid-render. An error page would never subscribe to later reloads.
      if (active === graph) throw error;
      return render(file, parent, mount, revision, kind, reference);
    }
    const clean = rendered.replace(/ data-vite-dev-id="[^"]*"/g, '');
    const html = /<html\b/i.test(clean) || kind === 'board'
      ? clean.replace(/<head\b[^>]*>|<html\b[^>]*>(?!\s*<head\b)|^<!DOCTYPE html>(?!\s*<html\b)/i, '$&<link rel="icon" href="data:,">')
      : (() => {
        const body = clean.replace(/^\s*<!DOCTYPE\b[^>]*>/i, '');
        const links = styleLinks.map(href => `<link rel="stylesheet" href="${href.replaceAll('"', '&quot;')}">`).join('');
        const stageCss = kind === 'element' && !reference
          ? '<style>html,body{margin:0;min-height:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100vh;width:100%;display:grid;grid-template-columns:minmax(0,1fr);place-items:safe center;padding:20px;box-sizing:border-box}#root>*{min-width:0;max-width:100%}</style>'
          : '<style>html,body{margin:0;min-height:100%;width:100%;background:var(--color-background,var(--background,var(--color-paper,transparent)));color:var(--color-foreground,var(--foreground,inherit))}#root{min-height:100%;width:100%;box-sizing:border-box}</style>';
        return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="icon" href="data:,">${links}${stageCss}</head><body><div id="root">${body}</div></body></html>`;
      })();
    const script = '<script>(' + boardBridge.toString() + ')(' + JSON.stringify(parent) + ',' + JSON.stringify(mount) +
      ');document.documentElement.dataset.chortReady="true";</script>' +
      '<script type="module">import {createHotContext} from "/@vite/client";' +
      'const hot=createHotContext(location.pathname);(' + refreshPage.toString() + ')(hot,' + revision + ');</script>';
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
