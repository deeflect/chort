import type ts from 'typescript';
import { createRequire } from 'node:module';
import { readFile, stat } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import type { LayerViolation, Manifest, SystemItemUsage, SystemUsage, UnregisteredRepeat } from '../../shared/code.ts';
import { localFile } from './manifest.ts';
import { sourceFiles } from './source.ts';

const require = createRequire(import.meta.url);
const CODE_EXT = /\.(?:[cm]?[jt]sx?)$/;
const TRY_EXTS = ['', '.tsx', '.ts', '.jsx', '.js', '/index.tsx', '/index.ts', '/index.jsx', '/index.js'];
const parsedFileCache = new Map<string, { mtimeMs: number; size: number; specs: string[] }>();

type PathAlias = { prefix: string; suffix: string; targets: string[] };

function parseAliases(raw: string): { baseUrl: string; aliases: PathAlias[] } {
  if (!raw.trim()) return { baseUrl: '', aliases: [] };
  try {
    const typescript = require('typescript') as typeof import('typescript');
    const parsed = typescript.parseConfigFileTextToJson('tsconfig.json', raw);
    const opts = (parsed.config?.compilerOptions ?? {}) as { baseUrl?: unknown; paths?: Record<string, unknown> };
    const baseUrl = typeof opts.baseUrl === 'string' ? opts.baseUrl.replace(/^\.\/|\/$/g, '') : '';
    const aliases: PathAlias[] = [];
    if (opts.paths && typeof opts.paths === 'object') {
      for (const [pat, targets] of Object.entries(opts.paths)) {
        if (!Array.isArray(targets)) continue;
        const star = pat.indexOf('*');
        aliases.push({
          prefix: star >= 0 ? pat.slice(0, star) : pat,
          suffix: star >= 0 ? pat.slice(star + 1) : '',
          targets: targets.filter((t): t is string => typeof t === 'string'),
        });
      }
    }
    return { baseUrl, aliases };
  } catch {
    return { baseUrl: '', aliases: [] };
  }
}

function resolveImport(fromFile: string, spec: string, fileSet: Set<string>, baseUrl: string, aliases: PathAlias[]): string | null {
  const tryBase = (candidate: string): string | null => {
    const norm = posix.normalize(candidate).replace(/^\.\//, '');
    if (norm.startsWith('../') || norm === '..') return null;
    for (const ext of TRY_EXTS) {
      const full = norm + ext;
      if (fileSet.has(full)) return full;
    }
    if (/\.[cm]?js$/.test(norm)) {
      const stem = norm.replace(/\.[cm]?js$/, '');
      for (const ext of ['.tsx', '.ts', '.jsx', '.js']) {
        if (fileSet.has(stem + ext)) return stem + ext;
      }
    }
    return null;
  };
  if (spec.startsWith('./') || spec.startsWith('../')) {
    return tryBase(posix.join(dirname(fromFile), spec));
  }
  if (spec.startsWith('/')) {
    return tryBase(spec.slice(1));
  }
  for (const alias of aliases) {
    if (!spec.startsWith(alias.prefix) || !spec.endsWith(alias.suffix)) continue;
    const mid = spec.slice(alias.prefix.length, spec.length - alias.suffix.length);
    for (const target of alias.targets) {
      const mapped = target.includes('*') ? target.replace('*', mid) : target;
      const hit = tryBase(baseUrl ? posix.join(baseUrl, mapped) : mapped);
      if (hit) return hit;
    }
  }
  return baseUrl ? tryBase(posix.join(baseUrl, spec)) : null;
}

function extractSpecifiers(file: string, code: string): string[] {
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

export async function analyzeSystemUsage(root: string, manifest: Manifest): Promise<SystemUsage> {
  const files = (await sourceFiles(root)).map(f => f.split('\\').join('/'));
  const fileSet = new Set(files);
  const tsconfigRaw = fileSet.has('tsconfig.json')
    ? await readFile(await localFile(root, 'tsconfig.json'), 'utf8').catch(() => '')
    : '';
  const { baseUrl, aliases } = parseAliases(tsconfigRaw);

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
      if (!/^(?:ui|components|sections)\/.+\.[jt]sx$/.test(file)) continue;
      if (registeredFiles.has(file)) continue;
      const usedBy = manifest.boards.filter(b => boardDeps.get(b.id)?.has(file)).map(b => b.id);
      if (usedBy.length >= 2) {
        unregisteredRepeats.push({
          source: file,
          usedBy,
          suggestedKind: file.startsWith('ui/') ? 'element' : 'component',
        });
      }
    }
  }

  // Enforce 3-tier dependency DAG (ui -> tokens/motion only; components -> ui; sections -> ui/components; boards -> never other boards).
  const tierOf = (file: string): 'ui' | 'components' | 'sections' | 'boards' | null => {
    if (/(?:^|\/)ui\/.+\.[jt]sx?$/.test(file)) return 'ui';
    if (/(?:^|\/)components\/.+\.[jt]sx?$/.test(file)) return 'components';
    if (/(?:^|\/)sections\/.+\.[jt]sx?$/.test(file)) return 'sections';
    if (/(?:^|\/)boards\/.+\.[jt]sx?$/.test(file)) return 'boards';
    return null;
  };
  const layerViolations: LayerViolation[] = [];
  for (const [file, deps] of importsOf) {
    const fromTier = tierOf(file);
    if (!fromTier) continue;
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

  // Dead modules in standalone bundles: TSX files under ui/, components/, sections/ not registered and never reached by any board.
  const orphanModules: string[] = [];
  if (!manifest.linkedRoot && manifest.boards.length > 0) {
    const allReachable = new Set<string>();
    for (const deps of boardDeps.values()) for (const f of deps) allReachable.add(f);
    for (const file of files) {
      if (!/^(?:ui|components|sections)\/.+\.[jt]sx$/.test(file)) continue;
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
