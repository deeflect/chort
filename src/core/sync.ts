import { isShadcnColorToken, isShadcnRadiusToken, themeName } from '../shared/tokens.ts';

export type ParsedToken = { name: string; value: string; type?: string };
export type ParseCssTokensResult = { tokens: ParsedToken[]; themes: Record<string, Record<string, string>>; warnings: string[] };

const COLOR_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;
const FONT_GENERIC = /\b(?:sans-serif|serif|monospace|cursive|fantasy|system-ui|ui-sans-serif|ui-serif|ui-monospace)\b/i;

export function inferTokenType(name: string, value: string): string | undefined {
  const lower = name.toLowerCase();
  const v = value.trim();

  if (lower.startsWith('--color-') || isShadcnColorToken(lower)) return 'color';
  if (lower.startsWith('--radius-') || isShadcnRadiusToken(lower)) return 'radius';
  if (lower.startsWith('--shadow-')) return 'shadow';
  if (lower.startsWith('--spacing-') || lower.startsWith('--space-')) return 'spacing';
  if (lower.startsWith('--font-weight-')) return 'fontWeight';
  if (lower.startsWith('--font-size-')) return 'fontSize';
  if (lower.startsWith('--font-')) return 'fontFamily';
  if (lower.startsWith('--text-')) return COLOR_VALUE.test(v) ? 'color' : 'fontSize';
  if (lower.startsWith('--leading-') || lower.startsWith('--line-height-')) return 'lineHeight';
  if (lower.startsWith('--tracking-') || lower.startsWith('--letter-spacing-')) return 'letterSpacing';
  if (lower.startsWith('--breakpoint-')) return 'breakpoint';
  if (lower.startsWith('--container-')) return 'container';
  if (lower.startsWith('--opacity-')) return 'opacity';

  if (COLOR_VALUE.test(v)) return 'color';
  if (FONT_GENERIC.test(v) || (v.includes(',') && /["']/.test(v))) return 'fontFamily';
  if (/(?:^|-)radius(?:-|$)/.test(lower)) return 'radius';
  if (/(?:^|-)(?:spacing|space|gap)(?:-|$)/.test(lower)) return 'spacing';
  if (/(?:^|-)weight(?:-|$)/.test(lower)) return 'fontWeight';
  if (/(?:^|-)opacity(?:-|$)/.test(lower)) return 'opacity';
  if (/(?:^|-)(?:leading|line-height)(?:-|$)/.test(lower)) return 'lineHeight';
  if (/(?:^|-)(?:tracking|letter-spacing)(?:-|$)/.test(lower)) return 'letterSpacing';
  if (/(?:^|-)breakpoint(?:-|$)/.test(lower)) return 'breakpoint';
  if (/(?:^|-)container(?:-|$)/.test(lower)) return 'container';
  return undefined;
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function tokenBlockTheme(selector: string): string | null | undefined {
  const trimmed = selector.trim();
  if (/^@theme(?:\s+[a-z-]+)*$/i.test(trimmed)) return null;
  let foundTheme: string | null | undefined = undefined;
  for (const part of trimmed.split(',')) {
    const s = part.trim();
    const attr = /\[data-theme\s*=\s*(?:["']([^"']+)["']|([a-zA-Z0-9_-]+))\s*\]/i.exec(s);
    if (attr) {
      const slug = (attr[1] ?? attr[2] ?? '').trim().toLowerCase();
      if (themeName(slug)) return slug;
      foundTheme = null;
      continue;
    }
    if (/^(?:(?:html|:root)\s*)?\.dark(?:$|[\s>+~])/.test(s)) return 'dark';
    if (/(?:^|[\s>+~])(?::root|html:root)(?:$|[\s.:#\[>+~])/.test(s) || /\[data-theme(?:\s*[~|^$*]?=[^\]]*)?\]/i.test(s)) foundTheme = null;
  }
  return foundTheme;
}

function splitDeclarations(body: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let quote: string | null = null;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') paren++;
    else if (ch === ')' && paren > 0) paren--;
    else if (ch === ';' && paren === 0) {
      parts.push(body.slice(start, i));
      start = i + 1;
    }
  }
  if (start < body.length) parts.push(body.slice(start));
  return parts;
}

function extractTokenBodies(css: string): { body: string; theme: string | null }[] {
  const bodies: { body: string; theme: string | null }[] = [];
  let i = 0;
  let quote: string | null = null;

  const scan = (src: string) => {
    let pos = 0;
    let headerStart = 0;
    while (pos < src.length) {
      const ch = src[pos];
      if (quote) {
        if (ch === '\\') { pos += 2; continue; }
        if (ch === quote) quote = null;
        pos++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; pos++; continue; }
      if (ch === ';') { headerStart = pos + 1; pos++; continue; }
      if (ch === '{') {
        const selector = src.slice(headerStart, pos).trim();
        let depth = 1;
        let bodyPos = pos + 1;
        let innerQuote: string | null = null;
        while (bodyPos < src.length && depth > 0) {
          const c = src[bodyPos];
          if (innerQuote) {
            if (c === '\\') { bodyPos += 2; continue; }
            if (c === innerQuote) innerQuote = null;
            bodyPos++;
            continue;
          }
          if (c === '"' || c === "'") innerQuote = c;
          else if (c === '{') depth++;
          else if (c === '}') depth--;
          bodyPos++;
        }
        const body = src.slice(pos + 1, depth === 0 ? bodyPos - 1 : bodyPos);
        const blockTheme = tokenBlockTheme(selector);
        if (blockTheme !== undefined) {
          bodies.push({ body, theme: blockTheme });
        } else if (/^@(?:layer|media|supports)\b/i.test(selector)) {
          scan(body);
        }
        pos = bodyPos;
        headerStart = pos;
        continue;
      }
      pos++;
    }
  };

  void i;
  scan(css);
  return bodies;
}

export function parseCssTokens(css: string, { baseOnly = false } = {}): ParseCssTokensResult {
  const warnings: string[] = [];
  const cleaned = stripCssComments(css);
  const bodies = extractTokenBodies(cleaned);

  if (!bodies.length) {
    if (cleaned.trim()) warnings.push('No :root, .dark, [data-theme], or @theme blocks found.');
    return { tokens: [], themes: {}, warnings };
  }

  const map = new Map<string, ParsedToken>();
  const themes: Record<string, Record<string, string>> = {};
  const unsafe = new Set(['__proto__', 'constructor', 'prototype']);

  for (const { body, theme } of bodies) {
    if (baseOnly && theme) continue;
    for (const rawDecl of splitDeclarations(body)) {
      const decl = rawDecl.trim();
      if (!decl || !decl.startsWith('--')) continue;
      const colon = decl.indexOf(':');
      if (colon < 0) {
        warnings.push(`Skipped malformed declaration "${decl.slice(0, 40)}".`);
        continue;
      }
      const name = decl.slice(0, colon).trim();
      const value = decl.slice(colon + 1).replace(/\s*!important\s*$/i, '').trim();
      if (!/^--[a-zA-Z0-9_-]+$/.test(name) || unsafe.has(name)) {
        warnings.push(`Skipped invalid token name "${name}".`);
        continue;
      }
      if (!value) {
        warnings.push(`Skipped empty value for token "${name}".`);
        continue;
      }
      const type = inferTokenType(name, value);
      if (theme) {
        const bucket = themes[theme] ??= {};
        if (Object.hasOwn(bucket, name)) warnings.push(`Duplicate token "${name}" in theme "${theme}" (later value kept).`);
        bucket[name] = value;
        if (!map.has(name)) map.set(name, type ? { name, value, type } : { name, value });
      } else {
        if (map.has(name)) warnings.push(`Duplicate token "${name}" (later value kept).`);
        map.set(name, type ? { name, value, type } : { name, value });
      }
    }
  }

  // Second pass: resolve var(--ref) aliases to inherit the referenced token's inferred type.
  for (const token of map.values()) {
    if (token.type) continue;
    const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*(?:,[^)]*)?\)$/.exec(token.value);
    if (ref && map.get(ref[1])?.type) token.type = map.get(ref[1])!.type;
  }

  return { tokens: [...map.values()], themes, warnings };
}
