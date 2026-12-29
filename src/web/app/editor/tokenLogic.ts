import { isShadcnColorToken, isShadcnRadiusToken } from '../../../shared/tokens.ts';
import type { Doc } from '../../../shared/types.ts';

export const TOKEN_TYPES = [
  { type: 'color', label: 'Color', prefix: '--color-', value: '#FFFFFF' },
  { type: 'spacing', label: 'Spacing', prefix: '--spacing-', value: '8px' },
  { type: 'radius', label: 'Radius', prefix: '--radius-', value: '8px' },
  { type: 'fontFamily', label: 'Font family', prefix: '--font-', value: 'Inter' },
  { type: 'fontSize', label: 'Font size', prefix: '--text-', value: '13px' },
  { type: 'fontWeight', label: 'Font weight', prefix: '--font-weight-', value: '400' },
  { type: 'lineHeight', label: 'Line height', prefix: '--leading-', value: '20px' },
  { type: 'letterSpacing', label: 'Letter spacing', prefix: '--tracking-', value: '0em' },
  { type: 'shadow', label: 'Shadow', prefix: '--shadow-', value: '0 4px 12px #00000066' },
  { type: 'opacity', label: 'Opacity', prefix: '--opacity-', value: '50%' },
  { type: 'breakpoint', label: 'Breakpoint', prefix: '--breakpoint-', value: '768px' },
  { type: 'container', label: 'Container', prefix: '--container-', value: '1200px' },
] as const;
export type TokenType = typeof TOKEN_TYPES[number]['type'] | 'other';
// Longest prefix first, so --font-weight- wins over --font-.
const BY_PREFIX = [...TOKEN_TYPES].sort((a, b) => b.prefix.length - a.prefix.length);
const COLOR_TOKEN_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;

function resolveTokenValue(doc: Doc, name: string): string {
  const seen = new Set<string>();
  let current = name;
  while (!seen.has(current)) {
    seen.add(current);
    const value = (doc.tokens[current] ?? '').trim();
    const ref = /^var\(\s*(--[a-zA-Z0-9_-]+)\s*\)$/.exec(value);
    if (!ref || !Object.hasOwn(doc.tokens, ref[1])) return value;
    current = ref[1];
  }
  return '';
}

export function tokenType(doc: Doc, name: string): TokenType {
  const meta = doc.tokenMeta[name]?.type;
  const explicit = TOKEN_TYPES.find(item => item.type === meta)?.type;
  if (explicit) return explicit;
  if (name.endsWith('--line-height')) return 'lineHeight';
  if (name.endsWith('--letter-spacing')) return 'letterSpacing';
  if (name.endsWith('--font-weight')) return 'fontWeight';
  if (name.startsWith('--text-') && COLOR_TOKEN_VALUE.test(resolveTokenValue(doc, name))) return 'color';
  return BY_PREFIX.find(item => name.startsWith(item.prefix))?.type
    ?? (isShadcnColorToken(name) ? 'color' : isShadcnRadiusToken(name) ? 'radius' : 'other');
}

// The prefix hidden in the list and kept on rename: the type's prefix when the name has it, else "--".
export function tokenPrefix(doc: Doc, name: string): string {
  const prefix = TOKEN_TYPES.find(item => item.type === tokenType(doc, name))?.prefix;
  return prefix && name.startsWith(prefix) && name.length > prefix.length ? prefix : '--';
}

export type TokenRow = { name: string; short: string; value: string };
export type TokenGroup = { type: TokenType; label: string; rows: TokenRow[] };

export function tokenGroups(doc: Doc, query: string): TokenGroup[] {
  const q = query.trim().toLowerCase();
  const groups: TokenGroup[] = [...TOKEN_TYPES.map(({ type, label }) => ({ type, label, rows: [] as TokenRow[] })), { type: 'other', label: 'Other', rows: [] }];
  for (const [name, value] of Object.entries(doc.tokens).sort(([a], [b]) => a.localeCompare(b))) {
    const short = name.slice(tokenPrefix(doc, name).length);
    if (q && !name.toLowerCase().includes(q) && !value.toLowerCase().includes(q)) continue;
    groups.find(group => group.type === tokenType(doc, name))!.rows.push({ name, short, value });
  }
  // Scales read small to large (4px … 64px); colours and anything non-numeric keep name order.
  for (const group of groups) if (group.type !== 'color') group.rows.sort((a, b) => (parseFloat(a.value) - parseFloat(b.value)) || 0);
  return groups.filter(group => group.rows.length);
}

// Full token name for an edited short name, or null when it is empty, malformed or taken by another token.
export function tokenName(doc: Doc, prefix: string, short: string, current?: string): string | null {
  const name = `${prefix}${short.trim()}`;
  if (!/^[A-Za-z0-9_-]+$/.test(short.trim()) || name !== current && Object.hasOwn(doc.tokens, name)) return null;
  return name;
}

// New token of a type: "<prefix>new", then new-2, new-3...
export function newTokenName(doc: Doc, prefix: string): string {
  let n = 1;
  while (Object.hasOwn(doc.tokens, `${prefix}new${n > 1 ? `-${n}` : ''}`)) n++;
  return `${prefix}new${n > 1 ? `-${n}` : ''}`;
}
