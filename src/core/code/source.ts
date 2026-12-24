import type { CodeToken } from '../../shared/code.ts';
import { isShadcnColorToken } from '../../shared/tokens.ts';
import type ts from 'typescript';
import { createRequire } from 'node:module';
import { readFileSync, renameSync } from 'node:fs';
import MagicString from 'magic-string';
import { createHash, randomUUID } from 'node:crypto';
import { link, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import postcss from 'postcss';
import { localFile } from './manifest.ts';

export const digest = (source: string | Buffer) => createHash('sha256').update(source).digest('hex');
const require = createRequire(import.meta.url);
export function jsx(file: string, code: string) {
  const ts = require('typescript') as typeof import('typescript');
  const ast = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true, file.endsWith('.jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.TSX);
  return { ts, ast };
}
export function walk(node: ts.Node, visit: (node: ts.Node) => void) {
  visit(node);
  node.forEachChild(child => walk(child, visit));
}

export function attributeSource(file: string, code: string, alias: (spec: string) => boolean = () => false) {
  const { ts, ast } = jsx(file, code), output = new MagicString(code);
  const hash = digest(code);
  const local = new Set(ast.statements.flatMap(s => {
    const clause = ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && (/^(?:\.{1,2}|[@~])?\//.test(s.moduleSpecifier.text) || alias(s.moduleSpecifier.text)) && !s.importClause?.isTypeOnly ? s.importClause : undefined;
    const named = clause?.namedBindings && ts.isNamedImports(clause.namedBindings) ? clause.namedBindings.elements.filter(e => !e.isTypeOnly).map(e => e.name.text) : [];
    return clause?.name ? [clause.name.text, ...named] : named;
  }));
  walk(ast, node => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    if (ts.isIdentifier(node.tagName) && !/^[a-z]/.test(node.tagName.text) && local.has(node.tagName.text)) {
      // The owning fiber keeps this prop, so a picked element maps to the exact call that rendered it.
      const { line, character } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
      output.appendLeft(node.attributes.end, ' data-chort-call={' + JSON.stringify(file + ':' + (line + 1) + ':' + (character + 1) + '#' + hash) + '}');
      return;
    }
    if (!ts.isIdentifier(node.tagName) || !/^[a-z]/.test(node.tagName.text)) return;
    if (node.attributes.properties.some(p => ts.isJsxAttribute(p) && p.name.getText(ast) === 'data-chort-src')) return;
    const { line, character } = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    const child = ts.isJsxElement(node.parent) && node.parent.children.length === 1 ? node.parent.children[0] : null;
    const source = file + ':' + (line + 1) + ':' + (character + 1);
    let attributes = ' data-chort-src={' + JSON.stringify(source) + '}';
    if (child && ts.isJsxText(child)) attributes += ' data-chort-literal=' + JSON.stringify(hash);
    else attributes += ' data-chort-hash="' + hash + '"';
    if (child && ts.isJsxExpression(child)) attributes += ' data-chort-expression={' + JSON.stringify(child.getText(ast).slice(0,240)) + '}';
    output.appendLeft(node.attributes.end, attributes);
  });
  return { code: output.toString(), map: output.generateMap({ source: file, includeContent: true, hires: true }) };
}

// Keep the original intact when reparsing, conflict detection or the filesystem fails.
export async function replaceFile(path: string, data: string, previous?: string) {
  const temp = join(dirname(path), '.chort-' + randomUUID() + '.tmp');
  try {
    const mode = await stat(path).then(s => s.mode, () => 0o600);
    await writeFile(temp, data, { flag: 'wx', mode });
    if (previous === undefined) {
      try { await link(temp,path); }
      catch (e) { if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false; throw e; }
    } else {
      // No yield between compare and rename: linked bundles can edit the same physical source.
      if (readFileSync(path,'utf8') !== previous) return false;
      renameSync(temp,path);
    }
    return true;
  } finally { await rm(temp, { force: true }); }
}

export function parseAnchor(source: string, review = false) {
  const match = /^(.+\.(?:tsx|jsx|astro)):(\d+):(\d+)$/.exec(source);
  if (!match || (!review && match[1].endsWith('.astro')) || Number(match[2]) < 1 || Number(match[3]) < 1) throw Error('Invalid JSX source');
  return { file: match[1], line: Number(match[2]), column: Number(match[3]) };
}

export async function editText(root: string, source: string, hash: string, text: string) {
  const { file, line, column } = parseAnchor(source);
  const path = await localFile(root, file), code = await readFile(path, 'utf8');
  if (digest(code) !== hash) return { conflict: true };
  const { ts, ast } = jsx(file, code);
  const targets: {start:number;end:number}[] = [];
  walk(ast, node => {
    if (!ts.isJsxElement(node) || node.children.length > 1 || node.children.length === 1 && !ts.isJsxText(node.children[0])) return;
    const pos = ast.getLineAndCharacterOfPosition(node.openingElement.getStart(ast));
    if (pos.line + 1 === line && pos.character + 1 === column) targets.push({ start:node.openingElement.end, end:node.closingElement.getStart(ast) });
  });
  if (targets.length !== 1 || (ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) return { conflict: true };
  const escaped = text.replace(/[&<>{}]/g, c => '&#' + c.charCodeAt(0) + ';');
  const updated = code.slice(0, targets[0].start) + escaped + code.slice(targets[0].end);
  return await replaceFile(path, updated, code) ? { hash: digest(updated), conflict: false } : { conflict: true };
}

export async function sourceFiles(root: string) {
  const files: string[] = [];
  async function visit(dir: string) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (dir === root && entry.name === 'comments.json') continue;
      if (entry.name.startsWith('.') || ['node_modules','dist','build','coverage'].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await visit(path);
      else if (entry.isFile() && /\.(?:[cm]?[jt]sx?|astro|css|html|json|ya?ml|svg|woff2?|png|jpe?g|webp)$/.test(entry.name)) files.push(relative(root, path));
    }
  }
  await visit(root);
  return files.sort();
}

export const tokenSources = ['tokens.css', 'src/tokens.css', 'styles/tokens.css', 'src/styles/tokens.css', 'src/app/globals.css', 'app/globals.css', 'src/globals.css', 'src/index.css'];

export async function tokenFile(root: string) {
  for (const source of tokenSources) {
    try { return { source, path: await localFile(root, source) }; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}

// Bind the edit to both the stylesheet and the declaration's scope.
const tokenHash = (source: string, css: string) => digest(source === 'tokens.css' ? css : source + '\0' + css);
function themeDeclaration(decl: postcss.Declaration) {
  const parent = decl.parent;
  let container = parent?.parent;
  while (container?.type === 'atrule' && container.name === 'layer') container = container.parent;
  if (container?.type !== 'root') return;
  if (parent?.type === 'atrule' && parent.name === 'theme') return '';
  if (parent?.type !== 'rule') return;
  const themes = parent.selectors.map(selector => {
    if (selector === ':root') return '';
    if (selector === '.dark' || selector === '.light') return selector.slice(1);
    return /^(?::root)?\[data-theme=(["']?)([\w-]+)\1\]$/.exec(selector)?.[2];
  });
  // Chort's shadcn export uses [data-theme="dark"], .dark for the same declaration.
  return themes.every(theme => theme === themes[0]) ? themes[0] : undefined;
}

const isThemeAtRule = (decl: postcss.Declaration) => decl.parent?.type === 'atrule' && decl.parent.name === 'theme';
const isVarAlias = (value: string) => /^var\(\s*--[\w-]+(?:\s*,[\s\S]+)?\s*\)$/.test(value.trim());
const COLOR_LITERAL = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})\b|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;

function isColorToken(name: string, value: string, lookup: Map<string, string>, seen = new Set<string>()): boolean {
  if (name.startsWith('--color-') || isShadcnColorToken(name) || COLOR_LITERAL.test(value)) return true;
  if (seen.has(name)) return false;
  seen.add(name);
  const ref = /^var\(\s*(--[\w-]+)(?:\s*,\s*([\s\S]+))?\s*\)$/.exec(value);
  if (!ref) return false;
  const target = lookup.get(ref[1]);
  if (target !== undefined && isColorToken(ref[1], target, lookup, seen)) return true;
  if (ref[1].startsWith('--color-') || isShadcnColorToken(ref[1])) return true;
  if (ref[2] && COLOR_LITERAL.test(ref[2].trim())) return true;
  return false;
}

function tokenGroup(name: string, value: string, lookup: Map<string, string>): CodeToken['group'] {
  if (isColorToken(name, value, lookup)) return 'Colors';
  if (/^--radius/.test(name)) return 'Radius';
  if (/^--(?:font|text|leading|tracking|type)/.test(name)) return 'Type';
  if (/^--(?:spacing|space|gap)/.test(name)) return 'Spacing';
  if (/^--(?:ease|dur|animate)/.test(name)) return 'Motion';
  return 'Other';
}

async function tokenUses(root: string, names?: string[]) {
  const uses = new Map<string,number>();
  const tw = (names ?? []).flatMap(name => {
    const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (name.startsWith('--color-')) return [[name, new RegExp(`(?<![\\w-])(?:bg|text|border|ring|outline|fill|stroke|accent|caret|decoration|divide|from|via|to)-${esc(name.slice(8))}(?![\\w-])`, 'g')] as const];
    if (name.startsWith('--radius-')) return [[name, new RegExp(`(?<![\\w-])rounded(?:-[trblse]{1,2})?-${esc(name.slice(9))}(?![\\w-])`, 'g')] as const];
    if (name.startsWith('--font-')) return [[name, new RegExp(`(?<![\\w-])font-${esc(name.slice(7))}(?![\\w-])`, 'g')] as const];
    if (name.startsWith('--shadow-')) return [[name, new RegExp(`(?<![\\w-])shadow-${esc(name.slice(9))}(?![\\w-])`, 'g')] as const];
    return [];
  });
  for (const file of await sourceFiles(root)) {
    if (!/\.(?:css|[cm]?[jt]sx?|astro|html|svg)$/.test(file)) continue;
    const code = await readFile(await localFile(root, file), 'utf8');
    for (const [,name] of code.matchAll(/var\(\s*(--[\w-]+)(?=\s*[,\)])/g)) uses.set(name,(uses.get(name) ?? 0) + 1);
    if (file !== 'tokens.css' && /\.(?:[jt]sx|astro|html)$/.test(file)) {
      for (const [name, pattern] of tw) {
        const hits = code.match(pattern)?.length ?? 0;
        if (hits) uses.set(name, (uses.get(name) ?? 0) + hits);
      }
    }
  }
  return uses;
}

export function parseTokens(css: string) {
  const raw: { name: string; value: string; theme: string; themeAlias: boolean }[] = [];
  const concrete = new Set<string>();
  postcss.parse(css).walkDecls(/^--[\w-]+$/, decl => {
    const theme = themeDeclaration(decl);
    if (theme === undefined) return;
    const value = decl.value.trim();
    const themeAlias = isThemeAtRule(decl) && isVarAlias(value);
    if (!themeAlias) concrete.add(`${theme}\0${decl.prop}`);
    raw.push({ name: decl.prop, value, theme, themeAlias });
  });
  const kept = raw.filter(item => !(item.themeAlias && concrete.has(`${item.theme}\0${item.name}`)));
  const baseLookup = new Map<string, string>();
  const themeLookups = new Map<string, Map<string, string>>();
  for (const item of kept) {
    if (!item.theme) baseLookup.set(item.name, item.value);
    else {
      const map = themeLookups.get(item.theme) ?? themeLookups.set(item.theme, new Map()).get(item.theme)!;
      map.set(item.name, item.value);
    }
  }
  return kept.map(({ name, value, theme }): CodeToken => {
    const lookup = theme ? new Map([...baseLookup, ...(themeLookups.get(theme) ?? [])]) : baseLookup;
    return { name, value, group: tokenGroup(name, value, lookup), uses: 0, ...(theme && { theme }) };
  });
}

export async function readTokens(root: string) {
  const file = await tokenFile(root);
  if (!file) return { hash: digest(''), tokens: [] };
  const { source, path } = file;
  const css = await readFile(path, 'utf8');
  const tokens = parseTokens(css);
  if (tokens.length) {
    const uses = await tokenUses(root, [...new Set(tokens.map(t => t.name))]);
    for (const t of tokens) t.uses = uses.get(t.name) ?? 0;
  }
  return { hash: tokenHash(source, css), tokens, ...(source !== 'tokens.css' && { source }) };
}

export async function editToken(root: string, name: string, value: string, hash?: string, theme = '') {
  if (!/^--[\w-]+$/.test(name) || !value.trim() || /[;{}\x00-\x1f]|\/\*/.test(value)) throw Error('Invalid token declaration');
  const file = await tokenFile(root);
  if (!file) return { conflict: true };
  const { source, path } = file, css = await readFile(path, 'utf8');
  if (hash && tokenHash(source, css) !== hash) return { conflict: true };
  const sheet = postcss.parse(css), targets: postcss.Declaration[] = [];
  sheet.walkDecls(name, decl => {
    if (themeDeclaration(decl) === theme) targets.push(decl);
  });
  const resolved = targets.length > 1 ? targets.filter(decl => !(isThemeAtRule(decl) && isVarAlias(decl.value))) : targets;
  if (resolved.length !== 1) return { conflict: true };
  // Parse the replacement by itself, including unmatched quotes and parentheses.
  postcss.parse('a{' + name + ':' + value + '}');
  resolved[0].value = resolved[0].value.replace(/^(\s*)[\s\S]*?(\s*)$/, (_, before, after) => before + value + after);
  const uses = (await tokenUses(root, [name])).get(name) ?? 0;
  const updated = sheet.toString();
  return await replaceFile(path, updated, css) ? { conflict: false, hash: tokenHash(source, updated), uses } : { conflict: true };
}

const STYLE_PROPS = new Set([
  'display', 'flex-direction', 'width', 'height',
  'padding', 'padding-x', 'padding-y', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'gap', 'background-color', 'border-radius', 'opacity',
  'color', 'font-family', 'font-size', 'font-weight', 'line-height',
]);
const TW_SPACE: Record<string, string> = {
  '0': '0', '0px': '0', '1px': 'px', '2px': '0.5', '4px': '1', '6px': '1.5', '8px': '2', '10px': '2.5',
  '12px': '3', '14px': '3.5', '16px': '4', '20px': '5', '24px': '6', '28px': '7', '32px': '8',
  '36px': '9', '40px': '10', '44px': '11', '48px': '12', '56px': '14', '64px': '16', '80px': '20', '96px': '24',
};
const TW_FONT_SIZE: Record<string, string> = {
  '12px': 'text-xs', '14px': 'text-sm', '16px': 'text-base', '18px': 'text-lg',
  '20px': 'text-xl', '24px': 'text-2xl', '30px': 'text-3xl', '36px': 'text-4xl', '48px': 'text-5xl',
};
const TW_WEIGHT: Record<string, string> = {
  '100': 'font-thin', '200': 'font-extralight', '300': 'font-light', '400': 'font-normal',
  '500': 'font-medium', '600': 'font-semibold', '700': 'font-bold', '800': 'font-extrabold', '900': 'font-black',
};
const TW_LEADING: Record<string, string> = {
  normal: 'leading-normal', '1': 'leading-none', '1.25': 'leading-tight', '1.375': 'leading-snug',
  '1.5': 'leading-normal', '1.625': 'leading-relaxed', '2': 'leading-loose',
};
// Tailwind v4 sizes may carry a /<leading> modifier (text-2xl/tight, text-[15px]/6).
const TEXT_SIZE = String.raw`(?:xs|sm|base|lg|xl|[2-9]xl|\[\d+(?:\.\d+)?(?:px|rem|em)\]|\[length:[^\]]+\])(?:\/[\w.\[\]-]+)?`;
const TEXT_SIZE_CLASS = new RegExp(`^text-${TEXT_SIZE}$`);
const TEXT_NON_COLOR = new RegExp(`^text-(?:${TEXT_SIZE}|left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip)$`);
const FONT_NON_FAMILY = /^font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black|\[\d+\])$/;
const BG_NON_COLOR = /^bg-(?:clip-|origin-|repeat|no-repeat|fixed|local|scroll|center|top|bottom|left|right|cover|contain|auto|gradient|linear|radial|conic)/;

function twRule(prop: string, raw: string): { clear: (token: string) => boolean; next: string } {
  const v = raw.trim(), varName = /^var\(\s*(--[\w-]+)\s*\)$/.exec(v)?.[1];
  const space = (prefix: string) => v ? `${prefix}-${TW_SPACE[v] ?? `[${v.replace(/\s+/g, '_')}]`}` : '';
  const arb = (val: string) => `[${val.replace(/\s+/g, '_')}]`;
  switch (prop) {
    case 'display':
      return { clear: t => /^(?:block|inline-block|inline|flex|inline-flex|grid|inline-grid|table|contents|hidden)$/.test(t), next: v === 'none' ? 'hidden' : v };
    case 'flex-direction':
      return { clear: t => /^flex-(?:row|col)(?:-reverse)?$/.test(t), next: v === 'column' ? 'flex-col' : v === 'column-reverse' ? 'flex-col-reverse' : v ? `flex-${v}` : '' };
    case 'width':
      return { clear: t => /^w-(?:\[.*\]|\d+(?:\.\d+)?|auto|full|screen|min|max|fit|px|\d+\/\d+)$/.test(t), next: !v ? '' : v === 'auto' ? 'w-auto' : v === '100%' ? 'w-full' : v === 'fit-content' ? 'w-fit' : space('w') };
    case 'height':
      return { clear: t => /^h-(?:\[.*\]|\d+(?:\.\d+)?|auto|full|screen|min|max|fit|px|\d+\/\d+)$/.test(t), next: !v ? '' : v === 'auto' ? 'h-auto' : v === '100%' ? 'h-full' : v === 'fit-content' ? 'h-fit' : space('h') };
    case 'padding': return { clear: t => /^p[trblxy]?-/.test(t), next: space('p') };
    case 'padding-x': return { clear: t => /^p[xlr]-/.test(t), next: space('px') };
    case 'padding-y': return { clear: t => /^p[ytb]-/.test(t), next: space('py') };
    case 'padding-top': return { clear: t => /^pt-/.test(t), next: space('pt') };
    case 'padding-right': return { clear: t => /^pr-/.test(t), next: space('pr') };
    case 'padding-bottom': return { clear: t => /^pb-/.test(t), next: space('pb') };
    case 'padding-left': return { clear: t => /^pl-/.test(t), next: space('pl') };
    case 'gap': return { clear: t => /^gap-(?!x-|y-)/.test(t), next: space('gap') };
    case 'border-radius': {
      const next = !v ? '' : varName?.startsWith('--radius-') ? `rounded-${varName.slice(9)}` : varName ? `rounded-${arb(v)}` : v === '0' || v === '0px' || v === 'none' ? 'rounded-none' : v === '9999px' || v === 'full' ? 'rounded-full' : `rounded-${arb(v)}`;
      return { clear: t => /^rounded(?:-(?:none|xs|sm|md|lg|xl|2xl|3xl|full|\[.*\]))?$/.test(t), next };
    }
    case 'background-color': {
      const next = !v ? '' : v === 'transparent' || v === 'none' ? 'bg-transparent' : varName?.startsWith('--color-') ? `bg-${varName.slice(8)}` : `bg-${arb(v)}`;
      return { clear: t => t.startsWith('bg-') && !BG_NON_COLOR.test(t), next };
    }
    case 'color': {
      const next = !v ? '' : varName?.startsWith('--color-') ? `text-${varName.slice(8)}` : `text-${arb(v)}`;
      return { clear: t => t.startsWith('text-') && !TEXT_NON_COLOR.test(t), next };
    }
    case 'font-family': {
      const next = !v ? '' : varName?.startsWith('--font-') ? `font-${varName.slice(7)}` : `font-${arb(v)}`;
      return { clear: t => t.startsWith('font-') && !FONT_NON_FAMILY.test(t), next };
    }
    case 'font-size':
      return { clear: t => TEXT_SIZE_CLASS.test(t), next: !v ? '' : TW_FONT_SIZE[v] ?? `text-${arb(v)}` };
    case 'font-weight':
      return { clear: t => FONT_NON_FAMILY.test(t), next: !v ? '' : TW_WEIGHT[v] ?? `font-${arb(v)}` };
    case 'line-height':
      return { clear: t => /^leading-/.test(t), next: !v ? '' : TW_LEADING[v] ?? `leading-${arb(v)}` };
    case 'opacity': {
      const clear = (t: string) => /^opacity-/.test(t);
      if (varName) return { clear, next: `opacity-${arb(v)}` };
      const num = /^-?(?:\d+(?:\.\d+)?|\.\d+)%$/.test(v)
        ? parseFloat(v)
        : /^-?(?:\d+(?:\.\d+)?|\.\d+)$/.test(v)
          ? parseFloat(v) * 100
          : NaN;
      const pct = Number.isFinite(num) ? Math.max(0, Math.min(100, Math.round(num))) : NaN;
      const next = !v || Number.isNaN(pct) ? '' : pct % 5 === 0 ? `opacity-${pct}` : `opacity-[${pct}%]`;
      return { clear, next };
    }
    default: throw Error('Unsupported style property');
  }
}

function cssPropToJs(prop: string) {
  if (prop === 'padding-x') return 'paddingInline';
  if (prop === 'padding-y') return 'paddingBlock';
  return prop.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

export async function editStyle(root: string, source: string, options: { prop?: string; value?: string; hash?: string; revert?: string }) {
  const { file, line, column } = parseAnchor(source);
  const path = await localFile(root, file), code = await readFile(path, 'utf8');
  if (options.hash && digest(code) !== options.hash) return { conflict: true as const };
  const { ts, ast } = jsx(file, code);
  const targets: (ts.JsxOpeningElement | ts.JsxSelfClosingElement)[] = [];
  walk(ast, node => {
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) return;
    const pos = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    if (pos.line + 1 === line && pos.character + 1 === column) targets.push(node);
  });
  if (targets.length !== 1 || (ast as ts.SourceFile & { parseDiagnostics: unknown[] }).parseDiagnostics.length) return { conflict: true as const };
  const el = targets[0], tagStart = el.getStart(ast), tagEnd = el.getEnd(), previous = code.slice(tagStart, tagEnd);
  let updated: string;
  if (options.revert !== undefined) {
    updated = code.slice(0, tagStart) + options.revert + code.slice(tagEnd);
  } else {
    const prop = options.prop ?? '', value = (options.value ?? '').trim();
    if (!STYLE_PROPS.has(prop)) throw Error('Unsupported style property');
    if (value && (value.length > 200 || !/^[a-zA-Z0-9#(),.% _/-]+$/.test(value))) throw Error('Invalid style value');
    const attrs = el.attributes.properties;
    const findAttr = (name: string) => attrs.find((p): p is ts.JsxAttribute => ts.isJsxAttribute(p) && p.name.getText(ast) === name);
    const classAttr = findAttr('className'), styleAttr = findAttr('style');
    const jsProp = cssPropToJs(prop);
    const styleObj = styleAttr?.initializer && ts.isJsxExpression(styleAttr.initializer) && styleAttr.initializer.expression && ts.isObjectLiteralExpression(styleAttr.initializer.expression)
      ? styleAttr.initializer.expression : undefined;
    const hasInlineProp = !!styleObj?.properties.some(p => ts.isPropertyAssignment(p) && p.name.getText(ast).replace(/^['"]|['"]$/g, '') === jsProp);
    const projectText = async (name: string) => localFile(root, name).then(p => readFile(p, 'utf8')).catch(() => '');
    const usesTailwind = /@import\s+["']tailwindcss["']/.test(await projectText((await tokenFile(root))?.source ?? 'tokens.css'))
      || /"(?:tailwindcss|@tailwindcss\/[\w.-]+)"\s*:/.test(await projectText('package.json'));

    const patchClasses = (existing: string) => {
      const { clear, next } = twRule(prop, value);
      const list = existing.split(/\s+/).filter(Boolean).filter(t => /^[^[]*:/.test(t) || !clear(t)); // variant prefix (hover:), not a colon inside [length:...]
      if (next) list.push(next);
      return list.join(' ');
    };

    const classInit = classAttr?.initializer;
    const classStatic = !classAttr ? { kind: 'insert' as const }
      : classInit && ts.isStringLiteral(classInit) ? { kind: 'string' as const, node: classInit, text: classInit.text }
      : classInit && ts.isJsxExpression(classInit) && classInit.expression && ts.isStringLiteral(classInit.expression)
        ? { kind: 'string' as const, node: classInit.expression, text: classInit.expression.text }
      : classInit && ts.isJsxExpression(classInit) && classInit.expression && ts.isNoSubstitutionTemplateLiteral(classInit.expression)
        ? { kind: 'tpl' as const, node: classInit.expression, text: classInit.expression.text }
      : classInit && ts.isJsxExpression(classInit) && classInit.expression && ts.isTemplateExpression(classInit.expression)
        && (classInit.expression.head.text === '' || /\s$/.test(classInit.expression.head.text))
        ? { kind: 'tplHead' as const, node: classInit.expression.head, text: classInit.expression.head.text }
      : null;

    if (usesTailwind && !hasInlineProp && classStatic) {
      if (classStatic.kind === 'insert') {
        const next = patchClasses('');
        if (!next) return { conflict: false as const, hash: digest(code), revert: previous };
        const at = el.attributes.end;
        updated = code.slice(0, at) + ' className=' + JSON.stringify(next) + code.slice(at);
      } else if (classStatic.kind === 'string') {
        const next = patchClasses(classStatic.text);
        updated = code.slice(0, classStatic.node.getStart(ast)) + JSON.stringify(next) + code.slice(classStatic.node.getEnd());
      } else if (classStatic.kind === 'tpl') {
        const next = patchClasses(classStatic.text);
        updated = code.slice(0, classStatic.node.getStart(ast)) + '`' + next + '`' + code.slice(classStatic.node.getEnd());
      } else {
        const next = patchClasses(classStatic.text);
        const pad = next ? next + ' ' : '';
        updated = code.slice(0, classStatic.node.getStart(ast) + 1) + pad + code.slice(classStatic.node.getEnd() - 2);
      }
    } else if (styleObj) {
      const existing = styleObj.properties.find((p): p is ts.PropertyAssignment => ts.isPropertyAssignment(p) && p.name.getText(ast).replace(/^['"]|['"]$/g, '') === jsProp);
      if (existing) {
        if (!value) {
          const commaAfter = code.slice(existing.getEnd()).match(/^\s*,/)?.[0] ?? '';
          updated = code.slice(0, existing.getStart(ast)) + code.slice(existing.getEnd() + commaAfter.length);
        } else {
          updated = code.slice(0, existing.initializer.getStart(ast)) + JSON.stringify(value) + code.slice(existing.initializer.getEnd());
        }
      } else if (!value) {
        return { conflict: false as const, hash: digest(code), revert: previous };
      } else {
        const inner = code.slice(styleObj.getStart(ast) + 1, styleObj.getEnd() - 1).trim();
        const sep = inner && !inner.endsWith(',') ? ', ' : inner ? ' ' : '';
        updated = code.slice(0, styleObj.getEnd() - 1) + `${sep}${jsProp}: ${JSON.stringify(value)} ` + code.slice(styleObj.getEnd() - 1);
      }
    } else if (!styleAttr) {
      if (!value) return { conflict: false as const, hash: digest(code), revert: previous };
      const at = el.attributes.end;
      updated = code.slice(0, at) + ` style={{ ${jsProp}: ${JSON.stringify(value)} }}` + code.slice(at);
    } else if (styleAttr.initializer && ts.isJsxExpression(styleAttr.initializer) && styleAttr.initializer.expression) {
      if (!value) return { conflict: false as const, hash: digest(code), revert: previous };
      const expr = styleAttr.initializer.expression;
      updated = code.slice(0, expr.getStart(ast)) + `{ ...${expr.getText(ast)}, ${jsProp}: ${JSON.stringify(value)} }` + code.slice(expr.getEnd());
    } else {
      return { conflict: true as const };
    }
  }
  const check = jsx(file, updated).ast as ts.SourceFile & { parseDiagnostics: unknown[] };
  if (check.parseDiagnostics.length) return { conflict: true as const };
  return await replaceFile(path, updated, code) ? { conflict: false as const, hash: digest(updated), revert: previous } : { conflict: true as const };
}
