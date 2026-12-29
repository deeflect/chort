export const THEME_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const themeName = (name: string) => THEME_NAME.test(name) && name !== 'default';
export const TOKEN_NAME = /^--[a-zA-Z0-9_-]+$/;
export const UNSAFE_TOKEN_VALUE = /[;{}<>\\\x00-\x1f\x7f]|\/\*|\*\/|(?:expression|image-set|image|src|paint)\s*\(|@import|(?:javascript|vbscript)\s*:/i;
const TOKEN_URL_CALL = /url\s*\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s'"]+))\s*\)/gi;
const SAFE_TOKEN_ASSET = /^\/?assets\/[a-f0-9]{64}\.(?:png|jpg|webp|gif|svg|ico|mp4|webm|mov)$/;

function hasBalancedQuotes(value: string): boolean {
  let quote = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    }
  }
  return quote === '';
}

export function isSafeTokenValue(value: string): boolean {
  if (typeof value !== 'string' || !value.trim() || UNSAFE_TOKEN_VALUE.test(value) || !hasBalancedQuotes(value)) return false;
  if (!/url\s*\(/i.test(value)) return true;
  const urls = [...value.matchAll(TOKEN_URL_CALL)];
  return (value.match(/url\s*\(/gi)?.length ?? 0) === urls.length
    && urls.every(m => SAFE_TOKEN_ASSET.test((m[1] ?? m[2] ?? m[3] ?? '').trim()));
}
export const isSafeTokenDeclaration = (name: string, value: string): boolean => TOKEN_NAME.test(name) && isSafeTokenValue(value);

export const TAILWIND_TOKEN_NAMESPACE: Record<string, string> = {
  breakpoint: 'breakpoint', color: 'color', container: 'container', fontFamily: 'font', fontSize: 'text',
  fontWeight: 'font-weight', letterSpacing: 'tracking', lineHeight: 'leading', opacity: 'opacity', radius: 'radius', shadow: 'shadow', spacing: 'spacing',
};

const REDUNDANT_PREFIXES: Record<string, string[]> = {
  spacing: ['space-'],
  fontWeight: ['weight-'],
  fontSize: ['font-size-'],
  lineHeight: ['line-height-'],
  letterSpacing: ['letter-spacing-'],
};

const TAILWIND_DEFAULT_SCALE: Record<string, RegExp> = {
  spacing: /^(?:\d+(?:\.\d+)?|px)$/,
  fontSize: /^(?:xs|sm|base|lg|xl|[2-9]xl)$/,
  lineHeight: /^(?:none|tight|snug|normal|relaxed|loose)$/,
  letterSpacing: /^(?:tighter|tight|normal|wide|wider|widest)$/,
  fontWeight: /^(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/,
};

export const isTextSubToken = (name: string): boolean =>
  name.startsWith('--text-') && /--(?:line-height|letter-spacing|font-weight)$/.test(name);

export const tailwindTokenName = (name: string, type?: string) => {
  const prefix = type ? TAILWIND_TOKEN_NAMESPACE[type] : undefined;
  if (!prefix || isTextSubToken(name) || name.startsWith(`--${prefix}-`)) return name;
  let body = name.slice(2);
  for (const alt of REDUNDANT_PREFIXES[type!] ?? []) {
    if (body.startsWith(alt) && body.length > alt.length) {
      const stripped = body.slice(alt.length);
      if (!TAILWIND_DEFAULT_SCALE[type!]?.test(stripped)) body = stripped;
      break;
    }
  }
  return `--${prefix}-${body}`;
};

function alwaysAliases(name: string, value: string, base: string, themes?: Record<string, Record<string, string>>) {
  return isSelfAlias(base, value) && Object.values(themes ?? {}).every(overrides =>
    !Object.hasOwn(overrides, name) || isSelfAlias(base, overrides[name]));
}

export function tailwindTokenMap(
  tokens: string[] | Record<string, string>,
  tokenMeta: Record<string, { type?: string }>,
  themes?: Record<string, Record<string, string>>,
): Map<string, string> {
  const names = Array.isArray(tokens) ? tokens : Object.keys(tokens);
  const declared = new Set(names);
  const taken = new Set(declared);
  for (const name of names) {
    const type = tokenMeta[name]?.type;
    const prefix = type ? TAILWIND_TOKEN_NAMESPACE[type] : undefined;
    if (!prefix || name.startsWith(`--${prefix}-`)) continue;
    const unstripped = `--${prefix}-${name.slice(2)}`;
    if (tailwindTokenName(name, type) === unstripped) taken.add(unstripped);
  }
  const map = new Map<string, string>();
  for (const name of names) {
    const type = tokenMeta[name]?.type;
    const prefix = type ? TAILWIND_TOKEN_NAMESPACE[type] : undefined;
    const candidate = tailwindTokenName(name, type);
    const unstripped = prefix ? `--${prefix}-${name.slice(2)}` : name;
    const target = prefix && candidate !== name && candidate !== unstripped && taken.has(candidate)
      ? unstripped
      : candidate;
    taken.add(target);
    // An explicit namespaced token can diverge from its base in a theme.
    const collision = target !== name && declared.has(target);
    const alias = collision && !Array.isArray(tokens) && alwaysAliases(target, tokens[target], name, themes);
    map.set(name, collision && !alias ? name : target);
  }
  return map;
}

// Standard shadcn/ui semantic variable names (unprefixed in :root, mapped to --color-* in @theme inline).
export const SHADCN_COLOR_NAMES = new Set([
  '--background', '--foreground',
  '--card', '--card-foreground',
  '--popover', '--popover-foreground',
  '--primary', '--primary-foreground',
  '--secondary', '--secondary-foreground',
  '--muted', '--muted-foreground',
  '--accent', '--accent-foreground',
  '--destructive', '--destructive-foreground',
  '--border', '--input', '--ring',
  '--surface', '--surface-foreground',
  '--sidebar', '--sidebar-foreground',
  '--sidebar-primary', '--sidebar-primary-foreground',
  '--sidebar-accent', '--sidebar-accent-foreground',
  '--sidebar-border', '--sidebar-ring',
]);

export const isShadcnColorToken = (name: string): boolean =>
  SHADCN_COLOR_NAMES.has(name) || /^--chart-\d+$/.test(name);

export const isShadcnRadiusToken = (name: string): boolean => name === '--radius';

export function tokenGroup(name: string): string {
  if (name.startsWith('--color-') || isShadcnColorToken(name)) return 'Colors';
  if (name.startsWith('--font-') || name.startsWith('--text-') || name.startsWith('--leading-') || name.startsWith('--line-height-') || name.startsWith('--tracking-') || name.startsWith('--letter-spacing-')) return 'Fonts';
  if (name.startsWith('--spacing-') || name.startsWith('--space-')) return 'Spacing';
  if (name.startsWith('--radius-') || isShadcnRadiusToken(name)) return 'Radius';
  return 'Other';
}

export function isSelfAlias(name: string, value: string): boolean {
  const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value.trim());
  return !!ref && ref[1] === name;
}

// Custom properties inherit their computed value. Re-declare dependent aliases where a theme changes their inputs.
export function themeDeclarations(entries: [string, string][], overrides: Record<string, string>): Record<string, string> {
  const dependents = new Map<string, [string, string][]>();
  for (const entry of entries) for (const [, name] of entry[1].matchAll(/var\(\s*(--[\w-]+)/g)) {
    const list = dependents.get(name) ?? [];
    list.push(entry);
    dependents.set(name, list);
  }
  const result = { ...overrides }, queue = Object.keys(result);
  for (const key of queue) for (const [name, value] of dependents.get(key) ?? []) {
    if (Object.hasOwn(result, name)) continue;
    result[name] = value;
    queue.push(name);
  }
  return result;
}

export function formatThemeBlocksCss(
  themes: Record<string, Record<string, string>> | undefined,
  map?: Map<string, string>,
  options: { shadcn?: boolean; entries?: [string, string][]; included?: Set<string> } = {},
): string[] {
  if (!themes) return [];
  const safeEntries = (options.entries ?? []).filter(([name, value]) => isSafeTokenDeclaration(name, value));
  const rewrite = (value: string) => map
    ? value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, () => map.get(token) ?? token))
    : value;
  const blocks: string[] = [];
  for (const [theme, overrides] of Object.entries(themes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    if (!themeName(theme) || !overrides || typeof overrides !== 'object') continue;
    const safeOverrides: Record<string, string> = {};
    for (const [name, value] of Object.entries(overrides)) {
      if (isSafeTokenDeclaration(name, value)) safeOverrides[name] = value;
    }
    const lines: string[] = [];
    for (const [name, value] of Object.entries(themeDeclarations(safeEntries, safeOverrides)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (options.included && !options.included.has(name)) continue;
      const target = map?.get(name) ?? name;
      const val = rewrite(value);
      if (!isSafeTokenDeclaration(target, val) || isSelfAlias(target, val)) continue;
      lines.push(`  ${target}: ${val};`);
    }
    if (!lines.length) continue;
    const selector = options.shadcn && theme === 'dark' ? '[data-theme="dark"], .dark' : `[data-theme="${theme}"]`;
    blocks.push(`${selector} {\n${lines.join('\n')}\n}`);
  }
  return blocks;
}

export function formatTailwindTokensCss(
  entries: [string, string][],
  tokenMeta: Record<string, { type?: string }>,
  allEntries: [string, string][] = entries,
  themes?: Record<string, Record<string, string>>,
): { css: string; map: Map<string, string> } {
  const safeEntries = entries.filter(([name, value]) => isSafeTokenDeclaration(name, value));
  const safeAll = allEntries === entries ? safeEntries : allEntries.filter(([name, value]) => isSafeTokenDeclaration(name, value));
  const map = tailwindTokenMap(Object.fromEntries(safeAll), tokenMeta, themes);
  const rewrite = (value: string) => value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, () => map.get(token) ?? token));
  const lines: string[] = [];
  for (const [name, value] of safeEntries) {
    const mapped = map.get(name) ?? name;
    const next = rewrite(value);
    if (!isSafeTokenDeclaration(mapped, next) || isSelfAlias(mapped, next)) continue;
    lines.push(`  ${mapped}: ${next};`);
  }
  const blocks = [`@theme {\n${lines.join('\n')}\n}`, ...formatThemeBlocksCss(themes, map, { entries: safeAll, included: new Set(safeEntries.map(([name]) => name)) })];
  return { css: blocks.join('\n\n'), map };
}

const COLOR_TOKEN_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;

function resolveTokenAlias(name: string, lookup: Map<string, string>): string {
  const seen = new Set<string>();
  let current = name;
  while (!seen.has(current)) {
    seen.add(current);
    const value = lookup.get(current)?.trim() ?? '';
    const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value);
    if (!ref || !lookup.has(ref[1])) return value;
    current = ref[1];
  }
  return '';
}

function classifyShadcnToken(name: string, metaType?: string, value?: string, lookup?: Map<string, string>): string | undefined {
  if (metaType) return metaType;
  if (name.startsWith('--color-') || isShadcnColorToken(name)) return 'color';
  if (name.startsWith('--radius-') || isShadcnRadiusToken(name)) return 'radius';
  if (name.startsWith('--shadow-')) return 'shadow';
  if (name.startsWith('--spacing-') || name.startsWith('--space-')) return 'spacing';
  if (name.startsWith('--font-weight-') || name.startsWith('--weight-') || name.endsWith('--font-weight')) return 'fontWeight';
  if (name.endsWith('--line-height')) return 'lineHeight';
  if (name.endsWith('--letter-spacing')) return 'letterSpacing';
  if (name.startsWith('--font-size-')) return 'fontSize';
  if (name.startsWith('--font-')) return 'fontFamily';
  if (name.startsWith('--text-')) {
    const resolved = lookup ? resolveTokenAlias(name, lookup) : (value?.trim() ?? '');
    return resolved && COLOR_TOKEN_VALUE.test(resolved) ? 'color' : 'fontSize';
  }
  if (name.startsWith('--leading-') || name.startsWith('--line-height-')) return 'lineHeight';
  if (name.startsWith('--tracking-') || name.startsWith('--letter-spacing-')) return 'letterSpacing';
  if (name.startsWith('--opacity-')) return 'opacity';
  if (name.startsWith('--breakpoint-')) return 'breakpoint';
  if (name.startsWith('--container-')) return 'container';
  return undefined;
}

// Formats design tokens as shadcn/ui Tailwind v4 CSS:
// - :root holds runtime semantic color vars, --radius, custom vars, and font sizes (kept out of @theme --text-* to avoid cn() color collisions).
// - @theme inline maps var()-referencing tokens (runtime semantic colors, derived radii, var()-aliased fonts).
// - @theme holds static Tailwind scale tokens (--radius-*, --font-*, --spacing-*, --shadow-*, etc.) so both utilities and var(--*) resolve.
export function formatShadcnTokensCss(
  entries: [string, string][],
  tokenMeta: Record<string, { type?: string }>,
  allEntries: [string, string][] = entries,
  themes?: Record<string, Record<string, string>>,
): { css: string; map: Map<string, string> } {
  const safeEntries = entries.filter(([name, value]) => isSafeTokenDeclaration(name, value));
  const safeAll = allEntries === entries ? safeEntries : allEntries.filter(([name, value]) => isSafeTokenDeclaration(name, value));
  const all = new Map(safeAll);
  const isRedundantColorAlias = (name: string, value: string) => {
    if (!name.startsWith('--color-')) return false;
    const base = `--${name.slice(8)}`;
    return all.has(base) && alwaysAliases(name, value, base, themes);
  };

  const map = new Map<string, string>();
  const takenRoot = new Set<string>();
  const takenTheme = new Set<string>(all.keys());
  for (const [name, value] of safeAll) {
    const type = classifyShadcnToken(name, tokenMeta[name]?.type, value, all);
    const prefix = type ? TAILWIND_TOKEN_NAMESPACE[type] : undefined;
    if (!prefix || type === 'color' || type === 'fontSize' || isTextSubToken(name) || name === '--radius' || name.startsWith(`--${prefix}-`)) continue;
    const unstripped = `--${prefix}-${name.slice(2)}`;
    if (tailwindTokenName(name, type) === unstripped) takenTheme.add(unstripped);
  }
  for (const [name, value] of safeAll) {
    if (isRedundantColorAlias(name, value)) {
      map.set(name, `--${name.slice(8)}`);
      continue;
    }
    const type = classifyShadcnToken(name, tokenMeta[name]?.type, value, all);
    if (type === 'color') {
      const bare = name.startsWith('--color-') ? `--${name.slice(8)}` : name;
      const rootName = bare !== name && TOKEN_NAME.test(bare) && !all.has(bare) && !takenRoot.has(bare) ? bare : name;
      takenRoot.add(rootName);
      map.set(name, rootName);
    } else if (type === 'fontSize' || isTextSubToken(name) || type === undefined || name === '--radius') {
      map.set(name, name);
    } else if (type in TAILWIND_TOKEN_NAMESPACE) {
      const candidate = tailwindTokenName(name, type);
      const unstripped = `--${TAILWIND_TOKEN_NAMESPACE[type]}-${name.slice(2)}`;
      const target = candidate !== name && candidate !== unstripped && takenTheme.has(candidate) ? unstripped : candidate;
      takenTheme.add(target);
      map.set(name, target);
    } else {
      map.set(name, tailwindTokenName(name, type));
    }
  }

  const rewrite = (value: string) => value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, () => map.get(token) ?? token));
  const rootLines: string[] = [];
  const fontSizeLines: string[] = [];
  const themeInlineLines: string[] = [];
  const themeStaticLines: string[] = [];
  const hasExplicitRadiusSteps = safeAll.some(([name]) => name.startsWith('--radius-'));

  for (const [name, value] of safeEntries) {
    if (isRedundantColorAlias(name, value)) continue;
    const type = classifyShadcnToken(name, tokenMeta[name]?.type, value, all);
    const val = rewrite(value);
    if (!isSafeTokenValue(val)) continue;
    if (type === 'color') {
      const rootName = map.get(name) ?? name;
      if (!TOKEN_NAME.test(rootName) || isSelfAlias(rootName, val)) continue;
      rootLines.push(`  ${rootName}: ${val};`);
      const mappedThemeName = rootName.startsWith('--color-') ? rootName : `--color-${rootName.slice(2)}`;
      if (mappedThemeName !== rootName && TOKEN_NAME.test(mappedThemeName)) themeInlineLines.push(`  ${mappedThemeName}: var(${rootName});`);
    } else if (name === '--radius') {
      rootLines.push(`  --radius: ${val};`);
      if (!hasExplicitRadiusSteps) {
        themeInlineLines.push('  --radius-sm: calc(var(--radius) - 4px);');
        themeInlineLines.push('  --radius-md: calc(var(--radius) - 2px);');
        themeInlineLines.push('  --radius-lg: var(--radius);');
        themeInlineLines.push('  --radius-xl: calc(var(--radius) + 4px);');
      }
    } else if (type === 'shadow') {
      const target = map.get(name) ?? name;
      if (TOKEN_NAME.test(target) && !isSelfAlias(target, val)) themeStaticLines.push(`  ${target}: ${val};`);
    } else if (type === 'fontSize' || isTextSubToken(name)) {
      if (TOKEN_NAME.test(name)) fontSizeLines.push(`  ${name}: ${val};`);
    } else if (type && type in TAILWIND_TOKEN_NAMESPACE) {
      const target = map.get(name) ?? name;
      if (!TOKEN_NAME.test(target) || isSelfAlias(target, val)) continue;
      if (/\bvar\(/.test(val)) themeInlineLines.push(`  ${target}: ${val};`);
      else themeStaticLines.push(`  ${target}: ${val};`);
    } else {
      if (TOKEN_NAME.test(name) && !isSelfAlias(name, val)) rootLines.push(`  ${name}: ${val};`);
    }
  }

  const blocks: string[] = [];
  if (rootLines.length || fontSizeLines.length) {
    const body = [
      ...rootLines,
      ...(fontSizeLines.length ? ['  /* Font sizes: expose via @utility type-* instead of @theme --text-* to avoid cn() color collisions. */', ...fontSizeLines] : []),
    ];
    blocks.push(`:root {\n${body.join('\n')}\n}`);
  }
  blocks.push(...formatThemeBlocksCss(themes, map, { shadcn: true, entries: safeAll, included: new Set(safeEntries.map(([name]) => name)) }));
  if (themeInlineLines.length) blocks.push(`@theme inline {\n${themeInlineLines.join('\n')}\n}`);
  if (themeStaticLines.length) blocks.push(`@theme {\n${themeStaticLines.join('\n')}\n}`);
  return { css: blocks.join('\n\n'), map };
}
