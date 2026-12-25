import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import postcss from 'postcss';
import ts from 'typescript';

// Ratchets for chort's UI system: each count is exact and may only go down. After a cleanup lowers one, lower its constant.
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? files(join(dir, entry.name)) : [join(dir, entry.name)]);
const app = [...files('src/web/app'), ...files('src/web/desktop')].map(file => file.replaceAll('\\', '/'));
const css = app.filter(file => file.endsWith('.css') && !file.endsWith('tokens.css'));
const tsx = app.filter(file => file.endsWith('.tsx'));
const code = app.filter(file => /\.tsx?$/.test(file));
const count = (list: string[], pattern: RegExp, skip: (line: string) => boolean = () => false) =>
  list.reduce((sum, file) => sum + readFileSync(file, 'utf8').split('\n').filter(line => !skip(line)).reduce((n, line) => n + (line.match(pattern)?.length ?? 0), 0), 0);

const tokenFile = 'src/web/app/tokens.css';
const stylesheets = [...css, tokenFile].map(file => ({ file, sheet: postcss.parse(readFileSync(file, 'utf8'), { from: file }) }));
const source = new Map(code.map(file => [file, ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)]));
const visit = (node: ts.Node, see: (node: ts.Node) => void) => { see(node); ts.forEachChild(node, child => visit(child, see)); };
const text = (node: ts.Node) => ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? node.text : '';

// Geometry also includes intentional pixel dimensions, e.g. guide hit zones and resize handles. Canvas overlays live in canvas-overlay.css.
const FIXED_GEOMETRY = 90;
// Lower by moving a raw element into a shared control in src/web/app/ui/. Canvas handles (Canvas.tsx, Pins.tsx) are exempt.
const RAW_CONTROLS = 23;
// PlainButton is a bare <button>: lower by using a shared control. Without the interactive class it also misses the shared states.
const PLAIN_BUTTONS = 25;
const PLAIN_WITHOUT_INTERACTIVE = 6;
// Lower by letting the global :focus-visible ring show; keep only commented exceptions (wrappers that ring through :focus-within, focus containers).
const OUTLINE_NONE = 9;
// Desktop convention: arrow cursor by default; only resize/grab/crosshair where interactive geometry needs it.
const CURSOR_POINTER = 1;
// Motion timings come from --duration-* tokens. Left: the long layer name's slow scroll, the comet's lap, the update spinner.
const HARD_CODED_DURATIONS = 3;
// Largest size in KB. Split a file on the next touch instead of raising its cap; a file not listed gets DEFAULT_KB. glyph/data.ts is path data, not code.
const DEFAULT_KB = 24;
const FILE_KB: Record<string, number> = {
  'src/web/app/editor/Canvas.tsx': 120,
  'src/web/app/editor/logic.ts': 63,
  'src/web/app/code/CodeEditor.tsx': 56,
  'src/web/app/editor/right/styles/Fill.tsx': 32,
};

// Largest size in bytes, the same rule for stylesheets: move rules beside their component instead of raising a cap. Lower one after a cleanup.
const DEFAULT_CSS_BYTES = 2048;
const CSS_BYTES: Record<string, number> = {
  'src/web/app/ProjectNav.css': 2703,
  'src/web/app/TabBar.css': 4623,
  'src/web/app/code/CodeEditor.css': 34846,
  'src/web/app/code/Samples.css': 3148,
  'src/web/app/editor/Editor.css': 34331,
  'src/web/app/editor/Theme.css': 2870,
  'src/web/app/editor/canvas-overlay.css': 10668,
  'src/web/app/editor/components.css': 5953,
  'src/web/app/editor/handoff.css': 3149,
  'src/web/app/editor/right/styles/styles.css': 29487,
  'src/web/app/home/Home.css': 14655,
  'src/web/app/onboarding/Onboarding.css': 4096,
  'src/web/app/tokens.css': 9661,
  'src/web/app/ui/Choices.css': 6386,
  'src/web/app/ui/Dialog.css': 2199,
  'src/web/app/ui/Menu.css': 3350,
  'src/web/app/ui/gallery.css': 2167,
  'src/web/app/ui/report/report.css': 4734,
  'src/web/app/ui/settings/settings.css': 11678,
  'src/web/app/ui/ui.css': 15838,
  'src/web/desktop/desktop.css': 3057,
};
// Lower by moving what ui/ needs out of editor/ (settings: state, logic, Shortcuts list). The gallery is exempt.
const UI_IMPORTS_EDITOR = 6;
// Features do not import each other's stylesheets.
const CROSS_FEATURE_CSS = 0;
// Class names built from a prefix and a value, or set by lucide.
const BUILT_CLASS = /^(?:(?:handle|tool|pill|is|lucide|glyph)-|(?:lucide|button-ghost)$)/;

describe('ui system', () => {
  it('keeps agent requests in comments, without clipboard tasks or prompt templates', () => {
    const task = /\b(?:copy (?:an? |the )?(?:agent |layout |port )*(?:prompt|task)|copy (?:\d+ )?for (?:your )?agent|fix prompt|paste into your agent|hand off to code)\b/i;
    expect(tsx.filter(file => task.test(readFileSync(file, 'utf8')))).toEqual([]);
  });
  it('uses 12 or 14 px for interface glyphs instead of off-scale sizes', () => {
    const extra = tsx.filter(file => /\bsize=\{(?!(?:12|14)\})\d+\}\s+strokeWidth/.test(readFileSync(file, 'utf8')));
    expect(extra).toEqual([]);
  });
  it('keeps inline spacing, radii and font sizes on the shared scale', () => {
    const literal = /\b(?:(?:padding|margin)(?:Top|Right|Bottom|Left)?|gap|rowGap|columnGap|borderRadius|fontSize|lineHeight):\s*(?:-?[1-9]\d*\b|['"`][^'"`]*\dpx\b)/;
    const violations: string[] = [];
    for (const file of tsx) {
      for (const [, style] of readFileSync(file, 'utf8').matchAll(/\bstyle=\{\{([\s\S]*?)\}\s*(?:as [\w.]+)?\}/g)) {
        const value = literal.exec(style);
        if (value) violations.push(`${file} ${value[0]}`);
      }
    }
    expect(violations).toEqual([]);
  });
  it('resolves CSS variables, in stylesheets and in code, against a definition', () => {
    const names = new Set<string>(), used: [string, string][] = [];
    for (const { file, sheet } of stylesheets) {
      sheet.walkAtRules('property', rule => { names.add(rule.params); });
      sheet.walkDecls(decl => {
        if (decl.prop.startsWith('--')) names.add(decl.prop);
        for (const [, name] of decl.value.matchAll(/var\(\s*(--[\w-]+)/g)) used.push([name, `${file}:${decl.source?.start?.line} ${name}`]);
      });
    }
    for (const [file, tree] of source) visit(tree, node => {
      if (ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name)) names.add(node.name.text);
      if (ts.isCallExpression(node) && /\.setProperty$/.test(node.expression.getText()) && node.arguments[0]) names.add(text(node.arguments[0]));
      for (const [, name] of text(node).matchAll(/var\(\s*(--[\w-]+)\s*[,)]/g)) used.push([name, `${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${name}`]);
    });
    expect(used.filter(([name]) => !names.has(name)).map(([, at]) => at)).toEqual([]);
  });
  it('has no unused tokens', () => {
    const tokens: string[] = [];
    stylesheets.find(({ file }) => file === tokenFile)!.sheet.walkRules(':root', rule => rule.each(node => { if (node.type === 'decl' && node.prop.startsWith('--')) tokens.push(node.prop); }));
    const all = [...files('src/web'), ...files('site/src')].filter(file => /\.(?:css|tsx?|astro)$/.test(file)).map(file => readFileSync(file, 'utf8')).join('\n');
    const used = new Set([...all.matchAll(/(?:var\(\s*|getPropertyValue\(['"])(--[\w-]+)/g)].map(match => match[1]));
    expect(tokens.length).toBeGreaterThan(50);
    expect([...new Set(tokens)].filter(name => !used.has(name))).toEqual([]);
  });
  it('keeps text at 4.5:1 on the surfaces it sits on', () => {
    const value = new Map<string, string>();
    stylesheets.find(({ file }) => file === tokenFile)!.sheet.walkDecls(/^--color-/, decl => { value.set(decl.prop, decl.value); });
    const light = (name: string) => {
      const hex = /^#([\da-f]{6})$/i.exec(value.get(name) ?? '')?.[1];
      if (!hex) throw Error(`${name} is not a six digit hex colour`);
      const [r, g, b] = [0, 2, 4].map(at => parseInt(hex.slice(at, at + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const surfaces = ['canvas', 'bg', 'surface', 'raised', 'chip'];
    const pairs = [...['fg', 'fg-2', 'fg-3', 'danger', 'ok', 'warn'].flatMap(ink => surfaces.map(on => [ink, on])), ['bg', 'fg'], ['on-mark', 'mark-strong']];
    const low = pairs.flatMap(([ink, on]) => {
      const [a, b] = [light(`--color-${ink}`), light(`--color-${on}`)].sort((x, y) => y - x), ratio = (a + 0.05) / (b + 0.05);
      return ratio < 4.5 ? [`${ink} on ${on} ${ratio.toFixed(2)}`] : [];
    });
    expect(low).toEqual([]);
  });
  // A class styled only by a sheet its screen never imports looks right until that screen opens first.
  it('styles every class from a sheet its own entry imports', () => {
    const local = (file: string, spec: string) => join(dirname(file), spec).replaceAll('\\', '/');
    const imports = new Map<string, string[]>(), lazy = new Set<string>(), classes = new Map<string, Set<string>>();
    for (const [file, tree] of source) {
      const to: string[] = [], names = new Set<string>();
      visit(tree, node => {
        if ((ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly || ts.isExportDeclaration(node) && !node.isTypeOnly)
          && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text.startsWith('.')) to.push(local(file, node.moduleSpecifier.text));
        if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && text(node.arguments[0]).startsWith('.')) lazy.add(local(file, text(node.arguments[0])));
        if (ts.isJsxAttribute(node) && /classname$/i.test(node.name.getText()) && node.initializer) visit(node.initializer, part => {
          for (const name of text(part).split(/\s+/)) if (/^[a-z][\w]*(?:-[\w]+)+$/i.test(name) && !name.startsWith('is-')) names.add(name);
        });
      });
      imports.set(file, to);
      classes.set(file, names);
    }
    const owners = new Map<string, Set<string>>();
    for (const { file, sheet } of stylesheets) sheet.walkRules(rule => {
      for (const [, name] of rule.selector.matchAll(/\.([a-z][\w-]*)/gi)) owners.set(name, (owners.get(name) ?? new Set()).add(file));
    });
    const tree = (...queue: string[]) => {
      const seen = new Set<string>();
      for (let file = queue.pop(); file; file = queue.pop()) if (!seen.has(file)) { seen.add(file); queue.push(...imports.get(file) ?? []); }
      return seen;
    };
    const shell = 'src/web/app/main.tsx';
    const entries = [[shell], ...[...lazy].map(file => [shell, file]), ['src/web/desktop/main.tsx'],
      ...code.filter(file => file.includes('/ui/gallery/')).map(file => [file, tokenFile])]; // a gallery section also mounts alone in the design system file
    expect(lazy.size).toBeGreaterThanOrEqual(4);
    const bare = new Set<string>();
    for (const entry of entries) {
      const loaded = tree(...entry), section = entry[1] === tokenFile;
      // Agents.tsx also holds Home's sidebar list, which no gallery section renders.
      for (const file of loaded) if (!section || !file.endsWith('/ui/Agents.tsx')) for (const name of classes.get(file) ?? []) {
        const from = owners.get(name);
        if (from && ![...from].some(sheet => loaded.has(sheet))) bare.add(`${entry.at(section ? 0 : -1)}: .${name} in ${file} is only in ${[...from].join(', ')}`);
      }
    }
    expect([...bare]).toEqual([]);
  });
  it('uses tokens for interface colours, spacing, radii and type even on commented lines', () => {
    const violations: string[] = [];
    const geometry: string[] = [];
    const spacingOrType = /^(?:(?:row-|column-)?gap|padding(?:-.+)?|border(?:-.+)?-radius|font(?:-size)?|line-height)$/;
    for (const { file, sheet } of stylesheets) {
      if (file === tokenFile) continue;
      sheet.walkDecls(decl => {
        const colour = /#[\da-f]{3,8}\b|\b(?:rgba?|hsla?|oklch)\(\s*[\d.]/i.test(decl.value);
        const pixels = spacingOrType.test(decl.prop) && /\dpx\b/.test(decl.value);
        const location = `${file}:${decl.source?.start?.line} ${decl.toString()}`;
        if (colour || pixels) violations.push(location);
        if (file !== 'src/web/app/editor/canvas-overlay.css'
            && /^(?:(?:min-|max-)?(?:width|height)|top|bottom|left|right|margin.*|inset.*)$/.test(decl.prop)
            && /\dpx\b/.test(decl.value)) geometry.push(location);
      });
    }
    expect(violations).toEqual([]);
    expect(geometry.length, geometry.join('\n')).toBe(FIXED_GEOMETRY);
  });
  it('reserves monospace for source and command samples', () => {
    const unexpected: string[] = [];
    for (const { file, sheet } of stylesheets) sheet.walkRules(rule => {
      rule.each(decl => {
        if (decl.type !== 'decl' || !/^font(?:-family)?$/.test(decl.prop)) return;
        if (!/--font-(code|mono)|monospace|JetBrains Mono/i.test(decl.value)) return;
        for (const selector of rule.selectors) {
          if (!/\.code-sample\b|(?:^|\s)code(?:$|\s)|\.import-textarea\b|^\.ins-css-row \.field input$/.test(selector)) unexpected.push(`${file} ${selector}`);
        }
      });
    });
    expect(unexpected).toEqual([]);
  });
  it('does not add raw buttons or inputs outside the shared controls', () => {
    const outside = tsx.filter(file => !file.includes('/ui/') && !/\/(Canvas|Pins)\.tsx$/.test(file));
    expect(count(outside, /<(button|input|textarea|select)\b/g)).toBe(RAW_CONTROLS);
  });
  it('does not add bare PlainButtons', () => {
    let all = 0;
    const bare: string[] = [];
    for (const [file, tree] of source) visit(tree, node => {
      if (!(ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) || node.tagName.getText() !== 'PlainButton') return;
      all++;
      if (!/\binteractive\b/.test(node.attributes.getText())) bare.push(`${file}:${tree.getLineAndCharacterOfPosition(node.getStart()).line + 1}`);
    });
    expect(all).toBe(PLAIN_BUTTONS);
    expect(bare.length, bare.join('\n')).toBe(PLAIN_WITHOUT_INTERACTIVE);
  });
  it('does not add outline: none outside tokens.css', () => {
    expect(count(css, /outline:\s*none/g)).toBe(OUTLINE_NONE);
  });
  it('stacks only through the z-index tokens', () => {
    expect(count(css, /z-index:\s*-?\d/g) + count(tsx, /zIndex:\s*-?\d/g)).toBe(0);
  });
  it('never transitions all', () => {
    expect(count([...css, 'src/web/app/tokens.css'], /transition(-property)?:\s*all\b/g) + count(tsx, /transition:\s*['"]all\b/g)).toBe(0);
  });
  it('keeps font weights at 500 or below in component css', () => {
    expect(count(css, /font-weight:\s*(?:[6-9]\d\d|bold)\b/g)).toBe(0);
  });
  it('does not add pointer cursors in component css', () => {
    expect(count(css, /cursor:\s*pointer\b/g)).toBe(CURSOR_POINTER);
  });
  it('does not add hard-coded transition or animation durations outside tokens.css', () => {
    const literal: string[] = [];
    for (const { file, sheet } of stylesheets) if (file !== tokenFile) sheet.walkDecls(/^(?:transition|animation)/, decl => {
      if ([...decl.value.matchAll(/(?<![\w.-])(\d*\.?\d+)m?s\b/g)].some(([, time]) => +time)) literal.push(`${file}:${decl.source?.start?.line} ${decl.value}`);
    });
    expect(literal.length, literal.join('\n')).toBe(HARD_CODED_DURATIONS);
  });
  it('honours prefers-reduced-motion in tokens.css', () => {
    expect(readFileSync('src/web/app/tokens.css', 'utf8')).toContain('@media (prefers-reduced-motion: reduce)');
  });
  it('has no class selector that no component uses', () => {
    const used = new Set<string>();
    for (const tree of source.values()) visit(tree, node => { for (const [name] of text(node).matchAll(/[a-z][\w-]*/gi)) used.add(name); });
    const dead = new Set<string>();
    for (const { file, sheet } of stylesheets) sheet.walkRules(rule => {
      for (const [, name] of rule.selector.matchAll(/\.([a-z][\w-]*)/gi)) if (!used.has(name) && !BUILT_CLASS.test(name)) dead.add(`${file}:${rule.source?.start?.line} .${name}`);
    });
    expect([...dead]).toEqual([]);
  });
  it('writes a spacing token instead of a calc() that equals one', () => {
    const px = new Map<string, number>();
    stylesheets.find(({ file }) => file === tokenFile)!.sheet.walkDecls(/^--spac(?:e|ing)-/, decl => { if (/^\d+px$/.test(decl.value)) px.set(decl.prop, parseInt(decl.value)); });
    // Sums, differences and products of spacing tokens and plain numbers; any other term is not a spacing value.
    const value = (calc: string) => calc.split(/\s+(?=[+-]\s)/).reduce((sum, part) => {
      const [, sign, term] = /^([+-]\s+)?(.*)$/.exec(part.trim())!;
      const product = term.split(/\s*\*\s*/).reduce((n, factor) => n * (px.get(/^var\((--[\w-]+)\)$/.exec(factor)?.[1] ?? '') ?? (factor ? +factor : NaN)), 1);
      return sum + (sign?.startsWith('-') ? -product : product);
    }, 0);
    expect([value('var(--spacing-1) + var(--space-tight)'), value('2 * var(--spacing-1) - var(--space-tight)'), value('100% - var(--spacing-1)')]).toEqual([6, 6, NaN]);
    const same: string[] = [];
    for (const { file, sheet } of stylesheets) sheet.walkDecls(decl => {
      for (const [calc, inner] of decl.value.matchAll(/calc\(((?:[^()]|\([^()]*\))*)\)/g)) {
        const token = [...px].find(([, size]) => size === value(inner))?.[0];
        if (token) same.push(`${file}:${decl.source?.start?.line} ${calc} is var(${token})`);
      }
    });
    expect(same).toEqual([]);
  });
  it('does not add imports from ui/ into editor/, or from one feature into the stylesheet of another', () => {
    const feature = (file: string) => file.replace(/^src\/web\/(?:app\/)?/, '').split('/').slice(0, -1)[0] ?? '';
    const editor: string[] = [], sheets: string[] = [];
    for (const [file, tree] of source) for (const node of tree.statements) {
      if (!(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) || !node.moduleSpecifier) continue;
      const to = join(dirname(file), text(node.moduleSpecifier)).replaceAll('\\', '/');
      if (feature(file) === 'ui' && feature(to) === 'editor' && !file.includes('/ui/gallery/')) editor.push(`${file} ${to}`);
      if (to.endsWith('.css') && to !== tokenFile && feature(file) !== feature(to)) sheets.push(`${file} ${to}`);
    }
    expect(editor.length, editor.join('\n')).toBe(UI_IMPORTS_EDITOR);
    expect(sheets.length, sheets.join('\n')).toBe(CROSS_FEATURE_CSS);
  });
  it('keeps stylesheets under their size caps', () => {
    const size = (file: string) => statSync(file).size;
    expect([...css, tokenFile].filter(file => size(file) > (CSS_BYTES[file] ?? DEFAULT_CSS_BYTES)).map(file => `${file} ${size(file)} bytes`)).toEqual([]);
    expect(Object.keys(CSS_BYTES).filter(file => ![...css, tokenFile].includes(file) || size(file) <= DEFAULT_CSS_BYTES)).toEqual([]);
  });
  it('keeps source files under their size caps', () => {
    const size = (file: string) => statSync(file).size / 1024;
    expect(code.filter(file => !file.endsWith('/glyph/data.ts') && size(file) > (FILE_KB[file] ?? DEFAULT_KB)).map(file => `${file} ${size(file).toFixed(1)} KB`)).toEqual([]);
    // A file back under the default no longer needs its own cap.
    expect(Object.keys(FILE_KB).filter(file => !code.includes(file) || size(file) <= DEFAULT_KB)).toEqual([]);
  });
});
