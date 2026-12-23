// Design-system matching shared by check_design (off-token, spread, restyle) and token binding: which token kind governs which property, and when a raw value equals a token.
import type { Doc, Node, Style } from './types.ts';
import type { DesignIssue } from './worker.ts';
import { SPREAD_LIMITS } from './config.ts';
import { mainOf, statesOf } from './states.ts';
import { tokenGroup } from './tokens.ts';

// Layout/placement properties an instance root owns (matches ROOT_LOCAL in core/doc/components.ts).
const INSTANCE_ROOT_LAYOUT = new Set([
  'position', 'left', 'top', 'right', 'bottom', 'width', 'height',
  'min-width', 'max-width', 'min-height', 'max-height',
  'flex', 'flex-grow', 'flex-shrink', 'flex-basis', 'align-self', 'justify-self',
  'grid-column', 'grid-row', 'grid-area',
  'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'z-index', 'rotate', 'translate',
]);

export type Kind = 'color' | 'spacing' | 'radius' | 'fontSize' | 'fontFamily' | 'fontWeight' | 'lineHeight' | 'letterSpacing';
const GOVERNS: Record<Kind, RegExp> = {
  color: /^(?:color|background-color|border(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?-color|outline-color|fill|stroke)$/,
  spacing: /^(?:(?:padding|margin)(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?|(?:row-|column-)?gap)$/,
  radius: /^border(?:-(?:top|bottom|start|end)-(?:left|right|start|end))?-radius$/,
  fontSize: /^font-size$/, fontFamily: /^font-family$/, fontWeight: /^font-weight$/, lineHeight: /^line-height$/, letterSpacing: /^letter-spacing$/,
};
const KINDS = Object.keys(GOVERNS) as Kind[];
const PLURAL: Partial<Record<Kind, string>> = { color: 'colours', spacing: 'spacing values', radius: 'radii', fontSize: 'font sizes', fontFamily: 'font families' };
const LABEL: Record<Kind, string> = { color: 'colour', spacing: 'spacing', radius: 'radius', fontSize: 'font size', fontFamily: 'font family', fontWeight: 'font weight', lineHeight: 'line height', letterSpacing: 'letter spacing' };

export const kindOf = (property: string) => KINDS.find(kind => GOVERNS[kind].test(property));

const COLOR_VALUE = /^(?:#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\s*\(|transparent$|currentcolor$)/i;

function resolveTokenValue(doc: Doc, name: string): string {
  const seen = new Set<string>();
  let current = name;
  while (!seen.has(current)) {
    seen.add(current);
    const value = doc.tokens[current]?.trim() ?? '';
    const ref = /^var\(\s*(--[\w-]+)\s*\)$/.exec(value);
    if (!ref || !Object.hasOwn(doc.tokens, ref[1])) return value;
    current = ref[1];
  }
  return '';
}

export function tokenKind(doc: Doc, name: string): Kind | undefined {
  const type = doc.tokenMeta[name]?.type;
  if (type) return KINDS.includes(type as Kind) ? type as Kind : undefined;
  const value = resolveTokenValue(doc, name);
  if (name.startsWith('--font-weight-') || name.endsWith('--font-weight')) return 'fontWeight';
  if (name.endsWith('--line-height')) return 'lineHeight';
  if (name.endsWith('--letter-spacing')) return 'letterSpacing';
  if (name.startsWith('--font-size-')) return 'fontSize';
  if (name.startsWith('--text-')) return COLOR_VALUE.test(value) ? 'color' : 'fontSize';
  if (name.startsWith('--leading-') || name.startsWith('--line-height-')) return 'lineHeight';
  if (name.startsWith('--tracking-') || name.startsWith('--letter-spacing-')) return 'letterSpacing';
  const group = tokenGroup(name);
  if (group === 'Colors') return 'color';
  if (group === 'Spacing') return 'spacing';
  if (group === 'Radius') return 'radius';
  // --font-* covers families, sizes and weights; the value tells them apart.
  if (group === 'Fonts') return /^[1-9]00$|^bold$/i.test(value) ? 'fontWeight' : /^[\d.]+(?:px|rem|em)$/.test(value) ? 'fontSize' : 'fontFamily';
  if (COLOR_VALUE.test(value)) return 'color';
  return undefined;
}

function colorKey(value: string): string {
  const v = value.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(v);
  if (hex) {
    const full = hex[1].length <= 4 ? [...hex[1]].map(x => x + x).join('') : hex[1];
    const [r, g, b, a = 255] = (full.match(/../g) ?? []).map(x => parseInt(x, 16));
    return `${r},${g},${b},${+(a / 255).toFixed(3)}`;
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:\s*[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(v);
  if (rgb) return `${rgb.slice(1, 4).map(Number).join(',')},${rgb[4] === undefined ? 1 : +(Number(rgb[4]) / (rgb[5] ? 100 : 1)).toFixed(3)}`;
  return v;
}
const firstFamily = (value: string) => (value.split(',')[0] ?? '').trim().replace(/^["']|["']$/g, '').toLowerCase();
// Canonical form for equality: 16.0px and 16px are the same value.
function key(kind: Kind, value: string): string {
  if (kind === 'color') return colorKey(value);
  if (kind === 'fontFamily') return firstFamily(value);
  const number = /^(-?(?:\d+\.?\d*|\.\d+))([a-z%]*)$/i.exec(value.trim());
  return number ? `${Number(number[1])}${number[2].toLowerCase()}` : value.trim().toLowerCase();
}
const px = (value: string) => { const m = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em)?$/i.exec(value.trim()); return m ? Number(m[1]) * (m[2] && m[2].toLowerCase() !== 'px' ? 16 : 1) : null; };

// Splits a value into parts at top-level spaces, slashes and commas; value === seps.map((s, i) => s + (parts[i] ?? '')).join('').
function pieces(value: string) {
  const parts: string[] = [], seps: string[] = ['']; let depth = 0, inPart = false;
  for (const ch of value) {
    if (ch === '(') depth++; else if (ch === ')') depth = Math.max(0, depth - 1);
    if (depth === 0 && /[\s/,]/.test(ch)) { if (inPart) { seps.push(''); inPart = false; } seps[seps.length - 1] += ch; }
    else { if (!inPart) { parts.push(''); inPart = true; } parts[parts.length - 1] += ch; }
  }
  return { parts, join: (next: string[]) => seps.map((sep, i) => sep + (next[i] ?? '')).join('') };
}
// Values that are never drift: zero, keywords, percentages, functions other than var().
// shortcut: negative values (often negative margins) are exempt; judge them by magnitude if they turn out to drift.
function exempt(kind: Kind, part: string): boolean {
  const v = part.trim().toLowerCase();
  if (/^(?:inherit|initial|unset|revert|revert-layer)$/.test(v)) return true;
  if (kind === 'fontFamily') return false;
  if (kind === 'color') return /^(?:transparent|currentcolor|none)$/.test(v) || (v.includes('(') && !/^(?:rgba?|hsla?|var)\(/.test(v));
  if (/^-?0(?:\.0*)?[a-z]*$/.test(v) || /^[a-z-]+$/.test(v) || v.endsWith('%') || v.startsWith('-') || (v.includes('(') && !v.startsWith('var('))) return true;
  return kind === 'radius' && (px(v) ?? 0) >= 999;
}
// The parts judged for one declaration; a font stack is one part (its first family).
const partsOf = (kind: Kind, value: string) => kind === 'fontFamily' ? [value.trim()] : pieces(value).parts;

function tokensByKind(doc: Doc) {
  const map = new Map<Kind, [string, string][]>();
  for (const [name, value] of Object.entries(doc.tokens)) { const kind = tokenKind(doc, name); if (kind) (map.get(kind) ?? map.set(kind, []).get(kind)!).push([name, value]); }
  return map;
}

// off-token for every kind but colour (the browser check judges colours) and spread for kinds that have no tokens; authored styles only, no layout.
export function systemIssues(doc: Doc, rootId: string, members: Node[]): DesignIssue[] {
  const issues: DesignIssue[] = [], tokens = tokensByKind(doc);
  const declared = (kind: Kind) => kind === 'color' ? (tokens.get('color')?.length ?? 0) > 0 : (tokens.get(kind)?.length ?? 0) >= 2;
  const counts = new Map<Kind, Map<string, { shown: string; uses: number }>>();
  for (const node of members) {
    if (node.source && node.over?.length) {
      let boundary: Node | undefined = node, main: Node | undefined;
      while (boundary) { main = mainOf(doc.nodes, boundary); if (main) break; boundary = doc.nodes[boundary.parent]; }
      if (main) {
        const restyled = node.over.filter(key => !key.startsWith('@') && !(boundary!.id === node.id && INSTANCE_ROOT_LAYOUT.has(key)));
        if (restyled.length) {
          const states = statesOf(doc.nodes, main.id);
          const stateHint = states.length ? `pick a state (${states.join(', ')}) with manage_states` : 'add a state with manage_states';
          issues.push({ rule: 'restyle', nodeId: node.id, message: `${node.name} (instance of ${JSON.stringify(main.name)} ${main.id}) restyles ${restyled.join(', ')}; edit the component (${main.id}), ${stateHint}, or reset_overrides` });
        }
      }
    }
    const notes = new Map<Kind, Set<string>>();
    const styleEntries: [string, string, string?][] = [
      ...node.styles.map(([p, v]): [string, string, string?] => [p, v]),
      ...Object.entries(node.states ?? {}).flatMap(([state, pairs]) =>
        pairs.map(([p, v]): [string, string, string?] => [p, v, state])),
    ];
    for (const [property, value, state] of styleEntries) {
      const kind = kindOf(property);
      if (!kind) continue;
      const label = state ? `${state}:${property}` : property;
      for (const part of partsOf(kind, value)) {
        if (exempt(kind, part)) continue;
        const ref = /^var\(\s*(--[\w-]+)/.exec(part);
        if (!declared(kind)) {
          if (ref || !(kind in SPREAD_LIMITS)) continue;
          const seen = counts.get(kind) ?? counts.set(kind, new Map()).get(kind)!, k = key(kind, part), entry = seen.get(k) ?? { shown: kind === 'fontFamily' ? firstFamily(part) : part, uses: 0 };
          entry.uses++; seen.set(k, entry); continue;
        }
        if (kind === 'color') continue;
        const list = tokens.get(kind)!, note = notes.get(kind) ?? notes.set(kind, new Set()).get(kind)!;
        if (ref) { const other = Object.hasOwn(doc.tokens, ref[1]) ? tokenKind(doc, ref[1]) : undefined; if (other && other !== kind) note.add(`${label} ${part} is a ${LABEL[other]} token; use a ${LABEL[kind]} token`); continue; }
        const exact = list.find(([, token]) => key(kind, token) === key(kind, part));
        if (exact) { note.add(`${label} ${part} → write var(${exact[0]})`); continue; }
        const at = px(part), nearest = at === null ? list[0] : list.filter(([, token]) => px(token) !== null).sort((x, y) => Math.abs(px(x[1])! - at) - Math.abs(px(y[1])! - at))[0] ?? list[0];
        note.add(`${label} ${part} → no token; nearest var(${nearest[0]}) is ${nearest[1]}, use it or add a token`);
      }
    }
    for (const [kind, note] of notes) if (note.size) issues.push({ rule: 'off-token', nodeId: node.id, message: `${node.name} ${LABEL[kind]} off-token: ${[...note].join('; ')}` });
  }
  const root = doc.nodes[rootId];
  for (const [kind, seen] of counts) {
    const limit = SPREAD_LIMITS[kind as keyof typeof SPREAD_LIMITS];
    if (seen.size <= limit) continue;
    const top = [...seen.values()].sort((x, y) => y.uses - x.uses), shown = top.slice(0, 12).map(item => `${item.shown} ×${item.uses}`).join(', ');
    issues.push({ rule: 'spread', nodeId: rootId, message: `${root?.name ?? rootId} uses ${seen.size} ${PLURAL[kind]} (${shown}${top.length > 12 ? ', …' : ''}); bring them down to a few steps, or declare them with set_tokens if this file is becoming a real project` });
  }
  return issues;
}

// Rewrites authored raw values equal to the named tokens into var(--name), part by part; a value two tokens of one kind share is left alone.
export function bindTokens(doc: Doc, names: string[]): { updates: { id: string; set: Style[]; off?: Node['off'] }[]; bound: number; skipped: string[] } {
  const tokens = tokensByKind(doc), lookup = new Map<Kind, Map<string, string>>(), skipped: string[] = [];
  for (const name of names) {
    const kind = tokenKind(doc, name), value = doc.tokens[name];
    if (!kind || value === undefined || /var\(/.test(value)) continue;
    const k = key(kind, value), sharing = tokens.get(kind)!.filter(([, token]) => key(kind, token) === k).map(([other]) => other);
    if (sharing.length > 1) { const line = `${value} is shared by ${sharing.join(', ')}; nothing bound for it`; if (!skipped.includes(line)) skipped.push(line); continue; }
    (lookup.get(kind) ?? lookup.set(kind, new Map()).get(kind)!).set(k, name);
  }
  const updates: { id: string; set: Style[]; off?: Node['off'] }[] = []; let bound = 0;
  for (const node of Object.values(doc.nodes)) {
    let first = -1;
    const next = node.styles.map(([property, value], index): Style => {
      const kind = kindOf(property), map = kind && lookup.get(kind);
      if (!kind || !map) return [property, value];
      let rewritten = value;
      if (kind === 'fontFamily') { const name = !exempt(kind, value) && map.get(key(kind, value)); if (name) rewritten = `var(${name})`; }
      else { const split = pieces(value); rewritten = split.join(split.parts.map(part => { const name = !exempt(kind, part) && !part.startsWith('var(') && map.get(key(kind, part)); return name ? `var(${name})` : part; })); }
      if (rewritten !== value) { bound++; if (first < 0) first = index; }
      return [property, rewritten];
    });
    // setStyles moves each set property to the end, so everything from the first change is re-set in order; off is passed back so disabled values survive.
    if (first >= 0) updates.push({ id: node.id, set: next.slice(first), ...(node.off ? { off: node.off } : {}) });
  }
  return { updates, bound, skipped };
}
