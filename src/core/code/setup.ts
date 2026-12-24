// Guided setup for an existing checkout: a read-only inspection, then one confirmed open.
import { execFile } from 'node:child_process';
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, isAbsolute, join, posix, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type ts from 'typescript';
import { z } from 'zod';
import { manifestSchema, sourcePath, type LocalPackage, type RepoCandidate, type RepoSetup } from '../../shared/code.ts';
import { searchDirs } from '../connect.ts';
import type { createFiles } from '../workspace/files.ts';
import type { createWorkspaceState, WorkspaceState } from '../workspace/state.ts';
import { identity, localFile } from './manifest.ts';
import { digest, replaceFile, sourceFiles, tokenFile } from './source.ts';

type Deps = { files: ReturnType<typeof createFiles>; state: ReturnType<typeof createWorkspaceState>; template: string; emitFiles?: () => void };

const require = createRequire(import.meta.url);
const run = promisify(execFile);
const INSTALL = ['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
const MANAGERS: Record<string, string> = { 'package-lock.json': 'npm install', 'pnpm-lock.yaml': 'pnpm install', 'yarn.lock': 'yarn install', 'bun.lock': 'bun install', 'bun.lockb': 'bun install' };
const ENTRIES = ['src/main.tsx', 'src/main.jsx', 'src/main.ts', 'src/main.js', 'src/index.tsx', 'src/index.jsx'];
const PROVIDERS = /^(?:react-router(?:-dom)?|@tanstack\/react-(?:query|router)|react-redux|@apollo\/client)$/;
// The linked bundle only lends its Vite 8 to repos on another major; the starter's own app files would be dead weight.
const KEEP = new Set(['package.json', 'package-lock.json', '.gitignore', 'chort.json']);
const MAX_FILES = 600, MAX_CANDIDATES = 200, MAX_SOURCE = 256 * 1024;

const exists = (path: string) => lstat(path).then(() => true, () => false);
const json = (path: string) => readFile(path, 'utf8').then(text => JSON.parse(text) as Record<string, any>).catch(() => null);
const cssImports = (file: string, code: string) => [...code.matchAll(/^\s*import\s+['"](\.{1,2}\/[^'"]+\.css)['"]/gm)].map(m => posix.join(posix.dirname(file), m[1]));

type Found = { export: string; name: string; inferred: boolean; required: [string, string | null][]; unknown: boolean };
// Exported components of one file, with the props a bare mount would leave unset.
function components(file: string, code: string): { found: Found[]; imports: string[] } {
  const t = require('typescript') as typeof ts;
  const ast = t.createSourceFile(file, code, t.ScriptTarget.Latest, true, file.endsWith('.jsx') ? t.ScriptKind.JSX : t.ScriptKind.TSX);
  const locals = new Map<string, ts.Node | undefined>(), types = new Map<string, ts.NodeArray<ts.TypeElement>>();
  const exported: [string, string][] = [], imports: string[] = [];
  const has = (node: ts.Node, kind: ts.SyntaxKind) => t.canHaveModifiers(node) && !!t.getModifiers(node)?.some(m => m.kind === kind);
  for (const node of ast.statements) {
    if (t.isImportDeclaration(node) && t.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
    else if (t.isInterfaceDeclaration(node)) types.set(node.name.text, node.members);
    else if (t.isTypeAliasDeclaration(node) && t.isTypeLiteralNode(node.type)) types.set(node.name.text, node.type.members);
    else if (t.isFunctionDeclaration(node)) {
      const local = node.name?.text ?? 'default';
      locals.set(local, node);
      if (has(node, t.SyntaxKind.ExportKeyword)) exported.push([has(node, t.SyntaxKind.DefaultKeyword) ? 'default' : local, local]);
    } else if (t.isVariableStatement(node)) {
      for (const d of node.declarationList.declarations) if (t.isIdentifier(d.name)) {
        locals.set(d.name.text, d.initializer);
        if (has(node, t.SyntaxKind.ExportKeyword)) exported.push([d.name.text, d.name.text]);
      }
    } else if (t.isExportAssignment(node) && !node.isExportEquals) {
      if (t.isIdentifier(node.expression)) exported.push(['default', node.expression.text]);
      else { locals.set('default', node.expression); exported.push(['default', 'default']); }
    } else if (t.isExportDeclaration(node) && !node.moduleSpecifier && node.exportClause && t.isNamedExports(node.exportClause)) {
      for (const e of node.exportClause.elements) exported.push([e.name.text, (e.propertyName ?? e.name).text]);
    }
  }
  const fn = (node: ts.Node | undefined, depth = 0): ts.SignatureDeclaration | undefined => {
    if (!node || depth > 3) return;
    if (t.isFunctionDeclaration(node) || t.isArrowFunction(node) || t.isFunctionExpression(node)) return node;
    // memo(...), forwardRef(...) and a re-exported local all lead to the function that takes the props.
    if (t.isCallExpression(node)) return fn(node.arguments[0], depth + 1);
    if (t.isIdentifier(node)) return fn(locals.get(node.text), depth + 1);
  };
  const fixture = (type: ts.TypeNode | undefined, name: string): string | null => {
    if (!type) return null;
    if (t.isUnionTypeNode(type)) return fixture(type.types[0], name);
    if (t.isLiteralTypeNode(type)) return type.literal.getText(ast);
    if (type.kind === t.SyntaxKind.StringKeyword) return JSON.stringify(name);
    if (type.kind === t.SyntaxKind.NumberKeyword) return '1';
    if (type.kind === t.SyntaxKind.BooleanKeyword) return 'false';
    if (t.isFunctionTypeNode(type)) return '() => {}';
    return t.isArrayTypeNode(type) ? '[]' : null;
  };
  const found: Found[] = [];
  for (const [name, local] of exported) {
    const decl = locals.get(local), body = fn(decl);
    if (!body && !(decl && (t.isCallExpression(decl) || t.isTaggedTemplateExpression(decl)))) continue;
    const display = name === 'default' ? (local === 'default' ? basename(file).replace(/\..*$/, '').replace(/[^A-Za-z0-9]/g, '') : local) : name;
    if (!/^[A-Z]\w*$/.test(display) || found.some(f => f.export === name)) continue;
    const param = body?.parameters[0], open = !param || !!param.questionToken || !!param.initializer;
    const members = open ? undefined : param.type && t.isTypeLiteralNode(param.type) ? param.type.members
      : param.type && t.isTypeReferenceNode(param.type) && t.isIdentifier(param.type.typeName) ? types.get(param.type.typeName.text) : undefined;
    const required = (members ?? []).flatMap((m): [string, string | null][] =>
      t.isPropertySignature(m) && !m.questionToken && t.isIdentifier(m.name) ? [[m.name.text, fixture(m.type, m.name.text)]] : []);
    found.push({ export: name, name: display, inferred: name === 'default' && local === 'default', required, unknown: !open && !members });
    if (found.length >= MAX_CANDIDATES) break;
  }
  return { found, imports };
}

export async function readSource(root: string, file: string) {
  const path = await localFile(root, file);
  return (await stat(path)).size > MAX_SOURCE ? undefined : readFile(path, 'utf8');
}

export async function scanComponents(root: string, all: string[], visit: (module: string, items: Found[], code: string, imports: string[]) => void | Promise<void>) {
  const depth = (file: string) => file.split('/').length;
  const modules = all.filter(file => /\.[jt]sx$/.test(file) && !/\.(?:test|spec|stories)\.[jt]sx$/.test(file) && sourcePath.safeParse(file).success)
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  let count = 0, truncated = modules.length > MAX_FILES;
  for (const module of modules.slice(0, MAX_FILES)) {
    const code = await readSource(root, module).catch(() => undefined);
    if (code === undefined) { truncated = true; continue; }
    const { found, imports } = components(module, code);
    if (!found.length) continue;
    await visit(module, found.slice(0, MAX_CANDIDATES - count), code, imports);
    count += found.length;
    if (count >= MAX_CANDIDATES) return true;
  }
  return truncated;
}

function wrapper(module: string, item: Found, css: string[], providers: string[]) {
  const tsx = module.endsWith('.tsx'), dir = module.startsWith('src/') ? 'src/chort' : 'chort';
  const rel = (to: string) => { const path = posix.relative(dir, to); return path.startsWith('.') ? path : './' + path; };
  const from = JSON.stringify(rel(module).replace(/\.[jt]sx$/, ''));
  const attrs = item.required.map(([name, value]) => ` ${name}={${value ?? (tsx ? 'undefined as never' : 'undefined')}}`).join('');
  const code = [
    `// Chort board for ${item.name} in ${module}. Chort mounts the default export with no props.`,
    ...item.unknown || item.required.some(([, value]) => value === null) ? ['// TODO: replace the placeholder props with realistic fixture data.'] : [],
    ...providers.length ? [`// TODO: wrap the screen in the providers it needs (${providers.join(', ')}).`] : [],
    ...css.map(file => `import ${JSON.stringify(rel(file))};`),
    item.export === 'default' ? `import ${item.name} from ${from};` : `import { ${item.export} } from ${from};`,
    '',
    `export default function ${item.name}Board() {`,
    `  return <${item.export === 'default' ? item.name : item.export}${attrs} />;`,
    '}',
    '',
  ].join('\n');
  return { path: `${dir}/${item.name}.board.${tsx ? 'tsx' : 'jsx'}`, code };
}

// What project mode would run in a folder, read from disk without running any of it.
export async function astroSurface(root: string, declared?: Record<string, string>) {
  const pkg = declared ? null : await json(join(root, 'package.json'));
  const config = (await readdir(root)).find(file => /^astro\.config\.(?:[cm]?js|[cm]?ts)$/.test(file)) ?? null;
  return { config, packages: Object.keys(declared ?? { ...pkg?.dependencies, ...pkg?.devDependencies }).filter(name => /^@astrojs\/(?!check$|ts-plugin$|language-server$)|astro-/.test(name)).sort() };
}

// Folders outside the checkout that its package.json loads as local packages, and theirs in turn.
async function localPackages(root: string) {
  const found: RepoSetup['packages'] = [], within = (dir: string, path: string) => (path + sep).startsWith(dir === sep ? dir : dir + sep);
  async function visit(dir: string) {
    const pkg = await json(join(dir, 'package.json'));
    for (const [name, spec] of Object.entries<unknown>({ ...pkg?.dependencies, ...dir === root && pkg?.devDependencies })) {
      const local = typeof spec === 'string' && /^(file|link|portal|workspace):(.*)$/.exec(spec);
      if (!local || name.split('/').includes('..')) continue;
      // What Node would load first; the declared path stands in before packages are installed.
      let target = '';
      for (let at = dir; !target; at = dirname(at)) {
        target = await realpath(join(at, 'node_modules', name)).catch(() => '');
        if (at === dirname(at)) break;
      }
      target ||= await realpath(join(root, 'node_modules', name)).catch(() => '');
      if (!target && (local[1] !== 'workspace' || local[2].startsWith('.'))) target = await realpath(resolve(dir, local[2])).catch(() => '');
      const stamp = target && await identity(target).catch(() => '');
      // A folder that contains the checkout would open far more than one package.
      if (!stamp || within(root, target) || within(target, root) || found.some(p => p.root === target)) continue;
      found.push({ name, root: target, identity: stamp });
      await visit(target);
    }
  }
  await visit(root);
  return found.sort((a, b) => a.root.localeCompare(b.root));
}
const isNativeAstro = (declared: Record<string, string>, installed?: string) => !!declared.astro && /^7(?:\.|$)/.test(installed ?? declared.astro.match(/\d+/)?.[0] ?? '7');
// What linking this checkout lets it run. Undefined when it cannot be told or, for a native Astro site, is not used.
export async function linkPackages(root: string) {
  const pkg = await json(join(root, 'package.json'));
  if (!pkg || isNativeAstro({ ...pkg.dependencies, ...pkg.devDependencies }, (await json(join(root, 'node_modules/astro/package.json')))?.version)) return;
  return toGrant(await localPackages(root));
}
const toGrant = (packages: RepoSetup['packages']) => packages.map(({ root, identity }) => ({ root, identity }));
// The approval belongs to the checkout, so every project linked to it runs with the same folders.
export function grantPackages(s: WorkspaceState, setup: Pick<RepoSetup, 'root' | 'identity' | 'project'> & { packages: LocalPackage[] }) {
  if (setup.project) return; // Packages are not listed for a native Astro site, so an empty list there revokes nothing.
  const grants = Object.values(s.codeTrust ?? {}).filter(g => g.link?.root === setup.root && g.link.identity === setup.identity);
  for (const { link } of grants) if (setup.packages.length) link!.packages = setup.packages.map(({ root, identity }) => ({ root, identity })); else delete link!.packages;
}

export async function inspectRepo(deps: Pick<Deps, 'files' | 'state'>, input: string): Promise<RepoSetup> {
  const path = input.trim().replace(/^~(?=\/|$)/, homedir());
  if (!isAbsolute(path)) throw Error('Enter the full path to the project folder');
  const root = await realpath(path).catch(() => { throw Error('No folder at ' + path); });
  const stamp = await identity(root);
  const pkg = await json(join(root, 'package.json'));
  const declared: Record<string, string> = { ...pkg?.dependencies, ...pkg?.devDependencies };
  const name = basename(root).replace(/\.\.+|^\.|[\\\0]/g, '').trim();
  const astro = !!declared.astro;
  const setup: RepoSetup = {
    root, identity: stamp, name: name && name !== 'archive' ? name : 'React project', limits: [], existing: [], packages: [], candidates: [], truncated: false,
    deps: { ready: false, command: '', auto: false },
    blockers: !pkg ? ['No package.json in this folder. Choose the folder that holds the app’s package.json.'] : [
      ...astro || declared.react ? [] : ['package.json does not list react.'],
      ...astro || declared.vite ? [] : ['Choose an Astro site or a React app built with Vite.'],
    ],
  };
  if (setup.blockers.length) return setup;

  const installed = async (name: string) => (await json(join(root, 'node_modules', name, 'package.json')))?.version as string | undefined;
  const [react, reactDom, vite, astroVersion] = await Promise.all(['react', 'react-dom', 'vite', 'astro'].map(installed));
  const hasReact = !!declared.react && !!declared['react-dom'];
  const native = isNativeAstro(declared, astroVersion);
  if (astro) {
    setup.limits.push(native
      ? 'Astro 7 pages under src/pages preview as static markup by default: no project config, integrations, client islands or bundled scripts, and type checks cover TS and TSX files only. The project option below runs this site’s own Astro dev server instead. Dynamic routes are unavailable either way.'
      : 'Native page preview requires Astro 7. You can open React exports separately.');
    if (!native && !hasReact) setup.blockers.push('This site needs Astro 7 for native page preview.');
  }
  if (native) setup.project = await astroSurface(root, declared);
  else setup.packages = await localPackages(root);
  if (native ? astroVersion : react && reactDom) setup.deps.ready = true;
  else {
    for (let dir = dirname(root); dir !== dirname(dir); dir = dirname(dir)) if ((await json(join(dir, 'package.json')))?.workspaces || await exists(join(dir, 'pnpm-workspace.yaml'))) {
      setup.blockers.push('This folder belongs to a monorepo workspace, which installs packages in a parent folder. Chort runs only code inside the chosen folder, so hoisted workspaces are not supported yet.');
      return setup;
    }
    const lock = (await Promise.all(Object.keys(MANAGERS).map(async file => await exists(join(root, file)) ? file : ''))).find(Boolean) ?? '';
    // npm ci replaces node_modules, so it only runs for a checkout that has none.
    const auto = lock === 'package-lock.json' && !await exists(join(root, 'node_modules'));
    setup.deps = { ready: false, auto, command: auto ? 'npm ' + INSTALL.join(' ') : MANAGERS[lock] ?? 'npm install' };
  }

  const config = (await readdir(root)).find(file => /^vite\.config\.[cm]?[jt]s$/.test(file));
  if (config) setup.limits.push(`Chort runs its own Vite preview and does not load ${config}. Paths from tsconfig work. Custom plugins, aliases set only in the Vite config, define values and .env files do not.`);
  if (/\d+/.exec(vite ?? (setup.deps.ready ? '' : declared.vite))?.[0] !== '8') setup.limits.push('This repo is not on Vite 8. The preview borrows Vite 8 from the new Chort project folder and installs it there on first run, which needs a network connection.');
  if (declared.tailwindcss && !declared['@tailwindcss/vite']) setup.limits.push('Tailwind compiles in the preview only through @tailwindcss/vite, which this repo does not list. Utility classes will be missing.');

  const trust = deps.state.get().codeTrust ?? {};
  for (const info of await deps.files.list()) if (info.kind === 'code' && !info.archived) {
    const bundle = await realpath(deps.files.path(info.file)).then(identity, () => '');
    const link = trust[bundle]?.link;
    if (link?.root !== root) continue;
    setup.existing.push({ file: info.file, name: info.name });
    if (!native && link.identity === stamp && JSON.stringify(link.packages ?? []) !== JSON.stringify(toGrant(setup.packages))) setup.unapproved = true;
  }

  const lock = setup.deps.auto ? digest(await readFile(join(root, 'package-lock.json'))) : '';
  const astroConfigHash = setup.project?.config ? digest(await readFile(join(root, setup.project.config)).catch(() => '')) : '';
  const packages = digest(JSON.stringify([pkg, setup.deps, lock, setup.limits, setup.project ?? null, astroConfigHash, setup.packages]));
  const all = await sourceFiles(root), known = new Set(all), tokens = (await tokenFile(root))?.source;
  const entry = ENTRIES.find(file => known.has(file));
  // Styles the app's entry loads that neither the preview nor the chosen file would.
  const entryCss = entry ? cssImports(entry, await readSource(root, entry) ?? '').filter(file => file !== tokens && known.has(file)) : [];
  if (native) {
    const pages = all.filter(file => /^src\/pages\/(?:[A-Za-z0-9-][\w-]*\/)*[A-Za-z0-9-][\w-]*\.astro$/.test(file) && sourcePath.safeParse(file).success);
    pages.sort((a, b) => Number(b === 'src/pages/index.astro') - Number(a === 'src/pages/index.astro'));
    setup.truncated = pages.length > MAX_CANDIDATES;
    for (const module of pages.slice(0, MAX_CANDIDATES)) {
      const code = await readSource(root, module).catch(() => undefined);
      if (code === undefined) { setup.truncated = true; continue; }
      const name = module.slice('src/pages/'.length, -'.astro'.length);
      const candidate: RepoCandidate = { plan: '', module, export: 'default', name, reasons: [] };
      candidate.plan = digest(JSON.stringify([packages, code, candidate]));
      setup.candidates.push(candidate);
    }
    if (!hasReact || (setup.deps.ready && !(react && reactDom))) return setup;
  }
  const truncated = await scanComponents(root, all, async (module, found, code, imports) => {
    const own = new Set(cssImports(module, code)), css = entryCss.filter(file => !own.has(file));
    const providers = imports.filter(spec => PROVIDERS.test(spec));
    for (const item of found) {
      if (setup.candidates.length >= MAX_CANDIDATES) { setup.truncated = true; return; }
      const reasons = [
        ...item.required.length ? [`Takes required props (${item.required.map(([prop]) => prop).join(', ')}). Chort mounts an export with no props, so it needs fixture values.`] : [],
        ...item.unknown ? ['Takes props Chort could not read from this file. Check what the wrapper passes.'] : [],
        ...css.length ? [`${css.join(', ')} is loaded only by ${entry}. The wrapper imports it so global styles apply.`] : [],
        ...providers.length ? [`Imports ${providers.join(', ')}. If the screen reads from a provider, add it in the wrapper.`] : [],
      ];
      const candidate: RepoCandidate = { plan: '', module, export: item.export, name: item.name, reasons };
      if (reasons.length) { const file = wrapper(module, item, css, providers); candidate.wrapper = { ...file, exists: await exists(join(root, file.path)) }; }
      candidate.plan = digest(JSON.stringify([packages, code, candidate]));
      setup.candidates.push(candidate);
    }
  });
  setup.truncated ||= truncated;
  return setup;
}

const openArgs = z.object({ astro: z.boolean().optional(), project: z.boolean().optional(), plan: z.string().min(1), root: z.string().min(1), identity: z.string().min(1), module: sourcePath, export: z.string().min(1), wrapper: z.boolean().optional(), install: z.boolean().optional(), trust: z.literal(true) });

// Everything this writes was listed by inspectRepo and confirmed by the caller: packages, one new wrapper file, one new bundle.
export async function openRepo(deps: Deps, input: unknown) {
  const a = openArgs.parse(input);
  const setup = await inspectRepo(deps, a.root), { root } = setup;
  if (setup.identity !== a.identity) throw Error('This folder changed since you confirmed it. Check it again.');
  if (setup.blockers.length) throw Error(setup.blockers[0]);
  const pick = setup.candidates.find(c => c.module === a.module && c.export === a.export);
  if (!pick) throw Error(`${a.module} no longer exports ${a.export}`);
  const native = pick.module.endsWith('.astro');
  if (native && !a.astro) throw Error('Confirm that this project can run Astro server code first.');
  if (a.project && !native) throw Error('Only an Astro page can run the project’s Astro config and integrations.');
  if (a.wrapper && !pick.wrapper) throw Error('This export needs no wrapper');
  if (a.wrapper && pick.wrapper!.exists) throw Error(`${pick.wrapper!.path} already exists and was left unchanged. Choose it from the list instead.`);
  if (!setup.deps.ready && (!a.install || !setup.deps.auto)) throw Error(`Install this repo’s packages first: ${setup.deps.command}`);
  if (a.plan !== pick.plan) throw Error('The project changed since the preview. Check it again.');
  let installed = false;
  if (!setup.deps.ready) {
    await run('npm', INSTALL, { cwd: root, timeout: 300_000, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH: searchDirs(process.env, homedir()).join(delimiter) } })
      .catch(error => { throw Error('npm ci failed: ' + String((error as { stderr?: string }).stderr || (error as Error).message).trim().slice(-600)); });
    if (await identity(root) !== setup.identity || !setup.project && JSON.stringify(await localPackages(root)) !== JSON.stringify(setup.packages)) throw Error('This folder changed during installation. Check it again.');
    if (native && !(await json(join(root, 'node_modules/astro/package.json')))?.version?.startsWith('7.')) throw Error('Native page preview requires Astro 7. Check the folder again.');
    installed = true;
  }
  const wrote: string[] = [];
  let board = { module: pick.module, export: pick.export };
  let wrapperTarget: string | undefined;
  let info: Awaited<ReturnType<Deps['files']['createCode']>> | undefined;
  try {
    if (a.wrapper) {
      const target = join(root, pick.wrapper!.path), parent = dirname(target);
      // Checked before anything is created: neither src/ nor src/chort may be a link out of the repo.
      for (const dir of [dirname(parent), parent]) if (await exists(dir) && await realpath(dir) !== dir) throw Error('The wrapper folder leads outside this repo');
      await mkdir(parent, { recursive: true });
      await writeFile(target, pick.wrapper!.code, { flag: 'wx' });
      wrapperTarget = target;
      wrote.push(pick.wrapper!.path);
      board = { module: pick.wrapper!.path, export: 'default' };
    }
    info = await deps.files.createCode(setup.name, deps.template);
    const dir = await realpath(deps.files.path(info.file));
    for (const entry of await readdir(dir)) if (!KEEP.has(entry)) await rm(join(dir, entry), { recursive: true });
    const id = pick.name.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-/, '').toLowerCase().slice(0, 80) || 'page';
    const manifest = manifestSchema.parse({ version: 1, linkedRoot: 'repo', boards: [{ id, name: pick.name, ...board, viewports: [{ width: 1280, height: 800 }, { width: 390, height: 844 }] }] });
    // Swapped in one rename: the file list reads this manifest as soon as the bundle exists.
    const path = join(dir, 'chort.json');
    if (!await replaceFile(path, JSON.stringify(manifest, null, 2) + '\n', await readFile(path, 'utf8'))) throw Error('Manifest changed');
    const stamp = await identity(dir);
    await deps.state.update(s => { (s.codeTrust ??= {})[stamp] = { identity: stamp, link: { alias: 'repo', root, identity: setup.identity, ...(native && { astro: true as const }), ...(native && a.project && { project: true as const }) } }; grantPackages(s, setup); });
  } catch (error) {
    if (wrapperTarget) await rm(wrapperTarget, { force: true }).catch(() => {});
    if (info) await rm(deps.files.path(info.file), { recursive: true, force: true }).catch(() => {});
    deps.emitFiles?.();
    throw error;
  }
  deps.emitFiles?.();
  return { file: info.file, wrote, installed };
}

const packageArgs = z.object({ root: z.string().min(1), identity: z.string().min(1), packages: z.array(z.object({ root: z.string(), identity: z.string() })) });
// For projects that are already linked: approves exactly the folders the wizard listed.
export async function approvePackages(deps: Deps, input: unknown) {
  const a = packageArgs.parse(input), setup = await inspectRepo(deps, a.root);
  if (setup.blockers.length) throw Error(setup.blockers[0]);
  if (setup.identity !== a.identity || JSON.stringify(toGrant(setup.packages)) !== JSON.stringify(a.packages)) throw Error('This folder changed since you confirmed it. Check it again.');
  await deps.state.update(s => grantPackages(s, setup));
  return { root: setup.root, files: setup.existing.map(e => e.file) };
}
