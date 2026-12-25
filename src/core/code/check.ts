import type ts from 'typescript';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import { localFile, type Manifest, type SystemUsage } from './manifest.ts';
import type { LocalPackage } from '../../shared/code.ts';
import { sourceFiles, tokenSources } from './source.ts';
import { readTsconfig, tsconfigRef } from './graph.ts';

const require = createRequire(import.meta.url);
const run = promisify(execFile);
export async function projectRevision(root: string, packages: LocalPackage[] = []) {
  const hash = createHash('sha256');
  // shortcut: size+mtime misses a same-size rewrite within the filesystem's mtime granularity; hash bytes if that bites.
  for (const dir of [root, ...packages.map(p => p.root)]) for (const name of await sourceFiles(dir)) {
    const info = await stat(await localFile(dir, name));
    hash.update(JSON.stringify([...dir === root ? [] : [dir], name, info.size, info.mtimeMs]));
  }
  return hash.digest('hex');
}

const MESSAGES: Record<string, string> = {
  'file-length': 'Split this file: ui/ primitives stay <= 180 lines, other files <= 400.',
  'raw-color': 'Use a tokens.css color token instead of a raw color value.',
  'tailwind-palette-color': 'Use a semantic token class (bg-primary, text-muted-foreground) instead of a raw Tailwind palette color.',
  'banned-dependency': 'Boards must not import routing, auth, data-fetching or state libraries or call fetch; use fixtures.',
  'layout-transition': 'Transition transform/opacity/colors, not all or layout properties. Keep the motion; do not delete it to pass this check.',
  'hover-layout-class': 'Hover/focus/active must not change size, weight, padding, margin or border width; use color, shadow or transform.',
  'outline-none': 'Removing the outline needs a focus-visible: replacement style.',
  'timer-animation': 'Move this frame loop into motion.ts, or use CSS or Motion. Keep the animation looking the same; never delete or flatten it to pass this check.',
  'reduced-motion-kill': 'Do not zero all durations for reduced motion; tone motion down per element.',
  'placeholder-copy': 'Replace lorem ipsum with realistic copy.',
  'viewport-height': 'Use min-h-dvh (outside ui/) instead of h-screen/100vh.',
  'ui-viewport-shell': 'ui/ primitives must mount without a full-viewport min-h-dvh shell.',
  'expensive-animation': 'Avoid will-change and filter transitions; animate transform/opacity.',
  'clickable-non-button': 'Use <button> (or add role and keyboard handling) for clickable elements.',
  'unlabeled-icon-button': 'Icon-only buttons need aria-label, aria-labelledby or title.',
  'system-element-section': 'System elements must be ui/ primitives, not sections or boards.',
  'system-element-wrapper': 'Register the repeated item as the element, not its list/section/page wrapper.',
  'system-component-board': 'System components must come from components/, not boards/.',
  'system-flow-name': 'Flow "System" duplicates Chort\'s built-in System view; put primitives in ui/ and shared components in components/ instead of static showcase pages.',
  'component-single-width': 'System components must declare at least 2 responsive widths (e.g. [1280, 390]).',
  'arbitrary-css-utility': 'Use semantic tokens.css utilities instead of arbitrary CSS property utilities or raw inline color/type/padding literals.',
  'missing-ui-states': 'Interactive ui/ primitives must define hover, focus-visible, and disabled states.',
  'raw-control-in-board': 'Extract styled <button>/<input>/<select> controls into ui/ primitives instead of styling them directly in boards/sections.',
  'duplicate-board-markup': 'Extract repeated structural markup shared across boards into components/.',
  'layer-violation': 'Respect the 3-tier dependency direction: ui/ -> tokens only, components/ -> ui/, sections/ -> ui/+components/.',
  'cross-board-import': 'Boards must not import other boards; extract shared UI into components/ or sections/.',
  'unregistered-repeat': 'Files imported by 2+ boards must be registered in chort.json system.',
  'unused-system-item': 'Remove unused or missing system items, or use them in a board.',
  'orphan-module': 'Remove or use unreferenced ui/components/sections modules.',
  'unported-seed': 'Finish porting Canvas seed into clean 3-tier Code Mode and run "chort code origin <id> --done".',
  'port-drift': 'Rendered board drifts visually from its Canvas reference; align layout, typography, colors and spacing before clearing seeded.',
};
export type Issue = { file: string; line: number; rule: string; message: string };
// These describe how Chort starters are organized. A linked app owns those decisions.
const conventions = new Set([
  'file-length', 'raw-color', 'tailwind-palette-color', 'arbitrary-css-utility', 'banned-dependency',
  'timer-animation', 'viewport-height', 'ui-viewport-shell', 'system-element-section', 'system-element-wrapper',
  'system-component-board', 'system-flow-name', 'component-single-width', 'raw-control-in-board', 'duplicate-board-markup',
  'layer-violation', 'cross-board-import', 'unregistered-repeat', 'unused-system-item', 'orphan-module',
]);
export function splitLint(issues: Issue[], linked: boolean) {
  const blocking: Issue[] = [], advisory: Issue[] = [];
  for (const item of issues) (linked && conventions.has(item.rule) ? advisory : blocking).push(item);
  return { lint: blocking, conventions: advisory };
}
const issue = (file: string, line: number, rule: string, message?: string): Issue => ({ file, line, rule, message: message ?? MESSAGES[rule] });
const HEX = /(?<![\w&])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi;
// Digits-only hex (#1042) is copy unless it sits in an arbitrary value or after a color-ish property.
const COLOR_CONTEXT = /(?:-\[[^\]\s]*|\b(?:color|fill|stroke|background|bg|shadow|outline|ring|border|gradient)[\w-]*['"]?\s*[:=][^;,}]*)$/i;

// Mask frontmatter, <style>, and <script> in .astro files while preserving newlines so line numbers stay exact.
const blankKeepLines = (s: string) => s.replace(/[^\r\n]/g, ' ');
function astroMarkup(source: string) {
  return source
    .replace(/^\s*---[ \t]*\r?\n[\s\S]*?^---[ \t]*\r?$/m, blankKeepLines)
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, blankKeepLines)
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, blankKeepLines);
}

export function lintSource(file: string, source: string, tokensCss = '', isTokenFile = false) {
  const issues: Issue[] = [];
  const lines = source.split(/\r?\n/);
  const ui = /(?:^|\/)ui\//.test(file), css = file.endsWith('.css'), astro = file.endsWith('.astro'), tokens = isTokenFile || /(?:^|\/)tokens\.css$/.test(file);
  const cap = ui ? 180 : 400;
  // A board's own stylesheet is written whole by the handoff, so its length is not the agent's to split.
  if (!/(?:^|\/)fixtures\.ts$|(?:^|\/)boards\/[^/]+\.css$/.test(file) && !tokens && lines.filter((_,i) => i < lines.length-1 || lines[i]).length > cap) issues.push(issue(file, cap+1, 'file-length'));
  let inStyle = false;
  for (const [i,line] of lines.entries()) {
    if (astro && /<style\b/i.test(line)) inStyle = true;
    const lineCss = css || inStyle;
    const add = (rule: string) => issues.push(issue(file, i+1, rule));
    const text = line.replace(/&#x?[\da-f]+;?/gi, '').replace(/\bhref\s*=\s*(?:"#[a-zA-Z0-9_-]*"|'#[a-zA-Z0-9_-]*')/g, '').replace(/\burl\(\s*['"]?#[a-zA-Z0-9_-]+['"]?\s*\)/gi, '');
    if (!tokens && ([...text.matchAll(HEX)].some(m => lineCss || /[a-f]/i.test(m[0]) || COLOR_CONTEXT.test(text.slice(0, m.index))) || /\b(?:rgba?|hsla?|ok(?:lch|lab)|lab|lch|hwb)\(\s*(?!from\s+var\()/i.test(text))) add('raw-color');
    if (!tokens && /(?<![\w-])(?:bg|text|border|ring|outline|fill|stroke|from|via|to)-(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-(?:50|[1-9]00|950)\b/.test(line)) add('tailwind-palette-color');
    if (!tokens && !lineCss && (/\[(?:color|background(?:-color)?|padding(?:-[a-z]+)?|margin(?:-[a-z]+)?|font-size|border-radius):[^\]]+\]/.test(line) || /\bstyle\s*=\s*\{\{[^}]*\b(?:color|backgroundColor|background|fontSize|borderRadius)\s*:\s*['"](?!var\()[^'"]+['"]/.test(line))) add('arbitrary-css-utility');
    if (/(?:from\s*|import\s*\(?\s*|require\(\s*)['"](?:chort|react-router(?:-dom)?|next\/(?:auth|navigation|router)|next-auth|@auth\/[^'"]+|@clerk\/[^'"]+|firebase\/auth|axios|swr|@tanstack\/react-query|zustand|redux|react-redux|@reduxjs\/toolkit|node-fetch|react-hook-form|formik)(?:\/|['"])|\bfetch\s*\(/.test(line)) add('banned-dependency');
    if (/transition(?:-property)?\s*:\s*(?:all\b|[^;}]*\b(?:width|height|top|left|margin|padding)\b)|transition-(?:all\b|\[[^\]]*\b(?:width|height|top|left|margin|padding)\b)/.test(line)) add('layout-transition');
    if (/(?:hover|focus(?:-visible)?|active):(?:font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|border(?:-[trblxy])?-(?:0|2|4|8)|border(?![-\w])|[wh]-[\w.[\]/]+|tracking-[\w.[\]-]+|p[trblxy]?-\d|m[trblxy]?-\d|text-(?:xs|sm|base|lg|xl|\d+xl))\b/.test(line)) add('hover-layout-class');
    // Multi-line classNames often put focus-visible: on a neighbouring line of the same element.
    if (/outline:\s*none\b/.test(line) || (/\boutline-none\b/.test(line) && !/\bfocus-visible:/.test(lines.slice(Math.max(0, i-3), i+4).join('\n')))) add('outline-none');
    if (!/(?:^|\/)motion\.tsx?$/.test(file) && /\b(?:setInterval|requestAnimationFrame)\s*\(/.test(line)) add('timer-animation');
    if (/(?:animation|transition)-duration:\s*0?\.01ms\s*!important/i.test(line)) add('reduced-motion-kill');
    if (/\blorem\s+ipsum\b/i.test(line)) add('placeholder-copy');
    if (/\b(?:min-|max-)?h-screen\b|\b100vh\b/.test(line)) add('viewport-height');
    if (ui && /\b(?:min-)?h-[dsl]vh\b/.test(line)) add('ui-viewport-shell');
    if (/\bwill-change(?:\s*:|-(?:auto|scroll|contents|transform))\b|\bwillChange\s*:|transition(?:-property)?\s*:[^;}]*\b(?:backdrop-)?filter\b|transition-\[[^\]]*\b(?:backdrop-)?filter\b/.test(line)) add('expensive-animation');
    if (astro && /<\/style>/i.test(line)) inStyle = false;
  }
  if (/\.(?:[jt]sx|astro)$/.test(file)) {
    const markup = astro ? astroMarkup(source) : source;
    const lineAt = (index: number) => markup.slice(0, index).split(/\r?\n/).length;
    const attrs = String.raw`(?:[^>{}]|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*`;
    for (const m of markup.matchAll(new RegExp(`<(?:div|span)\\b(${attrs})>`, 'g'))) {
      if (/\bon[Cc]lick\s*=/.test(m[1]) && !/\brole\s*=/.test(m[1])) issues.push(issue(file, lineAt(m.index!), 'clickable-non-button'));
    }
    for (const m of markup.matchAll(new RegExp(`<([bB]utton)\\b(${attrs})>\\s*(?:<[A-Z][\\w.]*\\b(${attrs})\\/>|<svg\\b${attrs}\\/>|<svg\\b[\\s\\S]*?<\\/svg>)\\s*<\\/\\1>`, 'g'))) {
      if (!/\b(?:aria-label|aria-labelledby|title)\s*=/.test(m[2]) && !(m[3] && /\b(?:label|text|title|heading)\s*=/.test(m[3]))) {
        issues.push(issue(file, lineAt(m.index!), 'unlabeled-icon-button'));
      }
    }
    if (ui && (astro || /\bexport\b/.test(source))) {
      const interactive = [...markup.matchAll(new RegExp(`<(button|input|select|a)\\b(${attrs})>`, 'g'))].find(m => /\b(?:className|class(?::list)?)\s*=/.test(m[2]));
      if (interactive) {
        const tag = interactive[1];
        const styles = astro ? [...source.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)].map(s => s[1]).join('\n') + '\n' + tokensCss : tokensCss;
        const cssHas = (pseudo: string) => new RegExp(`(?:^|[\\s,>+~(])(?:${tag}|\\*|[.#\\[\\w-]+)?:${pseudo}\\b`, 'm').test(styles);
        const missing: string[] = [];
        if ((tag === 'button' || tag === 'a') && !/\bhover:/.test(source) && !cssHas('hover')) missing.push('hover');
        if (!/\bfocus-visible:/.test(source) && !cssHas('focus-visible')) missing.push('focus-visible');
        if (tag !== 'a' && !/\bdisabled:/.test(source) && !cssHas('disabled')) missing.push('disabled');
        if (missing.length) {
          issues.push(issue(file, lineAt(interactive.index!), 'missing-ui-states', `Interactive ui/ primitive <${tag}> is missing ${missing.join(', ')} states.`));
        }
      }
    }
  }
  return issues;
}

export function lintManifest(manifest: Manifest) {
  const issues: Issue[] = [];
  for (const [i, el] of (manifest.system?.elements ?? []).entries()) {
    const line = i + 1;
    if (/^(?:sections|boards|src\/pages|src\/components\/screens)\//.test(el.source ?? '') || /^(?:sections|boards|src\/pages|src\/components\/screens)\//.test(el.module)) {
      issues.push(issue('chort.json', line, 'system-element-section'));
    }
    if (/(?:^|[-_\s])(?:list|shelf|section|footer|page)s?$/i.test(el.id) || /(?:^|[-_\s])(?:list|shelf|section|footer|page)s?$/i.test(el.name.trim())) {
      issues.push(issue('chort.json', line, 'system-element-wrapper'));
    }
  }
  for (const [i, cmp] of (manifest.system?.components ?? []).entries()) {
    const line = i + 1;
    if (/^(?:boards|src\/pages)\//.test(cmp.source ?? '') || /^(?:boards|src\/pages)\//.test(cmp.module)) {
      issues.push(issue('chort.json', line, 'system-component-board'));
    }
    if (cmp.widths && cmp.widths.length < 2) {
      issues.push(issue('chort.json', line, 'component-single-width', `Component "${cmp.id}" declares only 1 width (${cmp.widths[0]}px); add desktop + mobile widths (e.g. [1280, 390]).`));
    }
  }
  if (manifest.boards.some(b => b.group?.trim().toLowerCase() === 'system')) {
    issues.push(issue('chort.json', 1, 'system-flow-name'));
  }
  return issues;
}

export function lintSystemGraph(usage: SystemUsage | undefined, seededIds: string[] = []): Issue[] {
  const issues: Issue[] = [];
  if (usage) {
    for (const v of usage.layerViolations ?? []) {
      const msg = v.rule === 'cross-board-import'
        ? `${v.file} imports board ${v.target}; extract shared UI into components/ or sections/.`
        : `${v.file} must not import higher-tier ${v.target} (keep ui/ -> components/ -> sections/ -> boards/).`;
      issues.push(issue(v.file, 1, v.rule, msg));
    }
    for (const r of usage.unregisteredRepeats) {
      issues.push(issue(r.source, 1, 'unregistered-repeat', `${r.source} is imported by ${r.usedBy.length} boards (${r.usedBy.join(', ')}); register it in chort.json system.${r.suggestedKind}s.`));
    }
    for (const id of usage.unusedItems) {
      const info = usage.items[id];
      issues.push(issue('chort.json', 1, 'unused-system-item', `System ${info?.kind ?? 'item'} "${id}" ${info?.missingSource ? 'points to a missing source file' : 'is not used by any board'}.`));
    }
    for (const f of usage.orphanModules ?? []) {
      issues.push(issue(f, 1, 'orphan-module', `${f} is not registered in chort.json system or imported by any board.`));
    }
  }
  for (const id of seededIds) {
    issues.push(issue('chort.json', 1, 'unported-seed', `"${id}" is still starter code. Review the components and tokens, then use code_project finish for a standalone board or "chort code origin ${id} --done".`));
  }
  return issues;
}

const LANDMARK_TAGS = new Set(['header', 'nav', 'footer', 'aside', 'form']);
function fingerprintBoards(boardSources: Map<string, string>): Issue[] {
  if (boardSources.size < 2) return [];
  const typescript = require('typescript') as typeof import('typescript');
  const seen = new Map<string, { file: string; tag: string }>();
  const issues: Issue[] = [];
  const reported = new Set<string>();

  const jsxTag = (node: ts.JsxElement | ts.JsxSelfClosingElement, ast: ts.SourceFile) =>
    (typescript.isJsxElement(node) ? node.openingElement.tagName : node.tagName).getText(ast);

  const summarize = (node: ts.JsxElement | ts.JsxSelfClosingElement, ast: ts.SourceFile): { sig: string; count: number; directKids: number } => {
    const tag = jsxTag(node, ast);
    if (typescript.isJsxSelfClosingElement(node)) return { sig: tag, count: 1, directKids: 0 };
    const kids: string[] = [];
    let count = 1;
    let directKids = 0;
    for (const ch of node.children) {
      if (typescript.isJsxElement(ch) || typescript.isJsxSelfClosingElement(ch)) {
        directKids++;
        const sub = summarize(ch, ast);
        count += sub.count;
        kids.push(sub.sig);
      }
    }
    return { sig: kids.length ? `${tag}(${kids.join(',')})` : tag, count, directKids };
  };

  for (const [file, code] of boardSources) {
    const ast = typescript.createSourceFile(file, code, typescript.ScriptTarget.Latest, false, file.endsWith('.jsx') ? typescript.ScriptKind.JSX : typescript.ScriptKind.TSX);
    const visit = (node: ts.Node) => {
      if (typescript.isJsxElement(node)) {
        const tag = jsxTag(node, ast);
        const isLower = /^[a-z]/.test(tag);
        if (isLower) {
          const { sig, count, directKids } = summarize(node, ast);
          if (count >= 6 && (LANDMARK_TAGS.has(tag) || directKids >= 4)) {
            const prev = seen.get(sig);
            if (!prev) {
              seen.set(sig, { file, tag });
            } else if (prev.file !== file && !reported.has(`${file}:${sig}`)) {
              reported.add(`${file}:${sig}`);
              const line = ast.getLineAndCharacterOfPosition(node.getStart(ast)).line + 1;
              issues.push(issue(file, line, 'duplicate-board-markup', `Repeated <${tag}> structure also appears in ${prev.file}; extract it into components/.`));
              return; // Don't double-report nested children of the same duplicated block.
            }
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(ast);
  }
  return issues;
}

export function lintProjectArchitecture(files: Map<string, string>, manifest: Manifest, seededModules: Set<string>): Issue[] {
  const issues: Issue[] = [];
  const hasUi = [...files.keys()].some(f => /(?:^|\/)ui\/.+\.(?:[jt]sx|astro)$/.test(f)) || (manifest.system?.elements?.length ?? 0) > 0;
  const checkRawControls = !manifest.linkedRoot && (hasUi || manifest.boards.length >= 2);
  const boardSources = new Map<string, string>();
  const attrs = String.raw`(?:[^>{}]|\{[^{}]*(?:\{[^{}]*\}[^{}]*)*\})*`;

  for (const [file, source] of files) {
    if (seededModules.has(file)) continue;
    if (/^boards\/.+\.[jt]sx$/.test(file)) boardSources.set(file, source);
    const isTsxBoard = /^(?:boards|sections)\/.+\.[jt]sx$/.test(file);
    const isAstroBoard = /^(?:src\/pages|src\/components\/screens)\/.+\.astro$/.test(file);
    if (checkRawControls && (isTsxBoard || isAstroBoard)) {
      const markup = isAstroBoard ? astroMarkup(source) : source;
      const lineAt = (index: number) => markup.slice(0, index).split(/\r?\n/).length;
      for (const m of markup.matchAll(new RegExp(`<(button|input|select)\\b(${attrs})>`, 'g'))) {
        if (/\b(?:className|class(?::list)?)\s*=/.test(m[2])) {
          issues.push(issue(file, lineAt(m.index!), 'raw-control-in-board', `Styled raw <${m[1]}> in ${file}; use a shared ui/ primitive instead.`));
          break; // One clear signal per board/section file.
        }
      }
    }
  }
  issues.push(...fingerprintBoards(boardSources));
  return issues;
}

export function sortLintIssues(issues: Issue[]): Issue[] {
  const rank = (file: string) => {
    if (/(?:^|\/)tokens\.css$/.test(file) || file === 'motion.ts' || file === 'chort.json') return 0;
    if (/^(?:.*\/)?ui\//.test(file)) return 1;
    if (/^(?:.*\/)?components\//.test(file)) return 2;
    if (/^(?:.*\/)?(?:sections|screens)\//.test(file)) return 3;
    if (/^(?:.*\/)?(?:boards|pages)\//.test(file)) return 4;
    return 5;
  };
  return [...issues].sort((a, b) => rank(a.file) - rank(b.file) || a.file.localeCompare(b.file) || a.line - b.line);
}

// Same arguments as the React starter's `npm run lint`.
export const STARTER_OXLINT = ['--deny-warnings', '--react-plugin', '--ignore-pattern', '.chort-port', '.'];
const missingTool = (path: string) => 'Missing ' + path + '. Install the starter dependencies.';

export function projectChecks() {
  const cache = new Map<string, { rev: string; result: Promise<{ diagnostics: string; lint: ReturnType<typeof lintSource>; sources: Map<string, string>; missing: boolean }> }>();
  // oxlint runs only for an unlinked React starter that declares it, so older projects and linked repos keep tsc alone.
  async function check(root: string, astro: boolean | 'project', oxlint: boolean) {
    const bin = await localFile(root, 'node_modules/typescript/bin/tsc').catch(() =>
      createRequire(import.meta.url).resolve('typescript/bin/tsc'),
    );
    // A solution tsconfig (`files: []` + references, as in Vite templates) checks nothing itself: check each referenced project.
    const config = await readTsconfig(root, 'tsconfig.json');
    const refs = Array.isArray(config?.files) && !config.files.length && Array.isArray(config.references)
      ? config.references.map(r => tsconfigRef('tsconfig.json', (r as { path?: unknown } | null)?.path, false)).filter((r): r is string => !!r)
      : [];
    const outputs = [];
    let missing = false;
    const tool = async (path: string, ...args: string[]) => {
      const file = await localFile(root, path).catch(() => undefined);
      if (!file) { missing = true; return missingTool(path); }
      return run(process.execPath, [file, ...args], {
        cwd: root, timeout: 60_000, maxBuffer: 1024 * 1024,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ASTRO_TELEMETRY_DISABLED: '1', NO_COLOR: '1' },
      }).then(() => '', (e: { stdout?: string; stderr?: string; message: string }) =>
        (e.stdout || e.stderr || e.message).replaceAll(root + '/', '').slice(-6000));
    };
    if (astro) {
      // Native checks load the Astro config, so they run only for a trusted standalone Astro project
      // or for a linked site that holds the project grant. A linked site brings its own linter.
      outputs.push(...await Promise.all([
        tool('node_modules/astro/bin/astro.mjs', 'check'),
        ...(astro === 'project' ? [] : [tool('node_modules/oxlint/bin/oxlint', '--deny-warnings', '--react-plugin', 'src')]),
      ]));
    } else {
      const linting = oxlint ? tool('node_modules/oxlint/bin/oxlint', ...STARTER_OXLINT) : '';
      for (const project of refs.length ? refs : [null]) {
        outputs.push(await run(process.execPath, [bin, ...(project ? ['-p', project] : []), '--noEmit','--pretty','false'], { cwd: root, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 60000, maxBuffer: 1024*1024 })
          .then(() => '', (e: { stdout?: string; stderr?: string; message: string }) =>
            // Without a tsconfig, tsc prints its whole manual.
            !config && e.stdout?.includes('COMMON COMMANDS') ? 'No tsconfig.json in this project, so types were not checked. Add one to check them.' : e.stdout || e.stderr || e.message));
      }
      outputs.push(await linting);
    }
    const diagnostics = outputs.filter(Boolean).join('\n');
    const sources = new Map<string, string>();
    for (const name of await sourceFiles(root)) if (/\.(?:[jt]sx?|astro|css)$/.test(name)) {
      sources.set(name, await readFile(await localFile(root, name), 'utf8'));
    }
    const sheet = tokenSources.find(name => sources.has(name));
    const allCss = [...sources.entries()].filter(([name]) => name.endsWith('.css')).map(([, content]) => content).join('\n');
    const lint = [];
    for (const [name, content] of sources) {
      lint.push(...lintSource(name, content, allCss, name === sheet));
    }
    return { diagnostics, lint, sources, missing };
  }
  return (root: string, rev: string, astro: boolean | 'project' = false, oxlint = false) => {
    const key = root + (astro ? '\0astro' + astro : '') + (oxlint ? '\0oxlint' : '');
    const saved = cache.get(key);
    if (saved?.rev === rev) return saved.result;
    const result = check(root, astro, oxlint);
    cache.set(key,{ rev, result });
    // Installing a missing tool changes no source file, so that result must not stick to the revision.
    const drop = () => { if (cache.get(key)?.result === result) cache.delete(key); };
    result.then(r => { if (r.missing) drop(); }, drop);
    return result;
  };
}
