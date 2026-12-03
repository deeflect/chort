import type { Doc, Node, Style } from '../../shared/types.ts';
import { authored, type SetStylesArgs } from './model.ts';

// A text style: tokens sharing `--text-<name>-`, one per member; `-size` makes the group a style.
export const MEMBERS = { family: 'font-family', size: 'font-size', weight: 'font-weight', line: 'line-height', tracking: 'letter-spacing' } as const;
export type Member = keyof typeof MEMBERS;
export type TextStyle = { name: string; tokens: Partial<Record<Member, string>> };
const MEMBER = /^--text-(.+)-(family|size|weight|line|tracking)$/;

export function textStyles(doc: Pick<Doc, 'tokens'>): TextStyle[] {
  const groups = new Map<string, TextStyle['tokens']>();
  for (const token of Object.keys(doc.tokens)) { const match = MEMBER.exec(token); if (match) groups.set(match[1], { ...groups.get(match[1]), [match[2]]: token }); }
  return [...groups].filter(([, tokens]) => tokens.size).map(([name, tokens]) => ({ name, tokens })).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}
const members = (style: TextStyle) => Object.entries(style.tokens) as [Member, string][];

// The style the node has: font-size bound to its -size and every other member bound too.
export function styleOf(node: Node, doc: Pick<Doc, 'tokens'>): TextStyle | null {
  const name = /^var\(--text-(.+)-size\)$/.exec(authored(node, 'font-size'))?.[1];
  const style = name === undefined ? undefined : textStyles(doc).find(item => item.name === name);
  return style && members(style).every(([member, token]) => authored(node, MEMBERS[member]) === `var(${token})`) ? style : null;
}

// Binds every member of `next`; members only `current` had are removed.
export function applyStyle(node: Node, next: TextStyle, current: TextStyle | null): SetStylesArgs {
  const set = members(next).map(([member, token]): Style => [MEMBERS[member], `var(${token})`]);
  const dropped = current ? members(current).filter(([member]) => !next.tokens[member]).map(([member]) => MEMBERS[member]) : [];
  return { ids: [node.id], set, remove: [...set.map(([property]) => property), ...dropped] };
}

// Each member's raw value (one alias hop, else the computed value) in place of its var().
export function detachStyle(node: Node, style: TextStyle, doc: Pick<Doc, 'tokens'>, computed: Record<string, string> = {}): SetStylesArgs {
  const raw = (token: string) => { const value = doc.tokens[token] ?? '', alias = /^var\((--[\w-]+)\)$/.exec(value.trim())?.[1]; return alias ? doc.tokens[alias] ?? '' : value; };
  const set = members(style).map(([member, token]): Style => [MEMBERS[member], raw(token) || computed[MEMBERS[member]] || '']).filter(([, value]) => value);
  return { ids: [node.id], set, remove: members(style).map(([member]) => MEMBERS[member]) };
}
