import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';
import type { Doc } from '../../shared/types.ts';
import { formatThemeBlocksCss } from '../../shared/tokens.ts';
import { formatTokensCss } from '../handoff.ts';
import { declaration } from './astro-values.ts';
import { parseTokens, tokenFile } from './source.ts';

export const astroSheet = 'src/styles/tokens.css';

// Keep a starter's shared sheet authoritative on subsequent handoffs. A linked site owns
// its existing sheet, so the new page imports it and adds only missing values locally.
export async function astroTokens(root: string, doc: Doc, linked: boolean) {
  const file = await tokenFile(root);
  const existing = file ? await readFile(file.path, 'utf8') : '';
  const parsed = parseTokens(existing);
  const defined = new Map(parsed.map(t => [(t.theme ?? '') + ':' + t.name, t.value]));
  const conflicts = new Set<string>();
  // oxfmt lowercases hex colors. Other token values, including var() references, may be case-sensitive.
  const comparable = (value: string) => /^#[a-f0-9]+$/i.test(value) ? value.toLowerCase() : value;
  function missing(theme: string, input: Record<string, string>) {
    if (theme && !/^[\w-]+$/.test(theme)) throw Error('Invalid token theme');
    return Object.fromEntries(Object.entries(input).filter(([name, value]) => {
      if (!/^--[\w-]+$/.test(name) || !value.trim() || /[;{}<>\x00-\x1f]|\/\*|@import|url\s*\(/i.test(value)) throw Error('Unsupported Astro token: ' + name);
      declaration([name, value]);
      const current = defined.get(theme + ':' + name);
      if (current !== undefined && comparable(current) !== comparable(value)) conflicts.add(name);
      return current === undefined;
    }));
  }
  const tokens = missing('', doc.tokens);
  const themes = Object.fromEntries(Object.entries(doc.themes ?? {}).map(([theme, entries]) => [theme, missing(theme, entries)]));
  // Keep full :root entries (existing + added) so dependent aliases (e.g. --surface: var(--bg)) re-declare inside theme blocks,
  // excluding any token already declared in that theme so existing user theme overrides are never overwritten.
  const allRoot: [string, string][] = Object.entries({ ...Object.fromEntries(parsed.filter(t => !t.theme).map(t => [t.name, t.value])), ...tokens });
  const rootCss = formatTokensCss({ ...doc, tokens, themes: {} });
  const themeCss = Object.entries(themes).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).flatMap(([theme, entries]) =>
    formatThemeBlocksCss({ [theme]: entries }, undefined, { entries: allRoot.filter(([name]) => !defined.has(theme + ':' + name)) }),
  ).join('\n\n');
  const next = [rootCss, themeCss].filter(Boolean).join('\n\n');
  const prefix = linked && file ? '@import "' + posix.relative('src/styles/chort', file.source) + '";\n' : '';
  const css = (linked ? prefix : existing) + (next ? (prefix || existing ? '\n' : '') + next : '');
  return { exists: !!file, source: file?.source ?? astroSheet, existing, css, added: Object.keys(tokens).length, conflicts: [...conflicts] };
}
