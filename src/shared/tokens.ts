export const THEME_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const themeName = (name: string) => THEME_NAME.test(name) && name !== 'default';

export const TAILWIND_TOKEN_NAMESPACE: Record<string, string> = {
  breakpoint: 'breakpoint', color: 'color', container: 'container', fontFamily: 'font', fontSize: 'text',
  fontWeight: 'font-weight', letterSpacing: 'tracking', lineHeight: 'leading', opacity: 'opacity', radius: 'radius', shadow: 'shadow', spacing: 'spacing',
};

export const tailwindTokenName = (name: string, type?: string) => {
  const prefix = type ? TAILWIND_TOKEN_NAMESPACE[type] : undefined;
  return prefix && !name.startsWith(`--${prefix}-`) ? `--${prefix}-${name.slice(2)}` : name;
};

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
  if (name.startsWith('--font-')) return 'Fonts';
  if (name.startsWith('--spacing-') || name.startsWith('--space-')) return 'Spacing';
  if (name.startsWith('--radius-') || isShadcnRadiusToken(name)) return 'Radius';
  return 'Other';
}

export function isSelfAlias(name: string, value: string): boolean {
  const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value.trim());
  return !!ref && ref[1] === name;
}

export function formatThemeBlocksCss(
  themes: Record<string, Record<string, string>> | undefined,
  map?: Map<string, string>,
  options: { shadcn?: boolean; included?: Set<string> } = {},
): string[] {
  if (!themes) return [];
  const rewrite = (value: string) => map
    ? value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, map.get(token) ?? token))
    : value;
  const blocks: string[] = [];
  for (const [theme, overrides] of Object.entries(themes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const lines: string[] = [];
    for (const [name, value] of Object.entries(overrides).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
      if (options.included && !options.included.has(name)) continue;
      const target = map?.get(name) ?? name;
      const val = rewrite(value);
      if (isSelfAlias(target, val)) continue;
      lines.push(`  ${target}: ${val};`);
    }
    if (!lines.length) continue;
    const selector = options.shadcn && theme === 'dark' ? '.dark' : `[data-theme="${theme}"]`;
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
  const map = new Map(allEntries.map(([name]) => [name, tailwindTokenName(name, tokenMeta[name]?.type)]));
  const rewrite = (value: string) => value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, map.get(token) ?? token));
  const lines: string[] = [];
  for (const [name, value] of entries) {
    const mapped = map.get(name) ?? name;
    const next = rewrite(value);
    if (isSelfAlias(mapped, next)) continue;
    lines.push(`  ${mapped}: ${next};`);
  }
  const blocks = [`@theme {\n${lines.join('\n')}\n}`, ...formatThemeBlocksCss(themes, map, { included: new Set(entries.map(([name]) => name)) })];
  return { css: blocks.join('\n\n'), map };
}

function classifyShadcnToken(name: string, metaType?: string): string | undefined {
  if (metaType) return metaType;
  if (name.startsWith('--color-') || isShadcnColorToken(name)) return 'color';
  if (name.startsWith('--radius-') || isShadcnRadiusToken(name)) return 'radius';
  if (name.startsWith('--shadow-')) return 'shadow';
  if (name.startsWith('--spacing-') || name.startsWith('--space-')) return 'spacing';
  if (name.startsWith('--font-weight-')) return 'fontWeight';
  if (name.startsWith('--font-size-')) return 'fontSize';
  if (name.startsWith('--font-')) return 'fontFamily';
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
  const all = new Map(allEntries);
  const isRedundantColorAlias = (name: string, value: string) => {
    if (!name.startsWith('--color-')) return false;
    const base = `--${name.slice(8)}`;
    const match = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value.trim());
    return !!match && match[1] === base && all.has(base);
  };

  const map = new Map<string, string>();
  const takenRoot = new Set<string>();
  for (const [name, value] of allEntries) {
    if (isRedundantColorAlias(name, value)) {
      map.set(name, `--${name.slice(8)}`);
      continue;
    }
    const type = classifyShadcnToken(name, tokenMeta[name]?.type);
    if (type === 'color') {
      const bare = name.startsWith('--color-') ? `--${name.slice(8)}` : name;
      const rootName = bare !== name && !all.has(bare) && !takenRoot.has(bare) ? bare : name;
      takenRoot.add(rootName);
      map.set(name, rootName);
    } else if (type === 'fontSize' || type === undefined || name === '--radius') {
      map.set(name, name);
    } else if (type === 'shadow') {
      map.set(name, tailwindTokenName(name, 'shadow'));
    } else {
      map.set(name, tailwindTokenName(name, type));
    }
  }

  const rewrite = (value: string) => value.replace(/var\(\s*(--[a-zA-Z0-9_-]+)/g, (match, token: string) => match.replace(token, map.get(token) ?? token));
  const rootLines: string[] = [];
  const fontSizeLines: string[] = [];
  const themeInlineLines: string[] = [];
  const themeStaticLines: string[] = [];
  const hasExplicitRadiusSteps = allEntries.some(([name]) => name.startsWith('--radius-'));

  for (const [name, value] of entries) {
    if (isRedundantColorAlias(name, value)) continue;
    const type = classifyShadcnToken(name, tokenMeta[name]?.type);
    const val = rewrite(value);
    if (type === 'color') {
      const rootName = map.get(name) ?? name;
      if (isSelfAlias(rootName, val)) continue;
      rootLines.push(`  ${rootName}: ${val};`);
      const themeName = rootName.startsWith('--color-') ? rootName : `--color-${rootName.slice(2)}`;
      if (themeName !== rootName) themeInlineLines.push(`  ${themeName}: var(${rootName});`);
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
      if (!isSelfAlias(target, val)) themeStaticLines.push(`  ${target}: ${val};`);
    } else if (type === 'fontSize') {
      fontSizeLines.push(`  ${name}: ${val};`);
    } else if (type && type in TAILWIND_TOKEN_NAMESPACE) {
      const target = map.get(name) ?? name;
      if (isSelfAlias(target, val)) continue;
      if (/\bvar\(/.test(val)) themeInlineLines.push(`  ${target}: ${val};`);
      else themeStaticLines.push(`  ${target}: ${val};`);
    } else {
      if (!isSelfAlias(name, val)) rootLines.push(`  ${name}: ${val};`);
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
  blocks.push(...formatThemeBlocksCss(themes, map, { shadcn: true, included: new Set(entries.map(([name]) => name)) }));
  if (themeInlineLines.length) blocks.push(`@theme inline {\n${themeInlineLines.join('\n')}\n}`);
  if (themeStaticLines.length) blocks.push(`@theme {\n${themeStaticLines.join('\n')}\n}`);
  return { css: blocks.join('\n\n'), map };
}
