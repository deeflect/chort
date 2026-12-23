import type ts from 'typescript';
import { createRequire } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import type { AstroComponentUsage, LayerViolation, Manifest, SystemItemUsage, SystemUsage, UnregisteredRepeat } from '../../shared/code.ts';
import { isAstroSystemComponent } from '../../shared/project-nav.ts';
import { localFile } from './manifest.ts';
import { sourceFiles, tokenSources } from './source.ts';

const require = createRequire(import.meta.url);
const CODE_EXT = /\.(?:[cm]?[jt]sx?|astro)$/;
const TRY_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
const parsedFileCache = new Map<string, { mtimeMs: number; size: number; specs: string[] }>();

type PathAlias = { exact: boolean; prefix: string; suffix: string; targets: string[] };

export async function readTsconfig(root: string, rel: string): Promise<Record<string, unknown> | null> {
  const raw = await localFile(root, rel).then(path => readFile(path, 'utf8')).catch(() => '');
  if (!raw.trim()) return null;
  try {
    const typescript = require('typescript') as typeof import('typescript');
    const config = typescript.parseConfigFileTextToJson(rel, raw).config;
    return config && typeof config === 'object' ? config as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

// Root-relative path of a relative extends/references entry; package (node_modules) bases are skipped.
export function tsconfigRef(fromRel: string, ref: unknown, fileDefault: boolean): string | null {
  if (typeof ref !== 'string' || !/^\.\.?(?:\/|$)/.test(ref)) return null;
  let rel = posix.normalize(posix.join(posix.dirname(fromRel), ref));
  if (!rel.endsWith('.json')) rel = fileDefault ? rel + '.json' : posix.join(rel, 'tsconfig.json');
  return rel.startsWith('../') ? null : rel;
}

type TsconfigScope = { baseUrl?: string; paths?: PathAlias[]; refs: string[] };

export async function readAliases(root: string): Promise<{ baseUrl: string; aliases: PathAlias[] }> {
  const loaded = new Map<string, Promise<TsconfigScope>>(), loading = new Set<string>();
  // Effective baseUrl/paths of one config after `extends` (child overrides parent); targets become root-relative.
  const load = (rel: string): Promise<TsconfigScope> => {
    if (loading.has(rel) || (!loaded.has(rel) && loaded.size >= 32)) return Promise.resolve({ refs: [] });
    if (!loaded.has(rel)) loaded.set(rel, (async () => {
      loading.add(rel);
      try {
        const config = await readTsconfig(root, rel);
        if (!config) return { refs: [] };
        const dir = posix.dirname(rel) === '.' ? '' : posix.dirname(rel);
        let baseUrl: string | undefined, paths: PathAlias[] | undefined;
        for (const ext of [config.extends].flat()) {
          const parentRel = tsconfigRef(rel, ext, true);
          if (!parentRel) continue;
          const parent = await load(parentRel);
          baseUrl = parent.baseUrl ?? baseUrl;
          paths = parent.paths ?? paths;
        }
        const opts = (config.compilerOptions ?? {}) as { baseUrl?: unknown; paths?: Record<string, unknown> };
        if (typeof opts.baseUrl === 'string') baseUrl = posix.normalize(posix.join(dir, opts.baseUrl)).replace(/(.)\/$/, '$1');
        if (opts.paths && typeof opts.paths === 'object') {
          const from = baseUrl ?? dir;
          paths = Object.entries(opts.paths).filter(([, targets]) => Array.isArray(targets)).map(([pat, targets]) => {
            const star = pat.indexOf('*');
            return {
              exact: star < 0, prefix: star >= 0 ? pat.slice(0, star) : pat,
              suffix: star >= 0 ? pat.slice(star + 1) : '',
              targets: (targets as unknown[]).filter((t): t is string => typeof t === 'string').map(t => posix.join(from, t)),
            };
          });
        }
        const refs = Array.isArray(config.references)
          ? config.references.map(r => tsconfigRef(rel, (r as { path?: unknown } | null)?.path, false)).filter((r): r is string => !!r)
          : [];
        return { baseUrl, paths, refs };
      } finally { loading.delete(rel); }
    })());
    return loaded.get(rel)!;
  };
  let rootBase = '';
  const aliases: PathAlias[] = [];
  const queue = ['tsconfig.json'];
  for (let i = 0; i < queue.length; i++) {
    const { baseUrl, paths, refs } = await load(queue[i]);
    if (!rootBase && baseUrl) rootBase = baseUrl;
    if (paths) aliases.push(...paths);
    for (const ref of refs) if (!queue.includes(ref)) queue.push(ref);
  }
  return { baseUrl: rootBase, aliases };
}

export const matchesAlias = (spec: string, alias: PathAlias) => alias.exact ? spec === alias.prefix
  : spec.startsWith(alias.prefix) && spec.endsWith(alias.suffix) && spec.length >= alias.prefix.length + alias.suffix.length;

function* importCandidates(fromFile: string, spec: string, baseUrl: string, aliases: PathAlias[]) {
  function* expand(candidate: string) {
    const norm = posix.normalize(candidate);
    if (norm.startsWith('../') || norm === '..' || norm.split('/').includes('node_modules')) return;
    for (const ext of TRY_EXTS) yield norm + ext;
    if (/\.[cm]?js$/.test(norm)) {
      const stem = norm.replace(/\.[cm]?js$/, '');
      for (const ext of ['.tsx', '.ts', '.jsx', '.js']) yield stem + ext;
    }
  }
  if (spec.startsWith('./') || spec.startsWith('../')) return yield* expand(posix.join(dirname(fromFile), spec));
  if (spec.startsWith('/')) return yield* expand(spec.slice(1));
  for (const alias of aliases) {
    if (!matchesAlias(spec, alias)) continue;
    const mid = spec.slice(alias.prefix.length, spec.length - alias.suffix.length);
    for (const target of alias.targets) yield* expand(target.replace('*', () => mid));
  }
  if (baseUrl) yield* expand(posix.join(baseUrl, spec));
}

function resolveImport(fromFile: string, spec: string, fileSet: Set<string>, baseUrl: string, aliases: PathAlias[]): string | null {
  for (const path of importCandidates(fromFile, spec, baseUrl, aliases)) if (fileSet.has(path)) return path;
  return null;
}

function extractSpecifiers(file: string, code: string): string[] {
  if (file.endsWith('.astro')) code = /^\s*---[ \t]*\r?\n([\s\S]*?)^---[ \t]*\r?$/m.exec(code)?.[1] ?? '';
  const typescript = require('typescript') as typeof import('typescript');
  const kind = file.endsWith('.tsx') ? typescript.ScriptKind.TSX
    : file.endsWith('.jsx') ? typescript.ScriptKind.JSX
    : file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs') ? typescript.ScriptKind.JS
    : typescript.ScriptKind.TS;
  const ast = typescript.createSourceFile(file, code, typescript.ScriptTarget.Latest, false, kind);
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if (typescript.isImportDeclaration(node) && typescript.isStringLiteral(node.moduleSpecifier)) {
      if (!node.importClause?.isTypeOnly) specs.push(node.moduleSpecifier.text);
    } else if (typescript.isExportDeclaration(node) && node.moduleSpecifier && typescript.isStringLiteral(node.moduleSpecifier)) {
      if (!node.isTypeOnly) specs.push(node.moduleSpecifier.text);
    } else if (
      typescript.isCallExpression(node) &&
      node.expression.kind === typescript.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      typescript.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    node.forEachChild(visit);
  };
  visit(ast);
  return specs;
}

function reachable(start: string, graph: Map<string, Set<string>>): Set<string> {
  const seen = new Set<string>([start]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    for (const next of graph.get(queue[i]) ?? []) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

export async function importGraph(root: string) {
  const files = (await sourceFiles(root)).map(f => f.split('\\').join('/'));
  const fileSet = new Set(files);
  const { baseUrl, aliases } = await readAliases(root);

  const importsOf = new Map<string, Set<string>>();
  for (const file of files) {
    if (!CODE_EXT.test(file)) continue;
    const full = await localFile(root, file).catch(() => null);
    if (!full) continue;
    const info = await stat(full).catch(() => null);
    let specs: string[];
    const cached = info && parsedFileCache.get(full);
    if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
      specs = cached.specs;
    } else {
      const code = await readFile(full, 'utf8').catch(() => '');
      specs = extractSpecifiers(file, code);
      if (info) {
        if (parsedFileCache.size >= 4096) parsedFileCache.delete(parsedFileCache.keys().next().value!);
        parsedFileCache.set(full, { mtimeMs: info.mtimeMs, size: info.size, specs });
      }
    }
    const deps = new Set<string>();
    for (const spec of specs) {
      const target = resolveImport(file, spec, fileSet, baseUrl, aliases);
      if (target && target !== file) deps.add(target);
    }
    importsOf.set(file, deps);
  }
  return { files, fileSet, importsOf };
}

// Files a linked repo's boards and system items actually reach (plus tokens.css); the rest of the app is not ours to lint.
function scopeOf(manifest: Manifest, fileSet: Set<string>, importsOf: Map<string, Set<string>>) {
  const sheet = tokenSources.find(name => fileSet.has(name));
  const scope = new Set<string>(sheet ? [sheet] : []);
  const items = [...manifest.boards, ...manifest.system?.elements ?? [], ...manifest.system?.components ?? []];
  for (const start of items.flatMap(item => [item.module, ...'source' in item && item.source ? [item.source] : []])) {
    if (fileSet.has(start) && !scope.has(start)) for (const f of reachable(start, importsOf)) scope.add(f);
  }
  return scope;
}

// Root-relative file a module specifier points at, through the same aliases as the import graph.
export async function resolveLocalImport(root: string, fromFile: string, spec: string) {
  const { baseUrl, aliases } = await readAliases(root);
  // Probe only candidates for this import. Walking a checkout per inspector click is expensive.
  for (const path of importCandidates(fromFile, spec, baseUrl, aliases)) {
    if (CODE_EXT.test(path) && await localFile(root, path).catch(() => null)) return path;
  }
  return null;
}

export async function linkedScope(root: string, manifest: Manifest) {
  const { fileSet, importsOf } = await importGraph(root);
  return scopeOf(manifest, fileSet, importsOf);
}

// Boards that reach `file`, plus transitive importers that no board or system preview renders.
export async function fileConsumers(root: string, manifest: Manifest, file: string, graph?: Awaited<ReturnType<typeof importGraph>>) {
  const { fileSet, importsOf } = graph ?? await importGraph(root);
  if (!fileSet.has(file)) return null;
  const covered = new Set<string>(), boards: string[] = [];
  for (const b of manifest.boards) {
    if (!fileSet.has(b.module)) continue;
    const deps = reachable(b.module, importsOf);
    for (const f of deps) covered.add(f);
    if (deps.has(file)) boards.push(b.id);
  }
  for (const item of [...manifest.system?.elements ?? [], ...manifest.system?.components ?? []]) {
    if (fileSet.has(item.module)) for (const f of reachable(item.module, importsOf)) covered.add(f);
  }
  const reverse = new Map<string, string[]>();
  for (const [from, deps] of importsOf) for (const dep of deps) {
    const list = reverse.get(dep);
    if (list) list.push(from); else reverse.set(dep, [from]);
  }
  const seen = new Set<string>([file]), queue = [file], uncovered: string[] = [];
  while (queue.length) {
    const current = queue.shift()!;
    for (const from of reverse.get(current) ?? []) {
      if (seen.has(from)) continue;
      seen.add(from);
      if (!covered.has(from)) uncovered.push(from);
      queue.push(from);
    }
  }
  uncovered.sort();
  return { boards, uncovered };
}

export async function analyzeSystemUsage(root: string, manifest: Manifest): Promise<SystemUsage> {
  const { files, fileSet, importsOf } = await importGraph(root);
  const scope = manifest.linkedRoot ? scopeOf(manifest, fileSet, importsOf) : null;

  const boardDeps = new Map<string, Set<string>>();
  for (const b of manifest.boards) {
    boardDeps.set(b.id, fileSet.has(b.module) ? reachable(b.module, importsOf) : new Set());
  }

  const elements = manifest.system?.elements ?? [];
  const components = manifest.system?.components ?? [];
  const allSystem = [
    ...elements.map(e => ({ ...e, kind: 'element' as const })),
    ...components.map(c => ({ ...c, kind: 'component' as const })),
  ];

  const sourceToId = new Map<string, string>();
  const registeredFiles = new Set<string>();
  for (const item of allSystem) {
    const src = item.source ?? (!item.module.startsWith('system/') ? item.module : undefined);
    if (src) {
      if (!sourceToId.has(src)) sourceToId.set(src, item.id);
      registeredFiles.add(src);
    }
    registeredFiles.add(item.module);
  }

  const items: Record<string, SystemItemUsage> = {};
  const unusedItems: string[] = [];
  for (const item of allSystem) {
    const src = item.source ?? (!item.module.startsWith('system/') ? item.module : undefined);
    const missingSource = item.source ? !fileSet.has(item.source) : false;
    const usedBy = src && !missingSource
      ? manifest.boards.filter(b => boardDeps.get(b.id)?.has(src)).map(b => b.id)
      : [];
    const composes: string[] = [];
    if (src && !missingSource) {
      const deps = reachable(src, importsOf);
      deps.delete(src);
      for (const other of allSystem) {
        if (other.id === item.id) continue;
        const otherSrc = other.source ?? (!other.module.startsWith('system/') ? other.module : undefined);
        if (otherSrc && deps.has(otherSrc)) composes.push(other.id);
      }
    }
    items[item.id] = {
      id: item.id,
      kind: item.kind,
      ...(src ? { source: src } : {}),
      usedBy,
      composes,
      ...(missingSource ? { missingSource: true } : {}),
    };
    if (missingSource || (item.source && manifest.boards.length > 0 && usedBy.length === 0)) {
      unusedItems.push(item.id);
    }
  }

  const unregisteredRepeats: UnregisteredRepeat[] = [];
  if (manifest.boards.length >= 2) {
    for (const file of files) {
      if (!/(?:^|\/)(?:ui|components|sections)\/.+\.[jt]sx$/.test(file)) continue;
      if (registeredFiles.has(file)) continue;
      const usedBy = manifest.boards.filter(b => boardDeps.get(b.id)?.has(file)).map(b => b.id);
      if (usedBy.length >= 2) {
        unregisteredRepeats.push({
          source: file,
          usedBy,
          suggestedKind: /(?:^|\/)ui\//.test(file) ? 'element' : 'component',
        });
      }
    }
  }

  // Auto-discovered Astro components imported by at least one board populate System without manual chort.json entries.
  const astroComponents: AstroComponentUsage[] = [];
  for (const file of files) {
    if (!isAstroSystemComponent(file) || registeredFiles.has(file)) continue;
    const usedBy = manifest.boards.filter(b => boardDeps.get(b.id)?.has(file)).map(b => b.id);
    if (usedBy.length > 0) {
      astroComponents.push({ source: file, kind: /(?:^|\/)ui\//.test(file) ? 'element' : 'component', usedBy });
    }
  }

  // Enforce 3-tier dependency DAG (ui -> tokens/motion only; components -> ui; sections/screens -> ui/components; boards/pages -> never other boards/pages).
  const tierOf = (file: string): 'ui' | 'components' | 'sections' | 'boards' | null => {
    if (/(?:^|\/)ui\/.+\.(?:[jt]sx?|astro)$/.test(file)) return 'ui';
    if (/(?:^|\/)(?:sections|screens)\/.+\.(?:[jt]sx?|astro)$/.test(file)) return 'sections';
    if (/(?:^|\/)components\/.+\.(?:[jt]sx?|astro)$/.test(file)) return 'components';
    if (/(?:^|\/)(?:boards\/.+\.[jt]sx?|pages\/.+\.astro)$/.test(file)) return 'boards';
    return null;
  };
  const layerViolations: LayerViolation[] = [];
  for (const [file, deps] of importsOf) {
    const fromTier = tierOf(file);
    if (!fromTier || (scope && !scope.has(file))) continue;
    for (const target of deps) {
      const toTier = tierOf(target);
      if (!toTier) continue;
      if (fromTier === 'boards' && toTier === 'boards') {
        layerViolations.push({ file, target, rule: 'cross-board-import' });
      } else if (
        (fromTier === 'ui' && (toTier === 'components' || toTier === 'sections' || toTier === 'boards')) ||
        (fromTier === 'components' && (toTier === 'sections' || toTier === 'boards')) ||
        (fromTier === 'sections' && toTier === 'boards')
      ) {
        layerViolations.push({ file, target, rule: 'layer-violation' });
      }
    }
  }

  // Dead modules in standalone bundles: TSX/Astro component files not registered and never reached by any board.
  const orphanModules: string[] = [];
  if (!manifest.linkedRoot && manifest.boards.length > 0) {
    const allReachable = new Set<string>();
    for (const deps of boardDeps.values()) for (const f of deps) allReachable.add(f);
    for (const file of files) {
      if (!/^(?:ui|components|sections)\/.+\.[jt]sx$/.test(file) && !isAstroSystemComponent(file)) continue;
      if (registeredFiles.has(file) || allReachable.has(file)) continue;
      orphanModules.push(file);
    }
  }

  return {
    items,
    unregisteredRepeats,
    unusedItems,
    ...(layerViolations.length ? { layerViolations } : {}),
    ...(orphanModules.length ? { orphanModules } : {}),
    ...(astroComponents.length ? { astroComponents } : {}),
  };
}

export function systemUsageAnalyzer() {
  const cache = new Map<string, Promise<SystemUsage>>();
  return (root: string, manifest: Manifest, rev: string) => {
    const key = root + '\0' + rev + ':' + JSON.stringify([manifest.boards.map(b => [b.id, b.module]), manifest.system ?? null]);
    const saved = cache.get(key);
    if (saved) return saved;
    if (cache.size >= 32) cache.delete(cache.keys().next().value!);
    const result = analyzeSystemUsage(root, manifest);
    cache.set(key, result);
    result.catch(() => { if (cache.get(key) === result) cache.delete(key); });
    return result;
  };
}
